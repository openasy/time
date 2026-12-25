import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { company, employee, TOKENS, wonDeal } from "./fakes.ts";
import { ALI, DENIZ, EMILY, FATMA, HAKAN, LINKED, seedProjects, SELIN, startApp, type TestApp } from "./test-app.ts";

let app: TestApp;
afterEach(() => app?.close());

const H = 60;

describe("projects and customers", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  it("editors make customers and projects with the file's tasks; members see the projects they may log on", async () => {
    const { rollout, internal } = await seedProjects(app);
    expect(rollout.code).toBe("acme-rollout");
    expect(rollout.tasks.map((t: any) => [t.name, t.billable])).toEqual([
      ["Development", true],
      ["Meetings", true],
      ["Internal", false],
    ]);
    expect(internal.tasks.map((t: any) => t.name)).toEqual(["Admin"]);
    expect((await app.as(ALI)("POST", "/api/v1/projects", { name: "Mine" })).status).toBe(403);
    // Members see names and tasks, not the money.
    const seen = (await app.as(ALI)("GET", "/api/v1/projects")).body.projects;
    expect(seen.map((p: any) => p.name)).toEqual(["Acme rollout", "Internal"]);
    expect(seen[0].rate).toBeNull();
    expect(seen[0].budget).toBeNull();
    // A project with members takes time only from them.
    await app.as(FATMA)("PATCH", `/api/v1/projects/${internal.id}`, { members: [{ email: "emily@example.com" }] });
    expect((await app.as(ALI)("GET", "/api/v1/projects")).body.projects.map((p: any) => p.name)).toEqual(["Acme rollout"]);
    const refused = await app.as(ALI)("POST", "/api/v1/entries", { date: "2026-11-02", project: internal.id, minutes: 60 });
    expect(refused.status).toBe(403);
  });

  it("what Expenses reads: every project by its code, active or archived", async () => {
    const { internal } = await seedProjects(app);
    await app.as(FATMA)("PATCH", `/api/v1/projects/${internal.id}`, { status: "archived" });
    const all = (await app.as(HAKAN)("GET", "/api/v1/projects?status=all")).body.projects;
    expect(all.map((p: any) => [p.code, p.name, p.status])).toEqual([
      ["acme-rollout", "Acme rollout", "active"],
      ["internal", "Internal", "archived"],
    ]);
  });

  it("a project with time is archived, not deleted", async () => {
    const { rollout, acme } = await seedProjects(app);
    await app.as(ALI)("POST", "/api/v1/entries", { date: "2026-11-02", project: rollout.id, minutes: 60 });
    expect((await app.as(FATMA)("DELETE", `/api/v1/projects/${rollout.id}`)).status).toBe(409);
    expect((await app.as(FATMA)("DELETE", `/api/v1/customers/${acme.id}`)).status).toBe(409);
  });
});

describe("the timer and the sheet", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  it("the timer rounds up to the file's round_to, and starting another stops the first", async () => {
    const { rollout, internal } = await seedProjects(app);
    const ali = app.as(ALI);
    const started = await ali("POST", "/api/v1/timer", { project: rollout.code, task: "Development", note: "Login page" });
    expect(started.body.running.project.name).toBe("Acme rollout");
    app.clock.advance(52 * 60_000);
    const next = await ali("POST", "/api/v1/timer", { project: internal.id });
    expect(next.body.stopped).toMatchObject({ minutes: 60, note: "Login page", billable: true, source: "timer", date: "2026-11-02" });
    app.clock.advance(20 * 60_000);
    const stopped = await ali("POST", "/api/v1/timer/stop");
    expect(stopped.body.stopped).toMatchObject({ minutes: 30, billable: false });
    expect((await ali("POST", "/api/v1/timer/stop")).status).toBe(409);
  });

  it("a timer left running stops at timer.max", async () => {
    const { rollout } = await seedProjects(app);
    await app.as(ALI)("POST", "/api/v1/timer", { project: rollout.id });
    app.clock.advance(14 * 3_600_000);
    await app.x.tick();
    expect((await app.as(ALI)("GET", "/api/v1/timer")).body.running).toBeNull();
    const entries = (await app.as(ALI)("GET", "/api/v1/entries?from=2026-11-02&to=2026-11-02")).body.entries;
    expect(entries.map((e: any) => e.minutes)).toEqual([10 * H]);
  });

  it("the sheet sets a cell's minutes, keeps rows by project and task, and offers last week's rows", async () => {
    const { rollout, internal } = await seedProjects(app);
    const ali = app.as(ALI);
    await ali("PUT", "/api/v1/weeks/2026-10-26/cells", { project: rollout.id, task: "Development", date: "2026-10-27", minutes: 4 * H });
    const cell = (date: string, minutes: number, project = rollout.id, task: string | null = "Development") =>
      ali("PUT", "/api/v1/weeks/2026-11-02/cells", { project, task, date, minutes });
    await cell("2026-11-02", 8 * H);
    await cell("2026-11-03", 7 * H + 30);
    const s = (await cell("2026-11-03", 6 * H)).body;
    expect(s.week).toBe("2026-11-02");
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0].minutes).toEqual([480, 360, 0, 0, 0, 0, 0]);
    expect(s.totals).toMatchObject({ minutes: 840, billableMinutes: 840, overtime: 0, expected: 45 * H });
    expect(s.lastWeekRows).toEqual([]);
    const after = (await cell("2026-11-04", 2 * H, internal.id, null)).body;
    expect(after.rows.map((r: any) => [r.project.name, r.task?.name ?? null, r.billable])).toEqual([
      ["Acme rollout", "Development", true],
      ["Internal", null, false],
    ]);
    // Setting a cell to 0 removes it.
    expect((await cell("2026-11-04", 0, internal.id, null)).body.rows).toHaveLength(1);
    const next = (await ali("GET", "/api/v1/weeks/2026-11-09")).body;
    expect(next.lastWeekRows.map((r: any) => r.project.name)).toEqual(["Acme rollout"]);
    expect((await cell("2026-11-09", 60)).status).toBe(422);
    expect((await ali("PUT", "/api/v1/weeks/2026-11-02/cells", { project: rollout.id, date: "2026-11-02", minutes: 23 * H })).status).toBe(422);
  });

  it("overtime is the work over the weekly limit, or over the daily limit, whichever is more", async () => {
    const { rollout } = await seedProjects(app);
    const ali = app.as(ALI);
    const cell = (date: string, minutes: number) => ali("PUT", "/api/v1/weeks/2026-11-02/cells", { project: rollout.id, date, minutes });
    for (const d of ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"]) await cell(d, 10 * H);
    let s = (await cell("2026-11-06", 9 * H)).body;
    expect(s.totals).toMatchObject({ minutes: 49 * H, overtime: 4 * H, overtimeBy: "weekly" });
    await cell("2026-11-02", 13 * H);
    s = (await cell("2026-11-03", 3 * H)).body;
    expect(s.totals).toMatchObject({ minutes: 45 * H, overtime: 2 * H, overtimeBy: "daily" });
    // Deniz is in support, whose weekly limit is 40 hours.
    const deniz = app.as(DENIZ);
    for (const d of ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"])
      s = (await deniz("PUT", "/api/v1/weeks/2026-11-02/cells", { project: rollout.id, date: d, minutes: 9 * H })).body;
    expect(s.totals).toMatchObject({ minutes: 45 * H, overtime: 5 * H });
  });
});

describe("approving weeks", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  async function aliWeek() {
    const { rollout } = await seedProjects(app);
    for (const d of ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"])
      await app.as(ALI)("PUT", "/api/v1/weeks/2026-11-02/cells", { project: rollout.id, task: "Development", date: d, minutes: 10 * H });
    return rollout;
  }

  it("the manager approves; nobody approves their own week; a sent week does not change until it is withdrawn", async () => {
    const rollout = await aliWeek();
    const sent = await app.as(ALI)("POST", "/api/v1/weeks/2026-11-04/submit");
    expect(sent.body).toMatchObject({ state: "submitted", approver: { email: "emily@example.com", name: "Emily Clark" } });
    expect((await app.as(ALI)("PUT", "/api/v1/weeks/2026-11-02/cells", { project: rollout.id, date: "2026-11-02", minutes: 60 })).status).toBe(409);
    const waiting = (await app.as(EMILY)("GET", "/api/v1/approvals")).body.waiting;
    expect(waiting.map((w: any) => [w.person.name, w.minutes, w.overtime])).toEqual([["Ali Demir", 50 * H, 5 * H]]);
    expect((await app.as(HAKAN)("GET", "/api/v1/approvals")).body.waiting).toEqual([]);
    expect((await app.as(DENIZ)("POST", `/api/v1/approvals/${sent.body.id}/approve`, {})).status).toBe(403);
    const ok = await app.as(EMILY)("POST", `/api/v1/approvals/${sent.body.id}/approve`, {});
    expect(ok.body).toMatchObject({ state: "approved", decidedBy: "Emily Clark" });
    expect((await app.as(EMILY)("GET", "/api/v1/approvals")).body.decided.map((w: any) => w.state)).toEqual(["approved"]);
  });

  it("a week sent back needs a comment; a change after approval needs approving again", async () => {
    const rollout = await aliWeek();
    const id = (await app.as(ALI)("POST", "/api/v1/weeks/2026-11-02/submit")).body.id;
    expect((await app.as(EMILY)("POST", `/api/v1/approvals/${id}/return`, {})).status).toBe(422);
    const back = await app.as(EMILY)("POST", `/api/v1/approvals/${id}/return`, { comment: "Friday was a holiday for the team" });
    expect(back.body).toMatchObject({ state: "returned", comment: "Friday was a holiday for the team" });
    expect((await app.as(ALI)("GET", "/api/v1/summary")).body.returned).toBe(1);
    await app.as(ALI)("POST", "/api/v1/weeks/2026-11-02/submit");
    await app.as(EMILY)("POST", `/api/v1/approvals/${id}/approve`, {});
    const changed = (
      await app.as(ALI)("PUT", "/api/v1/weeks/2026-11-02/cells", { project: rollout.id, task: "Development", date: "2026-11-06", minutes: 8 * H })
    ).body;
    expect(changed).toMatchObject({ state: "open", reopened: true });
    expect(changed.history.map((h: any) => h.action)).toEqual(["submitted", "returned", "submitted", "approved", "reopened"]);
  });

  it("someone whose manager is not a member is approved by the file's fallback, or any editor", async () => {
    const { rollout } = await seedProjects(app);
    await app.as(DENIZ)("PUT", "/api/v1/weeks/2026-11-02/cells", { project: rollout.id, date: "2026-11-02", minutes: 8 * H });
    const sent = (await app.as(DENIZ)("POST", "/api/v1/weeks/2026-11-02/submit")).body;
    expect(sent.approver).toBeNull();
    expect((await app.as(FATMA)("GET", "/api/v1/approvals")).body.waiting).toHaveLength(1);
    expect((await app.as(SELIN)("POST", `/api/v1/approvals/${sent.id}/approve`, {})).body.state).toBe("approved");
  });

  it("the team page shows everyone's week to viewers, and a manager their people", async () => {
    await aliWeek();
    app.clock.advance(10 * 86_400_000);
    const team = (await app.as(HAKAN)("GET", "/api/v1/team?week=2026-11-02")).body;
    expect(team.people.map((p: any) => [p.person.name, p.state, p.minutes, p.late])).toEqual([
      ["Ali Demir", "open", 50 * H, true],
      ["Deniz Kaya", "open", 0, true],
      ["Emily Clark", "open", 0, true],
    ]);
    expect((await app.as(EMILY)("GET", "/api/v1/team?week=2026-11-02")).body.people.map((p: any) => p.person.name)).toEqual(["Ali Demir"]);
    expect((await app.as(ALI)("GET", "/api/v1/team")).status).toBe(403);
    expect((await app.as(EMILY)("GET", "/api/v1/weeks/2026-11-02?person=ali@example.com")).body.totals.minutes).toBe(50 * H);
    expect((await app.as(DENIZ)("GET", "/api/v1/weeks/2026-11-02?person=ali@example.com")).status).toBe(403);
  });
});

describe("locking and Payroll", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  it("Payroll takes approved hours and overtime by month, and its lock stops every change", async () => {
    const { rollout } = await seedProjects(app);
    const ali = app.as(ALI);
    // The week of 26 October to 1 November: its overtime counts in November, where it ends.
    for (const d of ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-30"])
      await ali("PUT", "/api/v1/weeks/2026-10-26/cells", { project: rollout.id, date: d, minutes: 12 * H });
    const id = (await ali("POST", "/api/v1/weeks/2026-10-26/submit")).body.id;
    await app.as(EMILY)("POST", `/api/v1/approvals/${id}/approve`, {});
    await ali("PUT", "/api/v1/weeks/2026-11-02/cells", { project: rollout.id, date: "2026-11-02", minutes: 5 * H });
    const oct = (await app.as(FATMA)("GET", "/api/v1/payroll?month=2026-10")).body;
    expect(oct.rates).toEqual({ overtime: 150, holiday: 200 });
    expect(oct.people).toEqual([
      expect.objectContaining({ email: "ali@example.com", employeeId: "1042", minutes: 48 * H, overtime: 0, pending: 0, approved: true }),
    ]);
    const nov = (await app.as(FATMA)("GET", "/api/v1/payroll?month=2026-11")).body;
    expect(nov.people[0]).toMatchObject({ minutes: 0, overtime: 4 * H, pending: 5 * H, approved: false });
    const locked = await app.as(FATMA)("POST", "/api/v1/payroll/2026-10/lock");
    expect(locked.body.locked).toMatchObject({ reason: "payroll", by: "Fatma Şen" });
    const refused = await ali("POST", "/api/v1/entries", { date: "2026-10-29", project: rollout.id, minutes: 60 });
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toMatch(/2026-10 is locked/);
    expect((await app.as(FATMA)("DELETE", "/api/v1/locks/2026-10")).status).toBe(403);
    expect((await app.as(SELIN)("DELETE", "/api/v1/locks/2026-10")).status).toBe(204);
  });

  it("a month locks itself locking.after days after it ends", async () => {
    const { rollout } = await seedProjects(app);
    await app.as(ALI)("POST", "/api/v1/entries", { date: "2026-10-20", project: rollout.id, minutes: 60 });
    await app.x.tick();
    expect(app.x.isLocked("2026-10-20")).toBe(false);
    app.clock.advance(10 * 86_400_000);
    await app.x.tick();
    expect((await app.as(HAKAN)("GET", "/api/v1/locks")).body.months[1]).toMatchObject({ month: "2026-10", locked: { reason: "auto" } });
  });
});

describe("reports, CSV", () => {
  beforeEach(async () => {
    app = await startApp();
  });

  it("hours by project, person and customer, billable and not, with the amount at each person's rate", async () => {
    const { rollout, internal } = await seedProjects(app);
    await app.as(ALI)("POST", "/api/v1/entries", { date: "2026-11-02", project: rollout.id, task: "Development", minutes: 3 * H });
    await app.as(EMILY)("POST", "/api/v1/entries", { date: "2026-11-02", project: rollout.id, task: "Meetings", minutes: 90 });
    await app.as(ALI)("POST", "/api/v1/entries", { date: "2026-11-02", project: internal.id, minutes: 60 });
    // The project's rate (2,000 TL) is above Emily's own in the file; a member's rate on the project is above both.
    await app.as(FATMA)("PATCH", `/api/v1/projects/${rollout.id}`, { members: [{ email: "emily@example.com", rate: 250000 }, { email: "ali@example.com" }] });
    const r = (await app.as(HAKAN)("GET", "/api/v1/reports/summary?from=2026-11-01&to=2026-11-30&by=person")).body;
    expect(r.groups.map((g: any) => [g.name, g.minutes, g.billableMinutes, g.amount])).toEqual([
      ["Ali Demir", 240, 180, 600000],
      ["Emily Clark", 90, 90, 375000],
    ]);
    expect(r.totals).toMatchObject({ minutes: 330, billableMinutes: 270, amount: 975000 });
    const mine = (await app.as(ALI)("GET", "/api/v1/reports/summary?from=2026-11-01&to=2026-11-30&by=project")).body;
    expect(mine.groups.map((g: any) => [g.name, g.minutes, g.amount])).toEqual([
      ["Acme rollout", 180, null],
      ["Internal", 60, null],
    ]);
    const project = (await app.as(HAKAN)("GET", `/api/v1/projects/${rollout.id}`)).body;
    expect(project.budget).toMatchObject({ minutes: 2400, used: 11.3, state: "ok" });
    expect(project.byTask.map((t: any) => [t.name, t.minutes])).toEqual([
      ["Development", 180],
      ["Meetings", 90],
    ]);
  });

  it("exports entries as CSV and imports another tool's CSV once", async () => {
    const { rollout } = await seedProjects(app);
    const csv = [
      "Date,Email,Project,Task,Duration (h),Description,Billable",
      "2026-11-02,ali@example.com,Acme rollout,Development,1.5,Wireframes,Yes",
      "03.11.2026,emily@example.com,acme-rollout,Meetings,1:30,,No",
      "2026-11-04,ali@example.com,Nope,,1,,",
      "2026-11-05,ali@example.com,acme-rollout,,25,,",
    ].join("\n");
    const dry = (await app.as(FATMA)("POST", "/api/v1/imports", { csv, dryRun: true })).body;
    expect(dry).toMatchObject({ dryRun: true, added: 2, skipped: 2 });
    expect((await app.as(HAKAN)("GET", "/api/v1/entries?person=all&from=2026-11-01&to=2026-11-30")).body.entries).toHaveLength(0);
    const done = (await app.as(FATMA)("POST", "/api/v1/imports", { csv, filename: "toggl.csv" })).body;
    expect(done).toMatchObject({ added: 2, duplicates: 0, skipped: 2 });
    expect(done.errors.map((e: any) => e.line)).toEqual([4, 5]);
    expect((await app.as(FATMA)("POST", "/api/v1/imports", { csv })).body).toMatchObject({ added: 0, duplicates: 2 });
    // A member imports only their own time.
    expect((await app.as(ALI)("POST", "/api/v1/imports", { csv })).body.skipped).toBe(3);
    const out = await app.as(HAKAN)("GET", `/api/v1/exports/entries?from=2026-11-01&to=2026-11-30&project=${rollout.id}`);
    expect(out.headers.get("content-disposition")).toContain("time-2026-11-01-to-2026-11-30.csv");
    const lines = (out.body as string).replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("date;email;name;employee_id;customer;project_code;project;task;hours;billable;rate;amount;note;state;invoiced");
    expect(lines[1]).toBe(
      "2026-11-02;ali@example.com;Ali Demir;1042;Acme A.Ş.;acme-rollout;Acme rollout;Development;1,50;yes;2000,00;3000,00;Wireframes;open;no",
    );
    expect(lines[2]).toContain(";Meetings;1,50;no;;;");
  });

  it("overtime by person and month, flagged over the yearly cap", async () => {
    const { rollout } = await seedProjects(app);
    for (const d of ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30"])
      await app.as(ALI)("PUT", "/api/v1/weeks/2026-10-26/cells", { project: rollout.id, date: d, minutes: 11 * H });
    const id = (await app.as(ALI)("POST", "/api/v1/weeks/2026-10-26/submit")).body.id;
    await app.as(EMILY)("POST", `/api/v1/approvals/${id}/approve`, {});
    const r = (await app.as(HAKAN)("GET", "/api/v1/reports/overtime?year=2026")).body;
    expect(r.cap).toBe(270 * H);
    expect(r.people[0]).toMatchObject({ name: "Ali Demir", total: 10 * H, overCap: false });
    expect(r.people[0].months.find((m: any) => m.month === "2026-11")).toMatchObject({ overtime: 10 * H });
  });
});

describe("linked to HR, CRM, Invoices and Expenses", () => {
  beforeEach(async () => {
    app = await startApp({ settings: LINKED });
    const f = app.fakes.state;
    const eng = { id: "d-eng", name: "Engineering" };
    f.employees = [
      employee({ id: "e1", name: "Ali Demir", email: "ali@example.com", number: "1042", department: eng, manager: { id: "e2", name: "Emily Clark" } }),
      employee({ id: "e2", name: "Emily Clark", email: "emily@example.com", number: "1007", department: eng }),
      employee({ id: "e3", name: "Gone Person", email: "gone@example.com", status: "left" }),
    ];
    f.absences = [
      {
        id: "a1",
        employee: { id: "e1", name: "Ali Demir", workEmail: "ali@example.com", departmentId: "d-eng" },
        startDate: "2026-11-05",
        endDate: "2026-11-06",
        startHalf: false,
        endHalf: true,
        status: "approved",
        type: "annual",
        typeName: { en: "Annual leave", tr: "Yıllık izin", de: "Urlaub" },
      },
    ];
    f.holidays = [{ date: "2026-10-29", name: { en: "Republic Day", tr: "Cumhuriyet Bayramı", de: "Tag der Republik" }, half: false }];
    f.companies = [company("c1", "Yıldız Mimarlık"), company("c2", "Avcı Lojistik")];
    f.deals = [wonDeal("deal-9", "Yıldız office move", { id: "c1", name: "Yıldız Mimarlık" }, 120000)];
    f.costs = [{ id: "yildiz-office-move", name: "Yıldız office move", total: 425000, kdv: 70833, net: 354167, count: 3, categories: [] }];
  });

  it("people, managers, leave and holidays come from HR; customers and won deals from CRM; spending from Expenses", async () => {
    await app.x.tick();
    expect((await app.as(HAKAN)("GET", "/api/v1/people")).body.people.map((p: any) => [p.email, p.manager, p.employeeId])).toEqual([
      ["ali@example.com", "emily@example.com", "1042"],
      ["emily@example.com", null, "1007"],
    ]);
    const s = (await app.as(ALI)("GET", "/api/v1/weeks/2026-11-02")).body;
    expect(s.days.map((d: any) => [d.date, d.leave?.minutes ?? 0, d.expected])).toEqual([
      ["2026-11-02", 0, 540],
      ["2026-11-03", 0, 540],
      ["2026-11-04", 0, 540],
      ["2026-11-05", 540, 0],
      ["2026-11-06", 270, 270],
      ["2026-11-07", 0, 0],
      ["2026-11-08", 0, 0],
    ]);
    expect((await app.as(ALI)("GET", "/api/v1/weeks/2026-10-26")).body.days[3].holiday.name.tr).toBe("Cumhuriyet Bayramı");
    const projects = (await app.as(HAKAN)("GET", "/api/v1/projects")).body.projects;
    expect(projects.map((p: any) => [p.code, p.customer?.name, p.source, p.budget.amount])).toEqual([
      ["yildiz-office-move", "Yıldız Mimarlık", "crm", 12000000],
    ]);
    expect((await app.as(HAKAN)("GET", "/api/v1/customers")).body.customers.map((c: any) => [c.name, c.invoiceable])).toEqual([
      ["Avcı Lojistik", true],
      ["Yıldız Mimarlık", true],
    ]);
    expect((await app.as(HAKAN)("GET", `/api/v1/projects/${projects[0].id}`)).body.spent).toMatchObject({ total: 425000, count: 3 });
    const links = (await app.as(HAKAN)("GET", "/api/v1/integrations")).body;
    expect([links.hr.people, links.hr.holidays, links.crm.customers, links.crm.projects, links.expenses.projects]).toEqual([2, 1, 2, 1, 1]);
    expect(app.fakes.calls("hr").every((c) => c.method === "GET")).toBe(true);
  });

  it("HR's department takes the overtime limits of the file's department with its name", async () => {
    (app.fakes.state.employees[1] as { department: unknown }).department = { id: "d-sup", name: "Customer Support" };
    await app.x.tick();
    const people = (await app.as(HAKAN)("GET", "/api/v1/people")).body.people;
    expect(people.map((p: any) => [p.email, p.department.id, p.department.name, p.limits.weekly])).toEqual([
      ["ali@example.com", "engineering", "Engineering", 45 * H],
      ["emily@example.com", "support", "Customer Support", 40 * H],
    ]);
  });

  it("holiday work is counted apart from overtime and paid at the holiday rate", async () => {
    await app.x.tick();
    const p = (await app.as(HAKAN)("GET", "/api/v1/projects")).body.projects[0];
    const ali = app.as(ALI);
    for (const d of ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30"])
      await ali("PUT", "/api/v1/weeks/2026-10-26/cells", { project: p.id, date: d, minutes: 10 * H });
    const s = (await ali("GET", "/api/v1/weeks/2026-10-26")).body;
    expect(s.totals).toMatchObject({ minutes: 50 * H, holiday: 10 * H, overtime: 0 });
    const id = (await ali("POST", "/api/v1/weeks/2026-10-26/submit")).body.id;
    await app.as(EMILY)("POST", `/api/v1/approvals/${id}/approve`, {});
    const oct = (await app.as(FATMA)("GET", "/api/v1/payroll?month=2026-10")).body.people[0];
    expect(oct).toMatchObject({ minutes: 50 * H, holiday: 10 * H, overtime: 0 });
  });

  it("approved billable hours go to Invoices once, by the customer's CRM company", async () => {
    await app.x.tick();
    const p = (await app.as(HAKAN)("GET", "/api/v1/projects")).body.projects[0];
    await app.as(FATMA)("PATCH", `/api/v1/projects/${p.id}`, { rate: 180000 });
    const ali = app.as(ALI);
    await ali("PUT", "/api/v1/weeks/2026-11-02/cells", { project: p.id, task: "Development", date: "2026-11-02", minutes: 150, note: "Floor plan" });
    await ali("PUT", "/api/v1/weeks/2026-11-02/cells", { project: p.id, task: "Internal", date: "2026-11-03", minutes: 60 });
    let bill = (await app.as(HAKAN)("GET", "/api/v1/billing?month=2026-11")).body;
    expect(bill.customers[0]).toMatchObject({ customer: { name: "Yıldız Mimarlık" }, ready: { minutes: 0 }, waiting: { minutes: 150, amount: 450000 } });
    const id = (await ali("POST", "/api/v1/weeks/2026-11-02/submit")).body.id;
    await app.as(EMILY)("POST", `/api/v1/approvals/${id}/approve`, {});
    bill = (await app.as(HAKAN)("GET", "/api/v1/billing?month=2026-11")).body;
    expect(bill.customers[0].ready).toEqual({ minutes: 150, amount: 450000 });
    const sent = (await app.as(FATMA)("POST", "/api/v1/billing/send", { month: "2026-11" })).body;
    expect(sent).toEqual({ sent: 1, added: 1, existing: 0, skipped: 0 });
    const item = [...app.fakes.state.billable.values()][0];
    expect(item).toMatchObject({
      customer: { crmCompany: "c1" },
      date: "2026-11-02",
      description: "Yıldız office move, Development, Ali Demir: Floor plan",
      quantity: 2.5,
      unitPrice: 180000,
      currency: "TRY",
      kdvRate: 20,
      source: "time",
    });
    expect((await app.as(FATMA)("POST", "/api/v1/billing/send", { month: "2026-11" })).body.sent).toBe(0);
    // What is invoiced does not change.
    const entry = (await ali("GET", "/api/v1/entries?from=2026-11-02&to=2026-11-02")).body.entries[0];
    expect((await ali("PATCH", `/api/v1/entries/${entry.id}`, { minutes: 60 })).status).toBe(409);
    expect((await ali("PUT", "/api/v1/weeks/2026-11-02/cells", { project: p.id, task: "Development", date: "2026-11-02", minutes: 60 })).status).toBe(409);
  });

  it("a link that fails is shown, and the next read tries again", async () => {
    app.fakes.state.fail.hr.push(503);
    await app.x.tick();
    const links = (await app.as(HAKAN)("GET", "/api/v1/integrations")).body;
    expect(links.hr.error).toMatch(/HR answered 503/);
    expect(links.crm.error).toBeNull();
    app.clock.advance(16 * 60_000);
    await app.x.tick();
    expect((await app.as(HAKAN)("GET", "/api/v1/integrations")).body.hr.error).toBeNull();
    expect(TOKENS.hr).toBeTruthy();
  });
});
