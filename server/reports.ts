// Reports, the CSV export and the CSV import: hours grouped by project, customer, person, task or period, billable
// and not, against budgets; overtime by person and month; every entry as CSV for a spreadsheet; and entries from
// another tool's CSV (Toggl Track, Clockify, Harvest, Kimai and the like), matched by the person's email and the
// project's code or name.
import { createHash, randomUUID } from "node:crypto";
import { atLeast } from "@openasy/auth";
import { csvText, parseCsv, parseDay } from "./csv.ts";
import { amountOf, parseHours, weekOf } from "./rules.ts";
import { bad, body, forbidden, isDay, text, TimeError, type Actor } from "./store.ts";
import type { EntryRow, ProjectRow, Time } from "./time.ts";

const BY = ["project", "customer", "person", "task", "day", "week", "month"] as const;
type By = (typeof BY)[number];

export function createReports(x: Time) {
  const { q, one, run, tx, iso } = x.store;

  /** The entries a report covers: a member's own, or everyone's for viewers and up, between two days. */
  function scope(who: Actor, query: URLSearchParams) {
    const t = x.today();
    const from = query.get("from") ?? `${t.slice(0, 7)}-01`;
    const to = query.get("to") ?? t;
    if (!isDay(from) || !isDay(to) || to < from) throw bad("from and to are days, YYYY-MM-DD, from first.");
    const everyone = atLeast(who.role, "viewer");
    const personQ = query.get("person");
    let email: string | null = null;
    if (personQ) email = x.whose(who, personQ, false).email;
    else if (!everyone) email = x.whose(who, undefined, false).email;
    const projectQ = query.get("project");
    const project = projectQ ? x.mustProject(projectQ) : null;
    const customer = query.get("customer");
    const billableQ = query.get("billable");
    if (billableQ && billableQ !== "true" && billableQ !== "false") throw bad("billable is true or false.");
    const state = query.get("state") ?? "all";
    if (state !== "all" && state !== "approved") throw bad("state is all or approved.");
    const rows = q<EntryRow & { customer_id: string | null; week_state: string | null }>(
      `SELECT e.*, p.customer_id, w.state AS week_state FROM entries e JOIN projects p ON p.id = e.project_id
       LEFT JOIN weeks w ON w.email = e.email AND w.week = e.week
       WHERE e.date BETWEEN ? AND ?${email ? " AND e.email = ?" : ""}${project ? " AND e.project_id = ?" : ""}${customer ? " AND p.customer_id = ?" : ""}${
         billableQ ? " AND e.billable = ?" : ""
       }${state === "approved" ? " AND w.state = 'approved'" : ""} ORDER BY e.date, e.created_at`,
      from,
      to,
      ...(email ? [email] : []),
      ...(project ? [project.id] : []),
      ...(customer ? [customer] : []),
      ...(billableQ ? [billableQ === "true" ? 1 : 0] : []),
    );
    return { from, to, rows, everyone: everyone && !email };
  }

  const projects = new Map<string, ProjectRow>();
  const proj = (id: string) => {
    const p = x.mustProject(id);
    projects.set(id, p);
    return p;
  };

  /** Hours grouped one way, with billable hours and their amount, and the totals. */
  function summary(who: Actor, query: URLSearchParams) {
    const by = (query.get("by") ?? "project") as By;
    if (!BY.includes(by)) throw bad(`by is ${BY.join(", ")}.`);
    const s = scope(who, query);
    const c = x.cfg();
    const seesMoney = atLeast(who.role, "viewer");
    const groups = new Map<string, { id: string | null; name: string; minutes: number; billableMinutes: number; amount: number; approvedMinutes: number }>();
    const totals = { minutes: 0, billableMinutes: 0, amount: 0, approvedMinutes: 0 };
    for (const r of s.rows) {
      const p = proj(r.project_id);
      let key: string | null;
      let name: string;
      switch (by) {
        case "project":
          [key, name] = [p.id, p.name];
          break;
        case "customer": {
          const cu = r.customer_id ? one<{ id: string; name: string }>("SELECT id, name FROM customers WHERE id = ?", r.customer_id) : undefined;
          [key, name] = [cu?.id ?? null, cu?.name ?? ""];
          break;
        }
        case "person":
          [key, name] = [r.email, x.nameOf(r.email)];
          break;
        case "task": {
          const t = r.task_id ? one<{ name: string }>("SELECT name FROM tasks WHERE id = ?", r.task_id) : undefined;
          [key, name] = [t?.name ?? null, t?.name ?? ""];
          break;
        }
        case "day":
          [key, name] = [r.date, r.date];
          break;
        case "week":
          [key, name] = [weekOf(r.date, c.weekStarts), weekOf(r.date, c.weekStarts)];
          break;
        case "month":
          [key, name] = [r.date.slice(0, 7), r.date.slice(0, 7)];
          break;
      }
      const k = key ?? "";
      const g = groups.get(k) ?? { id: key, name, minutes: 0, billableMinutes: 0, amount: 0, approvedMinutes: 0 };
      const amount = r.billable ? amountOf(r.minutes, r.invoice_rate ?? x.rateFor(p, r.email)) : 0;
      g.minutes += r.minutes;
      totals.minutes += r.minutes;
      if (r.billable) {
        g.billableMinutes += r.minutes;
        totals.billableMinutes += r.minutes;
        g.amount += amount;
        totals.amount += amount;
      }
      if (r.week_state === "approved") {
        g.approvedMinutes += r.minutes;
        totals.approvedMinutes += r.minutes;
      }
      groups.set(k, g);
    }
    const list = [...groups.values()].sort((a, b) => (["day", "week", "month"].includes(by) ? a.name.localeCompare(b.name) : b.minutes - a.minutes));
    return {
      from: s.from,
      to: s.to,
      by,
      currency: "TRY" as const,
      totals: { ...totals, amount: seesMoney ? totals.amount : null },
      groups: list.map((g) => ({ ...g, amount: seesMoney ? g.amount : null })),
    };
  }

  /** Overtime and holiday work by person and month, from approved weeks and those not yet approved, for a year. */
  function overtime(who: Actor, query: URLSearchParams) {
    if (!atLeast(who.role, "viewer")) throw forbidden("Overtime by person is for viewers and up.");
    const c = x.cfg();
    const year = query.get("year") ?? x.today().slice(0, 4);
    if (!/^\d{4}$/.test(year)) throw bad("year is YYYY.");
    const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`).filter((m) => m <= x.today().slice(0, 7));
    const people = new Map<
      string,
      { email: string; name: string; months: Array<{ month: string; overtime: number; pending: number; holiday: number }>; total: number }
    >();
    for (const m of months) {
      const p = x.payroll(new URLSearchParams({ month: m }));
      for (const r of p.people) {
        const row = people.get(r.email) ?? { email: r.email, name: r.name, months: [], total: 0 };
        row.months.push({ month: m, overtime: r.overtime, pending: r.pendingOvertime, holiday: r.holiday });
        row.total += r.overtime;
        people.set(r.email, row);
      }
    }
    const cap = c.overtime.yearlyCap;
    return {
      year,
      months,
      cap,
      people: [...people.values()]
        .map((p) => ({
          ...p,
          months: months.map((m) => p.months.find((x) => x.month === m) ?? { month: m, overtime: 0, pending: 0, holiday: 0 }),
          overCap: cap !== null && p.total > cap,
        }))
        .sort((a, b) => b.total - a.total),
    };
  }

  /** Every entry between two days as CSV, separated and with decimals as the file's exports say. */
  function exportEntries(who: Actor, query: URLSearchParams) {
    const s = scope(who, query);
    const c = x.cfg();
    const dec = (m: number) => (m / 60).toFixed(2).replace(".", c.exports.decimal);
    const money = (k: number) => (k / 100).toFixed(2).replace(".", c.exports.decimal);
    const seesMoney = atLeast(who.role, "viewer");
    const rows: Array<Array<string | number | null>> = [
      [
        "date",
        "email",
        "name",
        "employee_id",
        "customer",
        "project_code",
        "project",
        "task",
        "hours",
        "billable",
        ...(seesMoney ? ["rate", "amount"] : []),
        "note",
        "state",
        "invoiced",
      ],
    ];
    for (const r of s.rows) {
      const p = proj(r.project_id);
      const cu = r.customer_id ? one<{ name: string }>("SELECT name FROM customers WHERE id = ?", r.customer_id) : undefined;
      const t = r.task_id ? one<{ name: string }>("SELECT name FROM tasks WHERE id = ?", r.task_id) : undefined;
      const rate = r.invoice_rate ?? x.rateFor(p, r.email);
      rows.push([
        r.date,
        r.email,
        r.name,
        x.person(r.email)?.employee_id ?? null,
        cu?.name ?? null,
        p.code,
        p.name,
        t?.name ?? null,
        dec(r.minutes),
        r.billable ? "yes" : "no",
        ...(seesMoney ? [r.billable ? money(rate) : null, r.billable ? money(amountOf(r.minutes, rate)) : null] : []),
        r.note,
        r.week_state ?? "open",
        r.invoiced_at ? "yes" : "no",
      ]);
    }
    return { filename: `time-${s.from}-to-${s.to}.csv`, text: csvText(rows, c.exports.separator) };
  }

  // ------------------------------------------------------------------ the import

  const COLUMNS: Record<string, string[]> = {
    date: ["date", "start date", "tarih", "datum", "day", "spent date", "başlangıç tarihi"],
    email: ["email", "e-mail", "e-posta", "user email", "kullanıcı e-posta", "person"],
    project: ["project", "proje", "projekt", "project code", "project name"],
    task: ["task", "görev", "aufgabe", "activity", "tätigkeit"],
    hours: ["hours", "duration", "duration (h)", "duration (decimal)", "time (decimal)", "süre", "saat", "dauer", "stunden"],
    note: ["note", "notes", "description", "açıklama", "not", "beschreibung"],
    billable: ["billable", "faturalanır", "abrechenbar"],
  };

  /**
   * Reads another tool's CSV of time: a row an entry, with a date, the person's email (or the importer's own time
   * without one), the project by code or name, a task, the hours (1.5, 1,5, 1:30 or 01:30:00), a note and whether it
   * is billable. A row already imported is skipped. With dryRun, nothing is written and the answer says what would be.
   */
  function importCsv(who: Actor, raw: unknown) {
    const b = body(raw, ["csv", "filename", "dryRun"]);
    const csv = text(b.csv, "csv", 8 * 1024 * 1024);
    if (b.dryRun !== undefined && typeof b.dryRun !== "boolean") throw bad("dryRun is true or false.");
    const filename = b.filename === undefined ? null : text(b.filename, "filename", 200);
    const table = parseCsv(csv);
    if (table.length < 2) throw bad("csv has a header row and at least one row of time.");
    const header = table[0]!.map((h) => h.trim().toLocaleLowerCase("tr"));
    const col: Partial<Record<keyof typeof COLUMNS, number>> = {};
    for (const [k, names] of Object.entries(COLUMNS)) {
      const i = header.findIndex((h) => names.includes(h));
      if (i >= 0) col[k as keyof typeof COLUMNS] = i;
    }
    for (const k of ["date", "project", "hours"] as const)
      if (col[k] === undefined) throw bad(`csv has no ${k} column; it reads ${COLUMNS[k]!.slice(0, 4).join(", ")}.`);
    const errors: Array<{ line: number; message: string }> = [];
    let added = 0;
    let duplicates = 0;
    const own = who.email?.toLowerCase() ?? null;
    const cell = (r: string[], k: keyof typeof COLUMNS) => (col[k] === undefined ? "" : (r[col[k]!] ?? "").trim());
    const byName = (s: string) =>
      one<ProjectRow>("SELECT * FROM projects WHERE code = ? OR name = ? COLLATE NOCASE ORDER BY status = 'active' DESC LIMIT 1", s.toLowerCase(), s)?.id ?? s;
    const work = () => {
      for (let i = 1; i < table.length; i++) {
        const r = table[i]!;
        const line = i + 1;
        try {
          const d = parseDay(cell(r, "date"));
          if (!d) throw bad(`the date ${cell(r, "date")} is not a day.`);
          const m = parseHours(cell(r, "hours"));
          if (m === null || m < 1 || m > 1440) throw bad(`the hours ${cell(r, "hours")} are not a time from 1 minute to 24 hours.`);
          const e = cell(r, "email") ? cell(r, "email").toLowerCase() : own;
          if (!e) throw bad("there is no email, and an API token has no time of its own.");
          const p = x.whose(who, e === own ? undefined : e, true);
          const { p: project, t, billable } = x.target(p.email, byName(cell(r, "project")), cell(r, "task") || undefined);
          const bill = cell(r, "billable").toLocaleLowerCase("tr");
          const isBillable = billable && !["no", "false", "0", "hayır", "nein", "n"].includes(bill);
          const note = cell(r, "note").slice(0, 500) || null;
          const key = createHash("sha256")
            .update([p.email, d, project.id, t?.id ?? "", m, note ?? ""].join("\u0000"))
            .digest("hex");
          if (one("SELECT 1 FROM entries WHERE import_key = ?", key)) {
            duplicates++;
            continue;
          }
          x.beforeChange(who, p.email, d);
          x.checkDayTotal(p.email, d, m);
          x.insertEntry({ email: p.email, name: p.name, date: d, project, task: t, minutes: m, note, billable: isBillable, source: "import", importKey: key });
          added++;
        } catch (err) {
          if (!(err instanceof TimeError)) throw err;
          errors.push({ line, message: err.message });
        }
      }
    };
    // A dry run writes in a transaction it then rolls back, so it finds what a real run would.
    if (b.dryRun) {
      x.store.db.exec("SAVEPOINT import_dry");
      try {
        work();
      } finally {
        x.store.db.exec("ROLLBACK TO import_dry");
        x.store.db.exec("RELEASE import_dry");
      }
    } else
      tx(() => {
        work();
        run(
          "INSERT INTO imports (id, filename, by_name, at, added, duplicates, skipped) VALUES (?, ?, ?, ?, ?, ?, ?)",
          randomUUID(),
          filename,
          who.name,
          iso(),
          added,
          duplicates,
          errors.length,
        );
      });
    return { dryRun: !!b.dryRun, added, duplicates, skipped: errors.length, errors: errors.slice(0, 100) };
  }

  const listImports = () =>
    q<{ id: string; filename: string | null; by_name: string; at: string; added: number; duplicates: number; skipped: number }>(
      "SELECT * FROM imports ORDER BY at DESC LIMIT 50",
    ).map((r) => ({ id: r.id, filename: r.filename, by: r.by_name, at: r.at, added: r.added, duplicates: r.duplicates, skipped: r.skipped }));

  return { summary, overtime, exportEntries, importCsv, listImports };
}
export type Reports = ReturnType<typeof createReports>;
