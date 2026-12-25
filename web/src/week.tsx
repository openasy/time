// My week: the timer, and the week's sheet with a row a project and task and a column a day, leave and holidays from
// HR on their days, the totals against what the week expects, overtime, and sending the week for approval.
import { Button, Callout, IconButton, KpiCard, KpiGrid, navigate, PageHeader, Panel, SelectField, TextField, useLocalePreference } from "@openasy/ui";
import { ChevronLeft, ChevronRight, Plus, Send, Square, Trash2, Undo2, Play, Copy } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Ctx } from "./App.tsx";
import { ApiError, type Day, type Project, type ProjectRef, type Ref, type Sheet, type Summary } from "./api.ts";
import { clock, hm, hours, Notice, parseCell, post, put, shortDay, useLoad, WeekBadge, weekdayName, weekName, when, type Note } from "./common.tsx";
import { useT, type T } from "./i18n.ts";

const message = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : String(err));

/** The timer: what runs now and since when, or a project and task to start one on. */
export function TimerBar({
  call,
  projects,
  summary,
  onChanged,
}: {
  call: Ctx["call"];
  projects: Project[];
  summary: Summary | undefined;
  onChanged: () => void;
}) {
  const t = useT();
  const running = summary?.timer ?? null;
  const loggable = projects.filter((p) => p.canLog);
  const [project, setProject] = useState(loggable[0]?.id ?? "");
  const [task, setTask] = useState("");
  const [note, setNote] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  useEffect(() => {
    if (!project && loggable[0]) setProject(loggable[0].id);
  }, [project, loggable]);
  const tasks = (projects.find((p) => p.id === project)?.tasks ?? []).filter((x) => !x.archived);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title={t("timer.title")} aria-label={t("timer.title")} className="mb-2.5">
      {error && <Notice tone="danger">{error}</Notice>}
      {running ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-2xl text-fg" role="timer" aria-label={t("timer.running")}>
            {clock(running.startedAt, now)}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium text-fg">{[running.project.name, running.task?.name].filter(Boolean).join(" · ")}</span>
            <span className="truncate text-xs text-fg-muted">{running.note ?? t("timer.since", { when: when(running.startedAt) })}</span>
          </span>
          <Button variant="primary" icon={<Square />} disabled={busy} onClick={() => void act(() => call("/api/v1/timer/stop", post()))}>
            {t("timer.stop")}
          </Button>
          <IconButton label={t("timer.discard")} disabled={busy} onClick={() => void act(() => call("/api/v1/timer", { method: "DELETE" }))}>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
      ) : loggable.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("timer.noProjects")}</p>
      ) : (
        <form
          className="tm-timer grid items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => call("/api/v1/timer", post({ project, task: task || null, note: note || null })));
            setNote("");
          }}
        >
          <SelectField
            label={t("timer.project")}
            value={project}
            onChange={(e) => (setProject(e.target.value), setTask(""))}
            options={loggable.map((p) => ({ value: p.id, label: p.customer ? `${p.name} (${p.customer.name})` : p.name }))}
          />
          <SelectField
            label={t("timer.task")}
            value={task}
            onChange={(e) => setTask(e.target.value)}
            options={[{ value: "", label: t("timer.noTask") }, ...tasks.map((x) => ({ value: x.id, label: x.name }))]}
          />
          <TextField label={t("timer.note")} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          <Button type="submit" variant="primary" icon={<Play />} disabled={busy || !project}>
            {t("timer.start")}
          </Button>
        </form>
      )}
    </Panel>
  );
}

type Row = { project: ProjectRef; task: Ref | null; billable: boolean; minutes: number[] };
const rowKey = (r: { project: ProjectRef; task: Ref | null }) => `${r.project.id}:${r.task?.id ?? ""}`;

function DayHead({ d, shown, t, locale }: { d: Day; shown: boolean; t: T; locale: string }) {
  const marks: ReactNode[] = [];
  if (d.holiday) marks.push(<span key="h">{d.holiday.name[locale as "en"] ?? d.holiday.name.en}</span>);
  if (d.leave) marks.push(<span key="l">{d.leave.name?.[locale as "en"] ?? t("week.leave")}</span>);
  return (
    <th scope="col" data-off={!shown || undefined} className={`px-1.5 py-1.5 text-center text-2xs font-medium ${d.working ? "text-fg" : "text-fg-muted"}`}>
      <span className="block">{weekdayName(d.date, locale)}</span>
      <span className="block font-normal text-fg-muted">{shortDay(d.date, locale)}</span>
      {marks.length > 0 && <span className="block truncate font-normal text-warning-text">{marks}</span>}
    </th>
  );
}

/** One cell of the sheet: hours as typed, saved when the field is left. */
function Cell({ value, label, disabled, onSave }: { value: number; label: string; disabled: boolean; onSave: (m: number) => Promise<boolean> }) {
  const [text, setText] = useState(value ? hm(value) : "");
  const [bad, setBad] = useState(false);
  useEffect(() => setText(value ? hm(value) : ""), [value]);
  if (disabled) return <span className="block text-center font-mono text-xs text-fg">{value ? hm(value) : ""}</span>;
  return (
    <input
      aria-label={label}
      aria-invalid={bad || undefined}
      inputMode="decimal"
      value={text}
      placeholder="0:00"
      onChange={(e) => (setText(e.target.value), setBad(false))}
      onBlur={async () => {
        const m = parseCell(text);
        if (m === null || m > 1440) return setBad(true);
        if (m === value) return setText(m ? hm(m) : "");
        if (!(await onSave(m))) setText(value ? hm(value) : "");
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      className={`tm-cell h-7 w-full rounded border bg-surface px-1 text-center font-mono text-xs text-fg ${bad ? "border-danger" : "border-line"}`}
    />
  );
}

/** The week as a table: a row a project and task, a column a day, then each day's leave, total and expected hours. */
export function SheetTable({
  sheet,
  today,
  rows,
  editable,
  onCell,
  t,
}: {
  sheet: Sheet;
  today?: string;
  rows: Row[];
  editable: boolean;
  onCell?: (r: Row, day: Day, m: number) => Promise<boolean>;
  t: T;
}) {
  const [locale] = useLocalePreference();
  const label = t("week.sheet");
  // A phone shows one day of the sheet at a time, today first; a wider screen shows the whole week.
  const [picked, setPicked] = useState<string | null>(null);
  const off = (d: Day) => (d.date === shown ? undefined : true);
  const shown = sheet.days.find((d) => d.date === (picked ?? today))?.date ?? sheet.days[0]?.date;
  return (
    <div className="overflow-x-auto">
      <div role="group" aria-label={t("week.day")} className="tm-days border-b border-line px-2 py-2">
        {sheet.days.map((d) => (
          <button
            key={d.date}
            type="button"
            aria-pressed={d.date === shown}
            onClick={() => setPicked(d.date)}
            className={`flex flex-col items-center rounded border px-0.5 py-1 text-2xs ${d.date === shown ? "border-accent text-fg" : "border-line text-fg-muted"}`}
          >
            <span className="font-medium">{weekdayName(d.date, locale)}</span>
            <span className="font-mono">{d.minutes ? hm(d.minutes) : "–"}</span>
          </button>
        ))}
      </div>
      <table aria-label={label} className="tm-sheet w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-line">
            <th scope="col" className="px-2 py-1.5 text-start text-2xs font-medium text-fg-muted">
              {t("week.projectTask")}
            </th>
            {sheet.days.map((d) => (
              <DayHead key={d.date} d={d} shown={d.date === shown} t={t} locale={locale} />
            ))}
            <th scope="col" className="px-2 py-1.5 text-end text-2xs font-medium text-fg-muted">
              {t("week.total")}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={9} className="px-2 py-4 text-center text-xs text-fg-muted">
                {t("week.noRows")}
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={rowKey(r)} className="border-b border-line">
              <th scope="row" className="px-2 py-1 text-start font-normal">
                <span className="block truncate text-sm text-fg">{r.project.name}</span>
                <span className="block truncate text-2xs text-fg-muted">
                  {[r.task?.name, r.billable ? t("week.billable") : t("week.notBillable")].filter(Boolean).join(" · ")}
                </span>
              </th>
              {sheet.days.map((d, i) => (
                <td key={d.date} data-off={off(d)} className="px-0.5 py-1">
                  <Cell
                    value={r.minutes[i] ?? 0}
                    label={t("week.cell", {
                      project: r.project.name,
                      task: r.task?.name ?? "",
                      day: `${weekdayName(d.date, locale)} ${shortDay(d.date, locale)}`,
                    })}
                    disabled={!editable || d.locked}
                    onSave={(m) => onCell?.(r, d, m) ?? Promise.resolve(false)}
                  />
                </td>
              ))}
              <td className="px-2 py-1 text-end font-mono text-xs text-fg">{hm(r.minutes.reduce((a, b) => a + b, 0))}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          {sheet.days.some((d) => d.leave || d.holiday) && (
            <tr className="border-b border-line text-fg-muted">
              <th scope="row" className="px-2 py-1 text-start text-2xs font-normal">
                {t("week.leaveRow")}
              </th>
              {sheet.days.map((d) => (
                <td key={d.date} data-off={off(d)} className="px-1 py-1 text-center font-mono text-2xs">
                  {d.leave ? hm(d.leave.minutes) : d.holiday ? t("week.holidayShort") : ""}
                </td>
              ))}
              <td className="px-2 py-1 text-end font-mono text-2xs">{sheet.totals.leave ? hm(sheet.totals.leave) : ""}</td>
            </tr>
          )}
          <tr className="font-medium">
            <th scope="row" className="px-2 py-1.5 text-start text-xs">
              {t("week.total")}
            </th>
            {sheet.days.map((d) => (
              <td
                key={d.date}
                data-off={off(d)}
                className={`px-1 py-1.5 text-center font-mono text-xs ${d.expected && d.minutes > d.expected ? "text-warning-text" : "text-fg"}`}
              >
                {hm(d.minutes)}
              </td>
            ))}
            <td className="px-2 py-1.5 text-end font-mono text-xs text-fg">{hm(sheet.totals.minutes)}</td>
          </tr>
          <tr className="text-fg-muted">
            <th scope="row" className="px-2 py-1 text-start text-2xs font-normal">
              {t("week.expected")}
            </th>
            {sheet.days.map((d) => (
              <td key={d.date} data-off={off(d)} className="px-1 py-1 text-center font-mono text-2xs">
                {d.expected ? hm(d.expected) : "–"}
              </td>
            ))}
            <td className="px-2 py-1 text-end font-mono text-2xs">{hm(sheet.totals.expected)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function WeekKpis({ sheet, t }: { sheet: Sheet; t: T }) {
  const s = sheet.totals;
  return (
    <KpiGrid minWidth={160} className="mb-2.5">
      <KpiCard label={t("week.worked")} value={hm(s.minutes)} delta={{ label: t("week.ofExpected", { hours: hm(s.expected) }), intent: "neutral" }} />
      <KpiCard
        label={t("week.billableHours")}
        value={hm(s.billableMinutes)}
        delta={{ label: s.minutes ? t("week.share", { percent: Math.round((s.billableMinutes / s.minutes) * 100) }) : "–", intent: "neutral" }}
      />
      <KpiCard
        label={t("week.overtime")}
        value={hm(s.overtime)}
        tone={s.overtime ? "warning" : undefined}
        delta={{ label: s.overtime ? t(`week.overtimeBy.${s.overtimeBy}`) : t("week.noOvertime"), intent: "neutral" }}
      />
      <KpiCard
        label={t("week.leaveAndHolidays")}
        value={hm(s.leave)}
        delta={{ label: s.holiday ? t("week.holidayWork", { hours: hm(s.holiday) }) : t("week.fromHr"), intent: "neutral" }}
      />
    </KpiGrid>
  );
}

export function History({ sheet, t }: { sheet: Sheet; t: T }) {
  const [locale] = useLocalePreference();
  if (!sheet.history.length) return null;
  return (
    <Panel title={t("week.history")} aria-label={t("week.history")}>
      <ol className="tm-list flex flex-col gap-1.5 text-xs">
        {sheet.history.map((h, i) => (
          <li key={i} className="flex flex-wrap gap-x-2">
            <span className="text-fg-muted">{when(h.at, locale)}</span>
            <span className="text-fg">{t(`history.${h.action as "submitted"}`, { name: h.by })}</span>
            {h.text && <span className="text-fg-muted">{h.action === "submitted" ? t("history.to", { name: h.text }) : h.text}</span>}
          </li>
        ))}
      </ol>
    </Panel>
  );
}

const rowsOf = (sheet: Sheet, added: Array<{ project: ProjectRef; task: Ref | null }>, projects: Project[]): Row[] => {
  const have = new Set(sheet.rows.map(rowKey));
  const extra = added
    .filter((a) => !have.has(rowKey(a)))
    .map((a) => {
      const p = projects.find((x) => x.id === a.project.id);
      const task = p?.tasks.find((x) => x.id === a.task?.id);
      return { ...a, billable: !!p?.billable && (task ? task.billable : true), minutes: [0, 0, 0, 0, 0, 0, 0] };
    });
  return [...sheet.rows, ...extra];
};

export function WeekPage({ call, me, projects, summary, onChanged, day }: Ctx & { day: string | null }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [sheet, reload, setSheet] = useLoad<Sheet>(call, `/api/v1/weeks/${day ?? me.today}`);
  const [added, setAdded] = useState<Array<{ project: ProjectRef; task: Ref | null }>>([]);
  const [pick, setPick] = useState({ project: "", task: "" });
  const [note, setNote] = useState<Note>(null);
  const loggable = projects.filter((p) => p.canLog);

  if (sheet === undefined) return <PageHeader title={t("week.title")} description={t("loading")} />;
  if (sheet === null)
    return (
      <>
        <PageHeader title={t("week.title")} />
        <Callout tone="danger" title={t("loadFailed")}>
          <Button size="sm" onClick={reload}>
            {t("common.retry")}
          </Button>
        </Callout>
      </>
    );

  const rows = rowsOf(sheet, added, projects);
  const onCell = async (r: Row, d: Day, m: number) => {
    try {
      setSheet(await call<Sheet>(`/api/v1/weeks/${sheet.week}/cells`, put({ project: r.project.id, task: r.task?.id ?? null, date: d.date, minutes: m })));
      setNote(null);
      onChanged();
      return true;
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
      return false;
    }
  };
  const act = async (path: string, done: string) => {
    try {
      setSheet(await call<Sheet>(path, post()));
      setNote({ text: done });
      onChanged();
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    }
  };
  const pickProject = loggable.find((p) => p.id === pick.project);
  const thisWeek = sheet.days.some((d) => d.date === me.today);

  return (
    <>
      <PageHeader
        title={t("week.title")}
        description={weekName(sheet.week, locale)}
        meta={<WeekBadge state={sheet.state} reopened={sheet.reopened} t={t} />}
        actions={
          <span className="flex flex-wrap items-center gap-1.5">
            <IconButton label={t("week.previous")} onClick={() => navigate(`/week/${sheet.previous}`)}>
              <ChevronLeft className="size-3.5" />
            </IconButton>
            {!thisWeek && (
              <Button size="sm" onClick={() => navigate("/week")}>
                {t("week.thisWeek")}
              </Button>
            )}
            <IconButton label={t("week.next")} onClick={() => navigate(`/week/${sheet.next}`)}>
              <ChevronRight className="size-3.5" />
            </IconButton>
          </span>
        }
      />
      {thisWeek && (
        <TimerBar
          call={call}
          projects={projects}
          summary={summary}
          onChanged={() => {
            // A stopped timer's entry lands on the sheet.
            reload();
            onChanged();
          }}
        />
      )}
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {sheet.state === "returned" && sheet.comment && (
        <Callout tone="danger" title={t("week.returned")} className="mb-2.5">
          {sheet.comment}
        </Callout>
      )}
      {sheet.reopened && sheet.state === "open" && <Callout tone="warning" title={t("week.reopened")} className="mb-2.5" />}
      {sheet.days.every((d) => d.locked) && <Callout tone="info" title={t("week.locked")} className="mb-2.5" />}
      <WeekKpis sheet={sheet} t={t} />
      <Panel
        title={t("week.sheet")}
        description={sheet.approver ? t("week.approver", { name: sheet.approver.name }) : t("week.approverEditors")}
        flush
        className="mb-2.5"
        actions={
          <span className="flex flex-wrap gap-1.5">
            {sheet.canWithdraw && (
              <Button size="sm" icon={<Undo2 />} onClick={() => void act(`/api/v1/weeks/${sheet.week}/withdraw`, t("week.withdrawn"))}>
                {t("week.withdraw")}
              </Button>
            )}
            {sheet.canSubmit && (
              <Button
                size="sm"
                variant="primary"
                icon={<Send />}
                onClick={() =>
                  void act(`/api/v1/weeks/${sheet.week}/submit`, sheet.approver ? t("week.sent", { name: sheet.approver.name }) : t("week.sentEditors"))
                }
              >
                {t("week.submit")}
              </Button>
            )}
          </span>
        }
      >
        <SheetTable sheet={sheet} today={me.today} rows={rows} editable={sheet.canEdit} onCell={onCell} t={t} />
        {sheet.canEdit && (
          <div className="flex flex-wrap items-end gap-2 border-t border-line px-3 py-2.5">
            <div className="w-56">
              <SelectField
                label={t("week.addProject")}
                value={pick.project}
                onChange={(e) => setPick({ project: e.target.value, task: "" })}
                options={[{ value: "", label: t("week.choose") }, ...loggable.map((p) => ({ value: p.id, label: p.name }))]}
              />
            </div>
            <div className="w-44">
              <SelectField
                label={t("week.addTask")}
                value={pick.task}
                disabled={!pickProject}
                onChange={(e) => setPick({ ...pick, task: e.target.value })}
                options={[
                  { value: "", label: t("timer.noTask") },
                  ...(pickProject?.tasks.filter((x) => !x.archived).map((x) => ({ value: x.id, label: x.name })) ?? []),
                ]}
              />
            </div>
            <Button
              size="sm"
              icon={<Plus />}
              disabled={!pickProject}
              onClick={() => {
                const task = pickProject?.tasks.find((x) => x.id === pick.task);
                setAdded([
                  ...added,
                  { project: { id: pickProject!.id, code: pickProject!.code, name: pickProject!.name }, task: task ? { id: task.id, name: task.name } : null },
                ]);
                setPick({ project: "", task: "" });
              }}
            >
              {t("week.addRow")}
            </Button>
            {sheet.lastWeekRows.length > 0 && (
              <Button size="sm" variant="ghost" icon={<Copy />} onClick={() => setAdded([...added, ...sheet.lastWeekRows])}>
                {t("week.copyRows", { count: sheet.lastWeekRows.length })}
              </Button>
            )}
          </div>
        )}
      </Panel>
      <History sheet={sheet} t={t} />
      {!me.approver && me.person === null && <p className="mt-2.5 text-xs text-fg-muted">{t("week.noPerson")}</p>}
      <p className="mt-2.5 text-xs text-fg-muted">
        {t("week.limits", { weekly: hours(me.limits.weekly, t, locale), daily: me.limits.daily ? hours(me.limits.daily, t, locale) : "–" })}
      </p>
    </>
  );
}
