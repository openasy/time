// Prometheus text exposition, written by hand: a few lines, no client library needed.
const requests = new Map<string, number>();

export function countRequest(method: string, route: string, status: number) {
  const key = `method="${method}",route="${route}",status="${status}"`;
  requests.set(key, (requests.get(key) ?? 0) + 1);
}

export interface Gauges {
  /** People's weeks by state. */
  weeks: Record<string, number>;
  timers: number;
  /** Approved billable entries not yet sent to Invoices. */
  unbilled: number;
  lockedMonths: number;
  /** 1 when the last call to the link worked (or none was made), 0 when it failed. */
  links: Record<string, number>;
  counters: { entries: Map<string, number>; decisions: Map<string, number>; syncs: Map<string, number>; sent: Map<string, number> };
  /** 1 when the settings file on disk could not be applied and an older version is in use. */
  fileError: boolean;
}

export function renderMetrics(version: string, g: Gauges): string {
  const lines = [
    "# HELP openasy_build_info Build information.",
    "# TYPE openasy_build_info gauge",
    `openasy_build_info{product="time",version="${version}"} 1`,
    "# HELP openasy_http_requests_total HTTP requests handled.",
    "# TYPE openasy_http_requests_total counter",
    ...[...requests].map(([labels, n]) => `openasy_http_requests_total{${labels}} ${n}`),
    "# HELP openasy_time_weeks People's weeks, by state.",
    "# TYPE openasy_time_weeks gauge",
    ...["open", "submitted", "approved", "returned"].map((s) => `openasy_time_weeks{state="${s}"} ${g.weeks[s] ?? 0}`),
    "# HELP openasy_time_timers_running Timers running now.",
    "# TYPE openasy_time_timers_running gauge",
    `openasy_time_timers_running ${g.timers}`,
    "# HELP openasy_time_unbilled_entries Approved billable entries not yet sent to Invoices.",
    "# TYPE openasy_time_unbilled_entries gauge",
    `openasy_time_unbilled_entries ${g.unbilled}`,
    "# HELP openasy_time_locked_months Months locked.",
    "# TYPE openasy_time_locked_months gauge",
    `openasy_time_locked_months ${g.lockedMonths}`,
    "# HELP openasy_time_link_up 1 when the last call to HR, CRM, Invoices or Expenses worked.",
    "# TYPE openasy_time_link_up gauge",
    ...Object.entries(g.links).map(([k, v]) => `openasy_time_link_up{link="${k}"} ${v}`),
    "# HELP openasy_time_entries_total Entries written, by how.",
    "# TYPE openasy_time_entries_total counter",
    ...[...g.counters.entries].map(([k, n]) => `openasy_time_entries_total{source="${k}"} ${n}`),
    "# HELP openasy_time_decisions_total Weeks approved and sent back.",
    "# TYPE openasy_time_decisions_total counter",
    ...[...g.counters.decisions].map(([k, n]) => `openasy_time_decisions_total{result="${k}"} ${n}`),
    "# HELP openasy_time_syncs_total Reads of HR, CRM and Expenses, by result.",
    "# TYPE openasy_time_syncs_total counter",
    ...[...g.counters.syncs].map(([k, n]) => {
      const [link, result] = k.split(":");
      return `openasy_time_syncs_total{link="${link}",result="${result}"} ${n}`;
    }),
    "# HELP openasy_time_invoices_sent_total Entries sent to Invoices, and failed sends.",
    "# TYPE openasy_time_invoices_sent_total counter",
    ...[...g.counters.sent].map(([k, n]) => `openasy_time_invoices_sent_total{result="${k}"} ${n}`),
    "# HELP openasy_time_config_error 1 when the settings file could not be applied and its last good version is in use.",
    "# TYPE openasy_time_config_error gauge",
    `openasy_time_config_error ${g.fileError ? 1 : 0}`,
    "# HELP process_uptime_seconds Seconds since the process started.",
    "# TYPE process_uptime_seconds gauge",
    `process_uptime_seconds ${process.uptime().toFixed(0)}`,
  ];
  return lines.join("\n") + "\n";
}
