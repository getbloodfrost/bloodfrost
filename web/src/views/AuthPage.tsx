import { useState, type FormEvent } from "react";
import type { JSX } from "react";
import {
  ArrowLeft,
  Loader2,
  Lock,
  Moon,
  Sun,
  UserPlus,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useInviteLookup } from "@/lib/queries";
import { formatExpiry, passwordStrength } from "@/lib/utils";
import type { LoginResponse, PublicInviteInfo, User } from "@/types";

type CompleteSession = (token: string, user?: User) => Promise<void>;
type AuthMode = "signin" | "signup";

const strengthColors = {
  muted: "bg-muted",
  danger: "bg-danger",
  warn: "bg-warning",
  info: "bg-frost",
  success: "bg-success",
} as const;

function BrandMark(): JSX.Element {
  return (
    <svg viewBox="0 0 64 64" className="h-8 w-8 shrink-0" aria-hidden="true">
      <path fill="#ef4444" d="M32 2 47.2 21H27L39 36 20.4 59.25C13.3 55.2 8.5 47.7 8.5 39 8.5 33.5 10.4 29 14.4 24Z" />
      <path fill="#cf3036" d="M27 21 39 36 20.4 59.25Z" />
      <path fill="#93c5fd" d="M39 26H51.2C54.1 29.8 55.5 34.2 55.5 39 55.5 52 45 62.5 32 62.5 30 62.5 28 62.25 26.4 61.75L47 36Z" />
      <path fill="#eef2f8" fillOpacity="0.6" d="M39 26H51.2L47 36Z" />
    </svg>
  );
}

function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div role="alert" className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
      {message}
    </div>
  );
}

function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  showStrength = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  showStrength?: boolean;
}): JSX.Element {
  const strength = passwordStrength(value);
  return (
    <label className="block space-y-1.5 text-sm">
      <span className="text-muted">{label}</span>
      <Input
        type="password"
        autoComplete={autoComplete}
        required
        minLength={showStrength ? 8 : undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {showStrength ? (
        <div className="space-y-1">
          <div className="h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden="true">
            <div
              className={`h-full rounded-full transition-all ${strengthColors[strength.tone]}`}
              style={{ width: `${strength.score * 25}%` }}
            />
          </div>
          <span className="block text-xs text-muted">{strength.label}</span>
        </div>
      ) : null}
    </label>
  );
}

function InviteCard({
  info,
  token,
  onComplete,
}: {
  info: PublicInviteInfo;
  token: string;
  onComplete: CompleteSession;
}): JSX.Element {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await api<LoginResponse>("/api/auth/accept-invite", {
        method: "POST",
        auth: false,
        body: { token, password },
      });
      if (!response.token) throw new Error("The server did not return a session token.");
      await onComplete(response.token, response.user);
      toast("Invitation accepted", "success");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="w-full max-w-lg shadow-xl">
      <CardHeader>
        <div className="mb-2 flex items-center gap-2 text-frost">
          <UserPlus className="h-5 w-5" aria-hidden="true" />
          <span className="text-sm font-medium">You are invited</span>
        </div>
        <CardTitle>Join Bloodfrost</CardTitle>
        <CardDescription>Accept your invitation and choose a password.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <FormError message={error} />
          <label className="block space-y-1.5 text-sm">
            <span className="text-muted">Invited email</span>
            <Input type="email" value={info.email} readOnly aria-readonly="true" />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted">Role</span>
            <Badge variant={info.role === "admin" ? "admin" : "member"}>
              {info.role === "admin" ? "Admin" : "Member"}
            </Badge>
          </div>
          <div className="space-y-2">
            <span className="text-sm text-muted">Teams</span>
            <div className="flex flex-wrap gap-2">
              {info.team_names.length ? (
                info.team_names.map((name, index) => (
                  <Badge key={`${name}-${index}`} variant="muted">
                    {name}
                  </Badge>
                ))
              ) : (
                <span className="text-sm text-muted">No teams assigned</span>
              )}
            </div>
          </div>
          <p className="text-xs text-muted">Expires {formatExpiry(info.expires_at)}</p>
          <PasswordField
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            showStrength
          />
          <PasswordField
            label="Confirm password"
            value={confirmation}
            onChange={setConfirmation}
            autoComplete="new-password"
          />
          <Button type="submit" variant="primary" className="w-full" disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Lock className="h-4 w-4" aria-hidden="true" />}
            {busy ? "Accepting invitation…" : "Accept Invitation"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function BootstrapCard({ onComplete }: { onComplete: CompleteSession }): JSX.Element {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    const credentials = { email: email.trim(), password };
    try {
      await api<Record<string, unknown>>("/api/auth/bootstrap", {
        method: "POST",
        auth: false,
        body: credentials,
      });
      const response = await api<LoginResponse>("/api/auth/login", {
        method: "POST",
        auth: false,
        body: credentials,
      });
      if (!response.token) throw new Error("The server did not return a session token.");
      await onComplete(response.token, response.user);
      toast("Initial administrator created", "success");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="w-full max-w-md shadow-xl">
      <CardHeader>
        <CardTitle>First-run setup</CardTitle>
        <CardDescription>Create the initial global admin account to secure your console.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="mb-4 flex gap-2 rounded-md border border-frost/30 bg-frost/10 p-3 text-sm text-frost">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>This setup can only be completed once.</span>
        </div>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <FormError message={error} />
          <label className="block space-y-1.5 text-sm">
            <span className="text-muted">Email</span>
            <Input
              type="email"
              autoComplete="email"
              placeholder="admin@example.com"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="new-password" showStrength />
          <PasswordField label="Confirm password" value={confirmation} onChange={setConfirmation} autoComplete="new-password" />
          <Button type="submit" variant="primary" className="w-full" disabled={busy}>
            {busy ? "Creating administrator…" : "Create Admin & Sign In"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function StandardCard({
  signupEnabled,
  onComplete,
}: {
  signupEnabled: boolean;
  onComplete: CompleteSession;
}): JSX.Element {
  const [mode, setMode] = useState<AuthMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const activeMode: AuthMode = mode === "signup" && signupEnabled ? "signup" : "signin";

  const submit = async (event: FormEvent<HTMLFormElement>, nextMode: AuthMode) => {
    event.preventDefault();
    if (busy) return;
    if (!email.trim() || !password) {
      setError("Enter your email address and password.");
      return;
    }
    if (nextMode === "signup" && password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (nextMode === "signup" && password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await api<LoginResponse>(
        nextMode === "signup" ? "/api/auth/signup" : "/api/auth/login",
        {
          method: "POST",
          auth: false,
          body: { email: email.trim(), password },
        },
      );
      if (!response.token) throw new Error("The server did not return a session token.");
      await onComplete(response.token, response.user);
      toast(nextMode === "signup" ? "Account created" : "Signed in", "success");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="w-full max-w-md shadow-xl">
      <CardHeader>
        <CardTitle>{activeMode === "signup" ? "Create your account" : "Welcome back"}</CardTitle>
        <CardDescription>
          {activeMode === "signup"
            ? "Create an account to access your Bloodfrost workspace."
            : "Sign in to manage your models, teams, and keys."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FormError message={error} />
        <Tabs
          value={activeMode}
          onValueChange={(next) => {
            if (next === "signup" && !signupEnabled) return;
            setMode(next as AuthMode);
            setError("");
          }}
        >
          <TabsList className={signupEnabled ? "grid w-full grid-cols-2" : "grid w-full grid-cols-1"}>
            <TabsTrigger value="signin" className="w-full">Sign In</TabsTrigger>
            {signupEnabled ? <TabsTrigger value="signup" className="w-full">Create Account</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="signin">
            <form className="space-y-4" onSubmit={(event) => void submit(event, "signin")}>
              <label className="block space-y-1.5 text-sm">
                <span className="text-muted">Email</span>
                <Input type="email" autoComplete="email" placeholder="you@example.com" required value={email} onChange={(event) => setEmail(event.target.value)} />
              </label>
              <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="current-password" />
              <Button type="submit" variant="primary" className="w-full" disabled={busy}>
                {busy ? "Signing in…" : "Sign In"}
              </Button>
            </form>
          </TabsContent>
          {signupEnabled ? (
            <TabsContent value="signup">
              <form className="space-y-4" onSubmit={(event) => void submit(event, "signup")}>
                <label className="block space-y-1.5 text-sm">
                  <span className="text-muted">Email</span>
                  <Input type="email" autoComplete="email" placeholder="you@example.com" required value={email} onChange={(event) => setEmail(event.target.value)} />
                </label>
                <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="new-password" showStrength />
                <PasswordField label="Confirm password" value={confirmation} onChange={setConfirmation} autoComplete="new-password" />
                <Button type="submit" variant="primary" className="w-full" disabled={busy}>
                  {busy ? "Creating account…" : "Create Account"}
                </Button>
              </form>
            </TabsContent>
          ) : null}
        </Tabs>
      </CardContent>
    </Card>
  );
}

export function AuthPage(): JSX.Element {
  const {
    inviteToken,
    authStatus,
    clearInvite,
    completeSession,
    theme,
    toggleTheme,
  } = useAuth();
  const inviteQuery = useInviteLookup(inviteToken);
  let content: JSX.Element;

  if (inviteToken) {
    if (inviteQuery.isPending) {
      content = (
        <Card className="w-full max-w-md shadow-xl">
          <CardHeader>
            <CardTitle>Invitation</CardTitle>
            <CardDescription>Validating your invitation…</CardDescription>
          </CardHeader>
          <CardContent>
            <div role="status" className="flex items-center gap-2 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Checking invitation details
            </div>
          </CardContent>
        </Card>
      );
    } else if (inviteQuery.error) {
      content = (
        <Card className="w-full max-w-md shadow-xl">
          <CardHeader>
            <CardTitle>Invitation unavailable</CardTitle>
            <CardDescription>This invitation could not be accepted.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div role="alert" className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
              {errorMessage(inviteQuery.error)}
            </div>
            <Button variant="secondary" className="w-full" onClick={clearInvite}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back to Sign In
            </Button>
          </CardContent>
        </Card>
      );
    } else if (inviteQuery.data) {
      content = <InviteCard info={inviteQuery.data} token={inviteToken} onComplete={completeSession} />;
    } else {
      content = (
        <Card className="w-full max-w-md shadow-xl">
          <CardContent className="pt-6">
            <Button variant="secondary" className="w-full" onClick={clearInvite}>Back to Sign In</Button>
          </CardContent>
        </Card>
      );
    }
  } else if (!authStatus.bootstrapped) {
    content = <BootstrapCard onComplete={completeSession} />;
  } else {
    content = <StandardCard signupEnabled={authStatus.signup_enabled} onComplete={completeSession} />;
  }

  return (
    <div className="min-h-screen bg-canvas text-foreground">
      <header className="flex items-center justify-between border-b border-border px-4 py-4 sm:px-6">
        <div className="flex items-center gap-3">
          <BrandMark />
          <div>
            <div className="font-semibold tracking-tight">Bloodfrost</div>
            <div className="text-xs text-muted">Admin Console</div>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        >
          {theme === "dark" ? <Sun className="h-5 w-5" aria-hidden="true" /> : <Moon className="h-5 w-5" aria-hidden="true" />}
        </Button>
      </header>
      <main className="flex items-center justify-center px-4 py-10 sm:px-6">{content}</main>
    </div>
  );
}
