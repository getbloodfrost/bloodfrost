import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronsLeft, ChevronsRight, Fingerprint, Lock, LogOut, Menu, Moon, RefreshCw, Search, Sun, X } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { VirtualKeysInfoTooltip } from "@/components/VirtualKeysInfoTooltip";
import { PasskeysDialog } from "@/components/PasskeysDialog";
import { UpdatesDialog } from "@/components/UpdatesDialog";
import { CommandPalette } from "@/components/CommandPalette";
import { RoleBadge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { DialogActions, ModalDialog, scrimClass } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/input";
import { DropdownMenu } from "@/components/ui/menu";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import type { User } from "@/types";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { navGroups, navItems } from "@/lib/navigation";
import { useChangePasswordMutation, useCheckUpdatesMutation, useSystemInfo, useUpdateStatus } from "@/lib/queries";
import { cn, readLocal, writeLocal } from "@/lib/utils";

const SIDEBAR_KEY = "bf_sidebar";
const shortcutLabel = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";

function Navigation({ admin, rail = false, onNavigate }: { admin: boolean; rail?: boolean; onNavigate?: () => void }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return (
    <nav aria-label="Main navigation" className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-3">
      {navGroups.map((group) => (
        <div key={group.label} className="mb-3">
          {rail ? (
            <div className="mx-2 mb-2 border-t border-border first:border-0" />
          ) : (
            <div className="px-2 pb-1 text-meta font-medium text-muted">{group.label}</div>
          )}
          <ul className="space-y-0.5">
            {group.items
              .filter((item) => admin || !item.admin)
              .map((item) => {
                const Icon = item.icon;
                const active = pathname === item.to;
                return (
                  <li key={item.to}>
                    <Tooltip text={item.label} side="right" disabled={!rail}>
                      <Link
                        to={item.to}
                        onClick={onNavigate}
                        aria-current={active ? "page" : undefined}
                        aria-label={rail ? item.label : undefined}
                        className={cn(
                          "relative flex h-8 items-center gap-2.5 rounded-md text-body font-medium transition-colors",
                          rail ? "justify-center" : "px-2",
                          active
                            ? "bg-frost/10 text-frost before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-frost"
                            : "text-muted hover:bg-hover hover:text-foreground",
                        )}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden="true" />
                        {rail ? null : <span className="truncate">{item.label}</span>}
                      </Link>
                    </Tooltip>
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const changePassword = useChangePasswordMutation();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) return;
    setCurrent("");
    setNext("");
    setError("");
  }, [open]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      await changePassword.mutateAsync({ current_password: current, new_password: next });
      onOpenChange(false);
      toast("Password updated", "success");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "The current password is incorrect." : errorMessage(err));
    }
  };

  return (
    <ModalDialog open={open} onOpenChange={onOpenChange} title="Change password">
      <form className="space-y-3" onSubmit={(event) => void submit(event)}>
        <FormError message={error} />
        <Field label="Current password">
          {(field) => (
            <Input {...field} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          )}
        </Field>
        <Field label="New password" hint="At least 8 characters">
          {(field) => (
            <Input {...field} type="password" autoComplete="new-password" minLength={8} required value={next} onChange={(e) => setNext(e.target.value)} />
          )}
        </Field>
        <DialogActions>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={changePassword.isPending}>
            {changePassword.isPending ? "Updating…" : "Update password"}
          </Button>
        </DialogActions>
      </form>
    </ModalDialog>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, completeSession, isGlobalAdmin, signOut, theme, toggleTheme } = useAuth();
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [rail, setRail] = useState(() => readLocal(SIDEBAR_KEY) === "rail");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [passkeysOpen, setPasskeysOpen] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const main = useRef<HTMLElement>(null);
  const updateCheckAttempted = useRef(false);
  const admin = isGlobalAdmin();
  const systemInfo = useSystemInfo(admin);
  const updates = useUpdateStatus(admin);
  const checkUpdates = useCheckUpdatesMutation();
  const email = user?.email ?? "";
  const page = navItems.find((item) => item.to === pathname);

  useEffect(() => {
    document.title = `${page?.tab ?? page?.label ?? "Not found"} · Bloodfrost`;
    main.current?.scrollTo(0, 0);
  }, [page, pathname]);

  useEffect(() => {
    const status = updates.data;
    if (
      !admin ||
      updateCheckAttempted.current ||
      !status?.enabled ||
      status.disabled_by_env ||
      Math.floor(Date.now() / 1000) - status.last_checked_at < 86400
    ) {
      return;
    }
    updateCheckAttempted.current = true;
    checkUpdates.mutate({ auto: true }, { onError: () => undefined });
  }, [admin, updates.data, checkUpdates.mutate]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggleRail = () => {
    setRail(!rail);
    writeLocal(SIDEBAR_KEY, rail ? "full" : "rail");
  };

  const refresh = async () => {
    setRefreshing(true);
    await queryClient.invalidateQueries().catch(() => undefined);
    setRefreshing(false);
  };

  const [exiting, setExiting] = useState(false);
  const exitImpersonation = async () => {
    setExiting(true);
    try {
      const admin = await api<User>("/api/auth/impersonate/stop", { method: "POST" });
      await completeSession(admin);
      window.location.hash = "#/users";
    } catch (err) {
      toast(errorMessage(err), "error");
      setExiting(false);
    }
  };

  const brand = (
    <span className="flex min-w-0 items-center gap-2.5">
      <BrandMark />
      <span className="truncate text-body font-semibold">Bloodfrost</span>
    </span>
  );

  return (
    <div className="flex h-dvh overflow-hidden">
      <a
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          main.current?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[80] focus:rounded-md focus:bg-elevated focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <aside
        className={cn(
          "hidden shrink-0 flex-col border-r border-border bg-surface transition-[width] min-[860px]:flex",
          rail ? "w-14" : "w-56",
        )}
      >
        <div className={cn("flex h-12 shrink-0 items-center border-b border-border", rail ? "justify-center" : "px-4")}>
          {rail ? <BrandMark /> : brand}
        </div>
        <Navigation admin={admin} rail={rail} />
        <div className="border-t border-border p-2">
          {systemInfo.data ? (
            admin ? (
              <Tooltip
                text={`Build ${systemInfo.data.display} · ${systemInfo.data.channel} · ${systemInfo.data.commit}`}
                side="right"
              >
                <button
                  type="button"
                  data-testid="build-info"
                  onClick={() => setUpdatesOpen(true)}
                  aria-label={`Open update settings for ${systemInfo.data.display}${updates.data?.update_available ? ", update available" : ""}`}
                  className={cn(
                    "mb-1.5 flex w-full items-center rounded text-left text-meta text-muted hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-frost",
                    rail ? "justify-center px-1" : "gap-1.5 px-2",
                  )}
                >
                  <span className={cn("truncate font-mono", rail ? "text-[10px]" : "select-all")}>
                    {rail ? systemInfo.data.short_commit : systemInfo.data.display}
                  </span>
                  {updates.data?.update_available ? (
                    <>
                      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-frost" />
                      {rail ? <span className="sr-only">Update available</span> : <span className="shrink-0 text-frost">Update</span>}
                    </>
                  ) : null}
                </button>
              </Tooltip>
            ) : (
              <div
                data-testid="build-info"
                className={cn(
                  "mb-1.5 flex items-center text-meta text-muted",
                  rail ? "justify-center px-1" : "px-2",
                )}
              >
                <span className={cn("truncate font-mono", rail ? "text-[10px]" : "select-all")}>
                  {rail ? systemInfo.data.short_commit : systemInfo.data.display}
                </span>
              </div>
            )
          ) : null}
          <Tooltip text="Expand sidebar" side="right" disabled={!rail}>
            <button
              type="button"
              onClick={toggleRail}
              aria-label={rail ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!rail}
              className={buttonClass("ghost", rail ? "icon" : "md", rail ? "w-full" : "w-full justify-start px-2")}
            >
              {rail ? <ChevronsRight aria-hidden="true" /> : <ChevronsLeft aria-hidden="true" />}
              {rail ? null : "Collapse"}
            </button>
          </Tooltip>
        </div>
      </aside>

      <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className={scrimClass} />
          <Dialog.Popup className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-border bg-surface outline-none">
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-border pl-4 pr-2">
              <Dialog.Title render={<div />}>{brand}</Dialog.Title>
              <Dialog.Close type="button" aria-label="Close navigation" className={buttonClass("ghost", "icon")}>
                <X aria-hidden="true" />
              </Dialog.Close>
            </div>
            <Navigation admin={admin} onNavigate={() => setMobileOpen(false)} />
            {systemInfo.data ? (
              admin ? (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    setUpdatesOpen(true);
                  }}
                  className="w-full border-t border-border px-4 py-2.5 text-left font-mono text-meta text-muted hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-frost"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate">{systemInfo.data.display}</span>
                    {updates.data?.update_available ? (
                      <span className="flex shrink-0 items-center gap-1 text-frost">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-frost" />
                        Update
                      </span>
                    ) : null}
                  </span>
                </button>
              ) : (
                <div className="border-t border-border px-4 py-2.5 font-mono text-meta text-muted">
                  {systemInfo.data.display}
                </div>
              )
            ) : null}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      <div className="flex min-w-0 flex-1 flex-col">
        {user?.impersonating && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-400 bg-amber-100 px-4 py-2 text-table text-amber-950">
            <div className="min-w-0 break-words">
              <strong>Viewing as {email} · Impersonated by {user.impersonated_by?.email}</strong>
              <p>Password and passkey changes are disabled during impersonation.</p>
            </div>
            <Button size="sm" className="text-foreground" disabled={exiting} onClick={() => void exitImpersonation()}>
              Exit impersonation
            </Button>
          </div>
        )}
        <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-surface px-3 sm:px-4">
          <Button
            variant="ghost"
            size="icon"
            className="-ml-1 min-[860px]:hidden"
            aria-label="Open navigation"
            onClick={() => setMobileOpen(true)}
          >
            <Menu aria-hidden="true" />
          </Button>
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <h1 className="min-w-0 truncate text-title font-semibold">{page?.label ?? "Not found"}</h1>
            {page?.to === "/keys" ? <VirtualKeysInfoTooltip /> : null}
          </div>
          <button
            type="button"
            aria-label="Search the console"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={() => setPaletteOpen(true)}
            className={buttonClass("ghost", "md", "gap-2 px-2 sm:border sm:border-border sm:bg-canvas")}
          >
            <Search aria-hidden="true" />
            <span className="hidden sm:inline">Search</span>
            <kbd className="hidden rounded border border-border px-1 font-sans text-meta sm:inline">{shortcutLabel}</kbd>
          </button>
          <Tooltip text="Refresh data">
            <Button variant="ghost" size="icon" aria-label="Refresh data" disabled={refreshing} onClick={() => void refresh()}>
              <RefreshCw className={cn(refreshing && "animate-spin")} aria-hidden="true" />
            </Button>
          </Tooltip>
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          >
            {theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          </Button>
          <DropdownMenu
            label="Account menu"
            triggerClassName="grid size-7 shrink-0 place-items-center rounded-full border border-frost/40 bg-frost/10 text-meta font-semibold uppercase text-frost hover:bg-frost/20"
            trigger={email.slice(0, 1) || "?"}
            header={
              <div className="mb-1 flex items-center justify-between gap-3 border-b border-border px-2 pb-2 pt-1">
                <span className="min-w-0 truncate text-table" title={email}>
                  {email}
                </span>
                <RoleBadge role={user?.role ?? "member"} />
              </div>
            }
            actions={[
              ...(admin ? [
                { label: "Updates", icon: <RefreshCw aria-hidden="true" />, onSelect: () => setUpdatesOpen(true) },
              ] : []),
              ...(user?.impersonating ? [] : [
                { label: "Passkeys", icon: <Fingerprint aria-hidden="true" />, onSelect: () => setPasskeysOpen(true) },
                { label: "Change password", icon: <Lock aria-hidden="true" />, onSelect: () => setPasswordOpen(true) },
              ]),
              {
                label: "Sign out",
                icon: <LogOut aria-hidden="true" />,
                onSelect: () => {
                  signOut().catch(() =>
                    toast("Could not sign out. Check your connection and try again.", "error"),
                  );
                },
              },
            ]}
          />
        </header>
        <main ref={main} id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto p-3 outline-none sm:p-4">
          {children}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      {passkeysOpen && <PasskeysDialog onOpenChange={setPasskeysOpen} />}
      {admin && updatesOpen ? <UpdatesDialog open onOpenChange={setUpdatesOpen} systemInfo={systemInfo.data} /> : null}
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
    </div>
  );
}
