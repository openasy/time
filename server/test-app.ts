// Starts the app on a random port for tests, with fakes of HR, CRM, Invoices and Expenses, and a token for each member
// so a test calls the API as that person.
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAuth } from "@openasy/auth";
import { createApp, type AppOptions } from "./app.ts";
import { parseConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { startFakes, TOKENS } from "./fakes.ts";
import { createReports } from "./reports.ts";
import type { Actor } from "./store.ts";
import { createTime } from "./time.ts";

export const ADMIN_TOKEN = "test-admin-token";

/**
 * Members of the test install. Ali and Deniz record time; Emily is Ali's manager; Hakan reads everything; Fatma is an
 * editor who runs projects and billing; Selin is an admin. Deniz's manager, can@example.com, is not a member, so the
 * file's fallback, Fatma, approves Deniz's weeks.
 */
export const ALI: Actor = { id: "user-ali", name: "Ali Demir", role: "user", email: "ali@example.com" };
export const EMILY: Actor = { id: "user-emily", name: "Emily Clark", role: "user", email: "emily@example.com" };
export const HAKAN: Actor = { id: "user-hakan", name: "Hakan Yıldız", role: "viewer", email: "hakan@example.com" };
export const FATMA: Actor = { id: "user-fatma", name: "Fatma Şen", role: "editor", email: "fatma@example.com" };
export const SELIN: Actor = { id: "user-selin", name: "Selin Aydın", role: "admin", email: "selin@example.com" };
export const DENIZ: Actor = { id: "user-deniz", name: "Deniz Kaya", role: "user", email: "deniz@example.com" };
export const MEMBERS = [ALI, EMILY, HAKAN, FATMA, SELIN, DENIZ];
export const tokenOf = (a: Actor) => `test-token-${a.id}`;

/** The settings file the tests start with. */
export const SETTINGS = `
time_zone: Europe/Istanbul
week: { starts: monday, working_days: [mon, tue, wed, thu, fri], day: 9h }
timer: { round_to: 15m, max: 10h }
overtime:
  weekly: 45h
  daily: 11h
  rate: 150%
  holiday_rate: 200%
  yearly_cap: 270h
  departments:
    support: { weekly: 40h }
approvals: { fallback: [fatma@example.com], late_after: 3d }
locking: { after: 10d }
billing: { rate: 1500, kdv: 20%, people: { emily@example.com: 1800 } }
tasks: [Development, Meetings, { name: Internal, billable: false }]
departments:
  engineering: Engineering
  support: Customer Support
people:
  ali@example.com: { name: Ali Demir, department: engineering, manager: emily@example.com, employee_id: "1042" }
  emily@example.com: { name: Emily Clark, department: engineering, manager: selin@example.com, employee_id: "1007" }
  deniz@example.com: { name: Deniz Kaya, department: support, manager: can@example.com, employee_id: "1100" }
`;

/** The settings with HR, CRM, Invoices and Expenses linked; FAKES is the fakes' address. */
export const LINKED =
  SETTINGS.replace(/\npeople:\n[\s\S]*$/, "\n") +
  `hr: { url: FAKES/hr, token: HR_TOKEN }
crm: { url: FAKES/crm, token: CRM_TOKEN, projects: won_deals }
invoices: { url: FAKES/invoices, token: INVOICES_TOKEN, send: manual }
expenses: { url: FAKES/expenses, token: EXPENSES_TOKEN }
`;

/** A clock the test moves by hand: Monday 2 November 2026, 09:00 in Istanbul. */
export function fakeClock(start = Date.parse("2026-11-02T06:00:00Z")) {
  let t = start;
  return Object.assign(() => t, { advance: (ms: number) => void (t += ms), set: (ms: number) => void (t = ms) });
}

export async function startApp(opts: Partial<AppOptions> & { version?: string; settings?: string } = {}) {
  const fakes = await startFakes();
  const db = openDb(":memory:");
  const { settings = SETTINGS, version = "0.1.0", ...rest } = opts;
  const clock = fakeClock();
  let handler: RequestListener = (_req, res) => res.writeHead(503).end();
  const server: Server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const auth = createAuth({ db, product: "time", productName: "OpenAsy Time", origin: base, users: true });
  for (const m of MEMBERS)
    db.prepare("INSERT INTO auth_users (id, email, name, role, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)").run(
      m.id,
      m.email,
      m.name,
      m.role,
      new Date().toISOString(),
    );
  const env = { HR_TOKEN: TOKENS.hr, CRM_TOKEN: TOKENS.crm, INVOICES_TOKEN: TOKENS.invoices, EXPENSES_TOKEN: TOKENS.expenses };
  const x = createTime(db, { publicUrl: base, env, clock });
  const text = settings.replaceAll("FAKES", fakes.base);
  x.setConfig(parseConfig(text), text);
  const reports = createReports(x);
  const testTokens = Object.fromEntries(MEMBERS.map((m) => [tokenOf(m), m]));
  handler = createApp({ db, time: x, reports, auth, adminToken: ADMIN_TOKEN, testTokens, version, ...rest });

  /** Calls the API as a member (or the admin token), with a JSON body. */
  const as = (who: Actor | "admin" | null) => async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (who) headers.authorization = `Bearer ${who === "admin" ? ADMIN_TOKEN : tokenOf(who)}`;
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = res.headers.get("content-type") ?? "";
    const data = type.includes("json") ? await res.json() : type.startsWith("text/") ? await res.text() : null;
    return { status: res.status, body: data as any, headers: res.headers };
  };
  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fakes.close();
  };
  return { db, x, reports, auth, base, as, clock, fakes, close };
}

export type TestApp = Awaited<ReturnType<typeof startApp>>;

/** A customer and two projects, made by Fatma: Acme rollout is billable with a budget of 40 hours; Internal is not. */
export async function seedProjects(app: TestApp) {
  const fatma = app.as(FATMA);
  const acme = (await fatma("POST", "/api/v1/customers", { name: "Acme A.Ş.", taxId: "1234567890" })).body;
  const rollout = (await fatma("POST", "/api/v1/projects", { name: "Acme rollout", customer: acme.id, budget: { minutes: 40 * 60 }, rate: 200000 })).body;
  const internal = (await fatma("POST", "/api/v1/projects", { name: "Internal", billable: false, tasks: ["Admin"] })).body;
  return { acme, rollout, internal };
}
