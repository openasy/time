import { describe, expect, it } from "vitest";
import { addMonths, amountOf, daysOf, hours, monthRange, parseHours, timerMinutes, weekday, weekOf, weekTotals } from "./rules.ts";

const H = 60;

describe("weeks and months", () => {
  it("finds a day's week for a week that starts on Monday, Sunday or Saturday", () => {
    expect(weekday("2026-11-02")).toBe(0);
    expect(weekday("2026-11-08")).toBe(6);
    expect(weekOf("2026-11-08", 0)).toBe("2026-11-02");
    expect(weekOf("2026-11-08", 6)).toBe("2026-11-08");
    expect(weekOf("2026-11-06", 5)).toBe("2026-10-31");
    expect(daysOf("2026-12-28").at(-1)).toBe("2027-01-03");
  });

  it("knows a month's days and its neighbours", () => {
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect([addMonths("2026-01", -1), addMonths("2026-12", 1)]).toEqual(["2025-12", "2027-01"]);
  });
});

describe("overtime", () => {
  const limits = { weekly: 45 * H, daily: 11 * H };
  const week = (...m: number[]) => Object.fromEntries(m.map((v, i) => [`2026-11-0${i + 2}`, v * H]));

  it("counts the work over the weekly limit", () => {
    expect(weekTotals({ worked: week(10, 10, 10, 10, 9), holidays: {} }, limits)).toEqual({ worked: 49 * H, holiday: 0, overtime: 4 * H, by: "weekly" });
  });

  it("or over the daily limit on each day, when that is more, so no hour counts twice", () => {
    expect(weekTotals({ worked: week(14, 3, 9, 9, 9), holidays: {} }, limits)).toEqual({ worked: 44 * H, holiday: 0, overtime: 3 * H, by: "daily" });
    expect(weekTotals({ worked: week(14, 14, 9, 9, 9), holidays: {} }, limits)).toMatchObject({ overtime: 10 * H, by: "weekly" });
    expect(weekTotals({ worked: week(14, 14), holidays: {} }, { weekly: 45 * H, daily: null })).toMatchObject({ overtime: 0, by: "none" });
  });

  it("leaves work on a public holiday out of the weekly limit, and half of it on a half day", () => {
    const t = weekTotals({ worked: week(10, 10, 10, 10, 10), holidays: { "2026-11-05": { half: false }, "2026-11-06": { half: true } } }, limits);
    expect(t).toEqual({ worked: 50 * H, holiday: 15 * H, overtime: 0, by: "none" });
  });
});

describe("hours", () => {
  it("rounds a timer up to round_to, at most max", () => {
    expect(timerMinutes(0, 52 * 60_000, 15, 600)).toBe(60);
    expect(timerMinutes(0, 61 * 60_000, 1, 600)).toBe(61);
    expect(timerMinutes(0, 20 * 3_600_000, 15, 600)).toBe(600);
    expect(timerMinutes(0, 10_000, 15, 600)).toBe(15);
  });

  it("reads hours as other tools write them", () => {
    expect(["1.5", "1,5", "1:30", "01:30:00", "90m", "1h30m", "2h", "8", "", "abc"].map(parseHours)).toEqual([90, 90, 90, 90, 90, 90, 120, 480, null, null]);
  });

  it("bills minutes at a rate an hour, to the kuruş", () => {
    expect(amountOf(150, 180000)).toBe(450000);
    expect(amountOf(10, 100001)).toBe(16667);
    expect(hours(150)).toBe(2.5);
    expect(hours(20)).toBe(0.33);
  });
});
