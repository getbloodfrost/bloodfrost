import type { ReactNode } from "react";
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
} from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { useAuth } from "@/lib/auth";
import { AuditPage } from "@/views/AuditPage";
import { KeysPage } from "@/views/KeysPage";
import { LogsPage } from "@/views/LogsPage";
import { OverviewPage } from "@/views/OverviewPage";
import { ProvidersPage } from "@/views/ProvidersPage";
import { TeamsPage } from "@/views/TeamsPage";
import { UsagePage } from "@/views/UsagePage";
import { UsersInvitesPage } from "@/views/UsersInvitesPage";

function RootLayout() {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

function AdminOnly({ children }: { children: ReactNode }) {
  const { isGlobalAdmin } = useAuth();
  return isGlobalAdmin() ? <>{children}</> : <Navigate to="/overview" replace />;
}

const rootRoute = createRootRoute({ component: RootLayout });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => <Navigate to="/overview" replace />,
});
const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/overview",
  component: OverviewPage,
});
const keysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/keys",
  component: KeysPage,
});
const teamsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/teams",
  component: TeamsPage,
});
const usersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/users",
  component: () => (
    <AdminOnly>
      <UsersInvitesPage />
    </AdminOnly>
  ),
});
const providersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/providers",
  component: ProvidersPage,
});
const usageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/usage",
  component: UsagePage,
});
const logsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/logs",
  component: LogsPage,
});
const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/audit",
  component: () => (
    <AdminOnly>
      <AuditPage />
    </AdminOnly>
  ),
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  overviewRoute,
  keysRoute,
  teamsRoute,
  usersRoute,
  providersRoute,
  usageRoute,
  logsRoute,
  auditRoute,
]);

export const router = createRouter({
  routeTree,
  history: createHashHistory(),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
