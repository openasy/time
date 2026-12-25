// The other products Time talks to, each behind a small interface so the tests can point it at a fake. Requests are
// written to those products' openapi.json (the parts Time calls are copied in siblings.json, which the fakes check
// them with):
//
// - HR: people, their department and manager from GET /api/v1/employees?status=current (each employee's workEmail,
//   work.number, department { id, name } and manager { id, name }, the manager's email found by their id in the same
//   list); approved leave from GET /api/v1/absences?from=&to=; public holidays from GET /api/v1/holidays?year=.
//   Without HR, the file's `people` are used and there is no leave on the sheet.
// - CRM: customers from GET /api/v1/companies, and a project for each won deal from GET /api/v1/deals?status=won.
// - Invoices: approved billable hours, POST /api/v1/billable-items (BillableBatch), each entry once by its id.
// - Expenses: what was spent on each project, GET /api/v1/project-costs?from=&to=, the last ten years.
//
// Payroll is not called: it takes approved hours and overtime from GET /api/v1/payroll here, and locks the month it
// ran with POST /api/v1/payroll/{month}/lock (see app.ts).
import { addDays, isDay } from "./store.ts";

export class LinkError extends Error {
  /** true when sending the same again gives the same answer: a refused body or token. */
  readonly permanent: boolean;
  readonly status: number | null;
  constructor(message: string, status: number | null = null, permanent = false) {
    super(message);
    this.status = status;
    this.permanent = permanent;
  }
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max = 200): string | null =>
  (typeof v === "string" || typeof v === "number") && String(v).trim() ? String(v).trim().slice(0, max) : null;
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const mail = (v: unknown): string | null => {
  const s = str(v, 254);
  return s && EMAIL.test(s) ? s.toLowerCase() : null;
};

async function request(f: typeof fetch, url: string, token: string | undefined, product: string, body?: unknown): Promise<unknown> {
  if (!token) throw new LinkError(`The ${product} token is not set.`, null, true);
  let res: Response;
  try {
    res = await f(url, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
  } catch (err) {
    throw new LinkError(`${product} could not be reached: ${(err as Error).message}`);
  }
  const answer = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = str(obj(answer)?.detail, 300);
    const permanent = res.status === 401 || res.status === 403 || res.status === 422 || res.status === 400;
    throw new LinkError(`${product} answered ${res.status}${detail ? `: ${detail}` : ""}`, res.status, permanent);
  }
  return answer;
}

// ------------------------------------------------------------------ HR

export interface HrPerson {
  email: string;
  name: string | null;
  employeeId: string | null;
  department: string | null;
  departmentName: string | null;
  manager: string | null;
}

export interface HrLeave {
  email: string;
  startDate: string;
  endDate: string;
  startHalf: boolean;
  endHalf: boolean;
  type: string | null;
  name: { en: string; tr: string; de: string } | null;
}

export interface HrHoliday {
  date: string;
  name: { en: string; tr: string; de: string };
  half: boolean;
}

export interface HrLink {
  people(): Promise<HrPerson[]>;
  leave(from: string, to: string): Promise<HrLeave[]>;
  holidays(year: number): Promise<HrHoliday[]>;
}

const names = (v: unknown): { en: string; tr: string; de: string } | null => {
  const o = obj(v);
  const en = str(o?.en, 120);
  return o && en ? { en, tr: str(o.tr, 120) ?? en, de: str(o.de, 120) ?? en } : null;
};

export function hrLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): HrLink {
  const f = o.fetch ?? fetch;
  return {
    async people() {
      const body = obj(await request(f, `${o.url}/api/v1/employees?status=current`, o.token, "HR"));
      if (!Array.isArray(body?.employees)) throw new LinkError("HR's answer has no employees list.");
      // HR names a manager by their record's id; their email is on their own record.
      const emailById = new Map<string, string>();
      for (const v of body.employees) {
        const e = obj(v);
        const id = str(e?.id, 64);
        const email = mail(e?.workEmail);
        if (id && email) emailById.set(id, email);
      }
      const out: HrPerson[] = [];
      for (const v of body.employees) {
        const e = obj(v);
        const email = mail(e?.workEmail);
        if (!e || !email || e.status === "left") continue;
        const dept = obj(e.department);
        const managerId = str(obj(e.manager)?.id, 64);
        const manager = managerId ? (emailById.get(managerId) ?? null) : null;
        out.push({
          email,
          name: str(e.name, 120),
          employeeId: str(obj(e.work)?.number, 40),
          department: dept ? str(dept.id, 64) : null,
          departmentName: dept ? str(dept.name, 120) : null,
          manager: manager === email ? null : manager,
        });
      }
      return out;
    },
    async leave(from, to) {
      const body = obj(await request(f, `${o.url}/api/v1/absences?${new URLSearchParams({ from, to })}`, o.token, "HR"));
      if (!Array.isArray(body?.absences)) throw new LinkError("HR's answer has no absences list.");
      const out: HrLeave[] = [];
      for (const v of body.absences) {
        const a = obj(v);
        const email = mail(obj(a?.employee)?.workEmail);
        if (!a || !email || a.status !== "approved" || !isDay(a.startDate) || !isDay(a.endDate)) continue;
        out.push({
          email,
          startDate: a.startDate,
          endDate: a.endDate,
          startHalf: a.startHalf === true,
          endHalf: a.endHalf === true,
          type: str(a.type, 40),
          name: names(a.typeName),
        });
      }
      return out;
    },
    async holidays(year) {
      const body = obj(await request(f, `${o.url}/api/v1/holidays?year=${year}`, o.token, "HR"));
      if (!Array.isArray(body?.holidays)) throw new LinkError("HR's answer has no holidays list.");
      const out: HrHoliday[] = [];
      for (const v of body.holidays) {
        const h = obj(v);
        const name = names(h?.name);
        if (h && isDay(h.date) && name) out.push({ date: h.date, name, half: h.half === true });
      }
      return out;
    },
  };
}

// ------------------------------------------------------------------ CRM

export interface CrmCompany {
  id: string;
  name: string;
}

export interface CrmDeal {
  id: string;
  name: string;
  company: CrmCompany | null;
  value: number | null;
  currency: string | null;
  closedAt: string | null;
}

export interface CrmLink {
  companies(): Promise<CrmCompany[]>;
  wonDeals(): Promise<CrmDeal[]>;
}

export function crmLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): CrmLink {
  const f = o.fetch ?? fetch;
  const company = (v: unknown): CrmCompany | null => {
    const c = obj(v);
    const id = str(c?.id, 64);
    const name = str(c?.name, 200);
    return id && name ? { id, name } : null;
  };
  return {
    async companies() {
      const body = obj(await request(f, `${o.url}/api/v1/companies`, o.token, "CRM"));
      if (!Array.isArray(body?.companies)) throw new LinkError("CRM's answer has no companies list.");
      return body.companies.map(company).filter((c): c is CrmCompany => !!c);
    },
    async wonDeals() {
      const body = obj(await request(f, `${o.url}/api/v1/deals?status=won`, o.token, "CRM"));
      if (!Array.isArray(body?.deals)) throw new LinkError("CRM's answer has no deals list.");
      const out: CrmDeal[] = [];
      for (const v of body.deals) {
        const d = obj(v);
        const id = str(d?.id, 64);
        const name = str(d?.name, 200);
        if (!d || !id || !name || d.status !== "won") continue;
        out.push({
          id,
          name,
          company: company(d.company),
          value: typeof d.value === "number" ? d.value : null,
          currency: str(d.currency, 3),
          closedAt: str(d.closedAt, 40),
        });
      }
      return out;
    },
  };
}

// ------------------------------------------------------------------ Invoices

export interface BillableItem {
  external_id: string;
  customer: { crmCompany: string } | { taxId: string } | { email: string };
  date: string;
  description: string;
  quantity: number;
  unitPrice: number;
  currency: "TRY";
  kdvRate: number;
}

export interface InvoicesLink {
  send(items: BillableItem[]): Promise<{ added: number; existing: number }>;
}

export function invoicesLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): InvoicesLink {
  const f = o.fetch ?? fetch;
  return {
    async send(items) {
      const body = obj(await request(f, `${o.url}/api/v1/billable-items`, o.token, "Invoices", { items: items.map((i) => ({ ...i, source: "time" })) }));
      return { added: typeof body?.added === "number" ? body.added : 0, existing: typeof body?.existing === "number" ? body.existing : 0 };
    },
  };
}

// ------------------------------------------------------------------ Expenses

export interface ProjectCost {
  code: string;
  total: number;
  count: number;
}

export interface ExpensesLink {
  projectCosts(from: string, to: string): Promise<ProjectCost[]>;
}

export function expensesLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): ExpensesLink {
  const f = o.fetch ?? fetch;
  return {
    async projectCosts(from, to) {
      // Expenses answers at most three years at a time: a longer range is read in parts and added up.
      const out = new Map<string, ProjectCost>();
      for (let start = from; start <= to; start = addDays(start, 1096)) {
        const last = addDays(start, 1095);
        const query = new URLSearchParams({ from: start, to: last < to ? last : to });
        const body = obj(await request(f, `${o.url}/api/v1/project-costs?${query}`, o.token, "Expenses"));
        if (!Array.isArray(body?.projects)) throw new LinkError("Expenses' answer has no projects list.");
        for (const v of body.projects) {
          const p = obj(v);
          const code = str(p?.id, 64);
          if (!p || !code || typeof p.total !== "number") continue;
          const was = out.get(code) ?? { code, total: 0, count: 0 };
          out.set(code, { code, total: was.total + Math.round(p.total), count: was.count + (typeof p.count === "number" ? p.count : 0) });
        }
      }
      return [...out.values()];
    },
  };
}
