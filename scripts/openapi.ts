// Writes openapi.json (ADR 0014, 0024). Run `npm run openapi` after changing the API; a test fails when the file is out
// of date. Sign-in routes come from @openasy/auth and are merged in when the description is served.
import { readFileSync, writeFileSync } from "node:fs";

type S = Record<string, unknown>;
const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const str = { type: "string" };
const int = { type: "integer" };
const bool = { type: "boolean" };
const dt = { type: "string", format: "date-time" };
const day = { type: "string", format: "date", examples: ["2026-11-02"] };
const mins = (description = "In minutes.") => ({ type: "integer", description });
const kurus = (description = "In kuruş.") => ({ type: "integer", description });
const nul = (s: S) => ({ anyOf: [s, { type: "null" }] });
const arr = (s: S) => ({ type: "array", items: s });
const en = (...values: string[]) => ({ type: "string", enum: values });
const obj = (properties: Record<string, S>, required = Object.keys(properties)) => ({ type: "object", required, properties });
const map = { type: "object" };
const names = obj({ en: str, tr: str, de: str });

const problem = { $ref: "#/components/responses/Problem" };
const ok = (schema: S, description = "OK") => ({ description, content: { "application/json": { schema } } });
const noContent = (description: string) => ({ description });
const SECURE = [{ session: [] }, { apiToken: [] }, { adminToken: [] }];
const id = (what: string, name = "id") => [{ name, in: "path", required: true, description: `The ${what}.`, schema: str }];
const query = (name: string, description: string, schema: S = str) => ({ name, in: "query", required: false, description, schema });
const json = (schema: S) => ({ required: true, content: { "application/json": { schema } } });
const optJson = (schema: S) => ({ required: false, content: { "application/json": { schema } } });
const WEEK = [{ name: "day", in: "path", required: true, description: "A day in the week, YYYY-MM-DD; the week is the sheet it is on.", schema: day }];
const RANGE = [
  query("from", "The first day, YYYY-MM-DD; the first of this month when left out.", day),
  query("to", "The last day, YYYY-MM-DD; today when left out.", day),
];

/** An operation that needs a role (ADR 0003), with the refusals every such operation can answer. */
function op(role: "user" | "viewer" | "editor" | "admin", o: S & { responses: Record<string, unknown> }) {
  return {
    ...o,
    security: SECURE,
    "x-openasy-role": role,
    description: [o.description, role === "user" ? "Any member (the user role is enough)." : `Needs the ${role} role.`].filter(Boolean).join("\n\n"),
    responses: { ...o.responses, "401": problem, "403": problem },
  };
}
const pub = (o: S & { responses: Record<string, unknown> }) => ({ ...o, security: [] });

const ProjectRef = obj({ id: str, code: str, name: str });
const TaskRef = obj({ id: str, name: str });
const PersonRef = obj({ email: str, name: str });
const Named = obj({ id: str, name: str });
const weekState = en("open", "submitted", "approved", "returned");
const Limits = obj({ weekly: mins("Minutes a week past which work is overtime."), daily: nul(mins("Minutes a day past which work is overtime.")) });
const lockRef = nul(obj({ at: dt, by: str, reason: en("payroll", "manual", "auto") }));
const Totals = {
  minutes: mins("Worked."),
  billableMinutes: mins(),
  overtime: mins("Over the weekly limit, or over the daily limit on each day, whichever is more."),
  overtimeBy: en("none", "weekly", "daily"),
  holiday: mins("Worked on public holidays: paid at the holiday rate and left out of the weekly limit."),
  leave: mins("Leave from HR."),
  expected: mins("Working days' hours, less holidays and leave."),
};
const Sums = obj({ minutes: mins(), amount: kurus() });

const schemas: Record<string, S> = {
  Problem: obj(
    {
      type: { type: "string", format: "uri" },
      title: str,
      status: int,
      code: {
        type: "string",
        description: "Stable; match on this.",
        enum: [
          "invalid-token",
          "invalid-json",
          "invalid-body",
          "forbidden",
          "not-found",
          "conflict",
          "not-available",
          "link-failed",
          "rate-limited",
          "payload-too-large",
          "unsupported-media-type",
          "internal-error",
          "unauthenticated",
          "invalid-credentials",
          "mfa-required",
          "mfa-setup-required",
          "cross-site",
        ],
      },
      detail: str,
    },
    ["type", "title", "status", "code"],
  ),
  Status: obj({ status: str }),
  Version: obj({ product: { const: "time" }, version: str }),
  ProductList: obj({ products: arr(obj({ id: str, url: str })) }),
  Settings: obj({ file: nul(map), yaml: str, config: nul(map) }),
  Integrations: obj({ hr: map, crm: map, invoices: map, expenses: map }),
  Me: obj({
    member: obj({ id: str, name: str, email: nul(str), role: str }),
    person: nul(obj({ employeeId: nul(str), department: nul(Named), manager: nul(str), source: en("hr", "file") })),
    approver: nul(PersonRef),
    manages: { type: "integer", description: "People who report to the caller." },
    limits: Limits,
    week: obj({ starts: { type: "integer", description: "0 for Monday to 6 for Sunday." }, workingDays: arr(int), dayMinutes: int }),
    timer: obj({ roundTo: int, maxMinutes: int }),
    today: day,
  }),
  Summary: obj({
    week: obj({ week: day, state: weekState, minutes: int, expected: int, overtime: int }),
    timer: nul(ref("Timer")),
    returned: { type: "integer", description: "The caller's weeks sent back." },
    toApprove: { type: "integer", description: "Weeks waiting for the caller's approval." },
    overBudget: { type: "integer", description: "Active projects near or over their budget; 0 below the viewer role." },
    billable: nul(Sums),
  }),
  Person: obj({
    email: str,
    name: nul(str),
    employeeId: nul(str),
    department: nul(Named),
    manager: nul(str),
    source: en("hr", "file"),
    member: { type: "boolean", description: "Whether they are a member of Time." },
    limits: Limits,
  }),
  Timer: obj({ project: ProjectRef, task: nul(TaskRef), note: nul(str), startedAt: dt, minutes: mins("Running so far.") }),
  TimerState: obj({ running: nul(ref("Timer")), stopped: nul(ref("Entry")) }, ["running"]),
  Entry: obj({
    id: str,
    person: PersonRef,
    date: day,
    week: day,
    project: ProjectRef,
    task: nul(TaskRef),
    minutes: int,
    note: nul(str),
    billable: bool,
    source: en("timer", "sheet", "manual", "import"),
    startedAt: nul(dt),
    endedAt: nul(dt),
    state: weekState,
    locked: { type: "boolean", description: "Its month is locked." },
    invoiced: { type: "boolean", description: "Invoices took it; it no longer changes." },
  }),
  Sheet: obj({
    id: nul(str),
    person: PersonRef,
    week: day,
    previous: day,
    next: day,
    state: weekState,
    reopened: { type: "boolean", description: "Changed after it was approved: it needs approving again." },
    approver: nul(PersonRef),
    comment: nul(str),
    days: arr(
      obj({
        date: day,
        weekday: int,
        working: bool,
        minutes: int,
        expected: int,
        holiday: nul(obj({ name: names, half: bool })),
        leave: nul(obj({ minutes: int, type: nul(str), name: nul(names) })),
        locked: bool,
      }),
    ),
    rows: arr(obj({ project: ProjectRef, task: nul(TaskRef), billable: bool, minutes: arr(int), notes: arr(str) })),
    lastWeekRows: arr(obj({ project: ProjectRef, task: nul(TaskRef) })),
    entries: arr(ref("Entry")),
    totals: obj(Totals),
    history: arr(obj({ at: dt, by: str, action: str, text: nul(str) })),
    canEdit: bool,
    canSubmit: bool,
    canWithdraw: bool,
    canDecide: bool,
  }),
  Week: obj({
    id: str,
    person: obj({ email: str, name: str, department: nul(Named) }),
    week: day,
    state: weekState,
    reopened: bool,
    approver: nul(PersonRef),
    submittedAt: nul(dt),
    decidedAt: nul(dt),
    decidedBy: nul(str),
    comment: nul(str),
    ...Totals,
    canDecide: bool,
  }),
  Approvals: obj({ waiting: arr(ref("Week")), decided: arr(ref("Week")) }),
  Team: obj({
    week: day,
    previous: day,
    next: day,
    people: arr(
      obj({
        id: nul(str),
        person: obj({ email: str, name: str, department: nul(Named) }),
        week: day,
        state: weekState,
        reopened: bool,
        approver: nul(PersonRef),
        late: { type: "boolean", description: "Not sent approvals.late_after days after the week ended." },
        ...Totals,
        canDecide: bool,
      }),
    ),
  }),
  Customer: obj({
    id: str,
    name: str,
    taxId: nul(str),
    email: nul(str),
    crmCompany: nul(str),
    source: en("manual", "crm"),
    archived: bool,
    projects: int,
    invoiceable: { type: "boolean", description: "Invoices can find them: by CRM's company, the tax number or the email." },
    createdAt: dt,
  }),
  Task: obj({ id: str, name: str, billable: bool, archived: bool }),
  Project: obj({
    id: str,
    code: { type: "string", description: "What Expenses and the CSV name it by.", examples: ["acme-rollout"] },
    name: str,
    customer: nul(Named),
    status: en("active", "archived"),
    billable: bool,
    source: en("manual", "crm"),
    crmDeal: nul(str),
    starts: nul(day),
    ends: nul(day),
    note: nul(str),
    tasks: arr(ref("Task")),
    open: { type: "boolean", description: "Open to everyone; otherwise only to its members." },
    canLog: { type: "boolean", description: "The caller may record time on it." },
    rate: nul(kurus("Kuruş an hour; null for the person's rate or the file's. Null below the viewer role.")),
    members: arr(obj({ email: str, name: str, rate: nul(int) })),
    budget: nul(
      obj({
        minutes: nul(int),
        amount: nul(kurus()),
        alert: { type: "integer", description: "The percent of the budget at which it is near." },
        used: nul({ type: "number", description: "The percent used." }),
        state: en("none", "ok", "near", "over"),
      }),
    ),
    used: nul(obj({ minutes: int, billableMinutes: int, amount: kurus(), uninvoiced: kurus() })),
    createdAt: dt,
  }),
  ProjectDetail: {
    allOf: [
      ref("Project"),
      obj({
        byPerson: arr(obj({ email: str, name: str, minutes: int, billableMinutes: int, amount: kurus() })),
        byTask: arr(obj({ id: nul(str), name: nul(str), minutes: int, billableMinutes: int })),
        byMonth: arr(obj({ month: str, minutes: int, billableMinutes: int })),
        spent: nul(obj({ total: kurus("What Expenses says was spent on it."), count: int, at: dt })),
      }),
    ],
  },
  Report: obj({
    from: day,
    to: day,
    by: en("project", "customer", "person", "task", "day", "week", "month"),
    currency: { const: "TRY" },
    totals: obj({ minutes: int, billableMinutes: int, amount: nul(kurus("Null below the viewer role.")), approvedMinutes: int }),
    groups: arr(obj({ id: nul(str), name: str, minutes: int, billableMinutes: int, amount: nul(kurus()), approvedMinutes: int })),
  }),
  Overtime: obj({
    year: str,
    months: arr(str),
    cap: nul(mins("overtime.yearly_cap.")),
    people: arr(
      obj({
        email: str,
        name: str,
        total: mins("Approved overtime this year."),
        overCap: bool,
        months: arr(obj({ month: str, overtime: int, pending: int, holiday: int })),
      }),
    ),
  }),
  ImportResult: obj({ dryRun: bool, added: int, duplicates: int, skipped: int, errors: arr(obj({ line: int, message: str })) }),
  ImportList: obj({
    imports: arr(obj({ id: str, filename: nul(str), by: str, at: dt, added: int, duplicates: int, skipped: int })),
  }),
  Month: obj({
    month: { type: "string", examples: ["2026-10"] },
    locked: lockRef,
    minutes: int,
    weeks: obj({ approved: int, submitted: int, open: int }),
  }),
  Billing: obj({
    month: str,
    currency: { const: "TRY" },
    kdv: int,
    linked: { type: "boolean", description: "Invoices is linked." },
    auto: { type: "boolean", description: "Approved weeks' billable hours go to Invoices by themselves (invoices.send: approved)." },
    customers: arr(
      obj({
        customer: nul(obj({ id: str, name: str, invoiceable: bool })),
        ready: Sums,
        waiting: Sums,
        sent: Sums,
        projects: arr(obj({ id: str, code: str, name: str, minutes: int, amount: kurus() })),
      }),
    ),
  }),
  BillingSent: obj({
    sent: { type: "integer", description: "Entries sent." },
    added: int,
    existing: { type: "integer", description: "Entries Invoices had already." },
    skipped: { type: "integer", description: "Entries of customers Invoices cannot find yet: no CRM company, tax number or email." },
  }),
  Payroll: obj({
    month: str,
    from: day,
    to: day,
    locked: lockRef,
    rates: obj({ overtime: { type: "number", description: "Percent." }, holiday: { type: "number", description: "Percent." } }),
    people: arr(
      obj({
        email: str,
        name: str,
        employeeId: nul(str),
        department: nul(Named),
        minutes: mins("Approved minutes worked in the month, holidays included."),
        overtime: mins("Approved overtime of the weeks that end in the month."),
        holiday: mins("Of minutes, those on public holidays."),
        pending: mins("Worked in the month in weeks not yet approved."),
        pendingOvertime: int,
        approved: { type: "boolean", description: "Every week with time in the month is approved." },
        leave: arr(obj({ date: day, minutes: int, type: nul(str) })),
        weeks: arr(obj({ week: day, state: weekState, minutes: int, overtime: int, holiday: int })),
      }),
    ),
  }),
};

const CellBody = obj(
  {
    project: { type: "string", description: "A project's id or code." },
    task: nul({ type: "string", description: "A task's id or name." }),
    date: day,
    minutes: { type: "integer", description: "What the cell holds now; 0 empties it." },
    note: nul(str),
    person: { type: "string", description: "Someone else's email: editors only." },
  },
  ["project", "date", "minutes"],
);
const EntryBody = (required: string[]) =>
  obj(
    {
      person: { type: "string", description: "Someone else's email: editors only." },
      date: day,
      project: { type: "string", description: "A project's id or code." },
      task: nul({ type: "string", description: "A task's id or name." }),
      minutes: { type: "integer", minimum: 1, maximum: 1440 },
      note: nul(str),
      billable: { type: "boolean", description: "false to leave billable time out of billing." },
    },
    required,
  );
const ProjectBody = (required: string[]) =>
  obj(
    {
      code: str,
      name: str,
      customer: nul(str),
      billable: bool,
      rate: nul(kurus("Kuruş an hour.")),
      budget: nul(obj({ minutes: nul(int), amount: nul(kurus()), alert: int }, [])),
      starts: nul(day),
      ends: nul(day),
      note: nul(str),
      status: en("active", "archived"),
      tasks: arr({ anyOf: [str, obj({ name: str, billable: bool }, ["name"])] }),
      members: arr(obj({ email: str, rate: nul(int) }, ["email"])),
    },
    required,
  );

const decision = (action: "approve" | "return") =>
  op("user", {
    operationId: action === "approve" ? "approveWeek" : "returnWeek",
    tags: ["Approvals"],
    summary: action === "approve" ? "Approve a week" : "Send a week back",
    description:
      action === "approve"
        ? "The person's manager, the file's fallback approvers when they have none, or an editor. Nobody approves their own week."
        : "With a comment that says what to change; the person changes it and sends it again.",
    parameters: id("week's id"),
    requestBody: action === "approve" ? optJson(obj({ comment: str }, [])) : json(obj({ comment: str })),
    responses: { "200": ok(ref("Week")), "404": problem, "409": problem, "422": problem },
  });

const paths: Record<string, S> = {
  "/api/v1/version": { get: pub({ operationId: "version", tags: ["Product"], summary: "Product and version", responses: { "200": ok(ref("Version")) } }) },
  "/api/v1/products": {
    get: op("user", { operationId: "products", tags: ["Product"], summary: "The install's other products", responses: { "200": ok(ref("ProductList")) } }),
  },
  "/api/v1/me": {
    get: op("user", { operationId: "me", tags: ["Product"], summary: "The caller, their manager and limits", responses: { "200": ok(ref("Me")) } }),
  },
  "/api/v1/summary": {
    get: op("user", { operationId: "summary", tags: ["Product"], summary: "This week, the timer and what waits", responses: { "200": ok(ref("Summary")) } }),
  },
  "/api/v1/settings": {
    get: op("viewer", { operationId: "settings", tags: ["Product"], summary: "time.yaml as applied", responses: { "200": ok(ref("Settings")) } }),
  },
  "/api/v1/integrations": {
    get: op("viewer", {
      operationId: "integrations",
      tags: ["Product"],
      summary: "HR, CRM, Invoices and Expenses",
      responses: { "200": ok(ref("Integrations")) },
    }),
  },
  "/api/v1/people": {
    get: op("user", {
      operationId: "people",
      tags: ["Product"],
      summary: "People, their managers and limits",
      description: "Everyone for viewers and up; the caller and the people they manage otherwise.",
      responses: { "200": ok(obj({ people: arr(ref("Person")) })) },
    }),
  },

  "/api/v1/timer": {
    get: op("user", { operationId: "timer", tags: ["Timer"], summary: "The caller's running timer", responses: { "200": ok(ref("TimerState")) } }),
    post: op("user", {
      operationId: "startTimer",
      tags: ["Timer"],
      summary: "Start a timer",
      description: "A timer already running is stopped into an entry first. A signed-in person only.",
      requestBody: json(obj({ project: str, task: nul(str), note: nul(str) }, ["project"])),
      responses: { "200": ok(ref("TimerState")), "404": problem, "409": problem, "422": problem },
    }),
    delete: op("user", {
      operationId: "discardTimer",
      tags: ["Timer"],
      summary: "Throw a running timer away",
      responses: { "204": noContent("Gone."), "409": problem },
    }),
  },
  "/api/v1/timer/stop": {
    post: op("user", {
      operationId: "stopTimer",
      tags: ["Timer"],
      summary: "Stop the timer into an entry",
      description: "On the day it started, rounded up to the file's timer.round_to.",
      responses: { "200": ok(ref("TimerState")), "409": problem, "422": problem },
    }),
  },

  "/api/v1/entries": {
    get: op("user", {
      operationId: "entries",
      tags: ["Time"],
      summary: "Entries between two days",
      parameters: [
        query("from", "The first day; the first of this week when left out.", day),
        query("to", "The last day; six days after from when left out.", day),
        query("person", "Someone's email, or all (viewers and up); the caller when left out."),
        query("project", "A project's id or code."),
      ],
      responses: { "200": ok(obj({ entries: arr(ref("Entry")) })), "404": problem, "422": problem },
    }),
    post: op("user", {
      operationId: "createEntry",
      tags: ["Time"],
      summary: "Record time",
      requestBody: json(EntryBody(["date", "project", "minutes"])),
      responses: { "201": ok(ref("Entry"), "Recorded."), "404": problem, "409": problem, "422": problem },
    }),
  },
  "/api/v1/entries/{id}": {
    get: op("user", {
      operationId: "entry",
      tags: ["Time"],
      summary: "An entry",
      parameters: id("entry's id"),
      responses: { "200": ok(ref("Entry")), "404": problem },
    }),
    patch: op("user", {
      operationId: "updateEntry",
      tags: ["Time"],
      summary: "Change an entry",
      description: "Not in a locked month, a week waiting for approval, or once invoiced. A change to an approved week opens it again.",
      parameters: id("entry's id"),
      requestBody: json(EntryBody([])),
      responses: { "200": ok(ref("Entry")), "404": problem, "409": problem, "422": problem },
    }),
    delete: op("user", {
      operationId: "removeEntry",
      tags: ["Time"],
      summary: "Remove an entry",
      parameters: id("entry's id"),
      responses: { "204": noContent("Removed."), "404": problem, "409": problem },
    }),
  },
  "/api/v1/weeks/{day}": {
    get: op("user", {
      operationId: "week",
      tags: ["Time"],
      summary: "A person's week as a sheet",
      description: "A row a project and task, a column a day, with leave and holidays from HR, the totals and overtime, and last week's rows to start from.",
      parameters: [...WEEK, query("person", "Someone's email: their manager, viewers and up.")],
      responses: { "200": ok(ref("Sheet")), "404": problem, "422": problem },
    }),
  },
  "/api/v1/weeks/{day}/cells": {
    put: op("user", {
      operationId: "setCell",
      tags: ["Time"],
      summary: "Set what a cell of the sheet holds",
      parameters: WEEK,
      requestBody: json(CellBody),
      responses: { "200": ok(ref("Sheet")), "404": problem, "409": problem, "422": problem },
    }),
  },
  "/api/v1/weeks/{day}/submit": {
    post: op("user", {
      operationId: "submitWeek",
      tags: ["Approvals"],
      summary: "Send the caller's week for approval",
      parameters: WEEK,
      responses: { "200": ok(ref("Sheet")), "409": problem, "422": problem },
    }),
  },
  "/api/v1/weeks/{day}/withdraw": {
    post: op("user", {
      operationId: "withdrawWeek",
      tags: ["Approvals"],
      summary: "Take a sent week back",
      parameters: WEEK,
      responses: { "200": ok(ref("Sheet")), "409": problem, "422": problem },
    }),
  },
  "/api/v1/approvals": {
    get: op("user", {
      operationId: "approvals",
      tags: ["Approvals"],
      summary: "Weeks waiting for the caller, and those they decided in the last 30 days",
      responses: { "200": ok(ref("Approvals")) },
    }),
  },
  "/api/v1/approvals/{id}": {
    get: op("user", {
      operationId: "approval",
      tags: ["Approvals"],
      summary: "A person's week",
      parameters: id("week's id"),
      responses: { "200": ok(ref("Week")), "404": problem },
    }),
  },
  "/api/v1/approvals/{id}/approve": { post: decision("approve") },
  "/api/v1/approvals/{id}/return": { post: decision("return") },
  "/api/v1/team": {
    get: op("user", {
      operationId: "team",
      tags: ["Approvals"],
      summary: "Everyone's week",
      description: "For viewers and up, and for a manager their people.",
      parameters: [query("week", "A day in the week; this week when left out.", day)],
      responses: { "200": ok(ref("Team")), "422": problem },
    }),
  },

  "/api/v1/customers": {
    get: op("user", {
      operationId: "customers",
      tags: ["Projects"],
      summary: "Customers",
      parameters: [query("status", "all to include archived ones.", en("all"))],
      responses: { "200": ok(obj({ customers: arr(ref("Customer")) })) },
    }),
    post: op("editor", {
      operationId: "createCustomer",
      tags: ["Projects"],
      summary: "Add a customer by hand",
      requestBody: json(obj({ name: str, taxId: nul(str), email: nul(str) }, ["name"])),
      responses: { "201": ok(ref("Customer"), "Added."), "422": problem },
    }),
  },
  "/api/v1/customers/{id}": {
    patch: op("editor", {
      operationId: "updateCustomer",
      tags: ["Projects"],
      summary: "Change a customer",
      description: "A customer from CRM keeps CRM's name.",
      parameters: id("customer's id"),
      requestBody: json(obj({ name: str, taxId: nul(str), email: nul(str), archived: bool }, [])),
      responses: { "200": ok(ref("Customer")), "404": problem, "409": problem, "422": problem },
    }),
    delete: op("editor", {
      operationId: "removeCustomer",
      tags: ["Projects"],
      summary: "Remove a customer without projects",
      parameters: id("customer's id"),
      responses: { "204": noContent("Removed."), "404": problem, "409": problem },
    }),
  },
  "/api/v1/projects": {
    get: op("user", {
      operationId: "projects",
      tags: ["Projects", "Contracts"],
      summary: "Projects, with their budgets",
      description:
        "Expenses reads it with status=all, by each project's code. Below the viewer role: the projects the caller may log on or has, without rates and budgets.",
      parameters: [query("status", "active (the default), archived or all.", en("active", "archived", "all")), query("customer", "A customer's id.")],
      responses: { "200": ok(obj({ projects: arr(ref("Project")) })), "422": problem },
    }),
    post: op("editor", {
      operationId: "createProject",
      tags: ["Projects"],
      summary: "Add a project",
      description: "It starts with the file's tasks unless tasks are given; with no members, it is open to everyone.",
      requestBody: json(ProjectBody(["name"])),
      responses: { "201": ok(ref("Project"), "Added."), "404": problem, "409": problem, "422": problem },
    }),
  },
  "/api/v1/projects/{id}": {
    get: op("user", {
      operationId: "project",
      tags: ["Projects"],
      summary: "A project, its hours by person, task and month, and what Expenses says was spent on it",
      parameters: id("project's id or code"),
      responses: { "200": ok(ref("ProjectDetail")), "404": problem },
    }),
    patch: op("editor", {
      operationId: "updateProject",
      tags: ["Projects"],
      summary: "Change a project, its budget, rate or members",
      parameters: id("project's id or code"),
      requestBody: json(ProjectBody([])),
      responses: { "200": ok(ref("Project")), "404": problem, "409": problem, "422": problem },
    }),
    delete: op("editor", {
      operationId: "removeProject",
      tags: ["Projects"],
      summary: "Remove a project without time",
      parameters: id("project's id or code"),
      responses: { "204": noContent("Removed."), "404": problem, "409": problem },
    }),
  },
  "/api/v1/projects/{id}/tasks": {
    post: op("editor", {
      operationId: "addTask",
      tags: ["Projects"],
      summary: "Add a task to a project",
      parameters: id("project's id or code"),
      requestBody: json(obj({ name: str, billable: bool }, ["name"])),
      responses: { "201": ok(ref("Task"), "Added."), "404": problem, "409": problem, "422": problem },
    }),
  },
  "/api/v1/tasks/{id}": {
    patch: op("editor", {
      operationId: "updateTask",
      tags: ["Projects"],
      summary: "Rename, bill or archive a task",
      parameters: id("task's id"),
      requestBody: json(obj({ name: str, billable: bool, archived: bool }, [])),
      responses: { "200": ok(ref("Task")), "404": problem, "409": problem, "422": problem },
    }),
  },

  "/api/v1/reports/summary": {
    get: op("user", {
      operationId: "report",
      tags: ["Reports"],
      summary: "Hours grouped by project, customer, person, task or period",
      description: "Everyone's for viewers and up, with amounts; the caller's own otherwise.",
      parameters: [
        ...RANGE,
        query("by", "project (the default), customer, person, task, day, week or month.", en("project", "customer", "person", "task", "day", "week", "month")),
        query("person", "Someone's email."),
        query("project", "A project's id or code."),
        query("customer", "A customer's id."),
        query("billable", "true or false.", en("true", "false")),
        query("state", "approved for approved weeks only; all by default.", en("all", "approved")),
      ],
      responses: { "200": ok(ref("Report")), "404": problem, "422": problem },
    }),
  },
  "/api/v1/reports/overtime": {
    get: op("viewer", {
      operationId: "overtimeReport",
      tags: ["Reports"],
      summary: "Overtime and holiday work by person and month",
      parameters: [query("year", "YYYY; this year when left out.")],
      responses: { "200": ok(ref("Overtime")), "422": problem },
    }),
  },
  "/api/v1/exports/entries": {
    get: op("user", {
      operationId: "exportEntries",
      tags: ["Reports"],
      summary: "Entries as CSV",
      description: "Separated and with decimals as the file's exports say, UTF-8 with a byte order mark. Rates and amounts for viewers and up.",
      parameters: [...RANGE, query("person", "Someone's email."), query("project", "A project's id or code."), query("customer", "A customer's id.")],
      responses: { "200": { description: "The CSV.", content: { "text/csv": { schema: str } } }, "404": problem, "422": problem },
    }),
  },
  "/api/v1/imports": {
    post: op("user", {
      operationId: "importCsv",
      tags: ["Reports"],
      summary: "Import time from another tool's CSV",
      description:
        "Columns are found by their headers in English, Turkish or German: date, email, project (code or name), task, hours (1.5, 1,5, 1:30 or 01:30:00), note, billable. A member imports their own time; editors anyone's. A row imported before is skipped.",
      requestBody: json(obj({ csv: str, filename: str, dryRun: bool }, ["csv"])),
      responses: { "200": ok(ref("ImportResult")), "400": problem, "413": problem, "422": problem },
    }),
    get: op("viewer", { operationId: "imports", tags: ["Reports"], summary: "The last imports", responses: { "200": ok(ref("ImportList")) } }),
  },

  "/api/v1/locks": {
    get: op("viewer", {
      operationId: "months",
      tags: ["Months"],
      summary: "The last twelve months, locked or not, and their weeks",
      responses: { "200": ok(obj({ months: arr(ref("Month")) })) },
    }),
    post: op("editor", {
      operationId: "lockMonth",
      tags: ["Months"],
      summary: "Lock a month by hand",
      requestBody: json(obj({ month: str })),
      responses: { "200": ok(ref("Month")), "422": problem },
    }),
  },
  "/api/v1/locks/{month}": {
    delete: op("admin", {
      operationId: "unlockMonth",
      tags: ["Months"],
      summary: "Unlock a month",
      parameters: id("month, YYYY-MM", "month"),
      responses: { "204": noContent("Unlocked."), "404": problem, "422": problem },
    }),
  },
  "/api/v1/billing": {
    get: op("viewer", {
      operationId: "billing",
      tags: ["Billing"],
      summary: "Billable hours by customer: ready, waiting for approval and sent",
      parameters: [query("month", "YYYY-MM; this month when left out.")],
      responses: { "200": ok(ref("Billing")), "422": problem },
    }),
  },
  "/api/v1/billing/send": {
    post: op("editor", {
      operationId: "sendBilling",
      tags: ["Billing"],
      summary: "Send approved billable hours to Invoices",
      description: "One item an entry, each once (POST /api/v1/billable-items in Invoices). All months when month is left out.",
      requestBody: optJson(obj({ month: str, customers: arr(str) }, [])),
      responses: { "200": ok(ref("BillingSent")), "409": problem, "422": problem, "502": problem },
    }),
  },
  "/api/v1/payroll": {
    get: op("viewer", {
      operationId: "payroll",
      tags: ["Contracts"],
      summary: "For Payroll: approved hours, overtime and holiday work by person",
      description:
        "Each person's approved minutes in the month, the overtime of the weeks that end in it, work on public holidays, leave from HR, and what is not approved yet. Payroll locks the month when it has run it, with POST /api/v1/payroll/{month}/lock.",
      parameters: [query("month", "YYYY-MM; last month when left out.", { type: "string", examples: ["2026-10"] })],
      responses: { "200": ok(ref("Payroll")), "422": problem },
    }),
  },
  "/api/v1/payroll/{month}/lock": {
    post: op("editor", {
      operationId: "payrollLock",
      tags: ["Contracts"],
      summary: "For Payroll: lock the month it ran",
      description: "Nobody's time in the month changes after this; an admin can unlock it.",
      parameters: id("month, YYYY-MM", "month"),
      responses: { "200": ok(ref("Month")), "422": problem },
    }),
  },

  "/healthz": { get: pub({ operationId: "healthz", tags: ["Product"], summary: "Alive", responses: { "200": ok(ref("Status")) } }) },
  "/readyz": {
    get: pub({ operationId: "readyz", tags: ["Product"], summary: "Ready", responses: { "200": ok(ref("Status")), "503": ok(ref("Status"), "Not ready.") } }),
  },
  "/metrics": {
    get: pub({
      operationId: "metrics",
      tags: ["Product"],
      summary: "Prometheus metrics",
      responses: { "200": { description: "Metrics.", content: { "text/plain": { schema: str } } } },
    }),
  },
};

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const doc = {
  openapi: "3.1.0",
  info: {
    title: "OpenAsy Time",
    version,
    description:
      "Working hours and time by project and customer, from a timer or a weekly sheet, approved by managers, with the overtime rules time.yaml sets, locked months, budgets, reports and CSV. Time is whole minutes and money whole kuruş. Every member records their own time and approves the weeks of the people they manage; viewers read everything; editors run projects, customers, billing and locks; admins also manage members and tokens.",
    license: { name: "AGPL-3.0-only", identifier: "AGPL-3.0-only" },
  },
  servers: [{ url: "/" }],
  security: SECURE,
  paths,
  components: {
    securitySchemes: {
      session: { type: "apiKey", in: "cookie", name: "openasy_session" },
      apiToken: { type: "http", scheme: "bearer", description: "An API token made under Settings, API tokens." },
      adminToken: { type: "http", scheme: "bearer", description: "Tests only." },
    },
    responses: { Problem: { description: "A problem (RFC 9457).", content: { "application/problem+json": { schema: ref("Problem") } } } },
    schemas,
  },
};

export const OPENAPI = doc;
const text = JSON.stringify(doc, null, 2) + "\n";
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  writeFileSync(new URL("../openapi.json", import.meta.url), text);
  console.log("openapi.json written");
}
export const OPENAPI_TEXT = text;
