import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupBeforeUpgrade } from "@openasy/auth";

// Forward-only migrations (ADR 0010): append new entries, never edit or remove old ones.
// Time is kept in whole minutes and money in kuruş, so sums never round.
const MIGRATIONS = [
  `-- People as HR (or the file) gives them: the manager approves their weeks, the department sets their limits.
   CREATE TABLE people (
     email TEXT PRIMARY KEY,
     name TEXT,
     employee_id TEXT,
     department TEXT,
     department_name TEXT,
     manager_email TEXT,
     source TEXT NOT NULL CHECK (source IN ('hr', 'file')),
     active INTEGER NOT NULL DEFAULT 1,
     updated_at TEXT NOT NULL
   );
   -- Who is billed: set by hand, or a company in CRM. Invoices finds them by crm_company_id, tax_id or email.
   CREATE TABLE customers (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     tax_id TEXT,
     email TEXT,
     crm_company_id TEXT UNIQUE,
     source TEXT NOT NULL CHECK (source IN ('manual', 'crm')),
     archived INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   -- A project, with its budget in minutes or kuruş (or none) and its rate in kuruş an hour (null for the default).
   -- code is what Expenses and the CSV name it by.
   CREATE TABLE projects (
     id TEXT PRIMARY KEY,
     code TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     customer_id TEXT REFERENCES customers (id),
     billable INTEGER NOT NULL DEFAULT 1,
     rate INTEGER,
     budget_minutes INTEGER,
     budget_amount INTEGER,
     budget_alert INTEGER NOT NULL DEFAULT 80,
     starts TEXT,
     ends TEXT,
     note TEXT,
     crm_deal_id TEXT UNIQUE,
     source TEXT NOT NULL CHECK (source IN ('manual', 'crm')),
     status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE tasks (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     billable INTEGER NOT NULL DEFAULT 1,
     archived INTEGER NOT NULL DEFAULT 0,
     position INTEGER NOT NULL,
     UNIQUE (project_id, name)
   );
   -- Who may log time on a project; a project with nobody here is open to everyone. rate overrides the project's.
   CREATE TABLE members (
     project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
     email TEXT NOT NULL,
     rate INTEGER,
     PRIMARY KEY (project_id, email)
   );
   -- Time worked: minutes on a day, on a project and task. week is the first day of the sheet it is on.
   -- invoiced_at and invoice_rate are set once Invoices took it; it does not change after that.
   CREATE TABLE entries (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL,
     name TEXT NOT NULL,
     date TEXT NOT NULL,
     week TEXT NOT NULL,
     project_id TEXT NOT NULL REFERENCES projects (id),
     task_id TEXT REFERENCES tasks (id),
     minutes INTEGER NOT NULL CHECK (minutes > 0 AND minutes <= 1440),
     note TEXT,
     billable INTEGER NOT NULL,
     source TEXT NOT NULL CHECK (source IN ('timer', 'sheet', 'manual', 'import')),
     started_at TEXT,
     ended_at TEXT,
     import_key TEXT UNIQUE,
     invoiced_at TEXT,
     invoice_rate INTEGER,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX entries_person ON entries (email, date);
   CREATE INDEX entries_week ON entries (email, week);
   CREATE INDEX entries_project ON entries (project_id, date);
   CREATE INDEX entries_date ON entries (date);
   -- A timer running now, one a person.
   CREATE TABLE timers (
     email TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     project_id TEXT NOT NULL REFERENCES projects (id),
     task_id TEXT REFERENCES tasks (id),
     note TEXT,
     started_at TEXT NOT NULL
   );
   -- A person's week: open while it is filled in, submitted to the approver, approved, or returned with a comment.
   -- reopened is 1 when it was approved and then changed, so it needs approving again.
   CREATE TABLE weeks (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL,
     name TEXT NOT NULL,
     week TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('open', 'submitted', 'approved', 'returned')),
     approver_email TEXT,
     submitted_at TEXT,
     decided_at TEXT,
     decided_by TEXT,
     comment TEXT,
     reopened INTEGER NOT NULL DEFAULT 0,
     UNIQUE (email, week)
   );
   CREATE INDEX weeks_state ON weeks (state, approver_email);
   CREATE TABLE events (
     id INTEGER PRIMARY KEY,
     week_id TEXT NOT NULL REFERENCES weeks (id) ON DELETE CASCADE,
     at TEXT NOT NULL,
     by_name TEXT NOT NULL,
     action TEXT NOT NULL,
     text TEXT
   );
   CREATE INDEX events_week ON events (week_id, id);
   -- Leave from HR, a row a day; minutes is the day's share of the working day.
   CREATE TABLE leave (
     email TEXT NOT NULL,
     date TEXT NOT NULL,
     minutes INTEGER NOT NULL,
     type TEXT,
     name_en TEXT,
     name_tr TEXT,
     name_de TEXT,
     PRIMARY KEY (email, date)
   );
   -- Public holidays, from HR.
   CREATE TABLE holidays (date TEXT PRIMARY KEY, name_en TEXT NOT NULL, name_tr TEXT NOT NULL, name_de TEXT NOT NULL, half INTEGER NOT NULL);
   -- Months nobody's time changes in: locked by Payroll when it ran, by hand, or by itself after locking.after.
   CREATE TABLE locks (month TEXT PRIMARY KEY, at TEXT NOT NULL, by_name TEXT NOT NULL, reason TEXT NOT NULL CHECK (reason IN ('payroll', 'manual', 'auto')));
   CREATE TABLE imports (
     id TEXT PRIMARY KEY,
     filename TEXT,
     by_name TEXT NOT NULL,
     at TEXT NOT NULL,
     added INTEGER NOT NULL,
     duplicates INTEGER NOT NULL,
     skipped INTEGER NOT NULL
   );
   -- What Expenses says was spent on a project, by its code, in kuruş.
   CREATE TABLE project_costs (code TEXT PRIMARY KEY, total INTEGER NOT NULL, count INTEGER NOT NULL, updated_at TEXT NOT NULL);`,
];

/** Opens the product's single SQLite file in WAL mode (ADR 0011) and migrates it forward. */
export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const row = db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get() as { v: number };
  if (row.v > 0 && row.v < MIGRATIONS.length) backupBeforeUpgrade(db);
  for (let v = row.v; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(v + 1, new Date().toISOString());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  return db;
}
