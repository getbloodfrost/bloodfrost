import type { ReactNode } from "react";
import { createHashHistory, createRootRoute, createRoute, createRouter, Link, Outlet, redirect } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { Button, buttonClass } from "@/components/ui/button";
import { EmptyState, ErrorState } from "@/components/ui/feedback";
import { useAuth } from "@/lib/auth";
import { OUTCOMES, STATUS_CLASSES, WINDOWS, type LogFilters } from "@/lib/metrics";
import { AnalyticsPage } from "@/views/AnalyticsPage";
import { AuditPage } from "@/views/AuditPage";
import { KeysPage } from "@/views/KeysPage";
import { LogsPage } from "@/views/LogsPage";
import { OverviewPage } from "@/views/OverviewPage";
import { PlaygroundPage } from "@/views/PlaygroundPage";
import { ProvidersPage } from "@/views/ProvidersPage";
import { TeamsPage } from "@/views/TeamsPage";
import { UsersInvitesPage } from "@/views/UsersInvitesPage";
import type { WindowId } from "@/types";

type RawSearch = Record<string, unknown>;

function text(value: unknown): string | undefined {
  if (typeof value === "string") return value || undefined;
  return typeof value === "number" || typeof value === "boolean" ? String(value) : undefined;
}

function id(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function oneOf<T extends string>(value: unknown, options: readonly T[]): T | undefined {
  return options.find((option) => option === value);
}

function flag(value: unknown): true | undefined {
  return value === true || value === 1 || value === "true" ? true : undefined;
}

export type LogsSearch = LogFilters & { log?: number; live?: true };
export interface AnalyticsSearch {
  window?: WindowId;
  team_id?: number;
  key_id?: number;
  model?: string;
}
export interface KeysSearch {
  q?: string;
  status?: "active" | "expired" | "revoked";
  team_id?: number;
  key?: number;
  create?: true;
}

function RootLayout() {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

function NotFoundPage() {
  return (
    <EmptyState
      className="py-24"
      title="Page not found"
      description="This address does not match any console page. It may have moved or been mistyped."
      action={
        <Link to="/" className={buttonClass("primary")}>
          Back to Overview
        </Link>
      }
    />
  );
}

function AdminOnly({ children }: { children: ReactNode }) {
  const { isGlobalAdmin } = useAuth();
  if (isGlobalAdmin()) return <>{children}</>;
  return (
    <EmptyState
      className="py-24"
      title="Administrator access required"
      description="Ask a global administrator if you need this page."
      action={
        <Link to="/" className={buttonClass()}>
          Back to Overview
        </Link>
      }
    />
  );
}

const rootRoute = createRootRoute({ component: RootLayout, notFoundComponent: NotFoundPage });

const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: (s: RawSearch): { window?: WindowId } => ({ window: oneOf(s.window, WINDOWS) }),
  component: OverviewPage,
});
const logsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/logs",
  validateSearch: (s: RawSearch): LogsSearch => ({
    search: text(s.search),
    outcome: oneOf(s.outcome, OUTCOMES),
    status: oneOf(s.status, STATUS_CLASSES),
    model: text(s.model),
    key_id: id(s.key_id),
    team_id: id(s.team_id),
    window: oneOf(s.window, WINDOWS),
    since: id(s.since),
    until: id(s.until),
    log: id(s.log),
    live: flag(s.live),
  }),
  component: LogsPage,
});
const analyticsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/analytics",
  validateSearch: (s: RawSearch): AnalyticsSearch => ({
    window: oneOf(s.window, WINDOWS),
    team_id: id(s.team_id),
    key_id: id(s.key_id),
    model: text(s.model),
  }),
  component: AnalyticsPage,
});
const playgroundRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/playground",
  validateSearch: (s: RawSearch): { key_id?: number; model?: string } => ({ key_id: id(s.key_id), model: text(s.model) }),
  component: PlaygroundPage,
});
const providersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/providers",
  validateSearch: (s: RawSearch): { q?: string } => ({ q: text(s.q) }),
  component: ProvidersPage,
});
const keysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/keys",
  validateSearch: (s: RawSearch): KeysSearch => ({
    q: text(s.q),
    status: oneOf(s.status, ["active", "expired", "revoked"] as const),
    team_id: id(s.team_id),
    key: id(s.key),
    create: flag(s.create),
  }),
  component: KeysPage,
});
const teamsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/teams",
  validateSearch: (s: RawSearch): { q?: string; team?: number; create?: true } => ({
    q: text(s.q),
    team: id(s.team),
    create: flag(s.create),
  }),
  component: TeamsPage,
});
const usersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/users",
  validateSearch: (s: RawSearch): { q?: string; tab?: "invitations" } => ({
    q: text(s.q),
    tab: oneOf(s.tab, ["invitations"] as const),
  }),
  component: () => (
    <AdminOnly>
      <UsersInvitesPage />
    </AdminOnly>
  ),
});
const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/audit",
  validateSearch: (s: RawSearch): { search?: string; action?: string; entry?: number } => ({
    search: text(s.search),
    action: text(s.action),
    entry: id(s.entry),
  }),
  component: () => (
    <AdminOnly>
      <AuditPage />
    </AdminOnly>
  ),
});

// Addresses used by earlier consoles.
const oldOverviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/overview",
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
const oldUsageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/usage",
  beforeLoad: () => {
    throw redirect({ to: "/analytics", replace: true });
  },
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    overviewRoute,
    logsRoute,
    analyticsRoute,
    playgroundRoute,
    providersRoute,
    keysRoute,
    teamsRoute,
    usersRoute,
    auditRoute,
    oldOverviewRoute,
    oldUsageRoute,
  ]),
  history: createHashHistory(),
  defaultErrorComponent: ({ error, reset }) => (
    <div className="py-16">
      <ErrorState error={error} />
      <div className="text-center">
        <Button onClick={reset}>Reload this page</Button>
      </div>
    </div>
  ),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
