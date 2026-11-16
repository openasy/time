// What the pages share: data loading with the session, formatting hours, money and days, and the state a week is in.
import { useAuth } from "@openasy/auth/react";
import { StatusBadge, type Tone } from "@openasy/ui";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, MfaSetupRequired, Unauthorized, type Budget, type WeekState } from "./api.ts";
import type { T } from "./i18n.ts";
import { viewerLocale } from "./i18n.ts";

/** Data loading with the session; when it ends, the sign-in screen comes back. */
export function useApi() {
  const { expired, refresh } = useAuth();
  return useCallback(
    async <R,>(path: string, init?: RequestInit): Promise<R> => {
      try {
        return await api<R>(path, init);
      } catch (err) {
        if (err instanceof Unauthorized) expired();
        if (err instanceof MfaSetupRequired) void refresh();
        throw err;
      }
    },
    [expired, refresh],
  );
}
export type Call = ReturnType<typeof useApi>;

/** Loads a path when it changes; `reload` loads it again. undefined while loading, null when it failed. */
export function useLoad<R>(call: Call, path: string | null) {
  const [data, setData] = useState<R | null>();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    void call<R>(path).then(
      (d) => live && setData(d),
      () => live && setData(null),
    );
    return () => {
      live = false;
    };
  }, [call, path, n]);
  return [data, () => setN((x) => x + 1), setData] as const;
}

export const post = (body?: unknown): RequestInit => ({ method: "POST", ...(body !== undefined && { body: JSON.stringify(body) }) });
export const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });
export const put = (body: unknown): RequestInit => ({ method: "PUT", body: JSON.stringify(body) });
export const del: RequestInit = { method: "DELETE" };

/** A status line after something was done, read out by screen readers. */
export function Notice({ children, tone = "success" }: { children: ReactNode; tone?: "success" | "danger" }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={`mb-2.5 rounded-md px-3 py-2 text-sm text-fg ${tone === "danger" ? "bg-danger-soft" : "bg-success-soft"}`}
    >
      {children}
    </div>
  );
}

export type Note = { text: string; tone?: "danger" } | null;

export function Code({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <pre aria-label={label} className="tm-code m-0 overflow-x-auto rounded-md bg-canvas px-2.5 py-2 font-mono text-2xs leading-relaxed text-fg">
      {children}
    </pre>
  );
}

// ---------------------------------------------------------------- formatting

/** Minutes as hours and minutes, the way timesheets write them: 450 is 7:30. */
export const hm = (m: number) => `${m < 0 ? "-" : ""}${Math.floor(Math.abs(m) / 60)}:${String(Math.abs(m) % 60).padStart(2, "0")}`;

/** Minutes as decimal hours in the viewer's language: 450 is 7.5 h, or 7,5 sa in Turkish. */
export const hours = (m: number, t: T, locale: string = viewerLocale()) =>
  t("units.hours", { value: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(m / 60) });

/** What a cell holds as typed: "7:30", "7.5", "7,5" or "450m"; null when it is none of these, 0 for empty. */
export function parseCell(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return 0;
  let m = /^(\d{1,2}):([0-5]\d)$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(s);
  if (m) return Math.round(Number(`${m[1]}.${m[2] ?? 0}`) * 60);
  m = /^(\d{1,4})\s*m$/.exec(s);
  if (m) return Number(m[1]);
  return null;
}

/** 150000 kuruş is "1,500.00 TL" in English and "1.500,00 TL" in Turkish. */
export const money = (kurus: number, locale: string = viewerLocale()) =>
  `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(kurus / 100)} TL`;

/** An amount as typed in TRY: "1500", "1.500,50" or "1,500.50"; null when it is not one. */
export function parseMoney(raw: string): number | null {
  let s = raw.replace(/\s|TL|TRY|₺/gi, "");
  if (!s) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  const dec = lastComma > lastDot ? (/,\d{1,2}$/.test(s) ? "," : null) : lastDot > lastComma ? (/\.\d{1,2}$/.test(s) ? "." : null) : null;
  s = dec === "," ? s.replace(/\./g, "").replace(",", ".") : dec === "." ? s.replace(/,/g, "") : s.replace(/[.,]/g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [w, f = ""] = s.split(".");
  return Number(w) * 100 + Number(f.padEnd(2, "0"));
}

export const num = (n: number, locale: string = viewerLocale(), digits = 1) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(n);
export const day = (d: string, locale: string = viewerLocale()) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const shortDay = (d: string, locale: string = viewerLocale()) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });
export const weekdayName = (d: string, locale: string = viewerLocale()) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { weekday: "short", timeZone: "UTC" });
export const monthName = (m: string, locale: string = viewerLocale()) =>
  new Date(`${m}-15T12:00:00Z`).toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" });
export const when = (iso: string, locale: string = viewerLocale()) =>
  new Date(iso).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** A week as people say it: 2 to 8 Nov 2026. */
export const weekName = (w: string, locale: string = viewerLocale()) => {
  const end = new Date(Date.parse(`${w}T12:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
  return `${shortDay(w, locale)} – ${day(end, locale)}`;
};

/** Today as YYYY-MM-DD in the browser's zone. */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The first and last day of a month, YYYY-MM. */
export function monthRange(m: string): { from: string; to: string } {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, "0")}` };
}

/** The last n months, newest first, as YYYY-MM. */
export function lastMonths(n: number, from = today()): string[] {
  const [y, m] = from.split("-").map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 15));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

/** A running timer's time, from when it started: 1:05:09. */
export function clock(startedAt: string, now = Date.now()) {
  const s = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- states

export const WEEK_TONE: Record<WeekState, Tone> = { open: "neutral", submitted: "warning", approved: "success", returned: "danger" };

export function WeekBadge({ state, t, reopened }: { state: WeekState; t: T; reopened?: boolean }) {
  return <StatusBadge tone={WEEK_TONE[state]}>{reopened && state === "open" ? t("state.reopened") : t(`state.${state}`)}</StatusBadge>;
}

export const BUDGET_TONE: Record<Budget["state"], Tone> = { none: "neutral", ok: "success", near: "warning", over: "danger" };

/** How much of a budget is used, as a bar. */
export function BudgetBar({ budget, label }: { budget: Budget; label: string }) {
  if (budget.used === null) return <span className="text-xs text-fg-muted">–</span>;
  const tone = BUDGET_TONE[budget.state];
  const color = tone === "danger" ? "bg-danger" : tone === "warning" ? "bg-warning" : "bg-success";
  return (
    <span className="flex min-w-24 items-center gap-2">
      <span
        role="meter"
        aria-label={label}
        aria-valuenow={Math.round(budget.used)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-subtle"
      >
        <span className={`absolute inset-y-0 start-0 rounded-full ${color}`} style={{ width: `${Math.min(100, budget.used)}%` }} />
      </span>
      <span className="font-mono text-2xs text-fg-muted">{Math.round(budget.used)}%</span>
    </span>
  );
}

/** A file input styled as a button. */
export function FileButton({ label, accept, onFile, icon }: { label: string; accept: string; onFile: (f: File) => void; icon: ReactNode }) {
  return (
    <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-sm font-medium text-fg hover:bg-subtle focus-within:outline focus-within:outline-2 focus-within:outline-offset-1">
      <span aria-hidden className="tm-icon">
        {icon}
      </span>
      {label}
      <input
        type="file"
        accept={accept}
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
    </label>
  );
}
