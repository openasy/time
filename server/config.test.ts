import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configWarnings, parseConfig, parseDuration, watchConfig } from "./config.ts";

describe("time.yaml", () => {
  it("reads the shipped file", () => {
    const c = parseConfig(readFileSync(new URL("../config/time.yaml", import.meta.url), "utf8"));
    expect(c.timeZone).toBe("Europe/Istanbul");
    expect(c.weekStarts).toBe(0);
    expect(c.workingDays).toEqual([0, 1, 2, 3, 4]);
    expect(c.dayMinutes).toBe(540);
    expect(c.timer).toEqual({ roundTo: 15, maxMinutes: 720 });
    expect(c.overtime).toMatchObject({
      weekly: 2700,
      daily: 660,
      rate: 150,
      holidayRate: 200,
      yearlyCap: 16200,
      departments: { support: { weekly: 2400, daily: 660 } },
    });
    expect(c.approvals).toEqual({ fallback: ["ops@example.com"], lateAfterDays: 3 });
    expect(c.lockAfterDays).toBe(10);
    expect(c.billing).toEqual({ currency: "TRY", rate: 150000, kdv: 20, people: { "emily@example.com": 180000 } });
    expect(c.tasks.at(-1)).toEqual({ name: "Internal", billable: false });
    expect(c.people[0]).toMatchObject({ email: "ali@example.com", manager: "emily@example.com", employeeId: "1042" });
    expect([c.hr, c.crm, c.invoices, c.expenses]).toEqual([null, null, null, null]);
  });

  it("starts from the law's defaults with an empty file", () => {
    const c = parseConfig("");
    expect(c.overtime).toMatchObject({ weekly: 45 * 60, daily: 11 * 60, rate: 150, yearlyCap: 270 * 60 });
    expect(c.lockAfterDays).toBeNull();
    expect(c.tasks.map((t) => t.name)).toEqual(["Development", "Meetings"]);
  });

  it("reads lengths of time", () => {
    expect([parseDuration("45h"), parseDuration("7.5h"), parseDuration("30m"), parseDuration("1h30m"), parseDuration(8), parseDuration("x")]).toEqual([
      2700,
      450,
      30,
      90,
      480,
      null,
    ]);
  });

  it("links take the name of the variable that holds the token, never the token", () => {
    const c = parseConfig(
      "hr: { url: http://hr:8080 }\ninvoices: { url: https://invoices.example.com, token: INV_TOKEN, send: approved }\ncrm: { url: http://crm:8080, projects: none }",
    );
    expect(c.hr).toEqual({ url: "http://hr:8080", token: "TIME_HR_TOKEN", everyMinutes: 15 });
    expect(c.invoices).toEqual({ url: "https://invoices.example.com", token: "INV_TOKEN", everyMinutes: 60, send: "approved" });
    expect(c.crm?.projects).toBe("none");
    expect(() => parseConfig("hr: { url: http://hr.example.com }")).toThrow(/https:\/\//);
    expect(() => parseConfig("hr: { url: http://hr:8080, token: s3cret-value }")).toThrow(/environment variable/);
  });

  it("names the field at fault", () => {
    expect(() => parseConfig("overtime: { weekly: 200h }")).toThrow("overtime.weekly is a length of time from 1h to 168h");
    expect(() => parseConfig("week: { working_days: [mon, funday] }")).toThrow("week.working_days[1]");
    expect(() => parseConfig("timer: { round_to: 7m }")).toThrow("timer.round_to divides an hour");
    expect(() => parseConfig("billing: { kdv: 18% }")).toThrow("billing.kdv is 0%, 1%, 10% or 20%.");
    expect(() => parseConfig('billing: { rate: "12.505" }')).toThrow("billing.rate is an amount");
    expect(() => parseConfig("people: { a@example.com: { department: nope } }")).toThrow("people.a@example.com.department: nope is not under departments.");
    expect(() => parseConfig("colour: blue")).toThrow("unknown colour");
    expect(() => parseConfig("tasks: [A, a]")).toThrow("tasks: each name once.");
  });

  it("warns about secrets not set and approvers who are not members", () => {
    const c = parseConfig("approvals: { fallback: [ops@example.com] }\nhr: { url: http://hr:8080 }\ninvoices: { url: http://invoices:8080 }");
    expect(configWarnings(c, {}, [])).toEqual([
      "hr: TIME_HR_TOKEN is not set, so people, managers and leave are not read from HR.",
      "invoices: TIME_INVOICES_TOKEN is not set, so billable hours are not sent to Invoices.",
      "approvals.fallback: ops@example.com is not a member of Time.",
      "billing.rate is not set: hours on projects without a rate of their own are sent to Invoices at 0.",
    ]);
  });

  it("keeps the last good file when a change has a mistake", () => {
    const dir = mkdtempSync(join(tmpdir(), "time-config-"));
    const path = join(dir, "time.yaml");
    writeFileSync(path, "overtime: { weekly: 40h }");
    const applied: number[] = [];
    const w = watchConfig(path, (c) => (applied.push(c.overtime.weekly), []), { everyMs: 60_000 });
    writeFileSync(path, "overtime: { weekly: lots }");
    w.read();
    expect(applied).toEqual([2400]);
    expect(w.state.error).toMatch(/overtime.weekly/);
    writeFileSync(path, "overtime: { weekly: 42h }");
    w.read();
    expect(applied).toEqual([2400, 2520]);
    expect(w.state.error).toBeNull();
    w.stop();
  });
});
