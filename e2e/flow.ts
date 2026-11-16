// The steps of e2e/run.sh that use the API: the owner signs in with a second factor, as in a browser, and invites Ece,
// who reports to the owner in the stub HR. Ece records time on the project CRM's won deal made, the owner approves the
// week, sends the billable hours to Invoices, Payroll reads them and locks the month, and the month no longer changes.
import { createHmac } from "node:crypto";

const [setupLink, stubs] = process.argv.slice(2) as [string, string];
const base = new URL(setupLink).origin;
const PASSWORD = "correct horse battery";
let failed = false;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed = true;
};

/** A browser: a cookie jar, the product's own origin. */
function browser() {
  const cookies = new Map<string, string>();
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        origin: base,
        "user-agent": "Mozilla/5.0 (X11; Linux) Firefox/140.0",
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      cookies.set(pair!.slice(0, pair!.indexOf("=")), pair!.slice(pair!.indexOf("=") + 1));
    }
    const type = res.headers.get("content-type") ?? "";
    return { status: res.status, body: (type.includes("json") ? await res.json() : await res.text()) as any };
  };
  return { call };
}

const totp = (secret: string) => {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "")) bits += a.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac("sha1", key).update(msg).digest();
  return String((h.readUInt32BE(h[19]! & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const addTotp = async (b: ReturnType<typeof browser>) => {
  const { body } = await b.call("POST", "/api/v1/auth/me/totp", {});
  await b.call("POST", "/api/v1/auth/me/totp/confirm", { code: totp(body.secret) });
};

const owner = browser();
await owner.call("POST", "/api/v1/auth/setup", {
  token: new URL(setupLink).searchParams.get("setup"),
  name: "Olivia Owner",
  email: "owner@example.com",
  password: PASSWORD,
});
await addTotp(owner);
const invited = await owner.call("POST", "/api/v1/auth/members", { email: "ece@example.com", name: "Ece Engineer", role: "user" });
const ece = browser();
await ece.call("POST", `/api/v1/auth/links/${new URL(invited.body.link).searchParams.get("link")}`, { password: PASSWORD });
await addTotp(ece);
check((await ece.call("GET", "/api/v1/me")).status === 200, "Ece signs in");

// HR and CRM are read when Time starts; wait for them.
let projects: any[] = [];
for (let i = 0; i < 30 && !projects.length; i++) {
  projects = (await owner.call("GET", "/api/v1/projects")).body.projects ?? [];
  if (!projects.length) await new Promise((r) => setTimeout(r, 1000));
}
check(projects[0]?.code === "yildiz-office-move" && projects[0]?.customer?.name === "Yıldız Mimarlık", "CRM's won deal is a project of its customer");
const me = (await ece.call("GET", "/api/v1/me")).body;
check(me.approver?.email === "owner@example.com", "HR says Ece's manager is the owner, who approves her weeks");

const today = me.today as string;
const week = (await ece.call("GET", `/api/v1/weeks/${today}`)).body.week as string;
const cell = await ece.call("PUT", `/api/v1/weeks/${week}/cells`, {
  project: projects[0].id,
  task: "Development",
  date: week,
  minutes: 150,
  note: "Floor plan",
});
check(cell.status === 200 && cell.body.totals.minutes === 150, "Ece fills in her sheet");
const timer = await ece.call("POST", "/api/v1/timer", { project: projects[0].code, task: "Meetings" });
check(timer.body.running?.project?.code === "yildiz-office-move", "Ece starts a timer");
check((await ece.call("DELETE", "/api/v1/timer")).status === 204, "and throws it away");

const sent = await ece.call("POST", `/api/v1/weeks/${week}/submit`);
check(sent.body.state === "submitted", "Ece sends her week");
const waiting = (await owner.call("GET", "/api/v1/approvals")).body.waiting;
check(waiting.length === 1 && waiting[0].person.email === "ece@example.com", "the week waits for the owner");
check((await ece.call("POST", `/api/v1/approvals/${sent.body.id}/approve`, {})).status === 403, "Ece cannot approve her own week");
check((await owner.call("POST", `/api/v1/approvals/${sent.body.id}/approve`, {})).body.state === "approved", "the owner approves it");

const billed = await owner.call("POST", "/api/v1/billing/send", {});
check(billed.status === 200 && billed.body.sent === 1, "the approved billable hours go to Invoices");
const got = (await (await fetch(`${stubs}/_state`)).json()) as { billable: any[] };
check(
  got.billable.length === 1 && got.billable[0].quantity === 2.5 && got.billable[0].customer?.crmCompany === "c1" && got.billable[0].unitPrice === 150000,
  "Invoices took 2.5 hours at 1,500 TL for CRM's company",
);

const month = week.slice(0, 7);
const pay = (await owner.call("GET", `/api/v1/payroll?month=${month}`)).body;
check(
  pay.people.some((p: any) => p.email === "ece@example.com" && p.minutes === 150 && p.employeeId === "1002"),
  "Payroll reads Ece's approved hours",
);
const locked = await owner.call("POST", `/api/v1/payroll/${month}/lock`);
check(locked.body.locked?.reason === "payroll", "Payroll locks the month");
const late = await ece.call("POST", "/api/v1/entries", { date: week, project: projects[0].id, minutes: 30 });
check(late.status === 409, "nothing changes in a locked month");

process.exit(failed ? 1 : 0);
