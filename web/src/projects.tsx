// Projects against their budgets, one project's hours by person, task and month with its tasks and members, and the
// customers. Editors add and change them; projects and customers from CRM keep CRM's names.
import {
  Badge,
  BarList,
  Button,
  Callout,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  FacetFilter,
  FilterBar,
  IconButton,
  KpiCard,
  KpiGrid,
  navigate,
  PageHeader,
  Panel,
  SegmentedControl,
  SelectField,
  StatusBadge,
  TextField,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { useAuth } from "@openasy/auth/react";
import { Archive, ArrowLeft, Briefcase, Building2, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import { ApiError, type Customer, type Project, type ProjectDetail } from "./api.ts";
import { BUDGET_TONE, BudgetBar, del, hm, hours, money, monthName, Notice, parseMoney, patch, post, useLoad, type Note } from "./common.tsx";
import { useT, type T } from "./i18n.ts";

const message = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : String(err));

function budgetText(p: Project, t: T, locale: string) {
  const b = p.budget;
  if (!b || (b.minutes === null && b.amount === null)) return t("projects.noBudget");
  return b.minutes !== null ? hours(b.minutes, t, locale) : money(b.amount!, locale);
}

type Form = {
  name: string;
  code: string;
  customer: string;
  billable: boolean;
  rate: string;
  budgetKind: "none" | "hours" | "amount";
  budget: string;
  alert: string;
  starts: string;
  ends: string;
  note: string;
};

const formOf = (p: Project | null, locale: string): Form => ({
  name: p?.name ?? "",
  code: p?.code ?? "",
  customer: p?.customer?.id ?? "",
  billable: p?.billable ?? true,
  rate: p?.rate !== null && p?.rate !== undefined ? new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(p.rate / 100) : "",
  budgetKind:
    p?.budget?.minutes !== null && p?.budget?.minutes !== undefined
      ? "hours"
      : p?.budget?.amount !== null && p?.budget?.amount !== undefined
        ? "amount"
        : "none",
  budget:
    p?.budget?.minutes !== null && p?.budget?.minutes !== undefined
      ? String(p.budget.minutes / 60)
      : p?.budget?.amount !== null && p?.budget?.amount !== undefined
        ? String(p.budget.amount / 100)
        : "",
  alert: String(p?.budget?.alert ?? 80),
  starts: p?.starts ?? "",
  ends: p?.ends ?? "",
  note: p?.note ?? "",
});

/** Adding or changing a project: its customer, whether it is billable, its rate and its budget. */
export function ProjectDialog({
  call,
  project,
  open,
  onClose,
  onSaved,
}: {
  call: Ctx["call"];
  project: Project | null;
  open: boolean;
  onClose: () => void;
  onSaved: (p: Project) => void;
}) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [f, setF] = useState<Form>(() => formOf(project, locale));
  const [error, setError] = useState<string | null>(null);
  const [customers] = useLoad<{ customers: Customer[] }>(call, open ? "/api/v1/customers" : null);
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const rate = f.rate.trim() ? parseMoney(f.rate) : null;
    if (f.rate.trim() && rate === null) return setError(t("projects.badRate"));
    const amount = f.budgetKind === "amount" ? parseMoney(f.budget) : null;
    const h = f.budgetKind === "hours" ? Number(f.budget.replace(",", ".")) : null;
    if (f.budgetKind !== "none" && !((amount ?? h ?? 0) > 0)) return setError(t("projects.badBudget"));
    const body = {
      name: f.name.trim(),
      ...(f.code.trim() && { code: f.code.trim() }),
      customer: f.customer || null,
      billable: f.billable,
      rate,
      budget: f.budgetKind === "none" ? null : { minutes: h !== null ? Math.round(h * 60) : null, amount, alert: Number(f.alert) || 80 },
      starts: f.starts || null,
      ends: f.ends || null,
      note: f.note.trim() || null,
    };
    try {
      onSaved(await call<Project>(project ? `/api/v1/projects/${project.id}` : "/api/v1/projects", project ? patch(body) : post(body)));
    } catch (err) {
      setError(message(err));
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={project ? t("projects.edit", { name: project.name }) : t("projects.new")}
      size="lg"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      footer={
        <>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!f.name.trim()}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="tm-form2 grid gap-2.5">
        <TextField label={t("projects.name")} value={f.name} onChange={set("name")} required disabled={project?.source === "crm"} maxLength={200} />
        <TextField label={t("projects.code")} hint={t("projects.codeHint")} mono value={f.code} onChange={set("code")} maxLength={64} />
        <SelectField
          label={t("projects.customer")}
          value={f.customer}
          onChange={set("customer")}
          options={[{ value: "", label: t("projects.noCustomer") }, ...(customers?.customers ?? []).map((c) => ({ value: c.id, label: c.name }))]}
        />
        <TextField label={t("projects.rate")} hint={t("projects.rateHint")} value={f.rate} onChange={set("rate")} inputMode="decimal" />
        <SelectField
          label={t("projects.budget")}
          value={f.budgetKind}
          onChange={set("budgetKind")}
          options={[
            { value: "none", label: t("projects.noBudget") },
            { value: "hours", label: t("projects.budgetHours") },
            { value: "amount", label: t("projects.budgetAmount") },
          ]}
        />
        {f.budgetKind !== "none" && (
          <TextField
            label={f.budgetKind === "hours" ? t("projects.budgetHours") : t("projects.budgetAmount")}
            value={f.budget}
            onChange={set("budget")}
            inputMode="decimal"
            required
          />
        )}
        {f.budgetKind !== "none" && <TextField label={t("projects.alert")} value={f.alert} onChange={set("alert")} inputMode="numeric" />}
        <TextField label={t("projects.starts")} type="date" value={f.starts} onChange={set("starts")} />
        <TextField label={t("projects.ends")} type="date" value={f.ends} onChange={set("ends")} />
        <div className="tm-span2">
          <Checkbox
            label={t("projects.billable")}
            description={t("projects.billableDetail")}
            checked={f.billable}
            onChange={(e) => setF({ ...f, billable: e.target.checked })}
          />
        </div>
        <div className="tm-span2">
          <TextField label={t("projects.note")} value={f.note} onChange={set("note")} maxLength={2000} />
        </div>
      </div>
    </Dialog>
  );
}

export function ProjectsPage({ call, onChanged }: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [status, setStatus] = useState<"active" | "archived" | "all">("active");
  const [customers, setCustomers] = useState<string[]>([]);
  const [data, reload] = useLoad<{ projects: Project[] }>(call, `/api/v1/projects?status=${status}`);
  const [adding, setAdding] = useState(false);
  if (data === undefined) return <PageHeader title={t("projects.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("projects.title")} description={t("loadFailed")} />;
  const viewer = can("viewer");
  const names = [...new Set(data.projects.map((p) => p.customer?.name).filter((x): x is string => !!x))];
  const rows = data.projects.filter((p) => !customers.length || (p.customer && customers.includes(p.customer.name)));
  const cols: Column<Project>[] = [
    {
      id: "name",
      header: t("projects.project"),
      sortValue: (p) => p.name,
      width: "30%",
      cell: (p) => (
        <span className="flex min-w-0 flex-col">
          <button type="button" onClick={() => navigate(`/projects/${p.id}`)} className="truncate text-start font-medium text-fg hover:underline">
            {p.name}
          </button>
          <span className="font-mono text-2xs text-fg-muted">{p.code}</span>
        </span>
      ),
    },
    {
      id: "customer",
      header: t("projects.customer"),
      sortValue: (p) => p.customer?.name ?? "",
      cell: (p) => p.customer?.name ?? <span className="text-fg-muted">–</span>,
    },
    {
      id: "kind",
      header: t("projects.kind"),
      cell: (p) => (
        <span className="flex flex-wrap gap-1">
          <Badge tone={p.billable ? "info" : "neutral"}>{p.billable ? t("week.billable") : t("week.notBillable")}</Badge>
          {p.source === "crm" && <Badge tone="neutral">CRM</Badge>}
          {p.status === "archived" && <Badge tone="neutral">{t("projects.archived")}</Badge>}
        </span>
      ),
    },
    ...(viewer
      ? [
          {
            id: "hours",
            header: t("projects.hours"),
            align: "right" as const,
            mono: true,
            sortValue: (p: Project) => p.used?.minutes ?? 0,
            cell: (p: Project) => hm(p.used?.minutes ?? 0),
          },
          { id: "budget", header: t("projects.budget"), cell: (p: Project) => budgetText(p, t, locale) },
          {
            id: "used",
            header: t("projects.used"),
            sortValue: (p: Project) => p.budget?.used ?? -1,
            cell: (p: Project) => (p.budget ? <BudgetBar budget={p.budget} label={t("projects.usedOf", { name: p.name })} /> : "–"),
          },
          {
            id: "amount",
            header: t("projects.billed"),
            align: "right" as const,
            mono: true,
            cell: (p: Project) => (p.billable ? money(p.used?.amount ?? 0, locale) : "–"),
          },
        ]
      : []),
  ];
  const near = data.projects.filter((p) => p.budget?.state === "near").length;
  const over = data.projects.filter((p) => p.budget?.state === "over").length;
  return (
    <>
      <PageHeader
        title={t("projects.title")}
        description={t("projects.description")}
        actions={
          can("editor") && (
            <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
              {t("projects.new")}
            </Button>
          )
        }
      />
      {viewer && status === "active" && data.projects.length > 0 && (
        <KpiGrid minWidth={170} className="mb-2.5">
          <KpiCard label={t("projects.active")} value={String(data.projects.length)} />
          <KpiCard label={t("projects.near")} value={String(near)} tone={near ? "warning" : undefined} />
          <KpiCard label={t("projects.over")} value={String(over)} tone={over ? "danger" : undefined} />
          <KpiCard
            label={t("projects.uninvoiced")}
            value={money(
              data.projects.reduce((n, p) => n + (p.used?.uninvoiced ?? 0), 0),
              locale,
            )}
          />
        </KpiGrid>
      )}
      <div className="mb-2.5">
        <FilterBar onClear={customers.length ? () => setCustomers([]) : undefined}>
          <SegmentedControl
            label={t("projects.status")}
            value={status}
            onChange={setStatus}
            options={[
              { value: "active", label: t("projects.active") },
              { value: "archived", label: t("projects.archived") },
              { value: "all", label: t("team.all") },
            ]}
          />
          {names.length > 0 && (
            <FacetFilter
              label={t("projects.customer")}
              options={names.map((n) => ({ value: n, count: data.projects.filter((p) => p.customer?.name === n).length }))}
              selected={customers}
              onChange={setCustomers}
            />
          )}
        </FilterBar>
      </div>
      {data.projects.length === 0 && status === "active" ? (
        <EmptyState icon={<Briefcase />} title={t("projects.none")}>
          {t("projects.noneDetail")}
        </EmptyState>
      ) : (
        <Panel flush>
          <DataTable label={t("projects.title")} columns={cols} rows={rows} getRowId={(p) => p.id} minWidth={viewer ? 900 : 520} />
        </Panel>
      )}
      {adding && (
        <ProjectDialog
          call={call}
          project={null}
          open
          onClose={() => setAdding(false)}
          onSaved={(p) => {
            setAdding(false);
            reload();
            onChanged();
            navigate(`/projects/${p.id}`);
          }}
        />
      )}
    </>
  );
}

export function ProjectPage({ call, id, onChanged }: Ctx & { id: string }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const { can } = useAuth();
  const [p, reload] = useLoad<ProjectDetail>(call, `/api/v1/projects/${encodeURIComponent(id)}`);
  const [editing, setEditing] = useState(false);
  const [task, setTask] = useState("");
  const [member, setMember] = useState({ email: "", rate: "" });
  const [note, setNote] = useState<Note>(null);
  const back = (
    <Button variant="ghost" icon={<ArrowLeft />} onClick={() => navigate("/projects")}>
      {t("common.back")}
    </Button>
  );
  if (p === undefined) return <PageHeader title={t("loading")} actions={back} />;
  if (p === null) return <PageHeader title={t("projects.notFound")} actions={back} />;
  const editor = can("editor");
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) setNote({ text: done });
      reload();
      onChanged();
    } catch (err) {
      setNote({ text: message(err), tone: "danger" });
    }
  };
  const members = (list: Array<{ email: string; rate: number | null }>) => run(() => call(`/api/v1/projects/${p.id}`, patch({ members: list })));
  return (
    <>
      <PageHeader
        title={p.name}
        description={[p.customer?.name, p.code].filter(Boolean).join(" · ")}
        meta={
          <span className="flex gap-1">
            {p.budget && p.budget.state !== "none" && <StatusBadge tone={BUDGET_TONE[p.budget.state]}>{t(`projects.state.${p.budget.state}`)}</StatusBadge>}
            {p.status === "archived" && <Badge tone="neutral">{t("projects.archived")}</Badge>}
          </span>
        }
        actions={
          <span className="flex flex-wrap gap-1.5">
            {back}
            {editor && (
              <>
                <Button
                  icon={<Archive />}
                  onClick={() => void run(() => call(`/api/v1/projects/${p.id}`, patch({ status: p.status === "active" ? "archived" : "active" })))}
                >
                  {p.status === "active" ? t("projects.archive") : t("projects.restore")}
                </Button>
                <Button variant="primary" icon={<Pencil />} onClick={() => setEditing(true)}>
                  {t("projects.change")}
                </Button>
              </>
            )}
          </span>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {p.budget?.state === "over" && <Callout tone="danger" title={t("projects.overBudget", { percent: Math.round(p.budget.used ?? 0) })} className="mb-2.5" />}
      {p.used && (
        <KpiGrid minWidth={170} className="mb-2.5">
          <KpiCard
            label={t("projects.hours")}
            value={hm(p.used.minutes)}
            delta={{ label: t("projects.ofBudget", { budget: budgetText(p, t, locale) }), intent: "neutral" }}
          />
          <KpiCard label={t("week.billableHours")} value={hm(p.used.billableMinutes)} />
          <KpiCard
            label={t("projects.billed")}
            value={money(p.used.amount, locale)}
            delta={{ label: t("projects.notInvoiced", { amount: money(p.used.uninvoiced, locale) }), intent: "neutral" }}
          />
          <KpiCard
            label={t("projects.spent")}
            value={p.spent ? money(p.spent.total, locale) : "–"}
            delta={{ label: p.spent ? t("projects.fromExpenses", { count: p.spent.count }) : t("projects.expensesNotLinked"), intent: "neutral" }}
          />
        </KpiGrid>
      )}
      <div className="tm-halves mb-2.5 grid gap-2.5">
        <Panel title={t("projects.byPerson")} aria-label={t("projects.byPerson")}>
          {p.byPerson.length ? (
            <BarList label={t("projects.byPerson")} items={p.byPerson.map((r) => ({ id: r.email, label: r.name, value: r.minutes }))} format={(v) => hm(v)} />
          ) : (
            <p className="text-xs text-fg-muted">{t("projects.noTime")}</p>
          )}
        </Panel>
        <Panel title={t("projects.byMonth")} aria-label={t("projects.byMonth")}>
          {p.byMonth.length ? (
            <BarList
              label={t("projects.byMonth")}
              items={p.byMonth.map((r) => ({ id: r.month, label: monthName(r.month, locale), value: r.minutes }))}
              format={(v) => hm(v)}
            />
          ) : (
            <p className="text-xs text-fg-muted">{t("projects.noTime")}</p>
          )}
        </Panel>
      </div>
      <div className="tm-halves grid gap-2.5">
        <Panel title={t("projects.tasks")} aria-label={t("projects.tasks")} flush>
          <DataTable
            label={t("projects.tasks")}
            rows={p.tasks}
            getRowId={(x) => x.id}
            minWidth={420}
            columns={[
              { id: "name", header: t("projects.task"), cell: (x) => <span className={x.archived ? "text-fg-muted line-through" : "text-fg"}>{x.name}</span> },
              { id: "billable", header: t("projects.kind"), cell: (x) => (x.billable ? t("week.billable") : t("week.notBillable")) },
              { id: "hours", header: t("projects.hours"), align: "right", mono: true, cell: (x) => hm(p.byTask.find((r) => r.id === x.id)?.minutes ?? 0) },
              ...(editor
                ? [
                    {
                      id: "actions",
                      header: "",
                      align: "right" as const,
                      cell: (x: (typeof p.tasks)[number]) => (
                        <span className="flex justify-end gap-1">
                          <Button size="xs" variant="ghost" onClick={() => void run(() => call(`/api/v1/tasks/${x.id}`, patch({ billable: !x.billable })))}>
                            {x.billable ? t("projects.makeNotBillable") : t("projects.makeBillable")}
                          </Button>
                          <IconButton
                            size="xs"
                            label={x.archived ? t("projects.restoreTask", { name: x.name }) : t("projects.archiveTask", { name: x.name })}
                            onClick={() => void run(() => call(`/api/v1/tasks/${x.id}`, patch({ archived: !x.archived })))}
                          >
                            <Archive className="size-3.5" />
                          </IconButton>
                        </span>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          {editor && (
            <form
              className="flex items-end gap-2 border-t border-line px-3 py-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                void run(() => call(`/api/v1/projects/${p.id}/tasks`, post({ name: task.trim() })), t("projects.taskAdded", { name: task.trim() }));
                setTask("");
              }}
            >
              <div className="flex-1">
                <TextField label={t("projects.newTask")} value={task} onChange={(e) => setTask(e.target.value)} maxLength={80} />
              </div>
              <Button type="submit" size="sm" icon={<Plus />} disabled={!task.trim()}>
                {t("projects.addTask")}
              </Button>
            </form>
          )}
        </Panel>
        <Panel
          title={t("projects.members")}
          description={p.open ? t("projects.openToAll") : t("projects.membersOnly")}
          aria-label={t("projects.members")}
          flush
        >
          <DataTable
            label={t("projects.members")}
            rows={p.members}
            getRowId={(m) => m.email}
            minWidth={420}
            empty={<p className="px-3 py-4 text-xs text-fg-muted">{t("projects.noMembers")}</p>}
            columns={[
              {
                id: "name",
                header: t("team.person"),
                cell: (m) => (
                  <span className="flex flex-col">
                    <span className="text-xs text-fg">{m.name}</span>
                    <span className="text-2xs text-fg-muted">{m.email}</span>
                  </span>
                ),
              },
              {
                id: "rate",
                header: t("projects.rate"),
                align: "right",
                mono: true,
                cell: (m) => (m.rate !== null ? money(m.rate, locale) : t("projects.projectRate")),
              },
              ...(editor
                ? [
                    {
                      id: "remove",
                      header: "",
                      align: "right" as const,
                      cell: (m: (typeof p.members)[number]) => (
                        <IconButton
                          size="xs"
                          label={t("projects.removeMember", { name: m.name })}
                          onClick={() => void members(p.members.filter((x) => x.email !== m.email))}
                        >
                          <Trash2 className="size-3.5" />
                        </IconButton>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          {editor && (
            <form
              className="flex flex-wrap items-end gap-2 border-t border-line px-3 py-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                const rate = member.rate.trim() ? parseMoney(member.rate) : null;
                void members([...p.members.map((m) => ({ email: m.email, rate: m.rate })), { email: member.email.trim(), rate }]);
                setMember({ email: "", rate: "" });
              }}
            >
              <div className="min-w-48 flex-1">
                <TextField
                  label={t("projects.memberEmail")}
                  type="email"
                  value={member.email}
                  onChange={(e) => setMember({ ...member, email: e.target.value })}
                />
              </div>
              <div className="w-28">
                <TextField
                  label={t("projects.rate")}
                  value={member.rate}
                  onChange={(e) => setMember({ ...member, rate: e.target.value })}
                  inputMode="decimal"
                />
              </div>
              <Button type="submit" size="sm" icon={<Plus />} disabled={!member.email.trim()}>
                {t("projects.addMember")}
              </Button>
            </form>
          )}
        </Panel>
      </div>
      {p.note && <p className="mt-2.5 text-xs text-fg-muted">{p.note}</p>}
      {editing && (
        <ProjectDialog
          call={call}
          project={p}
          open
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setNote({ text: t("projects.saved") });
            reload();
            onChanged();
          }}
        />
      )}
    </>
  );
}

function CustomerDialog({ call, customer, onClose, onSaved }: { call: Ctx["call"]; customer: Customer | null; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [f, setF] = useState({ name: customer?.name ?? "", taxId: customer?.taxId ?? "", email: customer?.email ?? "" });
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={customer ? t("customers.edit", { name: customer.name }) : t("customers.new")}
      description={t("customers.dialogDetail")}
      onSubmit={async (e) => {
        e.preventDefault();
        const body = { ...(customer?.source !== "crm" && { name: f.name.trim() }), taxId: f.taxId.trim() || null, email: f.email.trim() || null };
        try {
          await call(customer ? `/api/v1/customers/${customer.id}` : "/api/v1/customers", customer ? patch(body) : post(body));
          onSaved();
        } catch (err) {
          setError(message(err));
        }
      }}
      footer={
        <>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!f.name.trim()}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex flex-col gap-2.5">
        <TextField
          label={t("customers.name")}
          value={f.name}
          onChange={(e) => setF({ ...f, name: e.target.value })}
          disabled={customer?.source === "crm"}
          required
        />
        <TextField
          label={t("customers.taxId")}
          hint={t("customers.taxIdHint")}
          mono
          value={f.taxId}
          onChange={(e) => setF({ ...f, taxId: e.target.value })}
          inputMode="numeric"
        />
        <TextField label={t("customers.email")} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      </div>
    </Dialog>
  );
}

export function CustomersPage({ call }: Ctx) {
  const t = useT();
  const { can } = useAuth();
  const [all, setAll] = useState(false);
  const [data, reload] = useLoad<{ customers: Customer[] }>(call, `/api/v1/customers${all ? "?status=all" : ""}`);
  const [editing, setEditing] = useState<Customer | null | "new">(null);
  const [note, setNote] = useState<Note>(null);
  if (data === undefined) return <PageHeader title={t("customers.title")} description={t("loading")} />;
  if (data === null) return <PageHeader title={t("customers.title")} description={t("loadFailed")} />;
  const editor = can("editor");
  return (
    <>
      <PageHeader
        title={t("customers.title")}
        description={t("customers.description")}
        actions={
          editor && (
            <Button variant="primary" icon={<Plus />} onClick={() => setEditing("new")}>
              {t("customers.new")}
            </Button>
          )
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <div className="mb-2.5 w-fit">
        <Checkbox label={t("customers.showArchived")} checked={all} onChange={(e) => setAll(e.target.checked)} />
      </div>
      {data.customers.length === 0 ? (
        <EmptyState icon={<Building2 />} title={t("customers.none")}>
          {t("customers.noneDetail")}
        </EmptyState>
      ) : (
        <Panel flush>
          <DataTable
            label={t("customers.title")}
            rows={data.customers}
            getRowId={(c) => c.id}
            minWidth={760}
            columns={[
              {
                id: "name",
                header: t("customers.name"),
                sortValue: (c) => c.name,
                cell: (c) => <span className={c.archived ? "text-fg-muted" : "font-medium text-fg"}>{c.name}</span>,
              },
              { id: "taxId", header: t("customers.taxId"), mono: true, cell: (c) => c.taxId ?? "–" },
              { id: "email", header: t("customers.email"), cell: (c) => c.email ?? "–" },
              { id: "source", header: t("customers.source"), cell: (c) => (c.source === "crm" ? <Badge tone="info">CRM</Badge> : t("customers.manual")) },
              { id: "projects", header: t("nav.projects"), align: "right", mono: true, cell: (c) => c.projects },
              {
                id: "invoices",
                header: t("customers.invoices"),
                cell: (c) =>
                  c.invoiceable ? (
                    <StatusBadge tone="success">{t("customers.ready")}</StatusBadge>
                  ) : (
                    <StatusBadge tone="warning">{t("customers.notReady")}</StatusBadge>
                  ),
              },
              ...(editor
                ? [
                    {
                      id: "actions",
                      header: "",
                      align: "right" as const,
                      cell: (c: Customer) => (
                        <span className="flex justify-end gap-1">
                          <IconButton size="xs" label={t("customers.edit", { name: c.name })} onClick={() => setEditing(c)}>
                            <Pencil className="size-3.5" />
                          </IconButton>
                          <IconButton
                            size="xs"
                            label={c.archived ? t("projects.restore") : t("projects.archive")}
                            onClick={async () => {
                              try {
                                await call(`/api/v1/customers/${c.id}`, patch({ archived: !c.archived }));
                                reload();
                              } catch (err) {
                                setNote({ text: message(err), tone: "danger" });
                              }
                            }}
                          >
                            <Archive className="size-3.5" />
                          </IconButton>
                          {c.projects === 0 && c.source === "manual" && (
                            <IconButton
                              size="xs"
                              label={t("customers.remove", { name: c.name })}
                              onClick={async () => {
                                try {
                                  await call(`/api/v1/customers/${c.id}`, del);
                                  reload();
                                } catch (err) {
                                  setNote({ text: message(err), tone: "danger" });
                                }
                              }}
                            >
                              <Trash2 className="size-3.5" />
                            </IconButton>
                          )}
                        </span>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </Panel>
      )}
      {editing && (
        <CustomerDialog
          call={call}
          customer={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setNote({ text: t("customers.saved") });
            reload();
          }}
        />
      )}
    </>
  );
}
