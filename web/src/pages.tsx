// Integrations (HR, CRM, Invoices, Expenses, and what Payroll and Expenses call) and the read-only settings file.
import { Callout, PageHeader, Panel, StatusBadge, useLocalePreference } from "@openasy/ui";
import type { ReactNode } from "react";
import type { Ctx } from "./App.tsx";
import type { Integrations, LinkState, Settings } from "./api.ts";
import { Code, hm, money, useLoad, when } from "./common.tsx";
import { FileSettingsPage } from "./FileSettings.tsx";
import { useT, type T } from "./i18n.ts";

function LinkPanel({
  title,
  detail,
  link,
  example,
  children,
}: {
  title: string;
  detail: string;
  link: LinkState | null;
  example: string;
  children?: ReactNode;
}) {
  const t = useT();
  const [locale] = useLocalePreference();
  const state = !link?.configured ? "off" : link.errorAt && (!link.okAt || link.errorAt > link.okAt) ? "failing" : link.okAt ? "ok" : "waiting";
  return (
    <Panel
      title={title}
      description={detail}
      aria-label={title}
      actions={
        <StatusBadge tone={state === "ok" ? "success" : state === "failing" ? "danger" : state === "waiting" ? "warning" : "neutral"}>
          {t(`integrations.state.${state}`)}
        </StatusBadge>
      }
    >
      {!link?.configured ? (
        <Code label={title}>{example}</Code>
      ) : (
        <div className="flex flex-col gap-1 text-xs text-fg-muted">
          {link.url && <span className="font-mono text-fg">{link.url}</span>}
          {children}
          {link.okAt && <span>{t("integrations.okAt", { when: when(link.okAt, locale) })}</span>}
          {state === "failing" && link.error && <span className="text-danger-text">{link.error}</span>}
        </div>
      )}
    </Panel>
  );
}

export function IntegrationsPage(ctx: Ctx) {
  const t = useT();
  const [links] = useLoad<Integrations>(ctx.call, "/api/v1/integrations");
  const origin = window.location.origin;
  if (links === undefined) return <PageHeader title={t("integrations.title")} description={t("loading")} />;
  return (
    <>
      <PageHeader title={t("integrations.title")} description={t("integrations.description")} />
      <div className="tm-halves grid gap-2.5">
        <LinkPanel
          title="HR"
          detail={t("integrations.hr")}
          link={links?.hr ?? null}
          example={`hr:
  url: http://hr:8080
  token: TIME_HR_TOKEN   # an HR token with the viewer role
  every: 15m`}
        >
          {links && <span>{t("integrations.people", { count: links.hr.people, holidays: links.hr.holidays })}</span>}
        </LinkPanel>
        <LinkPanel
          title="CRM"
          detail={t("integrations.crm")}
          link={links?.crm ?? null}
          example={`crm:
  url: http://crm:8080
  token: TIME_CRM_TOKEN   # a CRM token with the viewer role
  projects: won_deals`}
        >
          {links && <span>{t("integrations.crmCounts", { customers: links.crm.customers, projects: links.crm.projects })}</span>}
        </LinkPanel>
        <LinkPanel
          title="Invoices"
          detail={t("integrations.invoices")}
          link={links?.invoices ?? null}
          example={`invoices:
  url: http://invoices:8080
  token: TIME_INVOICES_TOKEN   # an Invoices token with the editor role
  send: manual                 # or approved`}
        >
          {links && <span>{t("integrations.waiting", { count: links.invoices.waiting })}</span>}
        </LinkPanel>
        <LinkPanel
          title="Expenses"
          detail={t("integrations.expenses")}
          link={links?.expenses ?? null}
          example={`expenses:
  url: http://expenses:8080
  token: TIME_EXPENSES_TOKEN   # an Expenses token with the viewer role`}
        >
          {links && <span>{t("integrations.costs", { count: links.expenses.projects })}</span>}
        </LinkPanel>
        <Panel title="Payroll" description={t("integrations.payroll")}>
          <Code label="Payroll">{`GET ${origin}/api/v1/payroll?month=2026-10
POST ${origin}/api/v1/payroll/2026-10/lock
Authorization: Bearer <a Time token with the editor role>`}</Code>
        </Panel>
        <Panel title={t("integrations.projects")} description={t("integrations.projectsDetail")}>
          <Code label={t("integrations.projects")}>{`GET ${origin}/api/v1/projects?status=all
Authorization: Bearer <a Time token with the viewer role>`}</Code>
          <a href="/api/docs/" className="mt-2 block text-xs">
            {t("integrations.reference")}
          </a>
        </Panel>
      </div>
    </>
  );
}

const pct = (n: number, locale: string) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(n / 100);
const days = (list: number[], locale: string) =>
  list.map((d) => new Date(Date.UTC(2026, 10, 2 + d)).toLocaleDateString(locale, { weekday: "short", timeZone: "UTC" })).join(", ");

function limitsText(l: { weekly: number; daily: number | null }, t: T) {
  return l.daily !== null ? t("settings.limits", { weekly: hm(l.weekly), daily: hm(l.daily) }) : t("settings.weeklyOnly", { weekly: hm(l.weekly) });
}

export function SettingsFilePage({ settings }: Ctx & { settings: Settings }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const f = settings.file;
  const c = settings.config;
  const applied = f?.appliedAt ? when(f.appliedAt, locale) : t("settings.notYet");
  return (
    <FileSettingsPage
      file="time.yaml"
      applied={applied}
      yaml={settings.yaml || t("settings.noFile")}
      problems={
        <>
          {f?.error && (
            <Callout tone="danger" title={t("file.notApplied")} className="mb-2.5">
              {f.error}
            </Callout>
          )}
          {!!f?.warnings.length && (
            <Callout tone="warning" title={t("settings.warnings")} className="mb-2.5">
              <ul className="tm-list">
                {f.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Callout>
          )}
        </>
      }
      groups={
        c
          ? [
              {
                title: t("settings.week"),
                items: [
                  { label: t("settings.workingDays"), value: days(c.workingDays, locale), path: "week.working_days" },
                  { label: t("settings.day"), value: hm(c.dayMinutes), path: "week.day" },
                  { label: t("settings.timer"), value: t("settings.timerValue", { round: c.timer.roundTo, max: hm(c.timer.maxMinutes) }), path: "timer" },
                ],
              },
              {
                title: t("settings.overtime"),
                description: t("settings.overtimeDetail"),
                items: [
                  { label: t("settings.everyone"), value: limitsText(c.overtime, t), path: "overtime" },
                  ...Object.entries(c.overtime.departments).map(([d, l]) => ({
                    label: c.departments.find((x) => x.id === d)?.name ?? d,
                    value: limitsText(l, t),
                    path: `overtime.departments.${d}`,
                  })),
                  ...Object.entries(c.overtime.people).map(([e, l]) => ({ label: e, value: limitsText(l, t), path: `overtime.people.${e}` })),
                  {
                    label: t("settings.paidAt"),
                    value: t("settings.rates", { rate: pct(c.overtime.rate, locale), holiday: pct(c.overtime.holidayRate, locale) }),
                    path: "overtime.rate",
                  },
                  {
                    label: t("settings.cap"),
                    value: c.overtime.yearlyCap !== null ? hm(c.overtime.yearlyCap) : t("settings.none"),
                    path: "overtime.yearly_cap",
                  },
                ],
              },
              {
                title: t("settings.approvalsAndLocks"),
                items: [
                  {
                    label: t("settings.approvers"),
                    value: c.approvals.fallback.length ? t("settings.managersThen", { list: c.approvals.fallback.join(", ") }) : t("settings.managers"),
                    path: "approvals.fallback",
                  },
                  {
                    label: t("settings.late"),
                    value: c.approvals.lateAfterDays !== null ? t("settings.days", { count: c.approvals.lateAfterDays }) : t("settings.none"),
                    path: "approvals.late_after",
                  },
                  {
                    label: t("settings.locking"),
                    value: c.lockAfterDays !== null ? t("settings.lockAfter", { count: c.lockAfterDays }) : t("settings.lockPayroll"),
                    path: "locking.after",
                  },
                ],
              },
              {
                title: t("settings.billing"),
                items: [
                  { label: t("settings.rate"), value: money(c.billing.rate, locale), path: "billing.rate" },
                  ...Object.entries(c.billing.people).map(([e, r]) => ({ label: e, value: money(r, locale), path: `billing.people.${e}` })),
                  { label: "KDV", value: pct(c.billing.kdv, locale), path: "billing.kdv" },
                  { label: t("settings.tasks"), value: c.tasks.map((x) => x.name).join(", "), path: "tasks" },
                ],
              },
              {
                title: t("settings.links"),
                items: [
                  { label: "HR", value: c.hr ? t("settings.every", { minutes: c.hr.everyMinutes }) : t("settings.fromFile"), path: c.hr ? "hr" : "people" },
                  { label: "CRM", value: c.crm ? t("settings.every", { minutes: c.crm.everyMinutes }) : t("settings.off"), path: "crm" },
                  { label: "Invoices", value: c.invoices ? t(`settings.send.${c.invoices.send}`) : t("settings.off"), path: "invoices" },
                  { label: "Expenses", value: c.expenses ? t("settings.every", { minutes: c.expenses.everyMinutes }) : t("settings.off"), path: "expenses" },
                ],
              },
            ]
          : []
      }
    />
  );
}
