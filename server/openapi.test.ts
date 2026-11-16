import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OPENAPI_TEXT } from "../scripts/openapi.ts";
import { CALLS, extract, read } from "../scripts/siblings.ts";
import { company, employee, wonDeal } from "./fakes.ts";
import type { Actor } from "./store.ts";
import { ADMIN_TOKEN, ALI, DENIZ, EMILY, FATMA, HAKAN, LINKED, SELIN, startApp, tokenOf, type TestApp } from "./test-app.ts";

// Contract tests (ADR 0024): every response the API sends must match openapi.json, and every operation is called.

type Spec = {
  info: { version: string };
  paths: Record<string, Record<string, { responses: Record<string, { $ref?: string; content?: Record<string, { schema: object }> }> }>>;
  components: { responses: Record<string, { content: Record<string, { schema: object }> }> };
};

const spec = JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")) as Spec;
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const ajv = new Ajv2020({ strict: false, validateFormats: false });
ajv.addSchema(spec, "openapi");

const docsDir = mkdtempSync(join(tmpdir(), "time-docs-"));
writeFileSync(join(docsDir, "index.html"), "<!doctype html><title>API</title>");

let app: TestApp;
let base: string;
const covered = new Set<string>();

beforeAll(async () => {
  app = await startApp({ version, openapi: spec, docsDir, settings: LINKED });
  base = app.base;
  const f = app.fakes.state;
  f.employees = [
    employee({ id: "e1", name: "Ali Demir", email: "ali@example.com", number: "1042", manager: { id: "e2", name: "Emily Clark" } }),
    employee({ id: "e2", name: "Emily Clark", email: "emily@example.com", number: "1007" }),
    employee({ id: "e3", name: "Deniz Kaya", email: "deniz@example.com", number: "1100", department: { id: "support", name: "Customer Support" } }),
  ];
  f.absences = [
    {
      id: "a1",
      employee: { id: "e1", name: "Ali Demir", workEmail: "ali@example.com", departmentId: null },
      startDate: "2026-11-06",
      endDate: "2026-11-06",
      startHalf: false,
      endHalf: false,
      status: "approved",
      type: "annual",
      typeName: { en: "Annual leave", tr: "Yıllık izin", de: "Urlaub" },
    },
  ];
  f.holidays = [{ date: "2026-10-29", name: { en: "Republic Day", tr: "Cumhuriyet Bayramı", de: "Tag der Republik" }, half: false }];
  f.companies = [company("c1", "Yıldız Mimarlık")];
  f.deals = [wonDeal("deal-9", "Yıldız office move", { id: "c1", name: "Yıldız Mimarlık" }, 120000)];
  f.costs = [{ id: "yildiz-office-move", name: "Yıldız office move", total: 425000, kdv: 70833, net: 354167, count: 3, categories: [] }];
  await app.x.tick();
});
afterAll(() => app.close());

async function call(method: string, path: string, init: RequestInit = {}, concrete = path) {
  const res = await fetch(base + concrete, { ...init, method, redirect: "manual" });
  const operation = spec.paths[path]?.[method.toLowerCase()];
  expect(operation, `${method} ${path} is not in openapi.json`).toBeDefined();
  covered.add(`${method} ${path}`);
  const declared = operation!.responses[String(res.status)];
  expect(declared, `${method} ${concrete} answered ${res.status}, which openapi.json does not list`).toBeDefined();
  const shared = declared!.$ref?.split("/").pop();
  const response = shared ? spec.components.responses[shared]! : declared!;
  const at = shared
    ? `openapi#/components/responses/${shared}`
    : `openapi#/paths/${path.replaceAll("/", "~1").replaceAll("{", "%7B").replaceAll("}", "%7D")}/${method.toLowerCase()}/responses/${res.status}`;
  if (!response.content) {
    await res.arrayBuffer();
    expect(res.headers.get("content-length") ?? "0", `${method} ${path} ${res.status} should have no body`).toBe("0");
    return { res, body: undefined as any };
  }
  const type = res.headers.get("content-type")!.split(";")[0]!;
  expect(response.content?.[type], `${method} ${path} ${res.status} sent ${type}, which openapi.json does not list`).toBeDefined();
  const body = type.endsWith("json") ? await res.json() : await res.text();
  const validate = ajv.getSchema(`${at}/content/${type.replace("/", "~1")}/schema`)!;
  expect(validate(body), `${method} ${concrete}: ${JSON.stringify(validate.errors)}`).toBe(true);
  return { res, body: body as any };
}

const as = (who: Actor | "admin", b?: unknown) => ({
  headers: { authorization: `Bearer ${who === "admin" ? ADMIN_TOKEN : tokenOf(who)}`, "content-type": "application/json" },
  ...(b !== undefined && { body: typeof b === "string" ? b : JSON.stringify(b) }),
});
const anon = (b?: unknown) => ({ headers: { "content-type": "application/json" }, ...(b !== undefined && { body: JSON.stringify(b) }) });

describe("openapi.json", () => {
  it("is what scripts/openapi.ts writes, with the version of this release", () => {
    expect(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")).toBe(OPENAPI_TEXT);
    expect(spec.info.version).toBe(version);
  });

  it("is served with the running version and the sign-in routes", async () => {
    const served = (await (await fetch(`${base}/api/openapi.json`)).json()) as Spec;
    expect(served.info.version).toBe(version);
    expect(Object.keys(served.paths).filter((p) => !p.startsWith("/api/v1/auth/"))).toEqual(Object.keys(spec.paths));
    expect(served.paths["/api/v1/auth/login"]).toBeDefined();
  });

  it("serves the API reference at /api/docs/", async () => {
    expect((await fetch(`${base}/api/docs`, { redirect: "manual" })).headers.get("location")).toBe("/api/docs/");
    expect((await fetch(`${base}/api/docs/`)).headers.get("content-type")).toContain("text/html");
  });
});

describe("the other products' contracts", () => {
  // siblings.json is what the fakes check Time's requests with. Where the other products are checked out next to this
  // one, it must be what their openapi.json says now.
  const here = Object.keys(CALLS).every((p) => existsSync(new URL(`../../${p}/openapi.json`, import.meta.url)));
  it.skipIf(!here)("siblings.json is what the other products' openapi.json say", () => {
    const copy = JSON.parse(readFileSync(new URL("./siblings.json", import.meta.url), "utf8")) as Record<string, unknown>;
    for (const [product, calls] of Object.entries(CALLS))
      expect(copy[product], `${product}: run node scripts/siblings.ts`).toEqual(extract(read(product), calls));
  });

  it("Expenses reads the projects by code, as its links.ts does", async () => {
    const { body } = await call("GET", "/api/v1/projects", as("admin"), "/api/v1/projects?status=all");
    expect(body.projects[0]).toMatchObject({ code: "yildiz-office-move", name: "Yıldız office move", status: "active" });
  });
});

describe("responses match openapi.json", () => {
  const ids: Record<string, string> = {};

  it("product and health", async () => {
    await call("GET", "/api/v1/version");
    for (const p of ["/api/v1/products", "/api/v1/me", "/api/v1/summary", "/api/v1/people"]) {
      await call("GET", p, as(ALI));
      await call("GET", p, {});
    }
    await call("GET", "/api/v1/summary", as(HAKAN));
    await call("GET", "/api/v1/me", as("admin"));
    for (const p of ["/api/v1/settings", "/api/v1/integrations"]) {
      await call("GET", p, as(HAKAN));
      await call("GET", p, as(ALI));
    }
    await call("GET", "/healthz");
    await call("GET", "/readyz");
    await call("GET", "/metrics");
  });

  it("customers, projects and tasks", async () => {
    const c = await call("POST", "/api/v1/customers", as(FATMA, { name: "Acme A.Ş.", taxId: "1234567890", email: "muhasebe@acme.example" }));
    ids.customer = c.body.id;
    await call("POST", "/api/v1/customers", as(FATMA, { name: "x", taxId: "12" }));
    await call("POST", "/api/v1/customers", as(ALI, { name: "Mine" }));
    await call("GET", "/api/v1/customers", as(ALI));
    await call("GET", "/api/v1/customers", as(HAKAN), "/api/v1/customers?status=all");
    await call("PATCH", `/api/v1/customers/{id}`, as(FATMA, { email: null }), `/api/v1/customers/${ids.customer}`);
    await call("PATCH", `/api/v1/customers/{id}`, as(FATMA, { name: "x" }), "/api/v1/customers/nope");
    const crm = (await call("GET", "/api/v1/customers", as(FATMA))).body.customers.find((x: any) => x.source === "crm");
    await call("PATCH", `/api/v1/customers/{id}`, as(FATMA, { name: "Renamed" }), `/api/v1/customers/${crm.id}`);
    await call("PATCH", `/api/v1/customers/{id}`, as(FATMA, { archived: "yes" }), `/api/v1/customers/${ids.customer}`);
    const p = await call(
      "POST",
      "/api/v1/projects",
      as(FATMA, {
        name: "Acme rollout",
        customer: ids.customer,
        rate: 200000,
        budget: { minutes: 2400, alert: 75 },
        members: [{ email: "ali@example.com" }, { email: "emily@example.com", rate: 250000 }],
      }),
    );
    ids.project = p.body.id;
    await call("POST", "/api/v1/projects", as(FATMA, { name: "Acme rollout", code: "acme-rollout" }));
    await call("POST", "/api/v1/projects", as(FATMA, { name: "x", customer: "nope" }));
    await call("POST", "/api/v1/projects", as(FATMA, { name: "x", budget: { minutes: 1, amount: 1 } }));
    const spare = await call("POST", "/api/v1/projects", as(FATMA, { name: "Spare", billable: false, tasks: ["Admin", { name: "Travel", billable: false }] }));
    await call("GET", "/api/v1/projects", as(ALI));
    await call("GET", "/api/v1/projects", as(HAKAN), `/api/v1/projects?status=all&customer=${ids.customer}`);
    await call("GET", "/api/v1/projects", as(HAKAN), "/api/v1/projects?status=gone");
    await call("GET", "/api/v1/projects/{id}", as(HAKAN), `/api/v1/projects/${ids.project}`);
    await call("GET", "/api/v1/projects/{id}", as(ALI), "/api/v1/projects/acme-rollout");
    await call("GET", "/api/v1/projects/{id}", as(ALI), "/api/v1/projects/nope");
    await call("PATCH", "/api/v1/projects/{id}", as(FATMA, { note: "Phase 1", ends: "2026-12-31" }), `/api/v1/projects/${ids.project}`);
    await call("PATCH", "/api/v1/projects/{id}", as(FATMA, { starts: "2027-01-01" }), `/api/v1/projects/${ids.project}`);
    await call("PATCH", "/api/v1/projects/{id}", as(FATMA, { code: "yildiz-office-move" }), `/api/v1/projects/${ids.project}`);
    await call("PATCH", "/api/v1/projects/{id}", as(FATMA, { name: "x" }), "/api/v1/projects/nope");
    const t = await call("POST", "/api/v1/projects/{id}/tasks", as(FATMA, { name: "Training", billable: true }), `/api/v1/projects/${ids.project}/tasks`);
    ids.task = t.body.id;
    await call("POST", "/api/v1/projects/{id}/tasks", as(FATMA, { name: "training" }), `/api/v1/projects/${ids.project}/tasks`);
    await call("POST", "/api/v1/projects/{id}/tasks", as(FATMA, {}), `/api/v1/projects/${ids.project}/tasks`);
    await call("POST", "/api/v1/projects/{id}/tasks", as(FATMA, { name: "A" }), "/api/v1/projects/nope/tasks");
    await call("PATCH", "/api/v1/tasks/{id}", as(FATMA, { name: "On-site training" }), `/api/v1/tasks/${ids.task}`);
    await call("PATCH", "/api/v1/tasks/{id}", as(FATMA, { name: "Development" }), `/api/v1/tasks/${ids.task}`);
    await call("PATCH", "/api/v1/tasks/{id}", as(FATMA, { archived: 1 }), `/api/v1/tasks/${ids.task}`);
    await call("PATCH", "/api/v1/tasks/{id}", as(FATMA, { archived: true }), "/api/v1/tasks/nope");
    await call("DELETE", "/api/v1/projects/{id}", as(FATMA), `/api/v1/projects/${spare.body.id}`);
    await call("DELETE", "/api/v1/projects/{id}", as(FATMA), "/api/v1/projects/nope");
    const gone = await call("POST", "/api/v1/customers", as(FATMA, { name: "Gone" }));
    await call("DELETE", "/api/v1/customers/{id}", as(FATMA), `/api/v1/customers/${gone.body.id}`);
    await call("DELETE", "/api/v1/customers/{id}", as(FATMA), `/api/v1/customers/${ids.customer}`);
    await call("DELETE", "/api/v1/customers/{id}", as(FATMA), "/api/v1/customers/nope");
  });

  it("the timer, entries and the sheet", async () => {
    await call("GET", "/api/v1/timer", as(ALI));
    await call("POST", "/api/v1/timer/stop", as(ALI));
    await call("DELETE", "/api/v1/timer", as(ALI));
    await call("POST", "/api/v1/timer", as(ALI, { project: ids.project, task: "Development", note: "Wireframes" }));
    await call("POST", "/api/v1/timer", as(ALI, { project: "nope" }));
    await call("POST", "/api/v1/timer", as(ALI, { project: ids.project, task: "Nope" }));
    await call("POST", "/api/v1/timer", as(DENIZ, { project: ids.project }));
    await call("POST", "/api/v1/timer", as("admin", { project: ids.project }));
    app.clock.advance(50 * 60_000);
    await call("GET", "/api/v1/timer", as(ALI));
    await call("POST", "/api/v1/timer/stop", as(ALI));
    await call("POST", "/api/v1/timer", as(ALI, { project: ids.project }));
    await call("DELETE", "/api/v1/timer", as(ALI));

    const e = await call("POST", "/api/v1/entries", as(ALI, { date: "2026-11-03", project: ids.project, task: "Development", minutes: 120, note: "API" }));
    ids.entry = e.body.id;
    await call("POST", "/api/v1/entries", as(ALI, { date: "2026-11-03", project: ids.project, minutes: 0 }));
    await call("POST", "/api/v1/entries", as(ALI, { date: "2026-11-03", project: "nope", minutes: 10 }));
    await call("POST", "/api/v1/entries", as(ALI, { person: "emily@example.com", date: "2026-11-03", project: ids.project, minutes: 10 }));
    await call("POST", "/api/v1/entries", as(FATMA, { person: "emily@example.com", date: "2026-11-03", project: ids.project, task: "Meetings", minutes: 90 }));
    await call("GET", "/api/v1/entries", as(ALI));
    await call("GET", "/api/v1/entries", as(HAKAN), `/api/v1/entries?person=all&from=2026-11-01&to=2026-11-30&project=${ids.project}`);
    await call("GET", "/api/v1/entries", as(ALI), "/api/v1/entries?person=all");
    await call("GET", "/api/v1/entries", as(ALI), "/api/v1/entries?from=2026-11-10&to=2026-11-01");
    await call("GET", "/api/v1/entries", as(HAKAN), "/api/v1/entries?person=nobody@example.com");
    await call("GET", "/api/v1/entries/{id}", as(ALI), `/api/v1/entries/${ids.entry}`);
    await call("GET", "/api/v1/entries/{id}", as(DENIZ), `/api/v1/entries/${ids.entry}`);
    await call("PATCH", "/api/v1/entries/{id}", as(ALI, { minutes: 150, billable: false }), `/api/v1/entries/${ids.entry}`);
    await call("PATCH", "/api/v1/entries/{id}", as(ALI, { minutes: 2000 }), `/api/v1/entries/${ids.entry}`);
    await call("PATCH", "/api/v1/entries/{id}", as(ALI, { minutes: 10 }), "/api/v1/entries/nope");
    const extra = await call("POST", "/api/v1/entries", as(ALI, { date: "2026-11-04", project: ids.project, minutes: 30 }));
    await call("DELETE", "/api/v1/entries/{id}", as(ALI), `/api/v1/entries/${extra.body.id}`);
    await call("DELETE", "/api/v1/entries/{id}", as(ALI), "/api/v1/entries/nope");

    await call("GET", "/api/v1/weeks/{day}", as(ALI), "/api/v1/weeks/2026-11-04");
    await call("GET", "/api/v1/weeks/{day}", as(EMILY), "/api/v1/weeks/2026-11-04?person=ali@example.com");
    await call("GET", "/api/v1/weeks/{day}", as(DENIZ), "/api/v1/weeks/2026-11-04?person=ali@example.com");
    await call("GET", "/api/v1/weeks/{day}", as(ALI), "/api/v1/weeks/today");
    for (const d of ["2026-11-02", "2026-11-04", "2026-11-05"])
      await call(
        "PUT",
        "/api/v1/weeks/{day}/cells",
        as(ALI, { project: "acme-rollout", task: "Development", date: d, minutes: 600 }),
        "/api/v1/weeks/2026-11-02/cells",
      );
    await call("PUT", "/api/v1/weeks/{day}/cells", as(ALI, { project: "acme-rollout", date: "2026-11-12", minutes: 60 }), "/api/v1/weeks/2026-11-02/cells");
    await call("PUT", "/api/v1/weeks/{day}/cells", as(ALI, { project: "nope", date: "2026-11-02", minutes: 60 }), "/api/v1/weeks/2026-11-02/cells");
    await call(
      "PUT",
      "/api/v1/weeks/{day}/cells",
      as(ALI, { project: "acme-rollout", date: "2026-11-02", minutes: 60, person: "emily@example.com" }),
      "/api/v1/weeks/2026-11-02/cells",
    );
  });

  it("approving weeks and the team", async () => {
    await call("POST", "/api/v1/weeks/{day}/withdraw", as(ALI), "/api/v1/weeks/2026-11-02/withdraw");
    await call("POST", "/api/v1/weeks/{day}/submit", as(DENIZ), "/api/v1/weeks/2026-11-02/submit");
    const s = await call("POST", "/api/v1/weeks/{day}/submit", as(ALI), "/api/v1/weeks/2026-11-02/submit");
    ids.week = s.body.id;
    await call("POST", "/api/v1/weeks/{day}/submit", as(ALI), "/api/v1/weeks/2026-11-02/submit");
    await call("POST", "/api/v1/weeks/{day}/submit", as(ALI), "/api/v1/weeks/x/submit");
    await call("PUT", "/api/v1/weeks/{day}/cells", as(ALI, { project: "acme-rollout", date: "2026-11-02", minutes: 60 }), "/api/v1/weeks/2026-11-02/cells");
    await call("POST", "/api/v1/weeks/{day}/withdraw", as(ALI), "/api/v1/weeks/2026-11-02/withdraw");
    await call("POST", "/api/v1/weeks/{day}/submit", as(ALI), "/api/v1/weeks/2026-11-02/submit");
    await call("GET", "/api/v1/approvals", as(EMILY));
    await call("GET", "/api/v1/approvals/{id}", as(EMILY), `/api/v1/approvals/${ids.week}`);
    await call("GET", "/api/v1/approvals/{id}", as(DENIZ), `/api/v1/approvals/${ids.week}`);
    await call("POST", "/api/v1/approvals/{id}/return", as(EMILY, {}), `/api/v1/approvals/${ids.week}/return`);
    await call("POST", "/api/v1/approvals/{id}/approve", as(DENIZ, {}), `/api/v1/approvals/${ids.week}/approve`);
    await call("POST", "/api/v1/approvals/{id}/approve", as(ALI, {}), `/api/v1/approvals/${ids.week}/approve`);
    await call("POST", "/api/v1/approvals/{id}/return", as(EMILY, { comment: "Split Monday by task" }), `/api/v1/approvals/${ids.week}/return`);
    await call("POST", "/api/v1/approvals/{id}/return", as(EMILY, { comment: "Again" }), `/api/v1/approvals/${ids.week}/return`);
    await call("POST", "/api/v1/weeks/{day}/submit", as(ALI), "/api/v1/weeks/2026-11-02/submit");
    await call("POST", "/api/v1/approvals/{id}/approve", as(EMILY, { comment: "Thanks" }), `/api/v1/approvals/${ids.week}/approve`);
    await call("POST", "/api/v1/approvals/{id}/approve", as(EMILY), "/api/v1/approvals/nope/approve");
    await call("GET", "/api/v1/approvals", as(EMILY));
    await call("GET", "/api/v1/team", as(HAKAN));
    await call("GET", "/api/v1/team", as(EMILY), "/api/v1/team?week=2026-11-02");
    await call("GET", "/api/v1/team", as(ALI));
    await call("GET", "/api/v1/team", as(HAKAN), "/api/v1/team?week=soon");
  });

  it("reports, the export and the import", async () => {
    const range = "from=2026-11-01&to=2026-11-30";
    for (const by of ["project", "customer", "person", "task", "day", "week", "month"])
      await call("GET", "/api/v1/reports/summary", as(HAKAN), `/api/v1/reports/summary?${range}&by=${by}&state=approved`);
    await call("GET", "/api/v1/reports/summary", as(ALI), `/api/v1/reports/summary?${range}&billable=true`);
    await call("GET", "/api/v1/reports/summary", as(ALI), "/api/v1/reports/summary?by=colour");
    await call("GET", "/api/v1/reports/summary", as(HAKAN), "/api/v1/reports/summary?project=nope");
    await call("GET", "/api/v1/reports/overtime", as(HAKAN), "/api/v1/reports/overtime?year=2026");
    await call("GET", "/api/v1/reports/overtime", as(HAKAN), "/api/v1/reports/overtime?year=26");
    await call("GET", "/api/v1/reports/overtime", as(ALI));
    await call("GET", "/api/v1/exports/entries", as(HAKAN), `/api/v1/exports/entries?${range}`);
    await call("GET", "/api/v1/exports/entries", as(ALI), "/api/v1/exports/entries?from=x");
    await call("GET", "/api/v1/exports/entries", as(ALI), "/api/v1/exports/entries?project=nope");
    const csv = "Date;Email;Project;Hours\n2026-11-09;emily@example.com;acme-rollout;1,5\n2026-11-09;emily@example.com;acme-rollout;x\n";
    await call("POST", "/api/v1/imports", as(FATMA, { csv, dryRun: true }));
    await call("POST", "/api/v1/imports", as(FATMA, { csv, filename: "clockify.csv" }));
    await call("POST", "/api/v1/imports", as(FATMA, { csv: "Date\n2026-11-09" }));
    await call("POST", "/api/v1/imports", as(FATMA, "{"));
    await call("POST", "/api/v1/imports", as(FATMA, { csv: "x".repeat(10 * 1024 * 1024) }));
    await call("GET", "/api/v1/imports", as(HAKAN));
  });

  it("billing, months and what Payroll calls", async () => {
    await call("GET", "/api/v1/billing", as(HAKAN), "/api/v1/billing?month=2026-11");
    await call("GET", "/api/v1/billing", as(HAKAN), "/api/v1/billing?month=11");
    await call("POST", "/api/v1/billing/send", as(FATMA, { month: "2026-11" }));
    await call("POST", "/api/v1/billing/send", as(FATMA, { month: "Nov" }));
    app.fakes.state.fail.invoices.push(503);
    await call("POST", "/api/v1/entries", as(ALI, { date: "2026-11-09", project: ids.project, minutes: 60 }));
    const w = await call("POST", "/api/v1/weeks/{day}/submit", as(ALI), "/api/v1/weeks/2026-11-09/submit");
    await call("POST", "/api/v1/approvals/{id}/approve", as(EMILY, {}), `/api/v1/approvals/${w.body.id}/approve`);
    await call("POST", "/api/v1/billing/send", as(FATMA));
    await call("POST", "/api/v1/billing/send", as(FATMA, { customers: [] }));
    await call("GET", "/api/v1/billing", as(HAKAN));
    await call("GET", "/api/v1/payroll", as(FATMA), "/api/v1/payroll?month=2026-11");
    await call("GET", "/api/v1/payroll", as(FATMA), "/api/v1/payroll?month=2026-13");
    await call("GET", "/api/v1/payroll", as(ALI));
    await call("GET", "/api/v1/locks", as(HAKAN));
    await call("POST", "/api/v1/locks", as(FATMA, { month: "2026-12" }));
    await call("POST", "/api/v1/locks", as(FATMA, { month: "2026-09" }));
    await call("POST", "/api/v1/payroll/{month}/lock", as(FATMA), "/api/v1/payroll/2026-10/lock");
    await call("POST", "/api/v1/payroll/{month}/lock", as(FATMA), "/api/v1/payroll/October/lock");
    await call("POST", "/api/v1/payroll/{month}/lock", as(HAKAN), "/api/v1/payroll/2026-10/lock");
    await call("DELETE", "/api/v1/locks/{month}", as(FATMA), "/api/v1/locks/2026-10");
    await call("DELETE", "/api/v1/locks/{month}", as(SELIN), "/api/v1/locks/2026-10");
    await call("DELETE", "/api/v1/locks/{month}", as(SELIN), "/api/v1/locks/2026-10");
    await call("DELETE", "/api/v1/locks/{month}", as(SELIN), "/api/v1/locks/October");
    await call("GET", "/api/v1/payroll", anon());
  });

  it("covers every operation in openapi.json", () => {
    const all = Object.entries(spec.paths).flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${path}`));
    expect([...covered].sort()).toEqual(all.sort());
  });
});
