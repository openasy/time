// The rules that turn days of work into a week's overtime, and the calendar arithmetic around weeks and months. Pure
// functions over minutes and days, so the tests can check them without a database.
import type { Config, Limits } from "./config.ts";
import { addDays, DAY } from "./store.ts";

/** The day of the week, 0 for Monday to 6 for Sunday. */
export const weekday = (d: string) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;

/** The first day of the sheet a day is on, for a week that starts on `starts` (0 for Monday). */
export const weekOf = (d: string, starts: number) => addDays(d, -((weekday(d) - starts + 7) % 7));

/** The seven days of a week, from its first. */
export const daysOf = (week: string) => Array.from({ length: 7 }, (_, i) => addDays(week, i));

/** The first and last day of a month, YYYY-MM. */
export function monthRange(m: string): { from: string; to: string } {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, "0")}` };
}

/** The month before or after, YYYY-MM. */
export function addMonths(m: string, n: number): string {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, mo - 1 + n, 15));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The days from a to b, both included. */
export function range(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); t <= end && out.length < 800; t += DAY)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** A person's limits: their own in the file, else their department's, else everyone's. */
export function limitsFor(c: Config, email: string, department: string | null): Limits {
  return c.overtime.people[email] ?? (department ? c.overtime.departments[department] : undefined) ?? { weekly: c.overtime.weekly, daily: c.overtime.daily };
}

export interface WeekWork {
  /** Minutes worked on each day of the week, by date. */
  worked: Record<string, number>;
  /** Public holidays in the week: a full day, or only the afternoon (half). */
  holidays: Record<string, { half: boolean }>;
}

export interface WeekTotals {
  worked: number;
  /** Minutes worked on public holidays: paid at the holiday rate, and left out of the weekly limit. */
  holiday: number;
  overtime: number;
  /** How the overtime was found: over the weekly limit, or over the daily limit on the days that were. */
  by: "none" | "weekly" | "daily";
}

/**
 * A week's overtime: the work over the weekly limit, or the sum of each day's work over the daily limit, whichever
 * is more, so the same hour is never counted twice. Work on a full public holiday is counted apart; on a half holiday,
 * the afternoon's share (half the day's work) is.
 */
export function weekTotals(w: WeekWork, limits: Limits): WeekTotals {
  let worked = 0;
  let holiday = 0;
  let dailyOver = 0;
  for (const [d, m] of Object.entries(w.worked)) {
    worked += m;
    const h = w.holidays[d];
    const onHoliday = h ? (h.half ? Math.floor(m / 2) : m) : 0;
    holiday += onHoliday;
    if (limits.daily !== null) dailyOver += Math.max(0, m - onHoliday - limits.daily);
  }
  const weeklyOver = Math.max(0, worked - holiday - limits.weekly);
  const overtime = Math.max(weeklyOver, dailyOver);
  return { worked, holiday, overtime, by: overtime === 0 ? "none" : weeklyOver >= dailyOver ? "weekly" : "daily" };
}

/** The minutes a day is expected to hold: a working day's, less a holiday's share and the person's leave. */
export function expectedOn(c: Config, d: string, holiday: { half: boolean } | undefined, leave: number): number {
  if (!c.workingDays.includes(weekday(d))) return 0;
  const base = holiday ? (holiday.half ? Math.floor(c.dayMinutes / 2) : 0) : c.dayMinutes;
  return Math.max(0, base - leave);
}

/** The minutes a timer ran, rounded up to the file's round_to, and at most its max. */
export function timerMinutes(startedMs: number, stoppedMs: number, roundTo: number, maxMinutes: number): number {
  const raw = Math.max(1, Math.ceil((stoppedMs - startedMs) / 60_000));
  return Math.min(maxMinutes, Math.ceil(raw / roundTo) * roundTo);
}

/** Minutes as an hours amount Invoices takes: 150 is 2.5. */
export const hours = (m: number) => Math.round((m / 60) * 100) / 100;

/** Kuruş for minutes at a rate in kuruş an hour, rounded to the kuruş. */
export const amountOf = (m: number, rate: number) => Math.round((m * rate) / 60);

/** "1:30", "1.5", "1,5", "01:30:00", "90m" or "1h30m" as minutes; null when it is none of these. */
export function parseHours(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  let m = /^(\d{1,3}):([0-5]\d)(?::([0-5]\d))?$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]) + (Number(m[3] ?? 0) >= 30 ? 1 : 0);
  m = /^(\d{1,3})(?:[.,](\d{1,4}))?\s*h?$/.exec(s);
  if (m) return Math.round(Number(`${m[1]}.${m[2] ?? 0}`) * 60);
  m = /^(?:(\d{1,3})\s*h)?\s*(?:(\d{1,4})\s*m(?:in)?)?$/.exec(s);
  if (m && (m[1] || m[2])) return Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
  return null;
}
