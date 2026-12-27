import { setToken } from "./api";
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

const THEME_KEY = "bf_theme";

export interface AppState {
  user: User | null;
  authStatus: AuthStatus;
  inviteToken: string;
  activeView: ViewId;
  mobileNavOpen: boolean;
  theme: "dark" | "light";
  teams: Team[];
  users: User[];
  invitations: Invitation[];
  keys: VirtualKey[];
  usage: UsageEntry[];
  logs: RequestLog[];
  auditLogs: AuditLog[];
  providers: ProvidersDocument | null;
  models: ModelItem[];
  loading: Record<string, boolean>;
}

function loadTheme(): "dark" | "light" {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore
  }
  return "dark";
}

export function detectInviteToken(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = (params.get("invite") || "").trim();
    if (fromQuery) return fromQuery;
    const path = window.location.pathname || "";
    if (path.startsWith("/invite/")) {
      const seg = decodeURIComponent(path.slice("/invite/".length).split("/")[0] || "").trim();
      if (seg) return seg;
    }
  } catch {
    // ignore
  }
  return "";
}

export function clearInviteUrl(): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("invite");
    if (url.pathname.startsWith("/invite/")) {
      url.pathname = "/";
    }
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
  } catch {
    // ignore
  }
}

export const state: AppState = {
  user: null,
  authStatus: { bootstrapped: true, signup_enabled: false },
  inviteToken: detectInviteToken(),
  activeView: "overview",
  mobileNavOpen: false,
  theme: loadTheme(),
  teams: [],
  users: [],
  invitations: [],
  keys: [],
  usage: [],
  logs: [],
  auditLogs: [],
  providers: null,
  models: [],
  loading: {},
};

const listeners = new Set<() => void>();

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify(): void {
  for (const fn of listeners) {
    fn();
  }
}

export function isGlobalAdmin(): boolean {
  return state.user?.role === "admin";
}

export function applyTheme(theme: "dark" | "light"): void {
  state.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
  notify();
}

export function toggleTheme(): void {
  applyTheme(state.theme === "dark" ? "light" : "dark");
}

export function resetSessionUI(): void {
  setToken("");
  state.user = null;
  state.teams = [];
  state.users = [];
  state.invitations = [];
  state.keys = [];
  state.usage = [];
  state.logs = [];
  state.auditLogs = [];
  state.providers = null;
  state.models = [];
  state.loading = {};
  state.mobileNavOpen = false;
  state.activeView = "overview";
  notify();
}

export function teamNameById(id: number): string {
  const team = state.teams.find((t) => t.id === id);
  return team ? team.name : `Team #${id}`;
}

export function userEmailById(id: number): string {
  if (!id) return "Shared / Legacy";
  const u = state.users.find((x) => x.id === id);
  if (u) return u.email;
  if (state.user && state.user.id === id) return state.user.email;
  return `User #${id}`;
}

export function keyNameById(id: number): string {
  const k = state.keys.find((x) => x.id === id);
  return k ? k.name : `Key #${id}`;
}
