// Fakes of what Time talks to, on one local HTTP server, for the tests and the end-to-end run: HR, CRM, Invoices and
// Expenses. Each checks the bearer token and the request against the product's own openapi.json (the copy in
// siblings.json), and answers in the shapes that file gives, checked the same way. They are not the real products: what
// passes here is tested against these fakes and those files only.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";

type Doc = {
  version: string;
  operations: Record<string, { requestBody?: any; responses: Record<string, any> }>;
  components: { schemas: object; responses: Record<string, any> };
};
const siblings = JSON.parse(readFileSync(new URL("./siblings.json", import.meta.url), "utf8")) as Record<"hr" | "crm" | "invoices" | "expenses", Doc>;

export const TOKENS = { hr: "hr-token-for-time", crm: "crm-token-for-time", invoices: "invoices-token-for-time", expenses: "expenses-token-for-time" };

type Product = keyof typeof siblings;
const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
for (const [p, doc] of Object.entries(siblings)) ajv.addSchema({ $id: `sibling:${p}`, components: doc.components, operations: doc.operations });

/** The schema of an operation's request body, or of one of its answers, as the product's openapi.json gives it. */
export function schemaOf(product: Product, operation: string, part: "request" | number): ValidateFunction {
  const op = siblings[product].operations[operation];
  if (!op) throw new Error(`${operation} is not in siblings.json for ${product}`);
  let schema: unknown;
  if (part === "request") schema = op.requestBody.content["application/json"].schema;
  else {
    let r = op.responses[String(part)];
    if (!r) throw new Error(`${product} ${operation} lists no ${part} answer`);
    if (r.$ref) r = siblings[product].components.responses[r.$ref.split("/").pop()];
    schema = (r.content["application/json"] ?? r.content["application/problem+json"]).schema;
  }
  const prefixed = JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', `"sibling:${product}#/components/`));
  return ajv.compile(prefixed);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

const AT = "2026-01-05T09:00:00.000Z";

/** An employee as HR's openapi.json writes one, from the few fields the tests set. */
export function employee(e: {
  id: string;
  name: string;
  email: string | null;
  number?: string;
  department?: { id: string; name: string } | null;
  manager?: { id: string; name: string } | null;
  status?: "upcoming" | "active" | "left";
}) {
  const [firstName, ...rest] = e.name.split(" ");
  return {
    id: e.id,
    name: e.name,
    firstName: firstName!,
    lastName: rest.join(" "),
    preferredName: null,
    workEmail: e.email,
    status: e.status ?? "active",
    startDate: "2024-01-01",
    department: e.department ?? null,
    position: null,
    manager: e.manager ?? null,
    location: null,
    reports: 0,
    parts: ["work"],
    work: {
      number: e.number ?? null,
      employmentType: "full_time",
      serviceStart: "2024-01-01",
      probationEnd: null,
      contract: "indefinite",
      contractEnd: null,
      endDate: null,
      endReason: null,
    },
    can: { edit: false, editContact: false, delete: false },
    createdAt: AT,
    updatedAt: AT,
  };
}

/** A company as CRM's openapi.json writes one. */
export const company = (id: string, name: string) => ({
  id,
  name,
  domain: null,
  sector: null,
  city: null,
  plan: null,
  planRenews: null,
  users: null,
  owner: null,
  contacts: 0,
  openDeals: 0,
  openValue: 0,
  createdAt: AT,
  updatedAt: AT,
  canEdit: false,
});

/** A won deal as CRM's openapi.json writes one. */
export const wonDeal = (id: string, name: string, co: { id: string; name: string } | null, value: number) => ({
  id,
  name,
  pipeline: "sales",
  stage: { id: "won", name: "Won", probability: 100, inFile: true },
  status: "won",
  value,
  weighted: value,
  currency: "TRY",
  company: co,
  contact: null,
  owner: null,
  expectedClose: null,
  forecastMonth: "2026-10",
  overdue: false,
  source: "manual",
  sourceName: "Manual",
  sourceDetail: null,
  reason: null,
  reasonNote: null,
  closedAt: "2026-10-20T10:00:00.000Z",
  stageEnteredAt: AT,
  lastActivityAt: AT,
  quietDays: 0,
  stale: false,
  staleAfter: null,
  createdAt: AT,
  updatedAt: AT,
  canEdit: false,
});

export interface Call {
  product: string;
  method: string;
  path: string;
  query: string;
  json: any;
}

export async function startFakes({ port = 0, host = "127.0.0.1" }: { port?: number; host?: string } = {}) {
  const state = {
    calls: [] as Call[],
    /** The next answers of a product, by status, before its usual one: [503] makes the next call fail once. */
    fail: { hr: [] as number[], crm: [] as number[], invoices: [] as number[], expenses: [] as number[] },
    employees: [] as unknown[],
    absences: [] as unknown[],
    holidays: [] as Array<{ date: string; name: { en: string; tr: string; de: string }; half: boolean }>,
    companies: [] as unknown[],
    deals: [] as unknown[],
    /** Billable items Invoices took, by external_id. */
    billable: new Map<string, any>(),
    costs: [] as unknown[],
  };

  const validators = {
    employees: schemaOf("hr", "GET /api/v1/employees", 200),
    absences: schemaOf("hr", "GET /api/v1/absences", 200),
    holidays: schemaOf("hr", "GET /api/v1/holidays", 200),
    companies: schemaOf("crm", "GET /api/v1/companies", 200),
    deals: schemaOf("crm", "GET /api/v1/deals", 200),
    billable: schemaOf("invoices", "POST /api/v1/billable-items", "request"),
    billed: schemaOf("invoices", "POST /api/v1/billable-items", 200),
    costs: schemaOf("expenses", "GET /api/v1/project-costs", 200),
  };

  const send = (res: ServerResponse, status: number, data: unknown, check?: ValidateFunction) => {
    if (check && !check(data)) throw new Error(`the fake's own answer does not match openapi.json: ${JSON.stringify(check.errors)}`);
    const text = JSON.stringify(data);
    res
      .writeHead(status, { "content-type": status >= 400 ? "application/problem+json" : "application/json", "content-length": Buffer.byteLength(text) })
      .end(text);
  };
  const problem = (res: ServerResponse, status: number, code: string, detail: string) =>
    send(res, status, { type: `https://openasy.github.io/problems/${code}`, title: code, status, code, detail });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const [, product, ...rest] = url.pathname.split("/");
    const path = `/${rest.join("/")}`;
    const raw = await readBody(req);
    let json: any = null;
    try {
      json = raw ? JSON.parse(raw) : null;
    } catch {
      json = null;
    }
    // For the end-to-end run, where the fakes are in a container of their own: what Invoices took.
    if (product === "_state") return send(res, 200, { billable: [...state.billable.values()] });
    state.calls.push({ product: product!, method: req.method!, path, query: url.search, json });
    if (!(product! in TOKENS)) return problem(res, 404, "not-found", `${product} is not faked.`);
    if (req.headers.authorization !== `Bearer ${TOKENS[product as Product]}`) return problem(res, 401, "invalid-token", "Wrong token.");
    const failing = state.fail[product as Product];
    if (failing.length) return problem(res, failing.shift()!, "unavailable", "The fake was told to fail.");
    const key = `${req.method} ${product}${path}`;
    try {
      switch (key) {
        case "GET hr/api/v1/employees":
          if (url.searchParams.get("status") !== "current") return problem(res, 422, "invalid-body", "Time asks for status=current.");
          return send(res, 200, { employees: state.employees }, validators.employees);
        case "GET hr/api/v1/absences": {
          const from = url.searchParams.get("from") ?? "";
          const to = url.searchParams.get("to") ?? "";
          if (!from || !to) return problem(res, 422, "invalid-body", "from and to are days.");
          return send(res, 200, { absences: state.absences.filter((a: any) => a.endDate >= from && a.startDate <= to) }, validators.absences);
        }
        case "GET hr/api/v1/holidays": {
          const year = url.searchParams.get("year") ?? "";
          return send(res, 200, { holidays: state.holidays.filter((h) => h.date.startsWith(year)) }, validators.holidays);
        }
        case "GET crm/api/v1/companies":
          return send(res, 200, { companies: state.companies }, validators.companies);
        case "GET crm/api/v1/deals":
          if (url.searchParams.get("status") !== "won") return problem(res, 422, "invalid-body", "Time asks for won deals.");
          return send(res, 200, { deals: state.deals }, validators.deals);
        case "POST invoices/api/v1/billable-items": {
          if (!validators.billable(json))
            return problem(res, 422, "invalid-body", `Not what openapi.json takes: ${JSON.stringify(validators.billable.errors)}`);
          const items = (json as { items: Array<{ external_id: string }> }).items;
          let added = 0;
          let existing = 0;
          for (const i of items) {
            if (state.billable.has(i.external_id)) existing++;
            else {
              state.billable.set(i.external_id, i);
              added++;
            }
          }
          return send(res, 200, { added, existing, items: items.map((i) => `bill-${i.external_id}`) }, validators.billed);
        }
        case "GET expenses/api/v1/project-costs": {
          // As Expenses does: at most three years at a time. What the fake has was spent in 2026.
          const from = url.searchParams.get("from") ?? "2026-01-01";
          const to = url.searchParams.get("to") ?? "2026-12-31";
          if (Date.parse(to) - Date.parse(from) > 3 * 366 * 86_400_000) return problem(res, 422, "validation", "A report covers at most three years.");
          const spent = to >= "2026" && from < "2027";
          return send(res, 200, { from, to, currency: "TRY", projects: spent ? state.costs : [] }, validators.costs);
        }
      }
    } catch (err) {
      return problem(res, 500, "internal-error", String(err));
    }
    problem(res, 404, "not-found", `${key} is not faked.`);
  });
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  const base = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${(server.address() as AddressInfo).port}`;
  return {
    base,
    state,
    calls: (product: string) => state.calls.filter((c) => c.product === product),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
export type Fakes = Awaited<ReturnType<typeof startFakes>>;
