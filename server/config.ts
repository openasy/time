// Time's settings, from one YAML file (TIME_CONFIG): the working week, the overtime rules, who approves, when a month
// locks itself, the timer's rounding, billable rates and KDV, the tasks a new project starts with, the people used
// when HR is not linked, the CSV layout, and the links to HR, CRM, Invoices and Expenses. As in the other products, the
// file is the only way in: no screen or API route changes these. It is applied whole or not at all, read again within a
// minute of a change, and a file with a mistake leaves the last good version in place. Customers, projects, tasks and
// time are kept in the database and changed in the UI.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { parse } from "yaml";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface Limits {
  /** Minutes in a week past which work is overtime. */
  weekly: number;
  /** Minutes in a day past which work is overtime; null for no daily limit. */
  daily: number | null;
}

export interface Person {
  email: string;
  name: string | null;
  employeeId: string | null;
  department: string | null;
  manager: string | null;
}

export interface Link {
  url: string;
  /** The name of the environment variable that holds the token, never the token itself. */
  token: string;
  everyMinutes: number;
}

export interface Config {
  timeZone: string;
  /** 0 for Monday, 6 for Sunday: the day a week's sheet starts. */
  weekStarts: number;
  /** Working days, 0 for Monday. */
  workingDays: number[];
  /** A working day's minutes: what a day of leave counts and what a day is expected to hold. */
  dayMinutes: number;
  timer: { roundTo: number; maxMinutes: number };
  overtime: Limits & {
    /** What Payroll pays overtime at, in percent of the hour. */
    rate: number;
    /** What work on a public holiday is paid at, in percent of the hour. */
    holidayRate: number;
    /** Overtime minutes in a calendar year past which a person is flagged; null for no cap. */
    yearlyCap: number | null;
    departments: Record<string, Limits>;
    people: Record<string, Limits>;
  };
  approvals: {
    /** Who approves a person's week: their manager (from HR or the file), with these people when there is none. */
    fallback: string[];
    /** Days after a week ends before it is shown as late on the team page; null for never. */
    lateAfterDays: number | null;
  };
  /** Days after a month ends before it locks itself when Payroll has not locked it; null for never. */
  lockAfterDays: number | null;
  billing: {
    currency: "TRY";
    /** Kuruş an hour, when the project and person set none. */
    rate: number;
    kdv: number;
    /** Kuruş an hour, by person, over the default. */
    people: Record<string, number>;
  };
  /** The tasks a new project starts with. */
  tasks: Array<{ name: string; billable: boolean }>;
  departments: Array<{ id: string; name: string }>;
  people: Person[];
  exports: { separator: ";" | "," | "\t"; decimal: "," | "." };
  hr: Link | null;
  crm: (Link & { projects: "won_deals" | "none" }) | null;
  invoices: (Link & { send: "approved" | "manual" }) | null;
  expenses: Link | null;
}

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ENV = /^[A-Z][A-Z0-9_]{0,63}$/;
const TOP = [
  "time_zone",
  "week",
  "timer",
  "overtime",
  "approvals",
  "locking",
  "billing",
  "tasks",
  "departments",
  "people",
  "exports",
  "hr",
  "crm",
  "invoices",
  "expenses",
];
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function keys(v: Record<string, unknown>, at: string, allowed: string[]) {
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Error(`${at}: unknown ${extra.join(", ")}; it takes ${allowed.join(", ")}.`);
}

function text(v: unknown, at: string, max = 80): string {
  if ((typeof v !== "string" && typeof v !== "number") || !String(v).trim() || String(v).length > max)
    throw new Error(`${at} is a text of 1 to ${max} characters.`);
  return String(v).trim();
}

function env(v: unknown, at: string): string {
  if (typeof v !== "string" || !ENV.test(v)) throw new Error(`${at} is the name of an environment variable, such as TIME_HR_TOKEN, never the secret itself.`);
  return v;
}

/** 45h, 7.5h, 30m, 1h30m or a number of hours: minutes. */
export function parseDuration(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v * 60) : null;
  const s = String(v ?? "")
    .trim()
    .toLowerCase();
  const m = /^(?:(\d{1,4}(?:\.\d{1,2})?)\s*h)?\s*(?:(\d{1,4})\s*m)?$/.exec(s);
  if (!s || !m || (!m[1] && !m[2])) return null;
  return Math.round(Number(m[1] ?? 0) * 60) + Number(m[2] ?? 0);
}

function duration(v: unknown, at: string, min: number, max: number): number {
  const n = parseDuration(v);
  if (n === null || n < min || n > max) throw new Error(`${at} is a length of time from ${hm(min)} to ${hm(max)}, such as 45h, 7.5h or 30m.`);
  return n;
}
const hm = (minutes: number) => (minutes % 60 ? `${Math.floor(minutes / 60)}h${minutes % 60}m` : `${minutes / 60}h`);

function percent(v: unknown, at: string, min: number, max: number): number {
  const m = typeof v === "number" ? [String(v), String(v)] : /^(\d+(?:\.\d{1,2})?)\s*%$/.exec(String(v ?? "").trim());
  const n = m ? Number(m[1]) : NaN;
  if (!(n >= min && n <= max)) throw new Error(`${at} is a rate from ${min}% to ${max}%, such as 150%.`);
  return n;
}

function days(v: unknown, at: string, min: number, max: number): number {
  const m = /^(\d{1,4})\s*d$/.exec(String(v ?? "").trim());
  const n = m ? Number(m[1]) : typeof v === "number" && Number.isInteger(v) ? v : NaN;
  if (!(n >= min && n <= max)) throw new Error(`${at} is ${min}d to ${max}d.`);
  return n;
}

/** A TRY amount in the file, such as 1500 or 1500.50, in kuruş. */
function lira(v: unknown, at: string): number {
  const s = typeof v === "number" ? v.toFixed(2) : String(v ?? "").trim();
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error(`${at} is an amount in TRY an hour, such as 1500 or 1500.50.`);
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** An address of another product: https://, or http:// inside the install (localhost, or a host without dots). */
function baseUrl(raw: unknown, at: string): string {
  const url = typeof raw === "string" ? URL.parse(raw.trim()) : null;
  const inside = url && (/^(localhost|127\.0\.0\.1)$/.test(url.hostname) || !url.hostname.includes("."));
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && inside)) || url.search || url.hash)
    throw new Error(`${at} is an https:// address, such as https://hr.example.com (http:// only for a host without dots, such as http://hr:8080).`);
  return url.origin + url.pathname.replace(/\/$/, "");
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
function email(v: unknown, at: string): string {
  if (typeof v !== "string" || !EMAIL.test(v.trim()) || v.length > 254) throw new Error(`${at} is an email address.`);
  return v.trim().toLowerCase();
}

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function limitsOf(v: unknown, at: string, base: Limits): Limits {
  if (!isObj(v)) throw new Error(`${at} is a map with weekly and daily, such as { weekly: 40h }.`);
  keys(v, at, ["weekly", "daily"]);
  return {
    weekly: v.weekly === undefined ? base.weekly : duration(v.weekly, `${at}.weekly`, 60, 168 * 60),
    daily: v.daily === undefined ? base.daily : v.daily === null || v.daily === "none" ? null : duration(v.daily, `${at}.daily`, 60, 24 * 60),
  };
}

/** Reads the file's text. Throws with the field at fault, so one message says what to fix. */
export function parseConfig(raw: string): Config {
  let doc: unknown;
  try {
    doc = raw.trim() ? parse(raw) : {};
  } catch (err) {
    throw new Error(`The file is not YAML: ${(err as Error).message.split("\n")[0]}`);
  }
  if (doc === null || doc === undefined) doc = {};
  if (!isObj(doc)) throw new Error("The file is a map of settings, such as time_zone: Europe/Istanbul.");
  keys(doc, "The file", TOP);

  const timeZone = doc.time_zone === undefined ? "Europe/Istanbul" : text(doc.time_zone, "time_zone", 64);
  if (!validTimeZone(timeZone)) throw new Error(`time_zone: ${timeZone} is not a time zone, such as Europe/Istanbul.`);

  // The working week.
  const wk = doc.week ?? {};
  if (!isObj(wk)) throw new Error("week is a map with starts, working_days and day.");
  keys(wk, "week", ["starts", "working_days", "day"]);
  const starts = wk.starts === undefined ? "monday" : String(wk.starts).trim().toLowerCase();
  const weekStarts = ["monday", "sunday", "saturday"].indexOf(starts);
  if (weekStarts < 0) throw new Error("week.starts is monday, sunday or saturday.");
  const wd = wk.working_days ?? ["mon", "tue", "wed", "thu", "fri"];
  if (!Array.isArray(wd) || wd.length < 1 || wd.length > 7) throw new Error("week.working_days is a list of days, such as [mon, tue, wed, thu, fri].");
  const workingDays = [
    ...new Set(
      wd.map((d, i) => {
        const n = WEEKDAYS.indexOf(String(d).trim().toLowerCase().slice(0, 3) as Weekday);
        if (n < 0) throw new Error(`week.working_days[${i}] is mon, tue, wed, thu, fri, sat or sun.`);
        return n;
      }),
    ),
  ].sort();
  const dayMinutes = wk.day === undefined ? 9 * 60 : duration(wk.day, "week.day", 60, 24 * 60);

  // The timer.
  const tm = doc.timer ?? {};
  if (!isObj(tm)) throw new Error("timer is a map with round_to and max.");
  keys(tm, "timer", ["round_to", "max"]);
  const roundTo = tm.round_to === undefined ? 1 : duration(tm.round_to, "timer.round_to", 1, 60);
  if (60 % roundTo) throw new Error("timer.round_to divides an hour: 1m, 5m, 6m, 10m, 15m, 30m or 60m.");
  const timer = { roundTo, maxMinutes: tm.max === undefined ? 12 * 60 : duration(tm.max, "timer.max", 60, 24 * 60) };

  // Overtime: İş Kanunu md. 41 counts work over 45 hours a week, paid at 150%, and at most 270 hours a year.
  const ot = doc.overtime ?? {};
  if (!isObj(ot)) throw new Error("overtime is a map with weekly, daily, rate, holiday_rate, yearly_cap, departments and people.");
  keys(ot, "overtime", ["weekly", "daily", "rate", "holiday_rate", "yearly_cap", "departments", "people"]);
  const base = limitsOf({ weekly: ot.weekly ?? "45h", daily: ot.daily ?? "11h" }, "overtime", { weekly: 45 * 60, daily: 11 * 60 });
  const otDepts: Record<string, Limits> = {};
  if (ot.departments !== undefined) {
    if (!isObj(ot.departments)) throw new Error("overtime.departments is a map of a department's id to its limits, such as support: { weekly: 40h }.");
    for (const [id, v] of Object.entries(ot.departments)) otDepts[id] = limitsOf(v, `overtime.departments.${id}`, base);
  }
  const otPeople: Record<string, Limits> = {};
  if (ot.people !== undefined) {
    if (!isObj(ot.people)) throw new Error("overtime.people is a map of an email to that person's limits, such as intern@example.com: { weekly: 30h }.");
    for (const [e, v] of Object.entries(ot.people)) otPeople[email(e, `overtime.people.${e}`)] = limitsOf(v, `overtime.people.${e}`, base);
  }
  const overtime = {
    ...base,
    rate: ot.rate === undefined ? 150 : percent(ot.rate, "overtime.rate", 100, 300),
    holidayRate: ot.holiday_rate === undefined ? 200 : percent(ot.holiday_rate, "overtime.holiday_rate", 100, 400),
    yearlyCap:
      ot.yearly_cap === undefined
        ? 270 * 60
        : ot.yearly_cap === null || ot.yearly_cap === "none"
          ? null
          : duration(ot.yearly_cap, "overtime.yearly_cap", 60, 2000 * 60),
    departments: otDepts,
    people: otPeople,
  };

  // Approvals.
  const ap = doc.approvals ?? {};
  if (!isObj(ap)) throw new Error("approvals is a map with fallback and late_after.");
  keys(ap, "approvals", ["fallback", "late_after"]);
  const fb = ap.fallback ?? [];
  if (!Array.isArray(fb)) throw new Error("approvals.fallback is a list of members' emails, such as [ops@example.com].");
  const approvals = {
    fallback: [...new Set(fb.map((e, i) => email(e, `approvals.fallback[${i}]`)))],
    lateAfterDays:
      ap.late_after === undefined ? 3 : ap.late_after === null || ap.late_after === "none" ? null : days(ap.late_after, "approvals.late_after", 0, 60),
  };

  // Locking.
  const lk = doc.locking ?? {};
  if (!isObj(lk)) throw new Error("locking is a map with after.");
  keys(lk, "locking", ["after"]);
  const lockAfterDays = lk.after === undefined || lk.after === null || lk.after === "none" ? null : days(lk.after, "locking.after", 0, 120);

  // Billing.
  const bl = doc.billing ?? {};
  if (!isObj(bl)) throw new Error("billing is a map with currency, rate, kdv and people.");
  keys(bl, "billing", ["currency", "rate", "kdv", "people"]);
  if (bl.currency !== undefined && bl.currency !== "TRY") throw new Error("billing.currency is TRY.");
  const billPeople: Record<string, number> = {};
  if (bl.people !== undefined) {
    if (!isObj(bl.people)) throw new Error("billing.people is a map of an email to that person's rate an hour, such as ali@example.com: 1800.");
    for (const [e, v] of Object.entries(bl.people)) billPeople[email(e, `billing.people.${e}`)] = lira(v, `billing.people.${e}`);
  }
  const kdv = bl.kdv === undefined ? 20 : percent(bl.kdv, "billing.kdv", 0, 100);
  if (![0, 1, 10, 20].includes(kdv)) throw new Error("billing.kdv is 0%, 1%, 10% or 20%.");
  const billing = { currency: "TRY" as const, rate: bl.rate === undefined ? 0 : lira(bl.rate, "billing.rate"), kdv, people: billPeople };

  // Tasks a new project starts with.
  const ts = doc.tasks ?? ["Development", "Meetings"];
  if (!Array.isArray(ts) || ts.length > 50)
    throw new Error("tasks is a list of up to 50 task names, such as [Development, Meetings, { name: Internal, billable: false }].");
  const tasks = ts.map((t, i) => {
    if (isObj(t)) {
      keys(t, `tasks[${i}]`, ["name", "billable"]);
      if (t.billable !== undefined && typeof t.billable !== "boolean") throw new Error(`tasks[${i}].billable is true or false.`);
      return { name: text(t.name, `tasks[${i}].name`, 80), billable: t.billable !== false };
    }
    return { name: text(t, `tasks[${i}]`, 80), billable: true };
  });
  if (new Set(tasks.map((t) => t.name.toLocaleLowerCase("tr"))).size !== tasks.length) throw new Error("tasks: each name once.");

  // Departments and people, used until HR is linked.
  const dp = doc.departments ?? {};
  if (!isObj(dp)) throw new Error("departments is a map of an id to its name, such as sales: Sales.");
  const departments = Object.entries(dp).map(([id, v]) => {
    if (!ID.test(id)) throw new Error(`departments.${id}: an id is lowercase letters, digits and -, up to 32.`);
    return { id, name: isObj(v) ? text(v.name, `departments.${id}.name`) : text(v, `departments.${id}`) };
  });
  const pp = doc.people ?? {};
  if (!isObj(pp)) throw new Error("people is a map of an email to { name, department, manager, employee_id }.");
  const people = Object.entries(pp).map(([e, v]): Person => {
    const at = `people.${e}`;
    const o = v ?? {};
    if (!isObj(o)) throw new Error(`${at} is a map with name, department, manager and employee_id.`);
    keys(o, at, ["name", "department", "manager", "employee_id"]);
    const department = o.department === undefined ? null : text(o.department, `${at}.department`, 32);
    if (department && !departments.some((d) => d.id === department)) throw new Error(`${at}.department: ${department} is not under departments.`);
    return {
      email: email(e, at),
      name: o.name === undefined ? null : text(o.name, `${at}.name`, 120),
      employeeId: o.employee_id === undefined ? null : text(o.employee_id, `${at}.employee_id`, 40),
      department,
      manager: o.manager === undefined ? null : email(o.manager, `${at}.manager`),
    };
  });

  // What the CSV export looks like.
  const ex = doc.exports ?? {};
  if (!isObj(ex)) throw new Error("exports is a map with separator and decimal.");
  keys(ex, "exports", ["separator", "decimal"]);
  const separator = ex.separator === undefined ? ";" : ex.separator === "tab" ? "\t" : ex.separator;
  if (separator !== ";" && separator !== "," && separator !== "\t") throw new Error('exports.separator is ";", "," or tab.');
  const decimal = ex.decimal ?? ",";
  if (decimal !== "," && decimal !== ".") throw new Error('exports.decimal is "," or ".".');
  if (separator === decimal) throw new Error("exports.separator and exports.decimal must differ.");

  const link = (v: unknown, at: string, token: string, extra: string[] = [], every = "15m"): Link | null => {
    if (v === undefined || v === null) return null;
    if (!isObj(v)) throw new Error(`${at} is a map with url, token and every.`);
    keys(v, at, ["url", "token", "every", ...extra]);
    const m = /^(\d{1,4})\s*m$/.exec(String(v.every ?? every).trim());
    const everyMinutes = m ? Number(m[1]) : NaN;
    if (!(everyMinutes >= 1 && everyMinutes <= 1440)) throw new Error(`${at}.every is 1m to 1440m, such as 15m.`);
    return { url: baseUrl(v.url, `${at}.url`), token: v.token === undefined ? token : env(v.token, `${at}.token`), everyMinutes };
  };
  const crmLink = link(doc.crm, "crm", "TIME_CRM_TOKEN", ["projects"], "60m");
  const crmProjects = isObj(doc.crm) && doc.crm.projects !== undefined ? doc.crm.projects : "won_deals";
  if (crmLink && crmProjects !== "won_deals" && crmProjects !== "none") throw new Error("crm.projects is won_deals (a won deal becomes a project) or none.");
  const invLink = link(doc.invoices, "invoices", "TIME_INVOICES_TOKEN", ["send"], "60m");
  const invSend = isObj(doc.invoices) && doc.invoices.send !== undefined ? doc.invoices.send : "manual";
  if (invLink && invSend !== "approved" && invSend !== "manual")
    throw new Error("invoices.send is approved (each approved week's billable hours) or manual (from the Billing page).");

  return {
    timeZone,
    weekStarts: [0, 6, 5][weekStarts]!,
    workingDays,
    dayMinutes,
    timer,
    overtime,
    approvals,
    lockAfterDays,
    billing,
    tasks,
    departments,
    people,
    exports: { separator, decimal },
    hr: link(doc.hr, "hr", "TIME_HR_TOKEN"),
    crm: crmLink && { ...crmLink, projects: crmProjects as "won_deals" | "none" },
    invoices: invLink && { ...invLink, send: invSend as "approved" | "manual" },
    expenses: link(doc.expenses, "expenses", "TIME_EXPENSES_TOKEN", [], "60m"),
  };
}

/** Things to fix that do not stop the file from being applied: secrets that are not set, approvers who are not members. */
export function configWarnings(c: Config, environment: Record<string, string | undefined>, members: string[]): string[] {
  const w: string[] = [];
  const unset = (name: string) => !environment[name];
  if (c.hr && unset(c.hr.token)) w.push(`hr: ${c.hr.token} is not set, so people, managers and leave are not read from HR.`);
  if (c.crm && unset(c.crm.token)) w.push(`crm: ${c.crm.token} is not set, so customers and projects are not read from CRM.`);
  if (c.invoices && unset(c.invoices.token)) w.push(`invoices: ${c.invoices.token} is not set, so billable hours are not sent to Invoices.`);
  if (c.expenses && unset(c.expenses.token)) w.push(`expenses: ${c.expenses.token} is not set, so project spending is not read from Expenses.`);
  for (const e of c.approvals.fallback) if (!members.includes(e)) w.push(`approvals.fallback: ${e} is not a member of Time.`);
  if (!c.hr)
    for (const p of c.people) if (p.manager && !members.includes(p.manager)) w.push(`people.${p.email}.manager: ${p.manager} is not a member of Time.`);
  for (const d of Object.keys(c.overtime.departments))
    if (!c.departments.some((x) => x.id === d))
      w.push(`overtime.departments.${d}: there is no such department under departments${c.hr ? "; list it there with the name HR gives it" : ""}.`);
  if (c.invoices && !c.billing.rate) w.push("billing.rate is not set: hours on projects without a rate of their own are sent to Invoices at 0.");
  return [...new Set(w)];
}

export interface ConfigFileState {
  path: string;
  /** When the file was last read and applied, or null if it never was. */
  appliedAt: string | null;
  /** Why the file on disk is not what is applied; the last good version stays until it is fixed. */
  error: string | null;
  /** Things to fix that did not stop the file from being applied. */
  warnings: string[];
}

/**
 * Reads the file now and whenever it changes (checked every `everyMs`, by size, time and content), and hands each new
 * version and its text to `apply`, which returns warnings or throws to refuse it. A file that cannot be read or applied
 * leaves the last good version in place. `stop()` ends the polling.
 */
export function watchConfig(
  path: string,
  apply: (config: Config, text: string) => string[],
  { everyMs = 60_000, onChange }: { everyMs?: number; onChange?: (state: ConfigFileState) => void } = {},
) {
  const state: ConfigFileState = { path, appliedAt: null, error: null, warnings: [] };
  let seen = "";
  const read = () => {
    let raw: string;
    let stamp: string;
    try {
      const st = statSync(path);
      raw = readFileSync(path, "utf8");
      stamp = `${st.size}:${st.mtimeMs}:${createHash("sha256").update(raw).digest("hex")}`;
    } catch (err) {
      const error = `Cannot read ${path}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`;
      if (state.error !== error) ((state.error = error), onChange?.(state));
      return;
    }
    if (stamp === seen) return;
    seen = stamp;
    try {
      state.warnings = apply(parseConfig(raw), raw);
      Object.assign(state, { appliedAt: new Date().toISOString(), error: null });
    } catch (err) {
      state.error = (err as Error).message;
    }
    onChange?.(state);
  };
  read();
  const timer = setInterval(read, everyMs);
  timer.unref();
  return { state, read, stop: () => clearInterval(timer) };
}
