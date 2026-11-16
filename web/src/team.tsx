// Weeks waiting for my approval, everyone's week for managers and viewers, and one person's week to approve or send
// back with a comment.
import {
  Avatar,
  Badge,
  Button,
  Callout,
  DataTable,
  Dialog,
  EmptyState,
  FacetFilter,
  FilterBar,
  IconButton,
  navigate,
  PageHeader,
  Panel,
  SegmentedControl,
  TextField,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Inbox, Undo2 } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import { ApiError, type Sheet, type Team, type TeamRow, type Week, type WeekState } from "./api.ts";
import { hm, Notice, post, shortDay, useLoad, WeekBadge, weekName, type Note } from "./common.tsx";
import { useT, type T } from "./i18n.ts";
import { History, SheetTable, WeekKpis } from "./week.tsx";

type Row = Week | TeamRow;

function weekColumns(t: T, locale: string, showWeek: boolean): Column<Row>[] {
  return [
    {
      id: "person",
      header: t("team.person"),
      sortValue: (r) => r.person.name,
      cell: (r) => (
        <span className="flex items-center gap-1.5">
          <Avatar name={r.person.name} size="sm" className="size-5" />
          <span className="flex min-w-0 flex-col">
            <button
              type="button"
              onClick={() => navigate(`/${"late" in r ? "team" : "approve"}/${r.person.email}/${r.week}`)}
              className="truncate text-start text-xs font-medium text-fg hover:underline"
            >
              {r.person.name}
            </button>
            <span className="text-2xs text-fg-muted">{r.person.department?.name ?? r.person.email}</span>
          </span>
        </span>
      ),
    },
    ...(showWeek ? [{ id: "week", header: t("team.week"), sortValue: (r: Row) => r.week, cell: (r: Row) => weekName(r.week, locale) }] : []),
    {
      id: "state",
      header: t("team.state"),
      cell: (r) => (
        <span className="flex flex-wrap gap-1">
          <WeekBadge state={r.state} reopened={r.reopened} t={t} />
          {"late" in r && r.late && <Badge tone="danger">{t("team.late")}</Badge>}
        </span>
      ),
    },
    {
      id: "hours",
      header: t("team.hours"),
      align: "right",
      mono: true,
      sortValue: (r) => r.minutes,
      cell: (r) => (
        <span>
          {hm(r.minutes)} <span className="text-fg-muted">/ {hm(r.expected)}</span>
        </span>
      ),
    },
    { id: "billable", header: t("team.billable"), align: "right", mono: true, sortValue: (r) => r.billableMinutes, cell: (r) => hm(r.billableMinutes) },
    {
      id: "overtime",
      header: t("team.overtime"),
      align: "right",
      mono: true,
      sortValue: (r) => r.overtime,
      cell: (r) => (r.overtime ? <span className="text-warning-text">{hm(r.overtime)}</span> : "–"),
    },
    { id: "leave", header: t("team.leave"), align: "right", mono: true, cell: (r) => (r.leave ? hm(r.leave) : "–") },
  ];
}

export function ApprovePage({ call }: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [data, reload] = useLoad<{ waiting: Week[]; decided: Week[] }>(call, "/api/v1/approvals");
  const [note, setNote] = useState<Note>(null);
  if (data === undefined) return <PageHeader title={t("approve.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("approve.title")} description={t("loadFailed")} />;
  const approveAll = async () => {
    const ok = data.waiting.filter((w) => w.canDecide && w.overtime === 0);
    for (const w of ok) await call(`/api/v1/approvals/${w.id}/approve`, post({})).catch(() => {});
    setNote({ text: t("approve.approvedMany", { count: ok.length }) });
    reload();
  };
  const cols = weekColumns(t, locale, true);
  return (
    <>
      <PageHeader
        title={t("approve.title")}
        description={t("approve.description")}
        actions={
          data.waiting.some((w) => w.overtime === 0) && (
            <Button icon={<Check />} onClick={() => void approveAll()}>
              {t("approve.approveNoOvertime")}
            </Button>
          )
        }
      />
      {note && <Notice>{note.text}</Notice>}
      {data.waiting.length === 0 ? (
        <EmptyState icon={<Inbox />} title={t("approve.nothing")} className="mb-2.5">
          {t("approve.nothingDetail")}
        </EmptyState>
      ) : (
        <Panel title={t("approve.waiting")} flush className="mb-2.5">
          <DataTable label={t("approve.waiting")} columns={cols} rows={data.waiting} getRowId={(r) => r.id} minWidth={820} />
        </Panel>
      )}
      <Panel title={t("approve.decided")} description={t("approve.last30")} flush>
        <DataTable
          label={t("approve.decided")}
          columns={cols}
          rows={data.decided}
          getRowId={(r) => r.id}
          minWidth={820}
          empty={<p className="px-3 py-4 text-xs text-fg-muted">{t("approve.noneDecided")}</p>}
        />
      </Panel>
    </>
  );
}

export function TeamPage({ call, me }: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [week, setWeek] = useState(me.today);
  const [state, setState] = useState<"all" | WeekState | "late">("all");
  const [depts, setDepts] = useState<string[]>([]);
  const [data] = useLoad<Team>(call, `/api/v1/team?week=${week}`);
  if (data === undefined) return <PageHeader title={t("team.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("team.title")} description={t("loadFailed")} />;
  const deptNames = [...new Set(data.people.map((p) => p.person.department?.name).filter((x): x is string => !!x))];
  const rows = data.people.filter(
    (p) =>
      (state === "all" || (state === "late" ? p.late : p.state === state)) &&
      (!depts.length || (p.person.department && depts.includes(p.person.department.name))),
  );
  const sent = data.people.filter((p) => p.state !== "open" && p.state !== "returned").length;
  return (
    <>
      <PageHeader
        title={t("team.title")}
        description={t("team.description", { week: weekName(data.week, locale), sent, count: data.people.length })}
        actions={
          <span className="flex items-center gap-1.5">
            <IconButton label={t("week.previous")} onClick={() => setWeek(data.previous)}>
              <ChevronLeft className="size-3.5" />
            </IconButton>
            <IconButton label={t("week.next")} onClick={() => setWeek(data.next)}>
              <ChevronRight className="size-3.5" />
            </IconButton>
          </span>
        }
      />
      <div className="mb-2.5">
        <FilterBar onClear={depts.length ? () => setDepts([]) : undefined}>
          <SegmentedControl
            label={t("team.state")}
            value={state}
            onChange={setState}
            options={[
              { value: "all", label: t("team.all") },
              { value: "open", label: t("state.open") },
              { value: "submitted", label: t("state.submitted") },
              { value: "approved", label: t("state.approved") },
              { value: "late", label: t("team.late") },
            ]}
          />
          {deptNames.length > 0 && (
            <FacetFilter
              label={t("team.department")}
              options={deptNames.map((d) => ({ value: d, count: data.people.filter((p) => p.person.department?.name === d).length }))}
              selected={depts}
              onChange={setDepts}
            />
          )}
        </FilterBar>
      </div>
      <Panel flush>
        <DataTable
          label={t("team.title")}
          columns={weekColumns(t, locale, false)}
          rows={rows}
          getRowId={(r) => r.person.email}
          minWidth={760}
          empty={<p className="px-3 py-4 text-xs text-fg-muted">{t("team.nobody")}</p>}
        />
      </Panel>
    </>
  );
}

const message = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : String(err));

/** One person's week, read-only, to approve or send back. */
export function PersonWeekPage({ call, email, day, from, onChanged }: Ctx & { email: string; day: string; from: "approve" | "team" }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [sheet, reload] = useLoad<Sheet>(call, `/api/v1/weeks/${day}?${new URLSearchParams({ person: email })}`);
  const [returning, setReturning] = useState(false);
  const [comment, setComment] = useState("");
  const [note, setNote] = useState<Note>(null);
  const back = (
    <Button variant="ghost" icon={<ArrowLeft />} onClick={() => navigate(`/${from}`)}>
      {t("common.back")}
    </Button>
  );
  if (sheet === undefined) return <PageHeader title={t("loading")} actions={back} />;
  if (sheet === null) return <PageHeader title={t("loadFailed")} actions={back} />;
  const decide = async (action: "approve" | "return") => {
    try {
      await call<Week>(`/api/v1/approvals/${sheet.id}/${action}`, post(action === "return" ? { comment } : {}));
      setNote({
        text: action === "approve" ? t("approve.approved", { name: sheet.person.name }) : t("approve.returnedTo", { name: sheet.person.name, comment }),
      });
      setReturning(false);
      setComment("");
      reload();
      onChanged();
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    }
  };
  return (
    <>
      <PageHeader
        title={sheet.person.name}
        description={weekName(sheet.week, locale)}
        meta={<WeekBadge state={sheet.state} reopened={sheet.reopened} t={t} />}
        actions={
          <span className="flex flex-wrap gap-1.5">
            {back}
            {sheet.canDecide && (
              <>
                <Button icon={<Undo2 />} onClick={() => setReturning(true)}>
                  {t("approve.return")}
                </Button>
                <Button variant="primary" icon={<Check />} onClick={() => void decide("approve")}>
                  {t("approve.approve")}
                </Button>
              </>
            )}
          </span>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {sheet.totals.overtime > 0 && (
        <Callout tone="warning" title={t("approve.overtime", { hours: hm(sheet.totals.overtime) })} className="mb-2.5">
          {t(`week.overtimeBy.${sheet.totals.overtimeBy}`)}
        </Callout>
      )}
      <WeekKpis sheet={sheet} t={t} />
      <Panel title={t("week.sheet")} flush className="mb-2.5">
        <SheetTable sheet={sheet} rows={sheet.rows} editable={false} t={t} />
      </Panel>
      {sheet.entries.some((e) => e.note) && (
        <Panel title={t("approve.notes")} className="mb-2.5">
          <ul className="tm-list flex flex-col gap-1 text-xs">
            {sheet.entries
              .filter((e) => e.note)
              .map((e) => (
                <li key={e.id}>
                  <span className="text-fg-muted">
                    {shortDay(e.date, locale)} · {e.project.name}
                    {e.task ? ` · ${e.task.name}` : ""}:{" "}
                  </span>
                  <span className="text-fg">{e.note}</span>
                </li>
              ))}
          </ul>
        </Panel>
      )}
      <History sheet={sheet} t={t} />
      <Dialog
        open={returning}
        onOpenChange={setReturning}
        title={t("approve.returnTitle", { name: sheet.person.name })}
        onSubmit={(e) => {
          e.preventDefault();
          void decide("return");
        }}
        footer={
          <>
            <Button type="button" onClick={() => setReturning(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={!comment.trim()}>
              {t("approve.return")}
            </Button>
          </>
        }
      >
        <TextField label={t("approve.whatToChange")} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} required />
      </Dialog>
    </>
  );
}
