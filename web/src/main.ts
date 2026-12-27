import "./styles/main.css";
import { api, errorMessage, getToken, setUnauthorizedHandler } from "./api";
import { openModal } from "./components/Modal";
import { toast } from "./components/Toast";
import { clear, el, icon } from "./dom";
import { applyTheme, isGlobalAdmin, notify, resetSessionUI, state, subscribe, toggleTheme } from "./state";
import type {
  AuditLog,
  AuthStatus,
  Invitation,
  ModelItem,
  ProvidersDocument,
  RequestLog,
  Team,
  UsageEntry,
  User,
  ViewId,
  VirtualKey,
} from "./types";
import { renderAuthView } from "./views/AuthView";
import { renderAuditView } from "./views/AuditView";
import { renderKeysView, openCreateKeyModal } from "./views/KeysView";
import { renderLogsView } from "./views/LogsView";
import { renderOverviewView } from "./views/OverviewView";
import { renderProvidersView } from "./views/ProvidersView";
import { renderTeamsView } from "./views/TeamsView";
import { renderUsageView } from "./views/UsageView";
import { openInviteUserModal, renderUsersInvitesView } from "./views/UsersInvitesView";

interface TeamsResponse {
  teams: Team[];
}
interface KeysResponse {
  keys: VirtualKey[];
}
interface UsageResponse {
  usage: UsageEntry[];
}
interface LogsResponse {
  logs: RequestLog[];
}
interface ModelsResponse {
  data: ModelItem[];
}
interface UsersResponse {
  users: User[];
}
interface InvitationsResponse {
  invitations: Invitation[];
}
interface AuditResponse {
  logs: AuditLog[];
}

interface NavItem {
  id: ViewId;
  label: string;
  iconName: string;
  adminOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { id: "overview", label: "Overview", iconName: "overview" },
  { id: "keys", label: "Virtual Keys", iconName: "key" },
  { id: "teams", label: "Teams & Models", iconName: "teams" },
  { id: "users", label: "Users & Invites", iconName: "users", adminOnly: true },
  { id: "providers", label: "Providers & Routing", iconName: "providers" },
  { id: "usage", label: "Usage & Budgets", iconName: "usage" },
  { id: "logs", label: "Request Logs", iconName: "logs" },
  { id: "audit", label: "Audit Logs", iconName: "audit", adminOnly: true },
];

const appElement = document.getElementById("app");
if (!appElement) throw new Error("Application root is missing");
const app: HTMLElement = appElement;
let bootComplete = false;

void resetSessionUI;

setUnauthorizedHandler(() => {
  bootComplete = true;
  resetSessionUI();
  toast("Session expired. Please sign in again.", "error");
});

async function loadAllData(): Promise<void> {
  const admin = isGlobalAdmin();
  const [teamsResponse, keysResponse, usageResponse, logsResponse, providers, modelsResponse, usersResponse, invitationsResponse, auditResponse] =
    await Promise.all(
      [
        api<TeamsResponse>("/api/teams"),
        api<KeysResponse>("/api/virtual-keys"),
        api<UsageResponse>("/api/governance/usage"),
        api<LogsResponse>("/api/governance/logs"),
        api<ProvidersDocument>("/api/providers"),
        api<ModelsResponse>("/v1/models"),
        admin ? api<UsersResponse>("/api/users") : Promise.resolve(null),
        admin ? api<InvitationsResponse>("/api/invitations") : Promise.resolve(null),
        admin ? api<AuditResponse>("/api/governance/audit-logs") : Promise.resolve(null),
      ] as const,
    );
  state.teams = teamsResponse.teams;
  state.keys = keysResponse.keys;
  state.usage = usageResponse.usage;
  state.logs = logsResponse.logs;
  state.providers = providers;
  state.models = modelsResponse.data || [];
  state.users = usersResponse?.users ?? [];
  state.invitations = invitationsResponse?.invitations ?? [];
  state.auditLogs = auditResponse?.logs ?? [];
  notify();
}

function navigate(view: ViewId): void {
  const nextView = (view === "users" || view === "audit") && !isGlobalAdmin() ? "overview" : view;
  state.activeView = nextView;
  state.mobileNavOpen = false;
  const nextHash = "#" + nextView;
  if (window.location.hash !== nextHash) window.location.hash = nextHash;
  notify();
}

function routeFromHash(): void {
  const requested = window.location.hash.replace(/^#/, "") as ViewId;
  const item = NAV_ITEMS.find((candidate) => candidate.id === requested);
  if (!item || (item.adminOnly && !isGlobalAdmin())) {
    if (window.location.hash !== "#overview") {
      window.location.hash = "#overview";
      return;
    }
    state.activeView = "overview";
  } else {
    state.activeView = item.id;
  }
  state.mobileNavOpen = false;
  notify();
}

function overviewView(): HTMLElement {
  return renderOverviewView({
    onNavigate: navigate,
    onOpenCreateKey: () => openCreateKeyModal(loadAllData),
    onOpenInvite: () => openInviteUserModal(loadAllData),
    onRefresh: loadAllData,
  });
}

function currentView(): HTMLElement {
  switch (state.activeView) {
    case "overview":
      return overviewView();
    case "keys":
      return renderKeysView({ onRefresh: loadAllData });
    case "teams":
      return renderTeamsView({ onRefresh: loadAllData });
    case "users":
      return isGlobalAdmin() ? renderUsersInvitesView({ onRefresh: loadAllData }) : overviewView();
    case "providers":
      return renderProvidersView({ onRefresh: loadAllData });
    case "usage":
      return renderUsageView({ onRefresh: loadAllData });
    case "logs":
      return renderLogsView({ onRefresh: loadAllData });
    case "audit":
      return isGlobalAdmin() ? renderAuditView({ onRefresh: loadAllData }) : overviewView();
    default:
      return overviewView();
  }
}

function themeButton(): HTMLButtonElement {
  const dark = state.theme === "dark";
  const label = dark ? "Switch to light theme" : "Switch to dark theme";
  return el(
    "button",
    {
      type: "button",
      className: "btn btn-ghost btn-icon",
      title: label,
      attrs: { "aria-label": label },
      onClick: () => toggleTheme(),
    },
    icon(dark ? "sun" : "moon"),
  );
}

function passwordField(labelText: string, autoComplete: string): HTMLLabelElement {
  return el(
    "label",
    { className: "field" },
    el("span", { className: "field-label" }, labelText),
    el("input", { className: "input", type: "password", required: true, minLength: 8, autoComplete }),
  );
}

function openChangePasswordModal(): void {
  const currentField = passwordField("Current Password", "current-password");
  const nextField = passwordField("New Password", "new-password");
  const confirmationField = passwordField("Confirm New Password", "new-password");
  const currentInput = currentField.querySelector("input") as HTMLInputElement;
  const nextInput = nextField.querySelector("input") as HTMLInputElement;
  const confirmationInput = confirmationField.querySelector("input") as HTMLInputElement;
  const error = el("p", { className: "form-error", hidden: true });
  let modal: { close: () => void } | null = null;
  const submit = el("button", { type: "submit", className: "btn btn-primary" }, "Change Password");
  const form = el(
    "form",
    {
      className: "form-stack",
      onSubmit: (event) => {
        event.preventDefault();
        void (async () => {
          error.hidden = true;
          if (nextInput.value.length < 8) {
            error.textContent = "New password must be at least 8 characters.";
            error.hidden = false;
            return;
          }
          if (nextInput.value !== confirmationInput.value) {
            error.textContent = "New passwords do not match.";
            error.hidden = false;
            return;
          }
          submit.disabled = true;
          try {
            await api<Record<string, unknown>>("/api/auth/change-password", {
              method: "POST",
              body: { current_password: currentInput.value, new_password: nextInput.value },
            });
            modal?.close();
            toast("Password changed", "success");
          } catch (err) {
            error.textContent = errorMessage(err);
            error.hidden = false;
          } finally {
            submit.disabled = false;
          }
        })();
      },
    },
    currentField,
    nextField,
    confirmationField,
    error,
    el("div", { className: "toolbar" }, submit, el("button", { type: "button", className: "btn btn-secondary", onClick: () => modal?.close() }, "Cancel")),
  );
  modal = openModal({ title: "Change Password", body: form });
}

async function signOut(): Promise<void> {
  try {
    await api<Record<string, unknown>>("/api/auth/logout", { method: "POST" });
  } catch (err) {
    toast(errorMessage(err), "error");
  } finally {
    resetSessionUI();
    bootComplete = true;
    if (window.location.hash !== "#overview") window.location.hash = "#overview";
    toast("Signed out", "info");
  }
}

function renderAuth(): HTMLElement {
  return renderAuthView({
    onAuthenticated: async () => {
      const me = await api<User>("/api/auth/me");
      state.user = me;
      bootComplete = true;
      try {
        await loadAllData();
      } catch (err) {
        toast(errorMessage(err), "error");
      }
    },
  });
}

function renderShell(): HTMLElement {
  const user = state.user;
  if (!user) return renderAuth();
  const shell = el("div", { className: state.mobileNavOpen ? "app-shell mobile-nav-open" : "app-shell" });
  const backdrop = el("div", {
    className: state.mobileNavOpen ? "sidebar-backdrop open" : "sidebar-backdrop",
    hidden: !state.mobileNavOpen,
    onClick: () => {
      state.mobileNavOpen = false;
      notify();
    },
  });
  const nav = el("nav", { className: "nav-section", attrs: { "aria-label": "Console sections" } });
  nav.appendChild(el("div", { className: "nav-label" }, "Console"));
  for (const item of NAV_ITEMS) {
    if (item.adminOnly && !isGlobalAdmin()) continue;
    const active = state.activeView === item.id;
    nav.appendChild(
      el(
        "a",
        {
          className: active ? "nav-item active" : "nav-item",
          href: "#" + item.id,
          attrs: active ? { "aria-current": "page" } : {},
          onClick: (event) => {
            event.preventDefault();
            navigate(item.id);
          },
        },
        icon(item.iconName),
        item.label,
      ),
    );
  }
  const sidebar = el(
    "aside",
    { className: state.mobileNavOpen ? "sidebar open" : "sidebar" },
    el(
      "div",
      { className: "sidebar-brand" },
      el("span", { className: "sidebar-brand-mark" }, icon("brand-mark")),
      el("span", {}, "Bloodfrost"),
    ),
    nav,
    el(
      "div",
      { className: "sidebar-footer" },
      el("div", { className: "account-email mono" }, user.email),
      el("span", { className: user.role === "admin" ? "badge badge-admin" : "badge badge-member" }, user.role),
      el("button", { type: "button", className: "btn btn-ghost btn-sm", onClick: openChangePasswordModal }, "Change Password"),
      el("button", { type: "button", className: "btn btn-ghost btn-sm", onClick: () => void signOut() }, icon("logout"), "Sign Out"),
    ),
  );
  const title = NAV_ITEMS.find((item) => item.id === state.activeView)?.label ?? "Overview";
  const topbar = el(
    "header",
    { className: "topbar" },
    el(
      "div",
      { className: "topbar-left" },
      el(
        "button",
        {
          type: "button",
          className: "mobile-menu-btn btn-icon",
          attrs: { "aria-label": "Toggle navigation" },
          onClick: () => {
            state.mobileNavOpen = !state.mobileNavOpen;
            notify();
          },
        },
        icon("menu"),
      ),
      el("h2", {}, title),
    ),
    el("div", { className: "topbar-right" }, themeButton()),
  );
  const mainWrap = el(
    "div",
    { className: "main-wrap" },
    topbar,
    el("main", { className: "page-body", id: "main-content", tabIndex: -1 }, currentView()),
  );
  shell.appendChild(backdrop);
  shell.appendChild(sidebar);
  shell.appendChild(mainWrap);
  return shell;
}

function renderApp(): void {
  const active = document.activeElement;
  const controls = Array.from(app.querySelectorAll<HTMLElement>("input, select, textarea, button, a[href]"));
  const focusIndex = active && app.contains(active) ? controls.indexOf(active as HTMLElement) : -1;
  const selection =
    active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      ? ([active.selectionStart, active.selectionEnd] as const)
      : null;
  clear(app);
  if (!bootComplete) {
    app.appendChild(el("div", { className: "empty-state", role: "status" }, "Loading Bloodfrost Console…"));
    return;
  }
  if (!state.user) {
    app.appendChild(renderAuth());
    return;
  }
  app.appendChild(renderShell());
  if (focusIndex >= 0) {
    const next = Array.from(app.querySelectorAll<HTMLElement>("input, select, textarea, button, a[href]"))[focusIndex];
    next?.focus({ preventScroll: true });
    if ((next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement) && selection && !(next instanceof HTMLInputElement && next.type === "number")) {
      next.setSelectionRange(selection[0] ?? 0, selection[1] ?? 0);
    }
  }
}

async function boot(): Promise<void> {
  applyTheme(state.theme);
  try {
    const status = await api<AuthStatus>("/api/auth/status", { auth: false });
    state.authStatus = {
      bootstrapped: status.bootstrapped === true,
      signup_enabled: status.signup_enabled === true,
    };
  } catch (err) {
    state.authStatus = { bootstrapped: true, signup_enabled: false };
    toast(errorMessage(err), "error");
  }
  if (state.inviteToken) {
    resetSessionUI();
  } else if (getToken()) {
    try {
      const me = await api<User>("/api/auth/me");
      state.user = me;
    } catch {
      resetSessionUI();
    }
    if (state.user) {
      try {
        await loadAllData();
      } catch (err) {
        toast(errorMessage(err), "error");
      }
    }
  }
  bootComplete = true;
  routeFromHash();
  renderApp();
}

window.addEventListener("hashchange", routeFromHash);
subscribe(renderApp);
void boot();
