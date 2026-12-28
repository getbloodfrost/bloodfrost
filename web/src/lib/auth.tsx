import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
import { ApiError, api, errorMessage, advanceSession, isAborted, setUnauthorizedHandler } from "./api";
import { queryKeys, useAuthStatus } from "./queries";
import { readLocal, writeLocal } from "./utils";
import type { AuthStatus, User } from "../types";

const THEME_KEY = "bf_theme";

export function detectInviteToken(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = (params.get("invite") || "").trim();
    if (fromQuery) return fromQuery;
    const path = window.location.pathname || "";
    if (path.startsWith("/invite/")) {
      return decodeURIComponent(path.slice("/invite/".length).split("/")[0] || "").trim();
    }
  } catch {
    // A malformed escape sequence is not a usable invitation.
  }
  return "";
}

export function clearInviteUrl(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("invite");
  if (url.pathname.startsWith("/invite/")) url.pathname = "/";
  window.history.replaceState({}, "", url.pathname + url.search + url.hash);
}

type Theme = "dark" | "light";

function loadTheme(): Theme {
  const saved = readLocal(THEME_KEY);
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyThemeClass(theme: Theme): void {
  const root = document.documentElement;
  root.classList.remove("dark", "light");
  root.classList.add(theme);
  root.setAttribute("data-theme", theme);
}

export interface AuthContextValue {
  user: User | null;
  booting: boolean;
  bootError: string;
  retryBoot: () => void;
  authStatus: AuthStatus;
  inviteToken: string;
  theme: Theme;
  isGlobalAdmin: () => boolean;
  toggleTheme: () => void;
  clearInvite: () => void;
  completeSession: (user: User) => Promise<void>;
  resetSessionUI: () => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Only the anonymous bootstrap and signup flags may outlive a session.
function belongsToSession(query: Query): boolean {
  return query.queryKey.join("/") !== queryKeys.authStatus.join("/");
}

export function clearSessionCacheForClient(queryClient: QueryClient): void {
  void queryClient.cancelQueries({ predicate: belongsToSession });
  queryClient.removeQueries({ predicate: belongsToSession });
  queryClient.getMutationCache().clear();
}

export function resetSessionUIForClient(queryClient: QueryClient): void {
  advanceSession();
  clearSessionCacheForClient(queryClient);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState("");
  const [bootAttempt, setBootAttempt] = useState(0);
  const [inviteToken, setInviteToken] = useState<string>(() => detectInviteToken());
  const [theme, setTheme] = useState<Theme>(() => loadTheme());
  const authStatusQuery = useAuthStatus();
  const refreshStatus = authStatusQuery.refetch;
  const authStatus: AuthStatus = authStatusQuery.data ?? { authenticated: false, bootstrapped: true, signup_enabled: false, passkeys_enabled: false };

  useEffect(() => {
    applyThemeClass(theme);
  }, [theme]);

  const clearSessionCache = useCallback(() => clearSessionCacheForClient(queryClient), [queryClient]);

  const bootRequest = useRef<{ attempt: number; request: Promise<User | null> } | null>(null);
  const resetSessionUI = useCallback(function resetSessionUI(): void {
    resetSessionUIForClient(queryClient);
    bootRequest.current = null;
    setBootError("");
    setUser(null);
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler(resetSessionUI);
    return () => setUnauthorizedHandler(null);
  }, [resetSessionUI]);

  // Cookies are shared by tabs. Discard the previous account's data as soon
  // as another tab replaces or ends the session. No credentials cross tabs.
  const changes = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("bloodfrost-auth");
    changes.current = channel;
    channel.onmessage = ({ data }) => {
      resetSessionUI();
      if (data === "login") {
        setBooting(true);
        setBootAttempt((n) => n + 1);
      }
    };
    return () => {
      changes.current = null;
      channel.close();
    };
  }, [resetSessionUI]);

  useEffect(() => {
    let active = true;
    async function boot() {
      setBootError("");
      setBooting(true);
      try {
        if (bootRequest.current?.attempt !== bootAttempt) {
          const request = refreshStatus({ cancelRefetch: false, throwOnError: true }).then(({ data }) =>
            data?.authenticated === true ? api<User>("/api/auth/me") : null,
          );
          bootRequest.current = { attempt: bootAttempt, request };
        }
        const current = bootRequest.current;
        const me = await current.request;
        if (active && current === bootRequest.current) setUser(me);
      } catch (err) {
        // An outage must not sign anyone out. The 401 path already reset the session.
        // It also aborts requests in flight, which is not an outage either.
        if (active && !isAborted(err) && !(err instanceof ApiError && err.status === 401)) setBootError(errorMessage(err));
      } finally {
        if (active) setBooting(false);
      }
    }
    void boot();
    return () => {
      active = false;
    };
  }, [bootAttempt, refreshStatus]);

  const retryBoot = useCallback(() => setBootAttempt((n) => n + 1), []);

  const completeSession = useCallback(
    async (next: User) => {
      resetSessionUI();
      setInviteToken("");
      clearInviteUrl();
      setUser(next);
      changes.current?.postMessage("login");
      void queryClient.invalidateQueries({ queryKey: queryKeys.authStatus });
    },
    [queryClient, resetSessionUI],
  );

  const clearInvite = useCallback(() => {
    setInviteToken("");
    clearInviteUrl();
    clearSessionCache();
  }, [clearSessionCache]);

  const signOut = useCallback(async () => {
    try {
      await api<unknown>("/api/auth/logout", { method: "POST" });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) throw err;
    }
    resetSessionUI();
    changes.current?.postMessage("logout");
    window.location.hash = "#/";
  }, [resetSessionUI]);

  // Only an explicit choice is saved. Until then each visit follows the system preference.
  const toggleTheme = useCallback(() => {
    const next = theme === "dark" ? "light" : "dark";
    writeLocal(THEME_KEY, next);
    setTheme(next);
  }, [theme]);

  const isGlobalAdmin = useCallback(function isGlobalAdmin(): boolean {
    return user?.role === "admin";
  }, [user]);

  const pending = booting || authStatusQuery.isPending;
  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      booting: pending,
      bootError,
      retryBoot,
      authStatus,
      inviteToken,
      theme,
      isGlobalAdmin,
      toggleTheme,
      clearInvite,
      completeSession,
      resetSessionUI,
      signOut,
    }),
    [user, pending, bootError, authStatus.authenticated, authStatus.bootstrapped, authStatus.signup_enabled, authStatus.passkeys_enabled, inviteToken, theme, isGlobalAdmin, retryBoot, toggleTheme, clearInvite, completeSession, resetSessionUI, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
