import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, getToken, setToken, setUnauthorizedHandler } from "./api";
import { queryKeys, useAuthStatus } from "./queries";
import type { AuthStatus, User } from "../types";

const THEME_KEY = "bf_theme";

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

function loadTheme(): "dark" | "light" {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore
  }
  return "dark";
}

function applyThemeClass(theme: "dark" | "light"): void {
  const root = document.documentElement;
  root.classList.remove("dark", "light");
  root.classList.add(theme);
  root.setAttribute("data-theme", theme);
}

export interface AuthContextValue {
  user: User | null;
  booting: boolean;
  authStatus: AuthStatus;
  inviteToken: string;
  theme: "dark" | "light";
  isGlobalAdmin: () => boolean;
  toggleTheme: () => void;
  clearInvite: () => void;
  completeSession: (token: string, user?: User) => Promise<void>;
  resetSessionUI: () => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [inviteToken, setInviteToken] = useState<string>(() => detectInviteToken());
  const [theme, setTheme] = useState<"dark" | "light">(() => loadTheme());
  const authStatusQuery = useAuthStatus();

  const authStatus: AuthStatus = authStatusQuery.data ?? {
    bootstrapped: true,
    signup_enabled: false,
  };

  useEffect(() => {
    applyThemeClass(theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const resetSessionUI = useCallback(function resetSessionUI(): void {
    setToken("");
    setUser(null);
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== "auth" });
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      resetSessionUI();
    });
  }, [resetSessionUI]);

  useEffect(() => {
    let active = true;
    async function boot() {
      const initialInvite = detectInviteToken();
      if (initialInvite) {
        setToken("");
        if (active) {
          setInviteToken(initialInvite);
          setUser(null);
          setBooting(false);
        }
        return;
      }
      if (!getToken()) {
        if (active) setBooting(false);
        return;
      }
      try {
        const me = await api<User>("/api/auth/me");
        if (active) setUser(me);
      } catch {
        if (active) resetSessionUI();
      } finally {
        if (active) setBooting(false);
      }
    }
    void boot();
    return () => {
      active = false;
    };
  }, [resetSessionUI]);

  const completeSession = useCallback(
    async (token: string, knownUser?: User) => {
      setToken(token);
      setInviteToken("");
      clearInviteUrl();
      if (knownUser) {
        setUser(knownUser);
      } else {
        const me = await api<User>("/api/auth/me");
        setUser(me);
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.authStatus });
    },
    [queryClient],
  );

  const clearInvite = useCallback(() => {
    setInviteToken("");
    clearInviteUrl();
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api<Record<string, unknown>>("/api/auth/logout", { method: "POST" });
    } finally {
      resetSessionUI();
      if (window.location.hash !== "#/overview") {
        window.location.hash = "#/overview";
      }
    }
  }, [resetSessionUI]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const isGlobalAdmin = useCallback(function isGlobalAdmin(): boolean {
    return user?.role === "admin";
  }, [user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        booting: booting || authStatusQuery.isPending,
        authStatus,
        inviteToken,
        theme,
        isGlobalAdmin,
        toggleTheme,
        clearInvite,
        completeSession,
        resetSessionUI,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
