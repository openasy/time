import {
  AppShell,
  BrandProvider,
  Button,
  Callout,
  EmptyState,
  navigate,
  PageHeader,
  PRODUCT_IDS,
  toLocale,
  usePath,
  useLocalePreference,
  useThemePreference,
  type ProductId,
} from "@openasy/ui";
import {
  AccountSettings,
  AuditLog,
  AuthGate,
  BackupsSettings,
  MembersSettings,
  SignInSettings,
  TokensSettings,
  useAccountMenu,
  useAuth,
  useInstallBrand,
} from "@openasy/auth/react";
import colophon from "virtual:openasy-colophon";
import {
  ArrowLeftRight,
  Briefcase,
  Building2,
  CalendarCheck,
  CalendarDays,
  ChartColumn,
  DatabaseBackup,
  Inbox,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  Plug,
  ReceiptText,
  ScrollText,
  Settings as SettingsIcon,
  UserRound,
  Users,
  UsersRound,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Me, Project, ProductLink, Settings, Summary } from "./api.ts";
import { useApi, type Call } from "./common.tsx";
import { useT, setViewerLocale } from "./i18n.ts";
import { IntegrationsPage, SettingsFilePage } from "./pages.tsx";
import { CustomersPage, ProjectPage, ProjectsPage } from "./projects.tsx";
import { BillingPage, MonthsPage, ReportsPage, TransferPage } from "./reports.tsx";
import { ApprovePage, PersonWeekPage, TeamPage } from "./team.tsx";
import { WeekPage } from "./week.tsx";

const PAGES = [
  "week",
  "approve",
  "team",
  "projects",
  "customers",
  "reports",
  "billing",
  "months",
  "transfer",
  "integrations",
  "settings",
  "account",
  "members",
  "signin",
  "tokens",
  "audit-log",
  "backups",
] as const;
type Page = (typeof PAGES)[number];
type Route = { page: Page; day?: string } | { page: "person"; from: "approve" | "team"; email: string; day: string } | { page: "project"; id: string };
/** The first path segments that are pages of this UI, for followLinks. */
export const PATHS = [...PAGES];
/** Pages for viewers and above. */
const VIEWERS: readonly Page[] = ["reports", "billing", "months", "integrations", "settings"];

function parseRoute(path: string): Route {
  const [page, a, b] = path
    .replace(/^\//, "")
    .split("/")
    .map((s) => decodeURIComponent(s));
  if ((page === "approve" || page === "team") && a && b) return { page: "person", from: page, email: a, day: b };
  if (page === "projects" && a) return { page: "project", id: a };
  if (page === "week" && a && /^\d{4}-\d{2}-\d{2}$/.test(a)) return { page: "week", day: a };
  if ((PAGES as readonly string[]).includes(page ?? "")) return { page: page as Page };
  return { page: "week" };
}

export interface Ctx {
  call: Call;
  me: Me;
  summary: Summary | undefined;
  projects: Project[];
  /** The settings file as applied: for viewers and above only. */
  settings: Settings | null;
  /** Counts in the menu, the timer or the projects may have changed. */
  onChanged: () => void;
}

/** Account, Members, Sign-in and API tokens: the screens come from @openasy/auth. */
function AuthSettingsPage({ page }: { page: "account" | "members" | "signin" | "tokens" | "audit-log" | "backups" }) {
  const t = useT();
  const { signOut, can } = useAuth();
  if (page !== "account" && !can("admin")) return <EmptyState title={t("auth.adminsOnly")}>{t("auth.askAnAdmin")}</EmptyState>;
  return (
    <>
      <PageHeader
        title={t(`auth.${page}`)}
        description={t(`auth.${page}Detail`)}
        actions={
          page === "account" && (
            <Button icon={<LogOut />} onClick={() => void signOut()}>
              {t("auth.signOut")}
            </Button>
          )
        }
      />
      {page === "account" ? (
        <AccountSettings />
      ) : page === "members" ? (
        <MembersSettings />
      ) : page === "signin" ? (
        <SignInSettings />
      ) : page === "tokens" ? (
        <TokensSettings />
      ) : page === "audit-log" ? (
        <AuditLog />
      ) : (
        <BackupsSettings />
      )}
    </>
  );
}

function Product() {
  const msg = useT();
  const [theme, setTheme] = useThemePreference();
  const [, setLocale] = useLocalePreference();
  const { me: auth, can } = useAuth();
  const account = useAccountMenu();
  const route = parseRoute(usePath());
  const [me, setMe] = useState<Me>();
  const [summary, setSummary] = useState<Summary>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [products, setProducts] = useState<Array<ProductLink & { id: ProductId }>>([]);
  const [failed, setFailed] = useState(false);
  const call = useApi();
  const viewer = can("viewer");

  useEffect(() => {
    void call<{ products: ProductLink[] }>("/api/v1/products").then(
      (r) => setProducts(r.products.filter((p): p is ProductLink & { id: ProductId } => p.id !== "time" && (PRODUCT_IDS as readonly string[]).includes(p.id))),
      () => {},
    );
  }, [call]);

  const reload = useCallback(() => {
    void call<Me>("/api/v1/me").then(
      (m) => (setMe(m), setFailed(false)),
      () => setFailed(true),
    );
    void call<Summary>("/api/v1/summary").then(setSummary, () => {});
    void call<{ projects: Project[] }>("/api/v1/projects").then(
      (r) => setProjects(r.projects),
      () => {},
    );
    if (viewer) void call<Settings>("/api/v1/settings").then(setSettings, () => {});
  }, [call, viewer]);
  useEffect(() => {
    reload();
    const timer = setInterval(reload, 60_000);
    return () => clearInterval(timer);
  }, [reload]);

  // The search window (Cmd+K) finds projects by name or code.
  const onSearch = useMemo(
    () => async (q: string) => {
      const s = q.toLocaleLowerCase();
      return projects
        .filter((p) => `${p.name} ${p.code} ${p.customer?.name ?? ""}`.toLocaleLowerCase().includes(s))
        .slice(0, 8)
        .map((p) => ({ id: p.id, label: p.name, detail: p.customer?.name ?? p.code, kind: msg("search.project"), icon: Briefcase, href: `/projects/${p.id}` }));
    },
    [projects, msg],
  );

  const manager = (me?.manages ?? 0) > 0;
  const nav = [
    { id: "week", label: msg("nav.week"), icon: CalendarDays, count: summary?.returned || undefined },
    { id: "approve", label: msg("nav.approve"), icon: Inbox, count: summary?.toApprove || undefined },
    ...(viewer || manager ? [{ id: "team", label: msg("nav.team"), icon: UsersRound }] : []),
    { id: "projects", label: msg("nav.projects"), icon: Briefcase, count: summary?.overBudget || undefined },
    { id: "customers", label: msg("nav.customers"), icon: Building2 },
    { id: "reports", label: msg("nav.reports"), icon: ChartColumn },
    ...(viewer
      ? [
          { id: "billing", label: msg("nav.billing"), icon: ReceiptText },
          { id: "months", label: msg("nav.months"), icon: Lock },
        ]
      : []),
    { id: "transfer", label: msg("nav.transfer"), icon: ArrowLeftRight },
  ];
  const footerNav = [
    ...(viewer
      ? [
          { id: "integrations", label: msg("nav.integrations"), icon: Plug },
          { id: "settings", label: msg("nav.settings"), icon: SettingsIcon },
        ]
      : []),
    ...(can("admin")
      ? [
          { id: "members", label: msg("nav.members"), icon: Users },
          { id: "signin", label: msg("nav.signIn"), icon: LogIn },
          { id: "tokens", label: msg("nav.apiTokens"), icon: KeyRound },
          { id: "audit-log", label: msg("nav.auditLog"), icon: ScrollText },
          { id: "backups", label: msg("nav.backups"), icon: DatabaseBackup },
        ]
      : []),
    { id: "account", label: msg("nav.account"), icon: UserRound },
  ];
  const active = route.page === "person" ? route.from : route.page === "project" ? "projects" : route.page;
  const roleName = msg(`roles.${(["owner", "admin", "editor", "viewer", "user"].includes(auth.user.role) ? auth.user.role : "user") as "user"}`);
  const ctx = me && { call, me, summary, projects, settings, onChanged: reload };
  const viewersOnly = (VIEWERS as readonly string[]).includes(route.page) && !viewer;
  const page = (() => {
    if (
      route.page === "account" ||
      route.page === "members" ||
      route.page === "signin" ||
      route.page === "tokens" ||
      route.page === "audit-log" ||
      route.page === "backups"
    )
      return <AuthSettingsPage page={route.page} />;
    if (viewersOnly) return <EmptyState title={msg("auth.viewersOnly")}>{msg("auth.viewersOnlyDetail")}</EmptyState>;
    if (!ctx)
      return failed ? (
        <EmptyState icon={<CalendarCheck />} title={msg("loadFailed")} action={<Button onClick={reload}>{msg("common.retry")}</Button>} />
      ) : (
        <PageHeader title={msg("loading")} />
      );
    switch (route.page) {
      case "person":
        return <PersonWeekPage key={`${route.email}:${route.day}`} {...ctx} email={route.email} day={route.day} from={route.from} />;
      case "project":
        return <ProjectPage key={route.id} {...ctx} id={route.id} />;
      case "approve":
        return <ApprovePage {...ctx} />;
      case "team":
        return <TeamPage {...ctx} />;
      case "projects":
        return <ProjectsPage {...ctx} />;
      case "customers":
        return <CustomersPage {...ctx} />;
      case "reports":
        return <ReportsPage {...ctx} />;
      case "billing":
        return <BillingPage {...ctx} />;
      case "months":
        return <MonthsPage {...ctx} />;
      case "transfer":
        return <TransferPage {...ctx} />;
      case "integrations":
        return <IntegrationsPage {...ctx} />;
      case "settings":
        return ctx.settings ? <SettingsFilePage {...ctx} settings={ctx.settings} /> : <PageHeader title={msg("loading")} />;
      default:
        return <WeekPage key={route.day ?? "this"} {...ctx} day={route.day ?? null} />;
    }
  })();

  return (
    <AppShell
      product="time"
      onSearch={onSearch}
      about={colophon}
      nav={nav}
      activeNav={active}
      onNavigate={(id) => navigate(`/${id}`)}
      connectedProducts={products.map((p) => p.id)}
      onSwitchProduct={(id) => {
        const to = products.find((p) => p.id === id);
        if (to) window.location.assign(to.url);
      }}
      footerNav={account.settings(footerNav)}
      user={{ name: auth.user.name, role: roleName, ...account.user }}
      theme={theme}
      onThemeChange={setTheme}
      onLanguageChange={(code) => setLocale(toLocale(code))}
    >
      {settings?.file?.error && route.page !== "settings" && (
        <Callout tone="danger" title={msg("file.notApplied")} className="mb-2.5">
          {settings.file.error}
        </Callout>
      )}
      {page}
    </AppShell>
  );
}

export function App() {
  const installBrand = useInstallBrand();
  const [theme] = useThemePreference();
  const [locale] = useLocalePreference();
  setViewerLocale(locale);
  return (
    // The install's brand from config/brand.env (ADR 0053); OpenAsy's own look where it sets none.
    <BrandProvider theme={theme} locale={locale} brand={{ name: "OpenAsy", organization: undefined, ...installBrand }} className="min-h-screen">
      <AuthGate product="OpenAsy Time">
        <Product />
      </AuthGate>
    </BrandProvider>
  );
}
