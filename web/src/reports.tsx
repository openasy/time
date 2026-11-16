// Reports by project, customer, person, task or period with overtime by person and month; billing for Invoices; the
// months and their locks; and import and export as CSV.
import {
  Badge,
  BarList,
  Button,
  Callout,
  Checkbox,
  DataTable,
  DonutChart,
  EmptyState,
  KpiCard,
  KpiGrid,
  PageHeader,
  Panel,
  SegmentedControl,
  SelectField,
  StatusBadge,
  Tabs,
  TextField,
  useLocalePreference,
} from "@openasy/ui";
import { useAuth } from "@openasy/auth/react";
import { ChartColumn, FileDown, FileUp, Lock, LockOpen, ReceiptText, Send } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import { ApiError, type Billing, type ImportResult, type Month, type Overtime, type Report, type ReportBy } from "./api.ts";
import { Code, FileButton, hm, lastMonths, money, monthName, monthRange, Notice, post, useLoad, weekName, when, type Note } from "./common.tsx";
import { useT } from "./i18n.ts";

const message = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : String(err));

type Period = "month" | "last" | "quarter" | "year";
function periodRange(p: Period, today: string) {
  const m = today.slice(0, 7);
  if (p === "month") return { from: `${m}-01`, to: today };
  if (p === "last") return monthRange(lastMonths(2, today)[1]!);
  if (p === "quarter") return { from: monthRange(lastMonths(3, today)[2]!).from, to: today };
  return { from: `${today.slice(0, 4)}-01-01`, to: today };
}

function SummaryReport({ call, me }: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [by, setBy] = useState<ReportBy>("project");
  const [period, setPeriod] = useState<Period>("month");
  const [approved, setApproved] = useState(false);
  const r = periodRange(period, me.today);
  const q = new URLSearchParams({ ...r, by, ...(approved && { state: "approved" }) });
  const [data] = useLoad<Report>(call, `/api/v1/reports/summary?${q}`);
  const label = (g: Report["groups"][number]) =>
    by === "month"
      ? monthName(g.name, locale)
      : by === "week"
        ? weekName(g.name, locale)
        : g.name || (by === "customer" ? t("reports.noCustomer") : t("reports.noTask"));
  return (
    <>
      <div className="mb-2.5 flex flex-wrap items-end gap-2">
        <SegmentedControl
          label={t("reports.period")}
          value={period}
          onChange={setPeriod}
          options={[
            { value: "month", label: t("reports.thisMonth") },
            { value: "last", label: t("reports.lastMonth") },
            { value: "quarter", label: t("reports.threeMonths") },
            { value: "year", label: t("reports.thisYear") },
          ]}
        />
        <Checkbox label={t("reports.approvedOnly")} checked={approved} onChange={(e) => setApproved(e.target.checked)} />
        <a className="ms-auto text-xs" href={`/api/v1/exports/entries?${new URLSearchParams(r)}`} download>
          {t("reports.downloadCsv")}
        </a>
      </div>
      {data === undefined ? (
        <p className="text-sm text-fg-muted">{t("loading")}</p>
      ) : data === null ? (
        <Callout tone="danger" title={t("loadFailed")} />
      ) : (
        <>
          <KpiGrid minWidth={170} className="mb-2.5">
            <KpiCard
              label={t("reports.hours")}
              value={hm(data.totals.minutes)}
              delta={{ label: t("reports.approvedHours", { hours: hm(data.totals.approvedMinutes) }), intent: "neutral" }}
            />
            <KpiCard
              label={t("week.billableHours")}
              value={hm(data.totals.billableMinutes)}
              delta={{
                label: data.totals.minutes ? t("week.share", { percent: Math.round((data.totals.billableMinutes / data.totals.minutes) * 100) }) : "–",
                intent: "neutral",
              }}
            />
            {can("viewer") && data.totals.amount !== null && <KpiCard label={t("reports.amount")} value={money(data.totals.amount, locale)} />}
          </KpiGrid>
          <div className="tm-side mb-2.5 grid gap-2.5">
            <Panel
              title={t(`reports.by.${by}`)}
              actions={
                <SegmentedControl
                  label={t("reports.groupBy")}
                  value={by}
                  onChange={setBy}
                  size="sm"
                  options={(["project", "customer", "person", "task", "week", "month"] as const).map((v) => ({ value: v, label: t(`reports.group.${v}`) }))}
                />
              }
            >
              {data.groups.length ? (
                <BarList
                  label={t(`reports.by.${by}`)}
                  items={data.groups.map((g) => ({ id: g.id ?? "none", label: label(g), value: g.minutes }))}
                  format={(v) => hm(v)}
                />
              ) : (
                <EmptyState icon={<ChartColumn />} title={t("reports.nothing")} />
              )}
            </Panel>
            <Panel title={t("reports.billableSplit")}>
              <DonutChart
                label={t("reports.billableSplit")}
                slices={[
                  { id: "billable", name: t("week.billable"), value: data.totals.billableMinutes },
                  { id: "other", name: t("week.notBillable"), value: data.totals.minutes - data.totals.billableMinutes },
                ]}
                format={(v) => hm(v)}
              />
            </Panel>
          </div>
          <Panel flush>
            <DataTable
              label={t("reports.table")}
              rows={data.groups}
              getRowId={(g) => g.id ?? "none"}
              minWidth={620}
              columns={[
                { id: "name", header: t(`reports.group.${by}`), cell: (g) => label(g) },
                { id: "hours", header: t("reports.hours"), align: "right", mono: true, sortValue: (g) => g.minutes, cell: (g) => hm(g.minutes) },
                { id: "billable", header: t("week.billable"), align: "right", mono: true, cell: (g) => hm(g.billableMinutes) },
                { id: "approved", header: t("state.approved"), align: "right", mono: true, cell: (g) => hm(g.approvedMinutes) },
                ...(data.totals.amount !== null
                  ? [
                      {
                        id: "amount",
                        header: t("reports.amount"),
                        align: "right" as const,
                        mono: true,
                        cell: (g: Report["groups"][number]) => money(g.amount ?? 0, locale),
                      },
                    ]
                  : []),
              ]}
            />
          </Panel>
        </>
      )}
    </>
  );
}

function OvertimeReport({ call, me }: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const year = me.today.slice(0, 4);
  const [data] = useLoad<Overtime>(call, `/api/v1/reports/overtime?year=${year}`);
  if (data === undefined) return <p className="text-sm text-fg-muted">{t("loading")}</p>;
  if (data === null) return <Callout tone="danger" title={t("loadFailed")} />;
  if (!data.people.length) return <EmptyState title={t("reports.noOvertime")} />;
  return (
    <>
      <p className="mb-2.5 text-xs text-fg-muted">{data.cap !== null ? t("reports.cap", { hours: hm(data.cap) }) : t("reports.noCap")}</p>
      <Panel flush>
        <DataTable
          label={t("reports.overtimeTable")}
          rows={data.people}
          getRowId={(p) => p.email}
          minWidth={Math.max(600, 220 + data.months.length * 70)}
          columns={[
            {
              id: "name",
              header: t("team.person"),
              cell: (p) => (
                <span className="flex items-center gap-1.5">
                  {p.name}
                  {p.overCap && <Badge tone="danger">{t("reports.overCap")}</Badge>}
                </span>
              ),
            },
            ...data.months.map((m) => ({
              id: m,
              header: new Date(`${m}-15T12:00:00Z`).toLocaleDateString(locale, { month: "short", timeZone: "UTC" }),
              align: "right" as const,
              mono: true,
              cell: (p: Overtime["people"][number]) => {
                const x = p.months.find((y) => y.month === m)!;
                return x.overtime || x.pending ? (
                  <span title={x.pending ? t("reports.pending", { hours: hm(x.pending) }) : undefined}>
                    {hm(x.overtime)}
                    {x.pending ? <span className="text-fg-muted">+{hm(x.pending)}</span> : null}
                  </span>
                ) : (
                  "–"
                );
              },
            })),
            { id: "total", header: t("reports.total"), align: "right", mono: true, sortValue: (p) => p.total, cell: (p) => <strong>{hm(p.total)}</strong> },
          ]}
        />
      </Panel>
    </>
  );
}

export function ReportsPage(ctx: Ctx) {
  const t = useT();
  const { can } = useAuth();
  const [tab, setTab] = useState<"summary" | "overtime">("summary");
  return (
    <>
      <PageHeader title={t("reports.title")} description={t("reports.description")} />
      {can("viewer") && (
        <Tabs
          label={t("reports.title")}
          value={tab}
          onChange={setTab}
          className="mb-2.5"
          items={[
            { value: "summary", label: t("reports.summary") },
            { value: "overtime", label: t("reports.overtime") },
          ]}
        />
      )}
      {tab === "summary" ? <SummaryReport {...ctx} /> : <OvertimeReport {...ctx} />}
    </>
  );
}

export function BillingPage({ call, me, onChanged }: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const months = lastMonths(6, me.today);
  const [month, setMonth] = useState(months[0]!);
  const [data, reload] = useLoad<Billing>(call, `/api/v1/billing?month=${month}`);
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  if (data === undefined) return <PageHeader title={t("billing.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("billing.title")} description={t("loadFailed")} />;
  const ready = data.customers.reduce((n, c) => n + c.ready.amount, 0);
  const send = async (customers?: string[]) => {
    setBusy(true);
    try {
      const r = await call<{ sent: number; skipped: number }>("/api/v1/billing/send", post({ month, ...(customers && { customers }) }));
      setNote({ text: r.skipped ? t("billing.sentSkipped", { count: r.sent, skipped: r.skipped }) : t("billing.sent", { count: r.sent }) });
      reload();
      onChanged();
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title={t("billing.title")}
        description={t("billing.description", { kdv: data.kdv })}
        actions={
          can("editor") &&
          data.linked && (
            <Button variant="primary" icon={<Send />} disabled={busy || ready === 0} onClick={() => void send()}>
              {t("billing.sendAll", { amount: money(ready, locale) })}
            </Button>
          )
        }
      />
      <div className="mb-2.5 w-56">
        <SelectField
          label={t("billing.month")}
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          options={months.map((m) => ({ value: m, label: monthName(m, locale) }))}
        />
      </div>
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {!data.linked && (
        <Callout tone="info" title={t("billing.notLinked")} className="mb-2.5">
          <Code>{`invoices: { url: http://invoices:8080, token: TIME_INVOICES_TOKEN, send: manual }`}</Code>
        </Callout>
      )}
      {data.auto && <Callout tone="info" title={t("billing.auto")} className="mb-2.5" />}
      <KpiGrid minWidth={170} className="mb-2.5">
        <KpiCard
          label={t("billing.ready")}
          value={money(ready, locale)}
          delta={{ label: hm(data.customers.reduce((n, c) => n + c.ready.minutes, 0)), intent: "neutral" }}
        />
        <KpiCard
          label={t("billing.waiting")}
          value={money(
            data.customers.reduce((n, c) => n + c.waiting.amount, 0),
            locale,
          )}
          tone="warning"
          delta={{ label: hm(data.customers.reduce((n, c) => n + c.waiting.minutes, 0)), intent: "neutral" }}
        />
        <KpiCard
          label={t("billing.sentTotal")}
          value={money(
            data.customers.reduce((n, c) => n + c.sent.amount, 0),
            locale,
          )}
        />
      </KpiGrid>
      {data.customers.length === 0 ? (
        <EmptyState icon={<ReceiptText />} title={t("billing.nothing")}>
          {t("billing.nothingDetail")}
        </EmptyState>
      ) : (
        <Panel flush>
          <DataTable
            label={t("billing.byCustomer")}
            rows={data.customers}
            getRowId={(c) => c.customer?.id ?? "none"}
            minWidth={860}
            columns={[
              {
                id: "customer",
                header: t("projects.customer"),
                cell: (c) => (
                  <span className="flex flex-col">
                    <span className="text-sm text-fg">{c.customer?.name ?? t("billing.noCustomer")}</span>
                    <span className="text-2xs text-fg-muted">{c.projects.map((p) => p.name).join(", ")}</span>
                  </span>
                ),
              },
              { id: "ready", header: t("billing.ready"), align: "right", mono: true, cell: (c) => `${money(c.ready.amount, locale)} · ${hm(c.ready.minutes)}` },
              {
                id: "waiting",
                header: t("billing.waiting"),
                align: "right",
                mono: true,
                cell: (c) => (c.waiting.minutes ? `${money(c.waiting.amount, locale)} · ${hm(c.waiting.minutes)}` : "–"),
              },
              { id: "sent", header: t("billing.sentTotal"), align: "right", mono: true, cell: (c) => (c.sent.minutes ? money(c.sent.amount, locale) : "–") },
              {
                id: "action",
                header: "",
                align: "right",
                cell: (c) =>
                  !c.customer ? (
                    <StatusBadge tone="warning">{t("billing.setCustomer")}</StatusBadge>
                  ) : !c.customer.invoiceable ? (
                    <StatusBadge tone="warning">{t("customers.notReady")}</StatusBadge>
                  ) : can("editor") && data.linked && c.ready.minutes > 0 ? (
                    <Button size="xs" disabled={busy} onClick={() => void send([c.customer!.id])}>
                      {t("billing.send")}
                    </Button>
                  ) : null,
              },
            ]}
          />
        </Panel>
      )}
    </>
  );
}

const LOCK_TONE = { payroll: "success", manual: "info", auto: "neutral" } as const;

export function MonthsPage({ call }: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [data, reload] = useLoad<{ months: Month[] }>(call, "/api/v1/locks");
  const [note, setNote] = useState<Note>(null);
  if (data === undefined) return <PageHeader title={t("months.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("months.title")} description={t("loadFailed")} />;
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      setNote({ text: done });
      reload();
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    }
  };
  return (
    <>
      <PageHeader title={t("months.title")} description={t("months.description")} />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <Panel flush>
        <DataTable
          label={t("months.title")}
          rows={data.months}
          getRowId={(m) => m.month}
          minWidth={760}
          columns={[
            { id: "month", header: t("months.month"), cell: (m) => monthName(m.month, locale) },
            { id: "hours", header: t("reports.hours"), align: "right", mono: true, cell: (m) => hm(m.minutes) },
            {
              id: "weeks",
              header: t("months.weeks"),
              cell: (m) => (
                <span className="flex flex-wrap gap-1">
                  {m.weeks.approved > 0 && <Badge tone="success">{t("months.approved", { count: m.weeks.approved })}</Badge>}
                  {m.weeks.submitted > 0 && <Badge tone="warning">{t("months.submitted", { count: m.weeks.submitted })}</Badge>}
                  {m.weeks.open > 0 && <Badge tone="neutral">{t("months.open", { count: m.weeks.open })}</Badge>}
                  {m.minutes === 0 && <span className="text-xs text-fg-muted">–</span>}
                </span>
              ),
            },
            {
              id: "lock",
              header: t("months.lock"),
              cell: (m) =>
                m.locked ? (
                  <span className="flex flex-col">
                    <StatusBadge tone={LOCK_TONE[m.locked.reason]}>{t(`months.reason.${m.locked.reason}`)}</StatusBadge>
                    <span className="text-2xs text-fg-muted">
                      {m.locked.by}, {when(m.locked.at, locale)}
                    </span>
                  </span>
                ) : (
                  <span className="text-xs text-fg-muted">{t("months.unlocked")}</span>
                ),
            },
            {
              id: "action",
              header: "",
              align: "right",
              cell: (m) =>
                m.locked
                  ? can("admin") && (
                      <Button
                        size="xs"
                        variant="ghost"
                        icon={<LockOpen />}
                        onClick={() =>
                          void act(() => call(`/api/v1/locks/${m.month}`, { method: "DELETE" }), t("months.unlockedNow", { month: monthName(m.month, locale) }))
                        }
                      >
                        {t("months.unlock")}
                      </Button>
                    )
                  : can("editor") && (
                      <Button
                        size="xs"
                        icon={<Lock />}
                        onClick={() =>
                          void act(() => call("/api/v1/locks", post({ month: m.month })), t("months.lockedNow", { month: monthName(m.month, locale) }))
                        }
                      >
                        {t("months.lockIt")}
                      </Button>
                    ),
            },
          ]}
        />
      </Panel>
    </>
  );
}

export function TransferPage({ call, me, onChanged }: Ctx) {
  const t = useT();
  const { can } = useAuth();
  const [range, setRange] = useState(monthRange(me.today.slice(0, 7)));
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [imports, reload] = useLoad<{
    imports: Array<{ id: string; filename: string | null; by: string; at: string; added: number; duplicates: number; skipped: number }>;
  }>(call, can("viewer") ? "/api/v1/imports" : null);
  const send = async (dryRun: boolean) => {
    if (!file) return;
    try {
      const r = await call<ImportResult>("/api/v1/imports", post({ csv: file.csv, filename: file.name, dryRun }));
      setResult(r);
      if (!dryRun) {
        setNote({ text: t("transfer.imported", { count: r.added, duplicates: r.duplicates, skipped: r.skipped }) });
        setFile(null);
        reload();
        onChanged();
      }
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    }
  };
  return (
    <>
      <PageHeader title={t("transfer.title")} description={t("transfer.description")} />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <div className="tm-halves grid gap-2.5">
        <Panel title={t("transfer.export")} description={t("transfer.exportDetail")} aria-label={t("transfer.export")}>
          <div className="tm-form2 mb-2.5 grid gap-2.5">
            <TextField label={t("transfer.from")} type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
            <TextField label={t("transfer.to")} type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
          </div>
          <a className="inline-flex items-center gap-1.5 text-sm" href={`/api/v1/exports/entries?${new URLSearchParams(range)}`} download>
            <FileDown className="size-3.5" aria-hidden />
            {t("transfer.download", { name: `time-${range.from}-to-${range.to}.csv` })}
          </a>
        </Panel>
        <Panel
          title={t("transfer.import")}
          description={can("editor") ? t("transfer.importDetailEditor") : t("transfer.importDetail")}
          aria-label={t("transfer.import")}
        >
          <div className="mb-2.5 flex flex-wrap items-center gap-2">
            <FileButton
              label={file ? file.name : t("transfer.choose")}
              accept=".csv,text/csv"
              icon={<FileUp />}
              onFile={async (f) => {
                setResult(null);
                setNote(null);
                setFile({ name: f.name, csv: await f.text() });
              }}
            />
            <Button disabled={!file} onClick={() => void send(true)}>
              {t("transfer.check")}
            </Button>
            <Button variant="primary" disabled={!file || !result || result.added === 0} onClick={() => void send(false)}>
              {t("transfer.importIt", { count: result?.added ?? 0 })}
            </Button>
          </div>
          {result && (
            <div aria-label={t("transfer.preview")} className="text-xs">
              <p className="mb-1 text-fg">{t("transfer.wouldAdd", { count: result.added, duplicates: result.duplicates, skipped: result.skipped })}</p>
              {result.errors.length > 0 && (
                <ul className="tm-list flex flex-col gap-0.5 text-danger-text">
                  {result.errors.map((e) => (
                    <li key={e.line}>{t("transfer.line", { line: e.line, message: e.message })}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <Code label={t("transfer.columns")}>{`date;email;project;task;hours;note;billable
2026-11-02;ali@example.com;acme-rollout;Development;1,5;Wireframes;yes`}</Code>
        </Panel>
      </div>
      {imports && imports.imports.length > 0 && (
        <Panel title={t("transfer.last")} flush className="mt-2.5">
          <DataTable
            label={t("transfer.last")}
            rows={imports.imports}
            getRowId={(i) => i.id}
            minWidth={600}
            columns={[
              { id: "file", header: t("transfer.file"), cell: (i) => i.filename ?? "–" },
              { id: "by", header: t("transfer.by"), cell: (i) => `${i.by}, ${when(i.at)}` },
              { id: "added", header: t("transfer.added"), align: "right", mono: true, cell: (i) => i.added },
              { id: "dupes", header: t("transfer.duplicates"), align: "right", mono: true, cell: (i) => i.duplicates },
              { id: "skipped", header: t("transfer.skipped"), align: "right", mono: true, cell: (i) => i.skipped },
            ]}
          />
        </Panel>
      )}
    </>
  );
}
