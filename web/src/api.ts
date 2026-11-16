// The UI is an ordinary client of the public API (ADR 0014, 0018). Types follow openapi.json. Time is whole minutes and
// money whole kuruş, as the API gives them; the pages never add up money themselves.

export interface ProductLink {
  id: string;
  url: string;
}

export type WeekState = "open" | "submitted" | "approved" | "returned";

export interface Ref {
  id: string;
  name: string;
}
export interface ProjectRef {
  id: string;
  code: string;
  name: string;
}
export interface PersonRef {
  email: string;
  name: string;
}
export interface Names {
  en: string;
  tr: string;
  de: string;
}
export interface Limits {
  weekly: number;
  daily: number | null;
}

export interface Me {
  member: { id: string; name: string; email: string | null; role: string };
  person: { employeeId: string | null; department: Ref | null; manager: string | null; source: "hr" | "file" } | null;
  approver: PersonRef | null;
  manages: number;
  limits: Limits;
  week: { starts: number; workingDays: number[]; dayMinutes: number };
  timer: { roundTo: number; maxMinutes: number };
  today: string;
}

export interface Timer {
  project: ProjectRef;
  task: Ref | null;
  note: string | null;
  startedAt: string;
  minutes: number;
}

export interface Summary {
  week: { week: string; state: WeekState; minutes: number; expected: number; overtime: number };
  timer: Timer | null;
  returned: number;
  toApprove: number;
  overBudget: number;
  billable: { minutes: number; amount: number } | null;
}

export interface Entry {
  id: string;
  person: PersonRef;
  date: string;
  week: string;
  project: ProjectRef;
  task: Ref | null;
  minutes: number;
  note: string | null;
  billable: boolean;
  source: "timer" | "sheet" | "manual" | "import";
  startedAt: string | null;
  endedAt: string | null;
  state: WeekState;
  locked: boolean;
  invoiced: boolean;
}

export interface Totals {
  minutes: number;
  billableMinutes: number;
  overtime: number;
  overtimeBy: "none" | "weekly" | "daily";
  holiday: number;
  leave: number;
  expected: number;
}

export interface Day {
  date: string;
  weekday: number;
  working: boolean;
  minutes: number;
  expected: number;
  holiday: { name: Names; half: boolean } | null;
  leave: { minutes: number; type: string | null; name: Names | null } | null;
  locked: boolean;
}

export interface SheetRow {
  project: ProjectRef;
  task: Ref | null;
  billable: boolean;
  minutes: number[];
  notes: string[];
}

export interface Sheet {
  id: string | null;
  person: PersonRef;
  week: string;
  previous: string;
  next: string;
  state: WeekState;
  reopened: boolean;
  approver: PersonRef | null;
  comment: string | null;
  days: Day[];
  rows: SheetRow[];
  lastWeekRows: Array<{ project: ProjectRef; task: Ref | null }>;
  entries: Entry[];
  totals: Totals;
  history: Array<{ at: string; by: string; action: string; text: string | null }>;
  canEdit: boolean;
  canSubmit: boolean;
  canWithdraw: boolean;
  canDecide: boolean;
}

export interface Week extends Totals {
  id: string;
  person: { email: string; name: string; department: Ref | null };
  week: string;
  state: WeekState;
  reopened: boolean;
  approver: PersonRef | null;
  submittedAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  comment: string | null;
  canDecide: boolean;
}

export interface TeamRow extends Totals {
  id: string | null;
  person: { email: string; name: string; department: Ref | null };
  week: string;
  state: WeekState;
  reopened: boolean;
  approver: PersonRef | null;
  late: boolean;
  canDecide: boolean;
}

export interface Team {
  week: string;
  previous: string;
  next: string;
  people: TeamRow[];
}

export interface Customer {
  id: string;
  name: string;
  taxId: string | null;
  email: string | null;
  crmCompany: string | null;
  source: "manual" | "crm";
  archived: boolean;
  projects: number;
  invoiceable: boolean;
  createdAt: string;
}

export interface Task {
  id: string;
  name: string;
  billable: boolean;
  archived: boolean;
}

export interface Budget {
  minutes: number | null;
  amount: number | null;
  alert: number;
  used: number | null;
  state: "none" | "ok" | "near" | "over";
}

export interface Project {
  id: string;
  code: string;
  name: string;
  customer: Ref | null;
  status: "active" | "archived";
  billable: boolean;
  source: "manual" | "crm";
  crmDeal: string | null;
  starts: string | null;
  ends: string | null;
  note: string | null;
  tasks: Task[];
  open: boolean;
  canLog: boolean;
  rate: number | null;
  members: Array<{ email: string; name: string; rate: number | null }>;
  budget: Budget | null;
  used: { minutes: number; billableMinutes: number; amount: number; uninvoiced: number } | null;
  createdAt: string;
}

export interface ProjectDetail extends Project {
  byPerson: Array<{ email: string; name: string; minutes: number; billableMinutes: number; amount: number }>;
  byTask: Array<{ id: string | null; name: string | null; minutes: number; billableMinutes: number }>;
  byMonth: Array<{ month: string; minutes: number; billableMinutes: number }>;
  spent: { total: number; count: number; at: string } | null;
}

export type ReportBy = "project" | "customer" | "person" | "task" | "day" | "week" | "month";

export interface Report {
  from: string;
  to: string;
  by: ReportBy;
  currency: "TRY";
  totals: { minutes: number; billableMinutes: number; amount: number | null; approvedMinutes: number };
  groups: Array<{ id: string | null; name: string; minutes: number; billableMinutes: number; amount: number | null; approvedMinutes: number }>;
}

export interface Overtime {
  year: string;
  months: string[];
  cap: number | null;
  people: Array<{
    email: string;
    name: string;
    total: number;
    overCap: boolean;
    months: Array<{ month: string; overtime: number; pending: number; holiday: number }>;
  }>;
}

export interface ImportResult {
  dryRun: boolean;
  added: number;
  duplicates: number;
  skipped: number;
  errors: Array<{ line: number; message: string }>;
}

export interface Month {
  month: string;
  locked: { at: string; by: string; reason: "payroll" | "manual" | "auto" } | null;
  minutes: number;
  weeks: { approved: number; submitted: number; open: number };
}

export interface Sums {
  minutes: number;
  amount: number;
}

export interface Billing {
  month: string;
  currency: "TRY";
  kdv: number;
  linked: boolean;
  auto: boolean;
  customers: Array<{
    customer: { id: string; name: string; invoiceable: boolean } | null;
    ready: Sums;
    waiting: Sums;
    sent: Sums;
    projects: Array<{ id: string; code: string; name: string; minutes: number; amount: number }>;
  }>;
}

export interface LinkState {
  configured: boolean;
  okAt: string | null;
  errorAt: string | null;
  error: string | null;
  url: string | null;
}

export interface Integrations {
  hr: LinkState & { people: number; holidays: number };
  crm: LinkState & { customers: number; projects: number };
  invoices: LinkState & { send: "approved" | "manual" | null; waiting: number };
  expenses: LinkState & { projects: number };
}

export interface FileState {
  path: string;
  appliedAt: string | null;
  error: string | null;
  warnings: string[];
}

export interface Settings {
  file: FileState | null;
  yaml: string;
  config: {
    timeZone: string;
    weekStarts: number;
    workingDays: number[];
    dayMinutes: number;
    timer: { roundTo: number; maxMinutes: number };
    overtime: Limits & { rate: number; holidayRate: number; yearlyCap: number | null; departments: Record<string, Limits>; people: Record<string, Limits> };
    approvals: { fallback: string[]; lateAfterDays: number | null };
    lockAfterDays: number | null;
    billing: { currency: "TRY"; rate: number; kdv: number; people: Record<string, number> };
    tasks: Array<{ name: string; billable: boolean }>;
    departments: Ref[];
    exports: { separator: string; decimal: string };
    hr: { url: string; everyMinutes: number } | null;
    crm: { url: string; everyMinutes: number; projects: "won_deals" | "none" } | null;
    invoices: { url: string; everyMinutes: number; send: "approved" | "manual" } | null;
    expenses: { url: string; everyMinutes: number } | null;
  } | null;
}

export class Unauthorized extends Error {}
export class MfaSetupRequired extends Error {}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, message: string, code: string | null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Calls the API with the session cookie; a problem's detail is the error's message. */
export async function api<R>(path: string, init: RequestInit = {}): Promise<R> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(init.body && typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...init.headers },
  });
  if (res.status === 401) throw new Unauthorized("Signed out.");
  if (res.status === 204) return undefined as R;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (body?.code === "mfa-setup-required") throw new MfaSetupRequired(body.detail ?? "Add a second factor.");
    throw new ApiError(res.status, body?.detail ?? body?.title ?? `HTTP ${res.status}`, body?.code ?? null);
  }
  return body as R;
}
