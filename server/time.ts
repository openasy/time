// Time: customers, projects and their tasks, time entries from the timer and the weekly sheet, each person's week and
// its approval, locked months, and the people, leave and holidays from HR. Reports, the CSV export and import are in
// reports.ts; the HTTP layer (app.ts) is outside. Everything here works on the database and the applied settings.
//
// Who sees what: every member (the user role is enough) records their own time and approves the weeks of the people
// they manage; viewers read everyone's time and the reports; editors run projects and customers, approve any week,
// lock months and send billable hours to Invoices; admins also manage members and tokens and unlock a month.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { atLeast } from "@openasy/auth";
import { configWarnings, type Config, type ConfigFileState } from "./config.ts";
import { crmLink, expensesLink, hrLink, invoicesLink, type BillableItem, type CrmLink, type ExpensesLink, type HrLink, type InvoicesLink } from "./links.ts";
import { log } from "./log.ts";
import { addMonths, amountOf, daysOf, expectedOn, hours, limitsFor, monthRange, range, timerMinutes, weekday, weekOf, weekTotals } from "./rules.ts";
import {
  addDays,
  bad,
  body,
  conflict,
  createStore,
  day,
  DAY,
  email as emailOf,
  forbidden,
  isDay,
  isMonth,
  kurus,
  localDay,
  MINUTE,
  minutes as minutesOf,
  month as monthOf,
  notFound,
  optText,
  text,
  TimeError,
  type Actor,
} from "./store.ts";

export { TimeError, type Actor, type ProblemCode } from "./store.ts";

// ------------------------------------------------------------------ rows

export interface CustomerRow {
  id: string;
  name: string;
  tax_id: string | null;
  email: string | null;
  crm_company_id: string | null;
  source: "manual" | "crm";
  archived: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectRow {
  id: string;
  code: string;
  name: string;
  customer_id: string | null;
  billable: number;
  rate: number | null;
  budget_minutes: number | null;
  budget_amount: number | null;
  budget_alert: number;
  starts: string | null;
  ends: string | null;
  note: string | null;
  crm_deal_id: string | null;
  source: "manual" | "crm";
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
}

export interface TaskRow {
  id: string;
  project_id: string;
  name: string;
  billable: number;
  archived: number;
  position: number;
}

export interface EntryRow {
  id: string;
  email: string;
  name: string;
  date: string;
  week: string;
  project_id: string;
  task_id: string | null;
  minutes: number;
  note: string | null;
  billable: number;
  source: "timer" | "sheet" | "manual" | "import";
  started_at: string | null;
  ended_at: string | null;
  import_key: string | null;
  invoiced_at: string | null;
  invoice_rate: number | null;
  created_at: string;
  updated_at: string;
}

export interface WeekRow {
  id: string;
  email: string;
  name: string;
  week: string;
  state: "open" | "submitted" | "approved" | "returned";
  approver_email: string | null;
  submitted_at: string | null;
  decided_at: string | null;
  decided_by: string | null;
  comment: string | null;
  reopened: number;
}

export interface PersonRow {
  email: string;
  name: string | null;
  employee_id: string | null;
  department: string | null;
  department_name: string | null;
  manager_email: string | null;
  source: "hr" | "file";
  active: number;
  updated_at: string;
}

interface TimerRow {
  email: string;
  name: string;
  project_id: string;
  task_id: string | null;
  note: string | null;
  started_at: string;
}

interface Member {
  id: string;
  name: string;
  email: string;
  role: string;
}

export interface TimeOptions {
  /** The address people open Time at, for links in what other products are sent. */
  publicUrl: string;
  env?: Record<string, string | undefined>;
  clock?: () => number;
  fileState?: () => ConfigFileState | null;
  /** For tests: what talks to HR, CRM, Invoices and Expenses, instead of the real clients. */
  hr?: (c: Config) => HrLink | null;
  crm?: (c: Config) => CrmLink | null;
  invoices?: (c: Config) => InvoicesLink | null;
  expenses?: (c: Config) => ExpensesLink | null;
}

interface LinkState {
  okAt: string | null;
  errorAt: string | null;
  error: string | null;
}

const CODE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const slug = (s: string) =>
  s
    .toLocaleLowerCase("tr")
    .normalize("NFKD")
    .replace(/ı/g, "i")
    .replace(/[^\w\s-]/g, "")
    .replace(/[_\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "project";

export function createTime(db: DatabaseSync, opts: TimeOptions) {
  const clock = opts.clock ?? Date.now;
  const env = opts.env ?? process.env;
  const store = createStore(db, clock);
  const { q, one, run, tx, iso } = store;
  let config: Config | null = null;
  let configText = "";
  let hr: HrLink | null = null;
  let crm: CrmLink | null = null;
  let invoices: InvoicesLink | null = null;
  let expenses: ExpensesLink | null = null;
  const links: Record<"hr" | "crm" | "invoices" | "expenses", LinkState> = {
    hr: { okAt: null, errorAt: null, error: null },
    crm: { okAt: null, errorAt: null, error: null },
    invoices: { okAt: null, errorAt: null, error: null },
    expenses: { okAt: null, errorAt: null, error: null },
  };
  const linkOk = (k: keyof typeof links) => Object.assign(links[k], { okAt: iso(), error: null });
  const linkFailed = (k: keyof typeof links, err: unknown) =>
    Object.assign(links[k], { errorAt: iso(), error: err instanceof Error ? err.message : String(err) });
  const counters = {
    entries: new Map<string, number>(),
    decisions: new Map<string, number>(),
    syncs: new Map<string, number>(),
    sent: new Map<string, number>(),
  };
  const count = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
  const last = { hr: 0, crm: 0, invoices: 0, expenses: 0 };

  // ------------------------------------------------------------------ settings

  function cfg(): Config {
    if (!config) throw new TimeError(503, "not-available", "The settings file is not applied yet.");
    return config;
  }
  const today = () => localDay(clock(), cfg().timeZone);
  const thisWeek = () => weekOf(today(), cfg().weekStarts);

  const team = (): Member[] => {
    try {
      return q<Member>("SELECT id, name, email, role FROM auth_users WHERE status != 'disabled' ORDER BY name COLLATE NOCASE");
    } catch {
      return [];
    }
  };
  const memberEmails = () => new Set(team().map((m) => m.email.toLowerCase()));

  function setConfig(c: Config, raw: string): string[] {
    config = c;
    configText = raw;
    const make = <T>(
      o: ((c: Config) => T | null) | undefined,
      l: { url: string; token: string } | null,
      f: (x: { url: string; token: string | undefined }) => T,
    ) => (o ? o(c) : l ? f({ url: l.url, token: env[l.token] }) : null);
    hr = make(opts.hr, c.hr, hrLink);
    crm = make(opts.crm, c.crm, crmLink);
    invoices = make(opts.invoices, c.invoices, invoicesLink);
    expenses = make(opts.expenses, c.expenses, expensesLink);
    // The file's people stand in for HR's until HR is linked.
    if (!c.hr)
      tx(() => {
        run("DELETE FROM people WHERE source = 'file'");
        for (const p of c.people)
          run(
            `INSERT INTO people (email, name, employee_id, department, department_name, manager_email, source, active, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'file', 1, ?)
             ON CONFLICT (email) DO UPDATE SET name = excluded.name, employee_id = excluded.employee_id, department = excluded.department,
               department_name = excluded.department_name, manager_email = excluded.manager_email, source = 'file', active = 1, updated_at = excluded.updated_at`,
            p.email,
            p.name,
            p.employeeId,
            p.department,
            c.departments.find((d) => d.id === p.department)?.name ?? null,
            p.manager,
            iso(),
          );
      });
    last.hr = last.crm = last.invoices = last.expenses = 0;
    return configWarnings(c, env, [...memberEmails()]);
  }

  function settings() {
    const c = config;
    return {
      file: opts.fileState?.() ?? null,
      yaml: configText,
      config: c && {
        timeZone: c.timeZone,
        weekStarts: c.weekStarts,
        workingDays: c.workingDays,
        dayMinutes: c.dayMinutes,
        timer: c.timer,
        overtime: c.overtime,
        approvals: c.approvals,
        lockAfterDays: c.lockAfterDays,
        billing: c.billing,
        tasks: c.tasks,
        departments: c.departments,
        exports: c.exports,
        hr: c.hr,
        crm: c.crm,
        invoices: c.invoices,
        expenses: c.expenses,
      },
    };
  }

  // ------------------------------------------------------------------ people

  const person = (e: string) => one<PersonRow>("SELECT * FROM people WHERE email = ? AND active = 1", e.toLowerCase());
  const nameOf = (e: string) => person(e)?.name ?? team().find((m) => m.email.toLowerCase() === e)?.name ?? e;

  function departmentName(id: string | null): string | null {
    if (!id) return null;
    return (
      cfg().departments.find((d) => d.id === id)?.name ??
      one<{ n: string | null }>("SELECT department_name AS n FROM people WHERE department = ? AND department_name IS NOT NULL LIMIT 1", id)?.n ??
      id
    );
  }

  /** The people this member manages, directly, by email. */
  const reportsOf = (e: string | null) =>
    e ? q<{ email: string }>("SELECT email FROM people WHERE manager_email = ? AND active = 1", e).map((r) => r.email) : [];

  function people(who: Actor) {
    const members = memberEmails();
    const mine = new Set(reportsOf(who.email));
    return q<PersonRow>("SELECT * FROM people WHERE active = 1 ORDER BY COALESCE(name, email) COLLATE NOCASE")
      .filter((p) => atLeast(who.role, "viewer") || mine.has(p.email) || p.email === who.email)
      .map((p) => ({
        email: p.email,
        name: p.name,
        employeeId: p.employee_id,
        department: p.department ? { id: p.department, name: departmentName(p.department)! } : null,
        manager: p.manager_email,
        source: p.source,
        member: members.has(p.email),
        limits: limitsFor(cfg(), p.email, p.department),
      }));
  }

  // ------------------------------------------------------------------ who may do what

  function mustPerson(who: Actor): string {
    if (!who.email) throw forbidden("Time is a person's: sign in. An API token has none of its own.");
    return who.email.toLowerCase();
  }
  const isEditor = (who: Actor) => atLeast(who.role, "editor");
  const isFallback = (who: Actor) => !!who.email && cfg().approvals.fallback.includes(who.email.toLowerCase());
  /** Everyone's time: viewers and up; a manager sees their people's; the fallback approvers see everyone's. */
  function canSee(who: Actor, e: string): boolean {
    if (who.email?.toLowerCase() === e || atLeast(who.role, "viewer") || isFallback(who)) return true;
    return person(e)?.manager_email === who.email?.toLowerCase();
  }
  const canWrite = (who: Actor, e: string) => who.email?.toLowerCase() === e || isEditor(who);

  /** Whose time a request is about: `person` when the caller may, else the caller. */
  function whose(who: Actor, raw: unknown, write: boolean): { email: string; name: string } {
    if (raw === undefined || raw === null || raw === "") {
      const e = mustPerson(who);
      return { email: e, name: who.name };
    }
    const e = emailOf(raw, "person");
    if (!(write ? canWrite(who, e) : canSee(who, e)))
      throw forbidden(write ? "Recording time for someone else needs the editor role." : "Someone else's time is for their manager, viewers and up.");
    const m = team().find((x) => x.email.toLowerCase() === e);
    if (!m && !person(e)) throw notFound("The person");
    return { email: e, name: person(e)?.name ?? m?.name ?? e };
  }

  // ------------------------------------------------------------------ locks

  const lockOf = (m: string) =>
    one<{ month: string; at: string; by_name: string; reason: "payroll" | "manual" | "auto" }>("SELECT * FROM locks WHERE month = ?", m);
  const isLocked = (d: string) => !!lockOf(d.slice(0, 7));

  // ------------------------------------------------------------------ customers

  function mustCustomer(id: string): CustomerRow {
    const c = one<CustomerRow>("SELECT * FROM customers WHERE id = ?", id);
    if (!c) throw notFound("The customer");
    return c;
  }

  /** How Invoices finds the customer: CRM's company, else the tax number, else the email; null for not yet. */
  const invoiceTarget = (c: CustomerRow): BillableItem["customer"] | null =>
    c.crm_company_id ? { crmCompany: c.crm_company_id } : c.tax_id ? { taxId: c.tax_id } : c.email ? { email: c.email } : null;

  const customerOut = (c: CustomerRow) => ({
    id: c.id,
    name: c.name,
    taxId: c.tax_id,
    email: c.email,
    crmCompany: c.crm_company_id,
    source: c.source,
    archived: !!c.archived,
    projects: one<{ n: number }>("SELECT COUNT(*) AS n FROM projects WHERE customer_id = ? AND status = 'active'", c.id)!.n,
    invoiceable: !!invoiceTarget(c),
    createdAt: c.created_at,
  });

  function listCustomers(query: URLSearchParams) {
    const all = query.get("status") === "all";
    return q<CustomerRow>(`SELECT * FROM customers ${all ? "" : "WHERE archived = 0"} ORDER BY name COLLATE NOCASE`).map(customerOut);
  }

  const TAX = /^\d{10,11}$/;
  function customerFields(b: Record<string, unknown>, c: Partial<CustomerRow>) {
    if (b.name !== undefined) c.name = text(b.name, "name", 200);
    if (b.taxId !== undefined) {
      const t = optText(b.taxId, "taxId", 11);
      if (t && !TAX.test(t)) throw bad("taxId is a VKN of 10 digits or a TCKN of 11.");
      c.tax_id = t ?? null;
    }
    if (b.email !== undefined) c.email = b.email === null || b.email === "" ? null : emailOf(b.email);
    if (b.archived !== undefined) {
      if (typeof b.archived !== "boolean") throw bad("archived is true or false.");
      c.archived = b.archived ? 1 : 0;
    }
  }

  function createCustomer(who: Actor, raw: unknown) {
    if (!isEditor(who)) throw forbidden("Customers are kept by editors.");
    const b = body(raw, ["name", "taxId", "email"]);
    const c: Partial<CustomerRow> = { tax_id: null, email: null };
    customerFields({ ...b, name: b.name ?? null }, c);
    const id = randomUUID();
    run(
      "INSERT INTO customers (id, name, tax_id, email, source, archived, created_at, updated_at) VALUES (?, ?, ?, ?, 'manual', 0, ?, ?)",
      id,
      c.name!,
      c.tax_id ?? null,
      c.email ?? null,
      iso(),
      iso(),
    );
    return customerOut(mustCustomer(id));
  }

  function updateCustomer(who: Actor, id: string, raw: unknown) {
    if (!isEditor(who)) throw forbidden("Customers are kept by editors.");
    const b = body(raw, ["name", "taxId", "email", "archived"]);
    const c = { ...mustCustomer(id) };
    if (c.source === "crm" && b.name !== undefined && b.name !== c.name) throw conflict("This customer's name comes from CRM; change it there.");
    customerFields(b, c);
    run("UPDATE customers SET name = ?, tax_id = ?, email = ?, archived = ?, updated_at = ? WHERE id = ?", c.name, c.tax_id, c.email, c.archived, iso(), id);
    return customerOut(mustCustomer(id));
  }

  function removeCustomer(who: Actor, id: string) {
    if (!isEditor(who)) throw forbidden("Customers are kept by editors.");
    const c = mustCustomer(id);
    if (one("SELECT 1 FROM projects WHERE customer_id = ? LIMIT 1", c.id)) throw conflict("The customer has projects; archive it instead.");
    run("DELETE FROM customers WHERE id = ?", c.id);
  }

  // ------------------------------------------------------------------ projects and tasks

  function mustProject(id: string): ProjectRow {
    const p = one<ProjectRow>("SELECT * FROM projects WHERE id = ? OR code = ?", id, id.toLowerCase());
    if (!p) throw notFound("The project");
    return p;
  }
  const tasksOf = (projectId: string) => q<TaskRow>("SELECT * FROM tasks WHERE project_id = ? ORDER BY position, name COLLATE NOCASE", projectId);
  const membersOf = (projectId: string) =>
    q<{ email: string; rate: number | null }>("SELECT email, rate FROM members WHERE project_id = ? ORDER BY email", projectId);
  const canLog = (p: ProjectRow, e: string) => p.status === "active" && (!membersOf(p.id).length || membersOf(p.id).some((m) => m.email === e));

  /** The rate an hour of this person's on this project: theirs on the project, the project's, theirs in the file, or the file's. */
  function rateFor(p: ProjectRow, e: string): number {
    const c = cfg();
    return (
      one<{ rate: number | null }>("SELECT rate FROM members WHERE project_id = ? AND email = ?", p.id, e)?.rate ??
      p.rate ??
      c.billing.people[e] ??
      c.billing.rate
    );
  }

  /** Minutes, billable minutes and billable kuruş on a project, all time or between two days, approved or not. */
  function usage(p: ProjectRow, from?: string, to?: string) {
    const rows = q<EntryRow>(
      `SELECT * FROM entries WHERE project_id = ?${from ? " AND date >= ?" : ""}${to ? " AND date <= ?" : ""}`,
      p.id,
      ...(from ? [from] : []),
      ...(to ? [to] : []),
    );
    let minutes = 0;
    let billable = 0;
    let amount = 0;
    let uninvoiced = 0;
    for (const r of rows) {
      minutes += r.minutes;
      if (!r.billable) continue;
      billable += r.minutes;
      const a = amountOf(r.minutes, r.invoice_rate ?? rateFor(p, r.email));
      amount += a;
      if (!r.invoiced_at) uninvoiced += a;
    }
    return { minutes, billableMinutes: billable, amount, uninvoiced };
  }

  function budgetOut(p: ProjectRow, used: { minutes: number; amount: number }) {
    const share =
      p.budget_minutes !== null && p.budget_minutes > 0
        ? used.minutes / p.budget_minutes
        : p.budget_amount !== null && p.budget_amount > 0
          ? used.amount / p.budget_amount
          : null;
    const pct = share === null ? null : Math.round(share * 1000) / 10;
    return {
      minutes: p.budget_minutes,
      amount: p.budget_amount,
      alert: p.budget_alert,
      used: pct,
      state: pct === null ? ("none" as const) : pct > 100 ? ("over" as const) : pct >= p.budget_alert ? ("near" as const) : ("ok" as const),
    };
  }

  function projectOut(p: ProjectRow, who: Actor) {
    const seesMoney = atLeast(who.role, "viewer");
    const customer = p.customer_id ? one<CustomerRow>("SELECT * FROM customers WHERE id = ?", p.customer_id) : undefined;
    const used = usage(p);
    const members = membersOf(p.id);
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      customer: customer ? { id: customer.id, name: customer.name } : null,
      status: p.status,
      billable: !!p.billable,
      source: p.source,
      crmDeal: p.crm_deal_id,
      starts: p.starts,
      ends: p.ends,
      note: p.note,
      tasks: tasksOf(p.id).map((t) => ({ id: t.id, name: t.name, billable: !!t.billable, archived: !!t.archived })),
      open: !members.length,
      canLog: !!who.email && canLog(p, who.email.toLowerCase()),
      rate: seesMoney ? p.rate : null,
      members: seesMoney ? members.map((m) => ({ email: m.email, name: nameOf(m.email), rate: m.rate })) : [],
      budget: seesMoney ? budgetOut(p, used) : null,
      used: seesMoney ? used : null,
      createdAt: p.created_at,
    };
  }

  function listProjects(who: Actor, query: URLSearchParams) {
    const status = query.get("status") ?? "active";
    if (!["active", "archived", "all"].includes(status)) throw bad("status is active, archived or all.");
    const customer = query.get("customer");
    const rows = q<ProjectRow>(
      `SELECT * FROM projects WHERE 1 = 1${status === "all" ? "" : " AND status = ?"}${customer ? " AND customer_id = ?" : ""} ORDER BY name COLLATE NOCASE`,
      ...(status === "all" ? [] : [status]),
      ...(customer ? [customer] : []),
    );
    // A member who reads nothing else sees the projects they may log time on, and those they logged on.
    const mine = who.email?.toLowerCase();
    const visible =
      atLeast(who.role, "viewer") || !mine
        ? rows
        : rows.filter((p) => canLog(p, mine) || one("SELECT 1 FROM entries WHERE project_id = ? AND email = ? LIMIT 1", p.id, mine));
    return visible.map((p) => projectOut(p, who));
  }

  function getProject(who: Actor, id: string) {
    const p = mustProject(id);
    const out = projectOut(p, who);
    if (!atLeast(who.role, "viewer")) return { ...out, byPerson: [], byTask: [], byMonth: [], spent: null };
    const group = (sql: string) => q<{ key: string | null; minutes: number; billable: number }>(sql, p.id);
    const byPerson = group(
      "SELECT email AS key, SUM(minutes) AS minutes, SUM(CASE WHEN billable = 1 THEN minutes ELSE 0 END) AS billable FROM entries WHERE project_id = ? GROUP BY email ORDER BY minutes DESC",
    );
    const byTask = group(
      "SELECT task_id AS key, SUM(minutes) AS minutes, SUM(CASE WHEN billable = 1 THEN minutes ELSE 0 END) AS billable FROM entries WHERE project_id = ? GROUP BY task_id ORDER BY minutes DESC",
    );
    const byMonth = group(
      "SELECT substr(date, 1, 7) AS key, SUM(minutes) AS minutes, SUM(CASE WHEN billable = 1 THEN minutes ELSE 0 END) AS billable FROM entries WHERE project_id = ? GROUP BY key ORDER BY key",
    );
    const tasks = new Map(tasksOf(p.id).map((t) => [t.id, t.name]));
    const spent = one<{ total: number; count: number; updated_at: string }>("SELECT total, count, updated_at FROM project_costs WHERE code = ?", p.code);
    return {
      ...out,
      byPerson: byPerson.map((r) => ({
        email: r.key!,
        name: nameOf(r.key!),
        minutes: r.minutes,
        billableMinutes: r.billable,
        amount: amountOf(r.billable, rateFor(p, r.key!)),
      })),
      byTask: byTask.map((r) => ({ id: r.key, name: r.key ? (tasks.get(r.key) ?? r.key) : null, minutes: r.minutes, billableMinutes: r.billable })),
      byMonth: byMonth.map((r) => ({ month: r.key!, minutes: r.minutes, billableMinutes: r.billable })),
      spent: spent ? { total: spent.total, count: spent.count, at: spent.updated_at } : null,
    };
  }

  function projectFields(b: Record<string, unknown>, p: ProjectRow) {
    if (b.name !== undefined) p.name = text(b.name, "name", 200);
    if (b.code !== undefined) {
      const c = text(b.code, "code", 64).toLowerCase();
      if (!CODE.test(c)) throw bad("code is lowercase letters, digits and -, up to 64, such as acme-rollout.");
      if (one("SELECT 1 FROM projects WHERE code = ? AND id != ?", c, p.id)) throw conflict(`Another project has the code ${c}.`);
      p.code = c;
    }
    if (b.customer !== undefined) p.customer_id = b.customer === null || b.customer === "" ? null : mustCustomer(text(b.customer, "customer", 64)).id;
    if (b.billable !== undefined) {
      if (typeof b.billable !== "boolean") throw bad("billable is true or false.");
      p.billable = b.billable ? 1 : 0;
    }
    if (b.rate !== undefined) p.rate = b.rate === null ? null : kurus(b.rate, "rate");
    if (b.budget !== undefined) {
      if (b.budget === null) Object.assign(p, { budget_minutes: null, budget_amount: null });
      else {
        const bb = body(b.budget, ["minutes", "amount", "alert"]);
        const m = bb.minutes === undefined || bb.minutes === null ? null : bb.minutes;
        if (m !== null && (typeof m !== "number" || !Number.isInteger(m) || m < 1 || m > 1e8))
          throw bad("budget.minutes is a whole number of minutes, 1 or more.");
        p.budget_minutes = m as number | null;
        p.budget_amount = bb.amount === undefined || bb.amount === null ? null : kurus(bb.amount, "budget.amount");
        if (p.budget_minutes !== null && p.budget_amount !== null) throw bad("budget is in minutes or in kuruş, not both.");
        if (bb.alert !== undefined) {
          if (typeof bb.alert !== "number" || !Number.isInteger(bb.alert) || bb.alert < 1 || bb.alert > 100)
            throw bad("budget.alert is a percent from 1 to 100.");
          p.budget_alert = bb.alert;
        }
      }
    }
    if (b.starts !== undefined) p.starts = b.starts === null ? null : day(b.starts, "starts");
    if (b.ends !== undefined) p.ends = b.ends === null ? null : day(b.ends, "ends");
    if (p.starts && p.ends && p.ends < p.starts) throw bad("ends is on or after starts.");
    if (b.note !== undefined) p.note = optText(b.note, "note", 2000) ?? null;
    if (b.status !== undefined) {
      if (b.status !== "active" && b.status !== "archived") throw bad("status is active or archived.");
      p.status = b.status;
    }
  }

  function setMembers(projectId: string, raw: unknown) {
    if (!Array.isArray(raw) || raw.length > 500) throw bad("members is a list of { email, rate }; empty for a project open to everyone.");
    const seen = new Set<string>();
    const list = raw.map((m, i) => {
      const o = body(typeof m === "string" ? { email: m } : m, ["email", "rate"]);
      const e = emailOf(o.email, `members[${i}].email`);
      if (seen.has(e)) throw bad(`members: ${e} is there twice.`);
      seen.add(e);
      return { email: e, rate: o.rate === undefined || o.rate === null ? null : kurus(o.rate, `members[${i}].rate`) };
    });
    run("DELETE FROM members WHERE project_id = ?", projectId);
    for (const m of list) run("INSERT INTO members (project_id, email, rate) VALUES (?, ?, ?)", projectId, m.email, m.rate);
  }

  function addTaskRow(projectId: string, name: string, billable: boolean) {
    if (one("SELECT 1 FROM tasks WHERE project_id = ? AND name = ? COLLATE NOCASE", projectId, name)) throw conflict(`The project has a task named ${name}.`);
    const pos = one<{ n: number }>("SELECT COALESCE(MAX(position), 0) + 1 AS n FROM tasks WHERE project_id = ?", projectId)!.n;
    const id = randomUUID();
    run("INSERT INTO tasks (id, project_id, name, billable, archived, position) VALUES (?, ?, ?, ?, 0, ?)", id, projectId, name, billable ? 1 : 0, pos);
    return id;
  }

  function uniqueCode(base: string): string {
    let code = slug(base);
    for (let i = 2; one("SELECT 1 FROM projects WHERE code = ?", code); i++) code = `${slug(base).slice(0, 44)}-${i}`;
    return code;
  }

  function insertProject(p: ProjectRow, tasks: Array<{ name: string; billable: boolean }>) {
    run(
      `INSERT INTO projects (id, code, name, customer_id, billable, rate, budget_minutes, budget_amount, budget_alert, starts, ends, note, crm_deal_id, source, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id,
      p.code,
      p.name,
      p.customer_id,
      p.billable,
      p.rate,
      p.budget_minutes,
      p.budget_amount,
      p.budget_alert,
      p.starts,
      p.ends,
      p.note,
      p.crm_deal_id,
      p.source,
      p.status,
      p.created_at,
      p.updated_at,
    );
    for (const t of tasks) addTaskRow(p.id, t.name, t.billable);
  }

  function createProject(who: Actor, raw: unknown) {
    if (!isEditor(who)) throw forbidden("Projects are run by editors.");
    const b = body(raw, ["code", "name", "customer", "billable", "rate", "budget", "starts", "ends", "note", "tasks", "members"]);
    const p: ProjectRow = {
      id: randomUUID(),
      code: "",
      name: text(b.name, "name", 200),
      customer_id: null,
      billable: 1,
      rate: null,
      budget_minutes: null,
      budget_amount: null,
      budget_alert: 80,
      starts: null,
      ends: null,
      note: null,
      crm_deal_id: null,
      source: "manual",
      status: "active",
      created_at: iso(),
      updated_at: iso(),
    };
    return tx(() => {
      projectFields(b, p);
      if (!p.code) p.code = uniqueCode(p.name);
      let tasks = cfg().tasks;
      if (b.tasks !== undefined) {
        if (!Array.isArray(b.tasks) || b.tasks.length > 100) throw bad("tasks is a list of up to 100 { name, billable }.");
        tasks = b.tasks.map((t, i) => {
          const o = body(typeof t === "string" ? { name: t } : t, ["name", "billable"]);
          if (o.billable !== undefined && typeof o.billable !== "boolean") throw bad(`tasks[${i}].billable is true or false.`);
          return { name: text(o.name, `tasks[${i}].name`, 80), billable: o.billable !== false };
        });
      }
      insertProject(p, tasks);
      if (b.members !== undefined) setMembers(p.id, b.members);
      return projectOut(mustProject(p.id), who);
    });
  }

  function updateProject(who: Actor, id: string, raw: unknown) {
    if (!isEditor(who)) throw forbidden("Projects are run by editors.");
    const b = body(raw, ["code", "name", "customer", "billable", "rate", "budget", "starts", "ends", "note", "status", "members"]);
    return tx(() => {
      const p = { ...mustProject(id) };
      if (p.source === "crm" && b.name !== undefined && b.name !== p.name) throw conflict("This project's name comes from the deal in CRM; change it there.");
      projectFields(b, p);
      run(
        `UPDATE projects SET code = ?, name = ?, customer_id = ?, billable = ?, rate = ?, budget_minutes = ?, budget_amount = ?, budget_alert = ?, starts = ?,
           ends = ?, note = ?, status = ?, updated_at = ? WHERE id = ?`,
        p.code,
        p.name,
        p.customer_id,
        p.billable,
        p.rate,
        p.budget_minutes,
        p.budget_amount,
        p.budget_alert,
        p.starts,
        p.ends,
        p.note,
        p.status,
        iso(),
        p.id,
      );
      if (b.members !== undefined) setMembers(p.id, b.members);
      // A project no longer billable stops its time not yet invoiced from being billed.
      if (b.billable === false) run("UPDATE entries SET billable = 0 WHERE project_id = ? AND invoiced_at IS NULL", p.id);
      return projectOut(mustProject(p.id), who);
    });
  }

  function removeProject(who: Actor, id: string) {
    if (!isEditor(who)) throw forbidden("Projects are run by editors.");
    const p = mustProject(id);
    if (one("SELECT 1 FROM entries WHERE project_id = ? LIMIT 1", p.id) || one("SELECT 1 FROM timers WHERE project_id = ? LIMIT 1", p.id))
      throw conflict("Time is recorded on the project; archive it instead.");
    run("DELETE FROM projects WHERE id = ?", p.id);
  }

  function addTask(who: Actor, projectId: string, raw: unknown) {
    if (!isEditor(who)) throw forbidden("Projects are run by editors.");
    const b = body(raw, ["name", "billable"]);
    if (b.billable !== undefined && typeof b.billable !== "boolean") throw bad("billable is true or false.");
    const p = mustProject(projectId);
    const id = addTaskRow(p.id, text(b.name, "name", 80), b.billable !== false);
    const t = one<TaskRow>("SELECT * FROM tasks WHERE id = ?", id)!;
    return { id: t.id, name: t.name, billable: !!t.billable, archived: !!t.archived };
  }

  function updateTask(who: Actor, id: string, raw: unknown) {
    if (!isEditor(who)) throw forbidden("Projects are run by editors.");
    const b = body(raw, ["name", "billable", "archived"]);
    const t = one<TaskRow>("SELECT * FROM tasks WHERE id = ?", id);
    if (!t) throw notFound("The task");
    const name = b.name === undefined ? t.name : text(b.name, "name", 80);
    if (name !== t.name && one("SELECT 1 FROM tasks WHERE project_id = ? AND name = ? COLLATE NOCASE AND id != ?", t.project_id, name, t.id))
      throw conflict(`The project has a task named ${name}.`);
    for (const k of ["billable", "archived"] as const) if (b[k] !== undefined && typeof b[k] !== "boolean") throw bad(`${k} is true or false.`);
    const billable = b.billable === undefined ? t.billable : b.billable ? 1 : 0;
    run("UPDATE tasks SET name = ?, billable = ?, archived = ? WHERE id = ?", name, billable, b.archived === undefined ? t.archived : b.archived ? 1 : 0, t.id);
    if (b.billable === false) run("UPDATE entries SET billable = 0 WHERE task_id = ? AND invoiced_at IS NULL", t.id);
    const n = one<TaskRow>("SELECT * FROM tasks WHERE id = ?", t.id)!;
    return { id: n.id, name: n.name, billable: !!n.billable, archived: !!n.archived };
  }

  /** The project and task an entry goes on, checked: active, open to the person, and the task the project's. */
  function target(e: string, rawProject: unknown, rawTask: unknown) {
    const p = mustProject(text(rawProject, "project", 64));
    if (p.status !== "active") throw conflict(`${p.name} is archived.`);
    if (!canLog(p, e)) throw forbidden(`${p.name} takes time only from its members.`);
    let t: TaskRow | null = null;
    if (rawTask !== undefined && rawTask !== null && rawTask !== "") {
      t = one<TaskRow>("SELECT * FROM tasks WHERE (id = ? OR name = ? COLLATE NOCASE) AND project_id = ?", String(rawTask), String(rawTask), p.id) ?? null;
      if (!t) throw bad(`task: ${String(rawTask)} is not a task of ${p.name}.`);
      if (t.archived) throw conflict(`The task ${t.name} is archived.`);
    }
    return { p, t, billable: !!p.billable && (t ? !!t.billable : true) };
  }

  // ------------------------------------------------------------------ weeks

  const weekRow = (e: string, w: string) => one<WeekRow>("SELECT * FROM weeks WHERE email = ? AND week = ?", e, w);
  function ensureWeek(e: string, name: string, w: string): WeekRow {
    const r = weekRow(e, w);
    if (r) return r;
    run("INSERT INTO weeks (id, email, name, week, state) VALUES (?, ?, ?, ?, 'open')", randomUUID(), e, name, w);
    return weekRow(e, w)!;
  }
  const event = (weekId: string, by: string, action: string, txt: string | null = null) =>
    run("INSERT INTO events (week_id, at, by_name, action, text) VALUES (?, ?, ?, ?, ?)", weekId, iso(), by, action, txt);

  /**
   * The checks before a person's time on a day changes: the month is not locked and the week is not waiting for
   * approval. A change to an approved week opens it again: it needs approving again before Payroll and Invoices take it.
   */
  function beforeChange(who: Actor, e: string, d: string) {
    if (isLocked(d)) throw conflict(`${d.slice(0, 7)} is locked: Payroll has run it, or it was locked by hand.`);
    const w = weekRow(e, weekOf(d, cfg().weekStarts));
    if (w?.state === "submitted") throw conflict("The week is waiting for approval; withdraw it to change it.");
    if (w?.state === "approved") {
      run("UPDATE weeks SET state = 'open', reopened = 1 WHERE id = ?", w.id);
      event(w.id, who.name, "reopened");
    }
  }

  function checkDayTotal(e: string, d: string, add: number, except: string | null = null) {
    const n = one<{ n: number }>("SELECT COALESCE(SUM(minutes), 0) AS n FROM entries WHERE email = ? AND date = ? AND id != ?", e, d, except ?? "")!.n;
    if (n + add > 1440) throw bad(`${d} would hold more than 24 hours.`);
  }

  function leaveIn(e: string, from: string, to: string) {
    return q<{ date: string; minutes: number; type: string | null; name_en: string | null; name_tr: string | null; name_de: string | null }>(
      "SELECT date, minutes, type, name_en, name_tr, name_de FROM leave WHERE email = ? AND date BETWEEN ? AND ? ORDER BY date",
      e,
      from,
      to,
    );
  }
  const holidaysIn = (from: string, to: string) =>
    q<{ date: string; name_en: string; name_tr: string; name_de: string; half: number }>(
      "SELECT * FROM holidays WHERE date BETWEEN ? AND ? ORDER BY date",
      from,
      to,
    );

  /** A week's numbers for a person: the days, their work, leave and holidays, and the totals and overtime. */
  function weekNumbers(e: string, w: string) {
    const c = cfg();
    const days = daysOf(w);
    const entries = q<EntryRow>("SELECT * FROM entries WHERE email = ? AND date BETWEEN ? AND ? ORDER BY date, created_at", e, days[0]!, days[6]!);
    const leave = new Map(leaveIn(e, days[0]!, days[6]!).map((l) => [l.date, l]));
    const hol = new Map(holidaysIn(days[0]!, days[6]!).map((h) => [h.date, h]));
    const worked: Record<string, number> = {};
    let billable = 0;
    for (const d of days) worked[d] = 0;
    for (const x of entries) {
      worked[x.date] = (worked[x.date] ?? 0) + x.minutes;
      if (x.billable) billable += x.minutes;
    }
    const holidays = Object.fromEntries([...hol].map(([d, h]) => [d, { half: !!h.half }]));
    const totals = weekTotals({ worked, holidays }, limitsFor(c, e, person(e)?.department ?? null));
    const dayOut = days.map((d) => {
      const h = hol.get(d);
      const l = leave.get(d);
      return {
        date: d,
        weekday: weekday(d),
        working: c.workingDays.includes(weekday(d)),
        minutes: worked[d]!,
        expected: expectedOn(c, d, h ? { half: !!h.half } : undefined, l?.minutes ?? 0),
        holiday: h ? { name: { en: h.name_en, tr: h.name_tr, de: h.name_de }, half: !!h.half } : null,
        leave: l
          ? { minutes: l.minutes, type: l.type, name: l.name_en ? { en: l.name_en, tr: l.name_tr ?? l.name_en, de: l.name_de ?? l.name_en } : null }
          : null,
        locked: isLocked(d),
      };
    });
    return {
      days: dayOut,
      entries,
      totals: {
        minutes: totals.worked,
        billableMinutes: billable,
        overtime: totals.overtime,
        overtimeBy: totals.by,
        holiday: totals.holiday,
        leave: [...leave.values()].reduce((n, l) => n + l.minutes, 0),
        expected: dayOut.reduce((n, d) => n + d.expected, 0),
      },
    };
  }

  function canDecide(who: Actor, w: WeekRow): boolean {
    if (w.state !== "submitted" || !who.email || who.email.toLowerCase() === w.email) return false;
    if (isEditor(who)) return true;
    return w.approver_email ? w.approver_email === who.email.toLowerCase() : isFallback(who);
  }

  const approverName = (e: string | null) => (e ? nameOf(e) : null);

  function weekSummary(w: WeekRow, who: Actor) {
    const n = weekNumbers(w.email, w.week);
    const p = person(w.email);
    return {
      id: w.id,
      person: { email: w.email, name: p?.name ?? w.name, department: p?.department ? { id: p.department, name: departmentName(p.department)! } : null },
      week: w.week,
      state: w.state,
      reopened: !!w.reopened,
      approver: w.approver_email ? { email: w.approver_email, name: approverName(w.approver_email) } : null,
      submittedAt: w.submitted_at,
      decidedAt: w.decided_at,
      decidedBy: w.decided_by,
      comment: w.comment,
      ...n.totals,
      canDecide: canDecide(who, w),
    };
  }

  /** The approver of a person's week: their manager when the manager is a member, else the file's fallback (or any editor). */
  function approverOf(e: string): string | null {
    const m = person(e)?.manager_email ?? null;
    return m && m !== e && memberEmails().has(m) ? m : null;
  }

  type Row = {
    project: { id: string; code: string; name: string };
    task: { id: string; name: string } | null;
    billable: boolean;
    minutes: number[];
    notes: string[];
  };

  /** The sheet of a person's week: a row for each project and task, a column a day. */
  function sheet(who: Actor, date: string, query: URLSearchParams) {
    const c = cfg();
    if (!isDay(date)) throw bad("The week is named by a day in it, YYYY-MM-DD.");
    const p = whose(who, query.get("person") ?? undefined, false);
    const w = weekOf(date, c.weekStarts);
    const row = weekRow(p.email, w);
    const n = weekNumbers(p.email, w);
    const rows = new Map<string, Row>();
    const projects = new Map<string, ProjectRow>();
    const proj = (id: string) => projects.get(id) ?? (projects.set(id, mustProject(id)), projects.get(id)!);
    const taskName = (id: string | null) => (id ? (one<{ name: string }>("SELECT name FROM tasks WHERE id = ?", id)?.name ?? id) : null);
    for (const x of n.entries) {
      const key = `${x.project_id}:${x.task_id ?? ""}`;
      let r = rows.get(key);
      if (!r) {
        const pr = proj(x.project_id);
        r = {
          project: { id: pr.id, code: pr.code, name: pr.name },
          task: x.task_id ? { id: x.task_id, name: taskName(x.task_id)! } : null,
          billable: !!x.billable,
          minutes: [0, 0, 0, 0, 0, 0, 0],
          notes: [],
        };
        rows.set(key, r);
      }
      r.minutes[n.days.findIndex((d) => d.date === x.date)]! += x.minutes;
      if (x.note && !r.notes.includes(x.note)) r.notes.push(x.note);
    }
    // The rows of the week before, so a sheet can start from them.
    const prev = q<{ project_id: string; task_id: string | null }>(
      "SELECT DISTINCT project_id, task_id FROM entries WHERE email = ? AND week = ? ORDER BY project_id",
      p.email,
      addDays(w, -7),
    )
      .filter((r) => !rows.has(`${r.project_id}:${r.task_id ?? ""}`))
      .flatMap((r) => {
        const pr = proj(r.project_id);
        if (!canLog(pr, p.email)) return [];
        return [{ project: { id: pr.id, code: pr.code, name: pr.name }, task: r.task_id ? { id: r.task_id, name: taskName(r.task_id)! } : null }];
      });
    const state = row?.state ?? "open";
    const mine = who.email?.toLowerCase() === p.email;
    const locked = n.days.every((d) => d.locked);
    const events = row
      ? q<{ at: string; by_name: string; action: string; text: string | null }>(
          "SELECT at, by_name, action, text FROM events WHERE week_id = ? ORDER BY id",
          row.id,
        )
      : [];
    return {
      id: row?.id ?? null,
      person: { email: p.email, name: person(p.email)?.name ?? p.name },
      week: w,
      previous: addDays(w, -7),
      next: addDays(w, 7),
      state,
      reopened: !!row?.reopened,
      approver: (() => {
        const a = row?.approver_email ?? approverOf(p.email);
        return a ? { email: a, name: approverName(a) } : null;
      })(),
      comment: row?.comment ?? null,
      days: n.days,
      rows: [...rows.values()],
      lastWeekRows: prev,
      entries: n.entries.map(entryOut),
      totals: n.totals,
      history: events.map((e) => ({ at: e.at, by: e.by_name, action: e.action, text: e.text })),
      canEdit: canWrite(who, p.email) && !locked && state !== "submitted",
      canSubmit: mine && !locked && (state === "open" || state === "returned") && n.entries.length > 0,
      canWithdraw: mine && state === "submitted",
      canDecide: !!row && canDecide(who, row),
    };
  }

  /** Sets what a cell of the sheet holds: a person's minutes on a day, on a project and task. */
  function setCell(who: Actor, date: string, raw: unknown) {
    const c = cfg();
    const b = body(raw, ["project", "task", "date", "minutes", "note", "person"]);
    const p = whose(who, b.person, true);
    const d = day(b.date, "date");
    if (weekOf(d, c.weekStarts) !== weekOf(day(date, "week"), c.weekStarts)) throw bad("date is a day of the week in the path.");
    const m = minutesOf(b.minutes, "minutes", { zero: true });
    const { p: proj, t, billable } = target(p.email, b.project, b.task);
    return tx(() => {
      const cell = q<EntryRow>(
        "SELECT * FROM entries WHERE email = ? AND date = ? AND project_id = ? AND task_id IS ? ORDER BY created_at",
        p.email,
        d,
        proj.id,
        t?.id ?? null,
      );
      const held = cell.filter((x) => x.invoiced_at).reduce((n, x) => n + x.minutes, 0);
      if (m < held) throw conflict("Some of this time is on an invoice already; it cannot go below what was invoiced.");
      const changing = cell.filter((x) => !x.invoiced_at);
      const now = changing.reduce((n, x) => n + x.minutes, 0) + held;
      const note = b.note === undefined ? undefined : (optText(b.note, "note", 500) ?? null);
      if (now === m && note === undefined) return sheet(who, d, new URLSearchParams(p.email !== who.email?.toLowerCase() ? { person: p.email } : {}));
      beforeChange(who, p.email, d);
      checkDayTotal(p.email, d, m - now);
      ensureWeek(p.email, p.name, weekOf(d, c.weekStarts));
      const rest = m - held;
      if (rest === 0) for (const x of changing) run("DELETE FROM entries WHERE id = ?", x.id);
      else if (changing.length === 1) {
        run("UPDATE entries SET minutes = ?, note = COALESCE(?, note), updated_at = ? WHERE id = ?", rest, note ?? null, iso(), changing[0]!.id);
        if (note === null) run("UPDATE entries SET note = NULL WHERE id = ?", changing[0]!.id);
      } else {
        for (const x of changing) run("DELETE FROM entries WHERE id = ?", x.id);
        insertEntry({
          email: p.email,
          name: p.name,
          date: d,
          project: proj,
          task: t,
          minutes: rest,
          note: note ?? changing[0]?.note ?? null,
          billable,
          source: "sheet",
        });
      }
      count(counters.entries, "sheet");
      return sheet(who, d, new URLSearchParams(p.email !== who.email?.toLowerCase() ? { person: p.email } : {}));
    });
  }

  function submit(who: Actor, date: string) {
    const e = mustPerson(who);
    const w = weekOf(day(date, "week"), cfg().weekStarts);
    return tx(() => {
      const n = weekNumbers(e, w);
      if (!n.entries.length) throw conflict("The week has no time on it.");
      if (n.days.every((d) => d.locked)) throw conflict("The week is in a locked month.");
      const row = ensureWeek(e, who.name, w);
      if (row.state === "submitted" || row.state === "approved") throw conflict(`The week is ${row.state} already.`);
      const approver = approverOf(e);
      run(
        "UPDATE weeks SET state = 'submitted', approver_email = ?, submitted_at = ?, decided_at = NULL, decided_by = NULL, comment = NULL WHERE id = ?",
        approver,
        iso(),
        row.id,
      );
      event(row.id, who.name, "submitted", approver ? nameOf(approver) : null);
      return sheet(who, w, new URLSearchParams());
    });
  }

  function withdraw(who: Actor, date: string) {
    const e = mustPerson(who);
    const w = weekOf(day(date, "week"), cfg().weekStarts);
    return tx(() => {
      const row = weekRow(e, w);
      if (!row || row.state !== "submitted") throw conflict("The week is not waiting for approval.");
      run("UPDATE weeks SET state = 'open', submitted_at = NULL WHERE id = ?", row.id);
      event(row.id, who.name, "withdrawn");
      return sheet(who, w, new URLSearchParams());
    });
  }

  function mustWeek(id: string): WeekRow {
    const w = one<WeekRow>("SELECT * FROM weeks WHERE id = ?", id);
    if (!w) throw notFound("The week");
    return w;
  }

  function decide(who: Actor, id: string, raw: unknown, action: "approve" | "return") {
    const b = body(raw, ["comment"]);
    const comment = optText(b.comment, "comment", 500) ?? null;
    if (action === "return" && !comment) throw bad("comment says what to change; it is required to send a week back.");
    return tx(() => {
      const w = mustWeek(id);
      if (w.state !== "submitted") throw conflict(`The week is ${w.state}, not waiting for approval.`);
      if (who.email?.toLowerCase() === w.email) throw forbidden("Nobody approves their own week.");
      if (!canDecide(who, w))
        throw forbidden(w.approver_email ? `${nameOf(w.approver_email)} approves this week, or an editor.` : "An editor approves this week.");
      if (action === "return" && daysOf(w.week).every((d) => isLocked(d))) throw conflict("The week is in a locked month; it cannot be sent back.");
      run(
        "UPDATE weeks SET state = ?, decided_at = ?, decided_by = ?, comment = ?, reopened = CASE WHEN ? = 'approved' THEN 0 ELSE reopened END WHERE id = ?",
        action === "approve" ? "approved" : "returned",
        iso(),
        who.name,
        comment,
        action === "approve" ? "approved" : "returned",
        w.id,
      );
      event(w.id, who.name, action === "approve" ? "approved" : "returned", comment);
      count(counters.decisions, action === "approve" ? "approved" : "returned");
      return weekSummary(mustWeek(w.id), who);
    });
  }

  /** The weeks waiting for this member's approval, and those they decided in the last 30 days. */
  function approvals(who: Actor) {
    const e = who.email?.toLowerCase() ?? "";
    const waiting = q<WeekRow>("SELECT * FROM weeks WHERE state = 'submitted' AND email != ? ORDER BY week, name COLLATE NOCASE", e).filter((w) =>
      canDecide(who, w),
    );
    const since = iso(clock() - 30 * DAY);
    const decided = q<WeekRow>(
      "SELECT w.* FROM weeks w WHERE w.decided_at >= ? AND EXISTS (SELECT 1 FROM events v WHERE v.week_id = w.id AND v.by_name = ? AND v.action IN ('approved', 'returned')) ORDER BY w.decided_at DESC",
      since,
      who.name,
    );
    return { waiting: waiting.map((w) => weekSummary(w, who)), decided: decided.map((w) => weekSummary(w, who)) };
  }

  /** Everyone's week, one row a person: for viewers and up, and for a manager their people. */
  function teamWeek(who: Actor, query: URLSearchParams) {
    const c = cfg();
    const d = query.get("week") ?? today();
    if (!isDay(d)) throw bad("week is a day in it, YYYY-MM-DD.");
    const w = weekOf(d, c.weekStarts);
    const all = atLeast(who.role, "viewer") || isFallback(who);
    const mine = new Set(reportsOf(who.email?.toLowerCase() ?? null));
    if (!all && !mine.size) throw forbidden("The team's weeks are for managers, viewers and up.");
    const emails = new Set<string>([
      ...q<{ email: string }>("SELECT email FROM people WHERE active = 1").map((r) => r.email),
      ...q<{ email: string }>("SELECT DISTINCT email FROM entries WHERE week = ?", w).map((r) => r.email),
    ]);
    const end = addDays(w, 6);
    const late = c.approvals.lateAfterDays !== null && today() > addDays(end, c.approvals.lateAfterDays);
    const rows = [...emails]
      .filter((e) => all || mine.has(e))
      .map((e) => {
        const row = weekRow(e, w);
        const n = weekNumbers(e, w);
        const p = person(e);
        const state = row?.state ?? "open";
        return {
          id: row?.id ?? null,
          person: {
            email: e,
            name: p?.name ?? row?.name ?? nameOf(e),
            department: p?.department ? { id: p.department, name: departmentName(p.department)! } : null,
          },
          week: w,
          state,
          reopened: !!row?.reopened,
          approver: (() => {
            const a = row?.approver_email ?? approverOf(e);
            return a ? { email: a, name: approverName(a) } : null;
          })(),
          late: late && (state === "open" || state === "returned"),
          ...n.totals,
          canDecide: !!row && canDecide(who, row),
        };
      })
      .sort((a, b) => a.person.name.localeCompare(b.person.name, "tr"));
    return { week: w, previous: addDays(w, -7), next: addDays(w, 7), people: rows };
  }

  // ------------------------------------------------------------------ entries

  function insertEntry(x: {
    email: string;
    name: string;
    date: string;
    project: ProjectRow;
    task: TaskRow | null;
    minutes: number;
    note: string | null;
    billable: boolean;
    source: EntryRow["source"];
    startedAt?: string | null;
    endedAt?: string | null;
    importKey?: string | null;
  }): string {
    const id = randomUUID();
    run(
      `INSERT INTO entries (id, email, name, date, week, project_id, task_id, minutes, note, billable, source, started_at, ended_at, import_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      x.email,
      x.name,
      x.date,
      weekOf(x.date, cfg().weekStarts),
      x.project.id,
      x.task?.id ?? null,
      x.minutes,
      x.note,
      x.billable ? 1 : 0,
      x.source,
      x.startedAt ?? null,
      x.endedAt ?? null,
      x.importKey ?? null,
      iso(),
      iso(),
    );
    ensureWeek(x.email, x.name, weekOf(x.date, cfg().weekStarts));
    return id;
  }

  function entryOut(x: EntryRow) {
    const p = one<ProjectRow>("SELECT * FROM projects WHERE id = ?", x.project_id)!;
    const t = x.task_id ? one<TaskRow>("SELECT * FROM tasks WHERE id = ?", x.task_id) : undefined;
    const w = weekRow(x.email, x.week);
    return {
      id: x.id,
      person: { email: x.email, name: x.name },
      date: x.date,
      week: x.week,
      project: { id: p.id, code: p.code, name: p.name },
      task: t ? { id: t.id, name: t.name } : null,
      minutes: x.minutes,
      note: x.note,
      billable: !!x.billable,
      source: x.source,
      startedAt: x.started_at,
      endedAt: x.ended_at,
      state: w?.state ?? "open",
      locked: isLocked(x.date),
      invoiced: !!x.invoiced_at,
    };
  }

  function mustEntry(who: Actor, id: string, write: boolean): EntryRow {
    const x = one<EntryRow>("SELECT * FROM entries WHERE id = ?", id);
    if (!x || !canSee(who, x.email)) throw notFound("The entry");
    if (write && !canWrite(who, x.email)) throw forbidden("Changing someone else's time needs the editor role.");
    return x;
  }

  function listEntries(who: Actor, query: URLSearchParams) {
    const c = cfg();
    const from = query.get("from") ?? weekOf(today(), c.weekStarts);
    const to = query.get("to") ?? addDays(from, 6);
    if (!isDay(from) || !isDay(to) || to < from) throw bad("from and to are days, YYYY-MM-DD, from first.");
    const projectQ = query.get("project");
    const everyone = query.get("person") === "all";
    if (everyone && !atLeast(who.role, "viewer")) throw forbidden("Everyone's time is for viewers and up.");
    const p = everyone ? null : whose(who, query.get("person") ?? undefined, false);
    const project = projectQ ? mustProject(projectQ) : null;
    const rows = q<EntryRow>(
      `SELECT * FROM entries WHERE date BETWEEN ? AND ?${p ? " AND email = ?" : ""}${project ? " AND project_id = ?" : ""} ORDER BY date DESC, created_at DESC LIMIT 2000`,
      from,
      to,
      ...(p ? [p.email] : []),
      ...(project ? [project.id] : []),
    );
    return rows.map(entryOut);
  }

  function createEntry(who: Actor, raw: unknown) {
    const b = body(raw, ["person", "date", "project", "task", "minutes", "note", "billable", "start", "end"]);
    const p = whose(who, b.person, true);
    const d = day(b.date, "date");
    const m = minutesOf(b.minutes, "minutes");
    const { p: proj, t, billable } = target(p.email, b.project, b.task);
    if (b.billable !== undefined && typeof b.billable !== "boolean") throw bad("billable is true or false.");
    const note = optText(b.note, "note", 500) ?? null;
    return tx(() => {
      beforeChange(who, p.email, d);
      checkDayTotal(p.email, d, m);
      const id = insertEntry({
        email: p.email,
        name: p.name,
        date: d,
        project: proj,
        task: t,
        minutes: m,
        note,
        billable: billable && b.billable !== false,
        source: "manual",
      });
      count(counters.entries, "manual");
      return entryOut(one<EntryRow>("SELECT * FROM entries WHERE id = ?", id)!);
    });
  }

  function updateEntry(who: Actor, id: string, raw: unknown) {
    const b = body(raw, ["date", "project", "task", "minutes", "note", "billable"]);
    return tx(() => {
      const x = mustEntry(who, id, true);
      if (x.invoiced_at) throw conflict("The entry is on an invoice already; it does not change.");
      const d = b.date === undefined ? x.date : day(b.date, "date");
      const m = b.minutes === undefined ? x.minutes : minutesOf(b.minutes, "minutes");
      const tg =
        b.project === undefined && b.task === undefined
          ? null
          : target(x.email, b.project ?? x.project_id, b.task === undefined ? (b.project === undefined ? x.task_id : undefined) : b.task);
      if (b.billable !== undefined && typeof b.billable !== "boolean") throw bad("billable is true or false.");
      const projectBillable = tg ? tg.billable : !!one<{ b: number }>("SELECT billable AS b FROM projects WHERE id = ?", x.project_id)!.b;
      const billable = b.billable === undefined ? (tg ? tg.billable : !!x.billable) : projectBillable && b.billable;
      beforeChange(who, x.email, x.date);
      if (d !== x.date) beforeChange(who, x.email, d);
      checkDayTotal(x.email, d, m, x.id);
      const note = b.note === undefined ? x.note : (optText(b.note, "note", 500) ?? null);
      run(
        "UPDATE entries SET date = ?, week = ?, project_id = ?, task_id = ?, minutes = ?, note = ?, billable = ?, updated_at = ? WHERE id = ?",
        d,
        weekOf(d, cfg().weekStarts),
        tg ? tg.p.id : x.project_id,
        tg ? (tg.t?.id ?? null) : x.task_id,
        m,
        note,
        billable ? 1 : 0,
        iso(),
        x.id,
      );
      ensureWeek(x.email, x.name, weekOf(d, cfg().weekStarts));
      return entryOut(one<EntryRow>("SELECT * FROM entries WHERE id = ?", x.id)!);
    });
  }

  function removeEntry(who: Actor, id: string) {
    tx(() => {
      const x = mustEntry(who, id, true);
      if (x.invoiced_at) throw conflict("The entry is on an invoice already; it does not change.");
      beforeChange(who, x.email, x.date);
      run("DELETE FROM entries WHERE id = ?", x.id);
    });
  }

  // ------------------------------------------------------------------ the timer

  function timerOut(t: TimerRow | undefined) {
    if (!t) return null;
    const p = one<ProjectRow>("SELECT * FROM projects WHERE id = ?", t.project_id)!;
    const k = t.task_id ? one<TaskRow>("SELECT * FROM tasks WHERE id = ?", t.task_id) : undefined;
    return {
      project: { id: p.id, code: p.code, name: p.name },
      task: k ? { id: k.id, name: k.name } : null,
      note: t.note,
      startedAt: t.started_at,
      minutes: Math.max(0, Math.floor((clock() - Date.parse(t.started_at)) / MINUTE)),
    };
  }

  const getTimer = (who: Actor) => ({ running: timerOut(one<TimerRow>("SELECT * FROM timers WHERE email = ?", mustPerson(who))) });

  /** Ends a running timer into an entry on the day it started; null when it ran less than a minute or nothing ran. */
  function endTimer(t: TimerRow, by: Actor, at: number) {
    const c = cfg();
    run("DELETE FROM timers WHERE email = ?", t.email);
    const started = Date.parse(t.started_at);
    if (at - started < MINUTE) return null;
    const d = localDay(started, c.timeZone);
    const m = Math.min(timerMinutes(started, at, c.timer.roundTo, c.timer.maxMinutes), 1440);
    const p = one<ProjectRow>("SELECT * FROM projects WHERE id = ?", t.project_id)!;
    const k = t.task_id ? (one<TaskRow>("SELECT * FROM tasks WHERE id = ?", t.task_id) ?? null) : null;
    beforeChange(by, t.email, d);
    checkDayTotal(t.email, d, m);
    const id = insertEntry({
      email: t.email,
      name: t.name,
      date: d,
      project: p,
      task: k,
      minutes: m,
      note: t.note,
      billable: !!p.billable && (k ? !!k.billable : true),
      source: "timer",
      startedAt: t.started_at,
      endedAt: new Date(Math.min(at, started + c.timer.maxMinutes * MINUTE)).toISOString(),
    });
    count(counters.entries, "timer");
    return entryOut(one<EntryRow>("SELECT * FROM entries WHERE id = ?", id)!);
  }

  function startTimer(who: Actor, raw: unknown) {
    const e = mustPerson(who);
    const b = body(raw, ["project", "task", "note"]);
    const { p, t } = target(e, b.project, b.task);
    const note = optText(b.note, "note", 500) ?? null;
    if (isLocked(today())) throw conflict(`${today().slice(0, 7)} is locked.`);
    return tx(() => {
      const running = one<TimerRow>("SELECT * FROM timers WHERE email = ?", e);
      const stopped = running ? endTimer(running, who, clock()) : null;
      run("INSERT INTO timers (email, name, project_id, task_id, note, started_at) VALUES (?, ?, ?, ?, ?, ?)", e, who.name, p.id, t?.id ?? null, note, iso());
      return { running: timerOut(one<TimerRow>("SELECT * FROM timers WHERE email = ?", e)), stopped };
    });
  }

  function stopTimer(who: Actor) {
    const e = mustPerson(who);
    return tx(() => {
      const running = one<TimerRow>("SELECT * FROM timers WHERE email = ?", e);
      if (!running) throw conflict("No timer is running.");
      return { running: null, stopped: endTimer(running, who, clock()) };
    });
  }

  function discardTimer(who: Actor) {
    const e = mustPerson(who);
    if (!one("SELECT 1 FROM timers WHERE email = ?", e)) throw conflict("No timer is running.");
    run("DELETE FROM timers WHERE email = ?", e);
  }

  /** Timers left running past the file's timer.max stop there. */
  function stopLongTimers() {
    const c = cfg();
    for (const t of q<TimerRow>("SELECT * FROM timers WHERE started_at <= ?", iso(clock() - c.timer.maxMinutes * MINUTE))) {
      try {
        tx(() => endTimer(t, { id: "time", name: "Time", role: "admin", email: null }, Date.parse(t.started_at) + c.timer.maxMinutes * MINUTE));
        log("info", "a timer ran past timer.max and was stopped", { person: t.email });
      } catch (err) {
        run("DELETE FROM timers WHERE email = ?", t.email);
        log("warn", "a timer ran past timer.max and could not be saved", { person: t.email, error: (err as Error).message });
      }
    }
  }

  // ------------------------------------------------------------------ months, Payroll

  function listLocks() {
    const now = today().slice(0, 7);
    return Array.from({ length: 12 }, (_, i) => monthOut(addMonths(now, -i)));
  }

  function monthOut(m: string) {
    {
      const { from, to } = monthRange(m);
      const l = lockOf(m);
      const weeks = q<{ state: string; n: number }>(
        "SELECT w.state, COUNT(*) AS n FROM weeks w WHERE EXISTS (SELECT 1 FROM entries e WHERE e.email = w.email AND e.week = w.week AND e.date BETWEEN ? AND ?) GROUP BY w.state",
        from,
        to,
      );
      const by = Object.fromEntries(weeks.map((w) => [w.state, w.n]));
      const minutes = one<{ n: number }>("SELECT COALESCE(SUM(minutes), 0) AS n FROM entries WHERE date BETWEEN ? AND ?", from, to)!.n;
      return {
        month: m,
        locked: l ? { at: l.at, by: l.by_name, reason: l.reason } : null,
        minutes,
        weeks: { approved: by.approved ?? 0, submitted: by.submitted ?? 0, open: (by.open ?? 0) + (by.returned ?? 0) },
      };
    }
  }

  function lock(who: Actor, raw: unknown, reason: "manual" | "payroll" = "manual") {
    if (!isEditor(who)) throw forbidden("Locking a month needs the editor role.");
    const b = body(raw, ["month"]);
    const m = monthOf(b.month);
    if (m > today().slice(0, 7)) throw bad("A month is locked once it has started.");
    tx(() => {
      if (lockOf(m)) return;
      run("INSERT INTO locks (month, at, by_name, reason) VALUES (?, ?, ?, ?)", m, iso(), who.name, reason);
      log("info", "month locked", { month: m, by: who.name, reason });
    });
    return monthOut(m);
  }

  function unlock(who: Actor, m: string) {
    if (!atLeast(who.role, "admin")) throw forbidden("Unlocking a month needs the admin role.");
    if (!isMonth(m)) throw bad("The month is YYYY-MM.");
    if (!lockOf(m)) throw notFound("The lock");
    run("DELETE FROM locks WHERE month = ?", m);
    log("warn", "month unlocked", { month: m, by: who.name });
  }

  /** Months that ended locking.after days ago or more lock themselves. */
  function autoLock() {
    const c = cfg();
    if (c.lockAfterDays === null) return;
    const t = today();
    for (let i = 1; i <= 3; i++) {
      const m = addMonths(t.slice(0, 7), -i);
      if (lockOf(m) || addDays(monthRange(m).to, c.lockAfterDays) >= t) continue;
      if (!one("SELECT 1 FROM entries WHERE date BETWEEN ? AND ? LIMIT 1", monthRange(m).from, monthRange(m).to)) continue;
      run("INSERT INTO locks (month, at, by_name, reason) VALUES (?, ?, 'Time', 'auto')", m, iso());
      log("info", "month locked by itself", { month: m });
    }
  }

  /**
   * What Payroll takes for a month: each person's approved minutes worked, overtime and holiday work, their leave, and
   * the weeks not yet approved. A week's overtime counts in the month its last day falls in.
   */
  function payroll(query: URLSearchParams) {
    const c = cfg();
    const m = query.get("month") ?? addMonths(today().slice(0, 7), -1);
    if (!isMonth(m)) throw bad("month is YYYY-MM.");
    const { from, to } = monthRange(m);
    const firstWeek = weekOf(from, c.weekStarts);
    // Everyone with time in a week that touches the month: a week that ends in it brings its overtime.
    const emails = new Set([
      ...q<{ email: string }>("SELECT DISTINCT email FROM entries WHERE date BETWEEN ? AND ?", firstWeek, to).map((r) => r.email),
      ...q<{ email: string }>("SELECT DISTINCT email FROM leave WHERE date BETWEEN ? AND ?", from, to).map((r) => r.email),
    ]);
    const out = [...emails].sort().map((e) => {
      const p = person(e);
      let worked = 0;
      let pending = 0;
      let overtime = 0;
      let holiday = 0;
      let pendingOvertime = 0;
      const weeks: Array<{ week: string; state: string; minutes: number; overtime: number; holiday: number }> = [];
      for (let w = firstWeek; w <= to; w = addDays(w, 7)) {
        const n = weekNumbers(e, w);
        if (!n.entries.length) continue;
        const state = weekRow(e, w)?.state ?? "open";
        const inMonth = n.entries.filter((x) => x.date >= from && x.date <= to).reduce((s, x) => s + x.minutes, 0);
        const lastDay = addDays(w, 6);
        const counts = lastDay >= from && lastDay <= to;
        const hol = n.days
          .filter((d) => d.date >= from && d.date <= to && d.holiday)
          .reduce((s, d) => s + (d.holiday!.half ? Math.floor(d.minutes / 2) : d.minutes), 0);
        if (state === "approved") {
          worked += inMonth;
          holiday += hol;
          if (counts) overtime += n.totals.overtime;
        } else {
          pending += inMonth;
          if (counts) pendingOvertime += n.totals.overtime;
        }
        weeks.push({ week: w, state, minutes: inMonth, overtime: counts ? n.totals.overtime : 0, holiday: hol });
      }
      const leave = leaveIn(e, from, to);
      return {
        email: e,
        name: p?.name ?? nameOf(e),
        employeeId: p?.employee_id ?? null,
        department: p?.department ? { id: p.department, name: departmentName(p.department)! } : null,
        minutes: worked,
        overtime,
        holiday,
        pending,
        pendingOvertime,
        approved: pending === 0,
        leave: leave.map((l) => ({ date: l.date, minutes: l.minutes, type: l.type })),
        weeks,
      };
    });
    const l = lockOf(m);
    return {
      month: m,
      from,
      to,
      locked: l ? { at: l.at, by: l.by_name, reason: l.reason } : null,
      rates: { overtime: c.overtime.rate, holiday: c.overtime.holidayRate },
      people: out,
    };
  }

  // ------------------------------------------------------------------ billing, Invoices

  /** Approved, billable time not yet invoiced, by customer, for a month (or every month when left out). */
  function readyToBill(m: string | null) {
    const range = m ? monthRange(m) : null;
    const rows = q<EntryRow & { customer_id: string | null }>(
      `SELECT e.*, p.customer_id FROM entries e JOIN projects p ON p.id = e.project_id
       JOIN weeks w ON w.email = e.email AND w.week = e.week
       WHERE e.billable = 1 AND e.invoiced_at IS NULL AND w.state = 'approved'${range ? " AND e.date BETWEEN ? AND ?" : ""} ORDER BY e.date, e.created_at`,
      ...(range ? [range.from, range.to] : []),
    );
    return rows;
  }

  function billing(who: Actor, query: URLSearchParams) {
    if (!atLeast(who.role, "viewer")) throw forbidden("Billing is for viewers and up.");
    const m = query.get("month") ?? today().slice(0, 7);
    if (!isMonth(m)) throw bad("month is YYYY-MM.");
    const { from, to } = monthRange(m);
    const ready = readyToBill(m);
    const waiting = q<EntryRow & { customer_id: string | null }>(
      `SELECT e.*, p.customer_id FROM entries e JOIN projects p ON p.id = e.project_id LEFT JOIN weeks w ON w.email = e.email AND w.week = e.week
       WHERE e.billable = 1 AND e.invoiced_at IS NULL AND COALESCE(w.state, 'open') != 'approved' AND e.date BETWEEN ? AND ?`,
      from,
      to,
    );
    const sent = q<EntryRow & { customer_id: string | null }>(
      "SELECT e.*, p.customer_id FROM entries e JOIN projects p ON p.id = e.project_id WHERE e.invoiced_at IS NOT NULL AND e.date BETWEEN ? AND ?",
      from,
      to,
    );
    const byCustomer = new Map<string, { ready: typeof ready; waiting: typeof ready; sent: typeof ready }>();
    const slot = (k: string | null) => {
      const key = k ?? "";
      if (!byCustomer.has(key)) byCustomer.set(key, { ready: [], waiting: [], sent: [] });
      return byCustomer.get(key)!;
    };
    for (const r of ready) slot(r.customer_id).ready.push(r);
    for (const r of waiting) slot(r.customer_id).waiting.push(r);
    for (const r of sent) slot(r.customer_id).sent.push(r);
    const projects = new Map<string, ProjectRow>();
    const proj = (id: string) => projects.get(id) ?? (projects.set(id, mustProject(id)), projects.get(id)!);
    const sum = (rs: typeof ready) => ({
      minutes: rs.reduce((n, r) => n + r.minutes, 0),
      amount: rs.reduce((n, r) => n + amountOf(r.minutes, r.invoice_rate ?? rateFor(proj(r.project_id), r.email)), 0),
    });
    const customers = [...byCustomer].map(([id, g]) => {
      const c = id ? one<CustomerRow>("SELECT * FROM customers WHERE id = ?", id) : undefined;
      const byProject = new Map<string, typeof ready>();
      for (const r of g.ready) byProject.set(r.project_id, [...(byProject.get(r.project_id) ?? []), r]);
      return {
        customer: c ? { id: c.id, name: c.name, invoiceable: !!invoiceTarget(c) } : null,
        ready: sum(g.ready),
        waiting: sum(g.waiting),
        sent: sum(g.sent),
        projects: [...byProject].map(([pid, rs]) => ({ id: pid, code: proj(pid).code, name: proj(pid).name, ...sum(rs) })),
      };
    });
    customers.sort((a, b) => (a.customer?.name ?? "￿").localeCompare(b.customer?.name ?? "￿", "tr"));
    return { month: m, currency: "TRY" as const, kdv: cfg().billing.kdv, linked: !!invoices, auto: cfg().invoices?.send === "approved", customers };
  }

  /** Sends approved billable time to Invoices, one item an entry, each once; customers without a way to find them wait. */
  async function sendToInvoices(rows: Array<EntryRow & { customer_id: string | null }>) {
    if (!invoices) throw new TimeError(409, "conflict", "Invoices is not linked: add invoices: to time.yaml.");
    const c = cfg();
    const items: BillableItem[] = [];
    const sentIds: Array<{ id: string; rate: number }> = [];
    let skipped = 0;
    for (const r of rows) {
      const cust = r.customer_id ? one<CustomerRow>("SELECT * FROM customers WHERE id = ?", r.customer_id) : undefined;
      const to = cust ? invoiceTarget(cust) : null;
      if (!to) {
        skipped++;
        continue;
      }
      const p = mustProject(r.project_id);
      const t = r.task_id ? one<TaskRow>("SELECT * FROM tasks WHERE id = ?", r.task_id) : undefined;
      const rate = rateFor(p, r.email);
      items.push({
        external_id: `time-${r.id}`,
        customer: to,
        date: r.date,
        description: [p.name, t?.name, r.name].filter(Boolean).join(", ") + (r.note ? `: ${r.note}` : ""),
        quantity: hours(r.minutes),
        unitPrice: rate,
        currency: "TRY",
        kdvRate: c.billing.kdv,
      });
      sentIds.push({ id: r.id, rate });
    }
    let added = 0;
    let existing = 0;
    for (let i = 0; i < items.length; i += 200) {
      try {
        const res = await invoices.send(items.slice(i, i + 200));
        added += res.added;
        existing += res.existing;
        tx(() => {
          for (const s of sentIds.slice(i, i + 200))
            run("UPDATE entries SET invoiced_at = ?, invoice_rate = ? WHERE id = ? AND invoiced_at IS NULL", iso(), s.rate, s.id);
        });
        linkOk("invoices");
        count(counters.sent, "ok", Math.min(200, items.length - i));
      } catch (err) {
        linkFailed("invoices", err);
        count(counters.sent, "failed");
        log("warn", "billable hours not sent to Invoices", { error: (err as Error).message });
        throw new TimeError(502, "link-failed", `Invoices did not take the hours: ${(err as Error).message}`);
      }
    }
    return { sent: items.length, added, existing, skipped };
  }

  async function sendBilling(who: Actor, raw: unknown) {
    if (!isEditor(who)) throw forbidden("Sending hours to Invoices needs the editor role.");
    const b = body(raw, ["month", "customers"]);
    const m = b.month === undefined ? null : monthOf(b.month);
    let ids: string[] | null = null;
    if (b.customers !== undefined) {
      if (!Array.isArray(b.customers) || !b.customers.every((x) => typeof x === "string")) throw bad("customers is a list of customer ids.");
      ids = b.customers as string[];
    }
    const rows = readyToBill(m).filter((r) => !ids || (r.customer_id && ids.includes(r.customer_id)));
    const res = await sendToInvoices(rows);
    log("info", "billable hours sent to Invoices", { by: who.name, month: m, ...res });
    return res;
  }

  // ------------------------------------------------------------------ links

  async function syncHr(): Promise<void> {
    if (!hr) return;
    const c = cfg();
    try {
      const list = await hr.people();
      const t = today();
      const from = addDays(t, -120);
      const to = addDays(t, 60);
      const absences = await hr.leave(from, to);
      const year = Number(t.slice(0, 4));
      const hols = [...(await hr.holidays(year - 1)), ...(await hr.holidays(year)), ...(await hr.holidays(year + 1))];
      const holSet = new Map(hols.map((h) => [h.date, h]));
      tx(() => {
        run("UPDATE people SET active = 0");
        for (const p of list) {
          // HR's department is matched to the file's by id or name, so its overtime limits apply.
          const names = [p.department, p.departmentName].filter((n): n is string => !!n).map((n) => n.toLocaleLowerCase("tr"));
          const known = c.departments.find((d) => d.id === p.department || names.includes(d.name.toLocaleLowerCase("tr")));
          run(
            `INSERT INTO people (email, name, employee_id, department, department_name, manager_email, source, active, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'hr', 1, ?)
             ON CONFLICT (email) DO UPDATE SET name = excluded.name, employee_id = excluded.employee_id, department = excluded.department,
               department_name = excluded.department_name, manager_email = excluded.manager_email, source = 'hr', active = 1, updated_at = excluded.updated_at`,
            p.email,
            p.name,
            p.employeeId,
            known?.id ?? p.department,
            known?.name ?? p.departmentName,
            p.manager,
            iso(),
          );
        }
        run("DELETE FROM holidays");
        for (const h of hols)
          run(
            "INSERT OR REPLACE INTO holidays (date, name_en, name_tr, name_de, half) VALUES (?, ?, ?, ?, ?)",
            h.date,
            h.name.en,
            h.name.tr,
            h.name.de,
            h.half ? 1 : 0,
          );
        // Leave is kept a day at a time, working days only, a half day where HR says so.
        run("DELETE FROM leave WHERE date BETWEEN ? AND ?", from, to);
        for (const a of absences)
          for (const d of range(a.startDate < from ? from : a.startDate, a.endDate > to ? to : a.endDate)) {
            if (!c.workingDays.includes(weekday(d))) continue;
            const h = holSet.get(d);
            if (h && !h.half) continue;
            const half = (d === a.startDate && a.startHalf) || (d === a.endDate && a.endHalf) || !!h?.half;
            run(
              "INSERT OR REPLACE INTO leave (email, date, minutes, type, name_en, name_tr, name_de) VALUES (?, ?, ?, ?, ?, ?, ?)",
              a.email,
              d,
              half ? Math.floor(c.dayMinutes / 2) : c.dayMinutes,
              a.type,
              a.name?.en ?? null,
              a.name?.tr ?? null,
              a.name?.de ?? null,
            );
          }
      });
      linkOk("hr");
      count(counters.syncs, "hr:ok");
    } catch (err) {
      linkFailed("hr", err);
      count(counters.syncs, "hr:failed");
      log("warn", "people, leave and holidays not read from HR", { error: (err as Error).message });
    }
  }

  async function syncCrm(): Promise<void> {
    if (!crm) return;
    const c = cfg();
    try {
      const companies = await crm.companies();
      const deals = c.crm?.projects === "won_deals" ? await crm.wonDeals() : [];
      tx(() => {
        const customerFor = (co: { id: string; name: string }) => {
          const known = one<CustomerRow>("SELECT * FROM customers WHERE crm_company_id = ?", co.id);
          if (known) {
            if (known.name !== co.name) run("UPDATE customers SET name = ?, updated_at = ? WHERE id = ?", co.name, iso(), known.id);
            return known.id;
          }
          const id = randomUUID();
          run(
            "INSERT INTO customers (id, name, crm_company_id, source, archived, created_at, updated_at) VALUES (?, ?, ?, 'crm', 0, ?, ?)",
            id,
            co.name,
            co.id,
            iso(),
            iso(),
          );
          return id;
        };
        for (const co of companies) customerFor(co);
        for (const d of deals) {
          const known = one<ProjectRow>("SELECT * FROM projects WHERE crm_deal_id = ?", d.id);
          const customer = d.company ? customerFor(d.company) : null;
          if (known) {
            if (known.name !== d.name || known.customer_id !== customer)
              run("UPDATE projects SET name = ?, customer_id = COALESCE(?, customer_id), updated_at = ? WHERE id = ?", d.name, customer, iso(), known.id);
            continue;
          }
          insertProject(
            {
              id: randomUUID(),
              code: uniqueCode(d.name),
              name: d.name,
              customer_id: customer,
              billable: 1,
              rate: null,
              budget_minutes: null,
              budget_amount: d.value !== null && (d.currency ?? "TRY") === "TRY" ? Math.round(d.value * 100) : null,
              budget_alert: 80,
              starts: d.closedAt && isDay(d.closedAt.slice(0, 10)) ? d.closedAt.slice(0, 10) : null,
              ends: null,
              note: null,
              crm_deal_id: d.id,
              source: "crm",
              status: "active",
              created_at: iso(),
              updated_at: iso(),
            },
            c.tasks,
          );
        }
      });
      linkOk("crm");
      count(counters.syncs, "crm:ok");
    } catch (err) {
      linkFailed("crm", err);
      count(counters.syncs, "crm:failed");
      log("warn", "customers and projects not read from CRM", { error: (err as Error).message });
    }
  }

  async function syncExpenses(): Promise<void> {
    if (!expenses) return;
    try {
      const list = await expenses.projectCosts(addDays(today(), -3652), today());
      tx(() => {
        run("DELETE FROM project_costs");
        for (const p of list) run("INSERT INTO project_costs (code, total, count, updated_at) VALUES (?, ?, ?, ?)", p.code, p.total, p.count, iso());
      });
      linkOk("expenses");
      count(counters.syncs, "expenses:ok");
    } catch (err) {
      linkFailed("expenses", err);
      count(counters.syncs, "expenses:failed");
      log("warn", "project spending not read from Expenses", { error: (err as Error).message });
    }
  }

  // ------------------------------------------------------------------ me, summary

  function me(who: Actor) {
    const c = cfg();
    const e = who.email?.toLowerCase() ?? null;
    const p = e ? person(e) : undefined;
    return {
      member: { id: who.id, name: who.name, email: who.email, role: who.role },
      person: p
        ? {
            employeeId: p.employee_id,
            department: p.department ? { id: p.department, name: departmentName(p.department)! } : null,
            manager: p.manager_email,
            source: p.source,
          }
        : null,
      approver: e ? (approverOf(e) ? { email: approverOf(e)!, name: nameOf(approverOf(e)!) } : null) : null,
      manages: reportsOf(e).length,
      limits: e ? limitsFor(c, e, p?.department ?? null) : { weekly: c.overtime.weekly, daily: c.overtime.daily },
      week: { starts: c.weekStarts, workingDays: c.workingDays, dayMinutes: c.dayMinutes },
      timer: c.timer,
      today: today(),
    };
  }

  function summary(who: Actor) {
    const e = who.email?.toLowerCase() ?? null;
    const w = thisWeek();
    const mine = e ? weekNumbers(e, w) : null;
    const row = e ? weekRow(e, w) : undefined;
    const returned = e ? one<{ n: number }>("SELECT COUNT(*) AS n FROM weeks WHERE email = ? AND state = 'returned'", e)!.n : 0;
    const waiting = q<WeekRow>("SELECT * FROM weeks WHERE state = 'submitted'").filter((x) => canDecide(who, x)).length;
    const viewer = atLeast(who.role, "viewer");
    let billable = null;
    if (viewer) {
      const ready = readyToBill(null);
      billable = {
        minutes: ready.reduce((n, r) => n + r.minutes, 0),
        amount: ready.reduce((n, r) => n + amountOf(r.minutes, rateFor(mustProject(r.project_id), r.email)), 0),
      };
    }
    const projects = viewer ? q<ProjectRow>("SELECT * FROM projects WHERE status = 'active'").map((p) => budgetOut(p, usage(p)).state) : [];
    return {
      week: {
        week: w,
        state: row?.state ?? "open",
        minutes: mine?.totals.minutes ?? 0,
        expected: mine?.totals.expected ?? 0,
        overtime: mine?.totals.overtime ?? 0,
      },
      timer: e ? timerOut(one<TimerRow>("SELECT * FROM timers WHERE email = ?", e)) : null,
      returned,
      toApprove: waiting,
      overBudget: projects.filter((s) => s === "over" || s === "near").length,
      billable,
    };
  }

  // ------------------------------------------------------------------ the background

  let ticking = false;
  async function tick() {
    if (ticking || !config) return;
    ticking = true;
    try {
      const now = clock();
      stopLongTimers();
      autoLock();
      const due = (k: keyof typeof last, l: { everyMinutes: number } | null) => {
        if (!l || now - last[k] < l.everyMinutes * MINUTE) return false;
        last[k] = now;
        return true;
      };
      if (hr && due("hr", config.hr)) await syncHr();
      if (crm && due("crm", config.crm)) await syncCrm();
      if (expenses && due("expenses", config.expenses)) await syncExpenses();
      if (invoices && config.invoices?.send === "approved" && due("invoices", config.invoices)) {
        const rows = readyToBill(null);
        if (rows.length) await sendToInvoices(rows).catch(() => {});
      }
    } catch (err) {
      log("error", "background work failed", { error: String(err) });
    } finally {
      ticking = false;
    }
  }

  function integrations() {
    const c = config;
    const state = (k: keyof typeof links, on: boolean, extra: Record<string, unknown> = {}) => ({ configured: on, ...links[k], ...extra });
    return {
      hr: state("hr", !!c?.hr, {
        url: c?.hr?.url ?? null,
        people: one<{ n: number }>("SELECT COUNT(*) AS n FROM people WHERE source = 'hr' AND active = 1")!.n,
        holidays: one<{ n: number }>("SELECT COUNT(*) AS n FROM holidays")!.n,
      }),
      crm: state("crm", !!c?.crm, {
        url: c?.crm?.url ?? null,
        customers: one<{ n: number }>("SELECT COUNT(*) AS n FROM customers WHERE source = 'crm'")!.n,
        projects: one<{ n: number }>("SELECT COUNT(*) AS n FROM projects WHERE source = 'crm'")!.n,
      }),
      invoices: state("invoices", !!c?.invoices, {
        url: c?.invoices?.url ?? null,
        send: c?.invoices?.send ?? null,
        waiting: c ? readyToBill(null).length : 0,
      }),
      expenses: state("expenses", !!c?.expenses, {
        url: c?.expenses?.url ?? null,
        projects: one<{ n: number }>("SELECT COUNT(*) AS n FROM project_costs")!.n,
      }),
    };
  }

  function gauges() {
    const weeks: Record<string, number> = {};
    for (const r of q<{ state: string; n: number }>("SELECT state, COUNT(*) AS n FROM weeks GROUP BY state")) weeks[r.state] = r.n;
    return {
      weeks,
      timers: one<{ n: number }>("SELECT COUNT(*) AS n FROM timers")!.n,
      unbilled: config ? readyToBill(null).length : 0,
      lockedMonths: one<{ n: number }>("SELECT COUNT(*) AS n FROM locks")!.n,
      links: Object.fromEntries(Object.entries(links).map(([k, v]) => [k, v.error ? 0 : 1])),
      counters,
    };
  }

  return {
    store,
    config: () => config,
    cfg,
    today,
    setConfig,
    settings,
    people,
    person,
    nameOf,
    canSee,
    canWrite,
    whose,
    isEditor,
    isLocked,
    departmentName,
    rateFor,
    mustProject,
    target,
    beforeChange,
    checkDayTotal,
    insertEntry,
    entryOut,
    weekNumbers,
    weekRow,
    listCustomers,
    createCustomer,
    updateCustomer,
    removeCustomer,
    listProjects,
    getProject,
    createProject,
    updateProject,
    removeProject,
    addTask,
    updateTask,
    listEntries,
    createEntry,
    updateEntry,
    removeEntry: (who: Actor, id: string) => removeEntry(who, id),
    getEntry: (who: Actor, id: string) => entryOut(mustEntry(who, id, false)),
    getTimer,
    startTimer,
    stopTimer,
    discardTimer,
    sheet,
    setCell,
    submit,
    withdraw,
    decide,
    approvals,
    teamWeek,
    getWeek: (who: Actor, id: string) => {
      const w = mustWeek(id);
      if (!canSee(who, w.email)) throw notFound("The week");
      return weekSummary(w, who);
    },
    listLocks,
    lock,
    unlock,
    payroll,
    billing,
    sendBilling,
    syncHr,
    syncCrm,
    syncExpenses,
    me,
    summary,
    tick,
    integrations,
    gauges,
  };
}
export type Time = ReturnType<typeof createTime>;
