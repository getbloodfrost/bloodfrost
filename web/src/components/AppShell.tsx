import { useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  BarChart3,
  FileText,
  Key,
  Lock,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  Server,
  Shield,
  Sun,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ModalDialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useChangePasswordMutation } from "@/lib/queries";
import { cn } from "@/lib/utils";

const navItems = [
  { to: "/overview", label: "Overview", icon: Activity },
  { to: "/keys", label: "Virtual Keys", icon: Key },
  { to: "/teams", label: "Teams", icon: Users },
  { to: "/users", label: "Users & Invites", icon: UserPlus, admin: true },
  { to: "/providers", label: "Providers", icon: Server },
  { to: "/usage", label: "Usage", icon: BarChart3 },
  { to: "/logs", label: "Request Logs", icon: FileText },
  { to: "/audit", label: "Audit Logs", icon: Shield, admin: true },
] as const;

const routeTitles: Record<string, string> = {
  "/": "Overview",
  "/overview": "Overview",
  "/keys": "Virtual Keys",
  "/teams": "Teams",
  "/users": "Users & Invites",
  "/providers": "Providers",
  "/usage": "Usage",
  "/logs": "Request Logs",
  "/audit": "Audit Logs",
};

interface SidebarContentProps {
  admin: boolean;
  email: string;
  role: "admin" | "member";
  onNavigate: () => void;
  onChangePassword: () => void;
  onSignOut: () => void;
}

function BloodfrostMark() {
  return (
    <svg viewBox="0 0 64 64" className="h-8 w-8 shrink-0" aria-hidden="true">
      <path fill="#ef4444" d="M32 2 47.2 21H27L39 36 20.4 59.25C13.3 55.2 8.5 47.7 8.5 39 8.5 33.5 10.4 29 14.4 24Z" />
      <path fill="#cf3036" d="M27 21 39 36 20.4 59.25Z" />
      <path fill="#93c5fd" d="M39 26H51.2C54.1 29.8 55.5 34.2 55.5 39 55.5 52 45 62.5 32 62.5 30 62.5 28 62.25 26.4 61.75L47 36Z" />
      <path fill="#eef2f8" fillOpacity="0.6" d="M39 26H51.2L47 36Z" />
    </svg>
  );
}

function SidebarContent({
  admin,
  email,
  role,
  onNavigate,
  onChangePassword,
  onSignOut,
}: SidebarContentProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-border px-5 py-5">
        <BloodfrostMark />
        <div>
          <div className="text-base font-semibold tracking-tight text-foreground">Bloodfrost</div>
          <div className="text-xs text-muted">Admin Console</div>
        </div>
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4" aria-label="Main navigation">
        {navItems
          .filter((item) => admin || !("admin" in item && item.admin))
          .map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                onClick={onNavigate}
                className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-muted transition-colors hover:bg-hover hover:text-foreground"
                activeProps={{ className: "bg-hover text-frost", "aria-current": "page" }}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            );
          })}
      </nav>
      <div className="border-t border-border p-4">
        <div className="mb-3 min-w-0">
          <div className="truncate text-sm text-foreground" title={email}>
            {email}
          </div>
          <Badge variant={role === "admin" ? "admin" : "member"} className="mt-2">
            {role === "admin" ? "Global admin" : "Member"}
          </Badge>
        </div>
        <div className="flex flex-col gap-2">
          <Button variant="ghost" size="sm" onClick={onChangePassword} className="justify-start">
            <Lock className="mr-2 h-4 w-4" aria-hidden="true" />
            Change Password
          </Button>
          <Button variant="ghost" size="sm" onClick={onSignOut} className="justify-start text-danger">
            <LogOut className="mr-2 h-4 w-4" aria-hidden="true" />
            Sign Out
          </Button>
        </div>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, isGlobalAdmin, signOut, theme, toggleTheme } = useAuth();
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const changePassword = useChangePasswordMutation();
  const admin = isGlobalAdmin();
  const email = user?.email ?? "";
  const role = user?.role ?? "member";

  const refresh = async () => {
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries();
      toast("Dashboard refreshed", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setRefreshing(false);
    }
  };

  const submitPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      await changePassword.mutateAsync({ current_password: currentPassword, new_password: newPassword });
      setPasswordOpen(false);
      setCurrentPassword("");
      setNewPassword("");
      toast("Password updated", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const sidebarProps: SidebarContentProps = {
    admin,
    email,
    role,
    onNavigate: () => setMobileOpen(false),
    onChangePassword: () => setPasswordOpen(true),
    onSignOut: () => {
      void signOut().catch((err: unknown) => toast(errorMessage(err), "error"));
    },
  };

  return (
    <div className="flex min-h-screen bg-canvas text-foreground">
      {mobileOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-40 bg-black/60 min-[860px]:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-72 shrink-0 flex-col border-r border-border bg-sidebar transition-transform min-[860px]:sticky min-[860px]:top-0 min-[860px]:z-10 min-[860px]:h-screen min-[860px]:translate-x-0",
          mobileOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <button
          type="button"
          aria-label="Close navigation"
          className="absolute right-3 top-3 rounded-md p-2 text-muted hover:bg-hover hover:text-foreground min-[860px]:hidden"
          onClick={() => setMobileOpen(false)}
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
        <SidebarContent {...sidebarProps} />
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-border bg-canvas/95 px-4 backdrop-blur sm:px-6">
          <Button
            variant="ghost"
            size="icon"
            className="min-[860px]:hidden"
            aria-label="Open navigation"
            onClick={() => setMobileOpen(true)}
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-semibold">{routeTitles[pathname] ?? "Admin Console"}</h1>
            <p className="hidden text-xs text-muted sm:block">Gateway administration and observability</p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void refresh()}
            disabled={refreshing}
            aria-label="Refresh dashboard"
          >
            <RefreshCw className={cn("mr-2 h-4 w-4", refreshing && "animate-spin")} aria-hidden="true" />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          >
            {theme === "dark" ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </Button>
        </header>
        <main className="p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
      <ModalDialog
        open={passwordOpen}
        onOpenChange={(open) => {
          setPasswordOpen(open);
          if (!open) {
            setCurrentPassword("");
            setNewPassword("");
          }
        }}
        title="Change Password"
        description="Update the password for your current Bloodfrost account."
      >
        <form className="space-y-4" onSubmit={(event) => void submitPassword(event)}>
          <label className="block space-y-1 text-sm">
            <span className="text-muted">Current password</span>
            <Input
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-muted">New password</span>
            <Input
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setPasswordOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={changePassword.isPending}>
              {changePassword.isPending ? "Updating…" : "Update Password"}
            </Button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
