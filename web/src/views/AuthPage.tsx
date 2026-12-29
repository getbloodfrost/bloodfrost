import { useEffect, useState, type FormEvent, type JSX, type ReactNode } from "react";
import { ArrowLeft, Fingerprint, Loader2, Moon, Sun } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { RoleBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, FormError } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/input";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { ApiError, api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { signInWithPasskey } from "@/lib/passkeys";
import { useInviteLookup } from "@/lib/queries";
import { formatExpiry, passwordStrength } from "@/lib/utils";
import type { LoginResponse, PublicInviteInfo, User } from "@/types";

type CompleteSession = (user: User) => Promise<void>;
type AuthMode = "signin" | "signup";

const strengthColors = {
  muted: "bg-muted",
  danger: "bg-danger",
  warn: "bg-warning",
  info: "bg-frost",
  success: "bg-success",
} as const;

// The gateway answers these with terse codes. People signing in need the reason.
function authErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return "Invalid email or password.";
    if (err.status === 403) return "This account is disabled. Ask an administrator to enable it.";
    if (err.status === 404) return "Accounts are unavailable. Start Bloodfrost with --state to enable the console.";
    if (err.status === 409) return "An account already exists for this email address.";
  }
  return errorMessage(err);
}

function AuthCard({ title, description, children }: { title: string; description: string; children: ReactNode }): JSX.Element {
  return (
    <section className="w-full max-w-sm rounded-md border border-border bg-surface p-5">
      <h1 className="text-title font-semibold">{title}</h1>
      <p className="mb-4 text-table text-muted">{description}</p>
      {children}
    </section>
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
    <Field label={label} hint={showStrength ? strength.label : undefined}>
      {(field) => (
        <>
          <Input
            {...field}
            type="password"
            autoComplete={autoComplete}
            required
            minLength={showStrength ? 8 : undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          {showStrength ? (
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-hover" aria-hidden="true">
              <div
                className={`h-full rounded-full transition-all ${strengthColors[strength.tone]}`}
                style={{ width: `${strength.score * 25}%` }}
              />
            </div>
          ) : null}
        </>
      )}
    </Field>
  );
}

function SubmitButton({ busy, disabled, label, busyLabel }: { busy: boolean; disabled?: boolean; label: string; busyLabel: string }): JSX.Element {
  return (
    <Button type="submit" variant="primary" className="w-full" disabled={busy || disabled}>
      {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
      {busy ? busyLabel : label}
    </Button>
  );
}

function EmailField({ value, onChange }: { value: string; onChange: (value: string) => void }): JSX.Element {
  return (
    <Field label="Email">
      {(field) => (
        <Input
          {...field}
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          required
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

// Only the action that started the request shows progress.
function useSessionForm(onComplete: CompleteSession, success = "") {
  const [passwordPending, setPasswordPending] = useState(false);
  const [passkeyPending, setPasskeyPending] = useState(false);
  const busy = passwordPending || passkeyPending;
  const [error, setError] = useState("");
  const submit = async (event: FormEvent, invalid: string, request: () => Promise<LoginResponse>, passkey = false) => {
    event.preventDefault();
    if (busy) return;
    setError(invalid);
    if (invalid) return;
    const setPending = passkey ? setPasskeyPending : setPasswordPending;
    setPending(true);
    try {
      const response = await request();
      await onComplete(response.user);
      if (success) toast(success, "success");
    } catch (err) {
      setError(authErrorMessage(err));
      setPending(false);
    }
  };
  return { busy, passwordPending, passkeyPending, error, setError, submit };
}

function newPasswordProblem(password: string, confirmation: string): string {
  if (password.length < 8) return "Password must be at least 8 characters.";
  return password === confirmation ? "" : "Passwords do not match.";
}

function post<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: "POST", auth: false, body });
}

function InviteCard({ info, token, onComplete }: { info: PublicInviteInfo; token: string; onComplete: CompleteSession }): JSX.Element {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const { busy, error, submit } = useSessionForm(onComplete, "Invitation accepted");

  return (
    <AuthCard title="Join Bloodfrost" description="Choose a password to accept your invitation.">
      <form
        className="space-y-3"
        onSubmit={(event) =>
          void submit(event, newPasswordProblem(password, confirmation), () =>
            post<LoginResponse>("/api/auth/accept-invite", { token, password }),
          )
        }
      >
        <FormError message={error} />
        <Field label="Invited email">
          {(field) => <Input {...field} type="email" value={info.email} readOnly autoComplete="username" />}
        </Field>
        <dl className="space-y-1 text-table">
          <div className="flex items-center gap-2">
            <dt className="text-muted">Role:</dt> <dd><RoleBadge role={info.role} /></dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-muted">Teams:</dt> <dd>{info.team_names.join(", ") || "None assigned"}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-muted">Expires:</dt> <dd>{formatExpiry(info.expires_at)}</dd>
          </div>
        </dl>
        <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="new-password" showStrength />
        <PasswordField label="Confirm password" value={confirmation} onChange={setConfirmation} autoComplete="new-password" />
        <SubmitButton busy={busy} label="Accept invitation" busyLabel="Accepting invitation…" />
      </form>
    </AuthCard>
  );
}

function BootstrapCard({ onComplete }: { onComplete: CompleteSession }): JSX.Element {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [checkUpdates, setCheckUpdates] = useState(false);
  const { busy, error, submit } = useSessionForm(onComplete, "Administrator created");

  return (
    <AuthCard title="Set up Bloodfrost" description="Create the first global administrator. This can only be done once.">
      <form
        className="space-y-3"
        onSubmit={(event) =>
          void submit(event, newPasswordProblem(password, confirmation), async () => {
            const credentials = { email: email.trim(), password, check_updates: checkUpdates };
            return post<LoginResponse>("/api/auth/bootstrap", credentials);
          })
        }
      >
        <FormError message={error} />
        <EmailField value={email} onChange={setEmail} />
        <PasswordField label="Password" value={password} onChange={setPassword} autoComplete="new-password" showStrength />
        <PasswordField label="Confirm password" value={confirmation} onChange={setConfirmation} autoComplete="new-password" />
        <div className="rounded-md border border-border p-3">
          <label className="flex cursor-pointer items-start gap-2 text-table">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              checked={checkUpdates}
              aria-describedby="bootstrap-update-hint"
              onChange={(event) => setCheckUpdates(event.target.checked)}
            />
            <span>Check daily for new Bloodfrost releases</span>
          </label>
          <p id="bootstrap-update-hint" className="ml-6 mt-1 text-meta text-muted">
            Optional (off by default). Sends only version, platform, and runtime. Can be changed anytime.
          </p>
        </div>
        <SubmitButton busy={busy} label="Create administrator" busyLabel="Creating administrator…" />
      </form>
    </AuthCard>
  );
}

function StandardCard({ signupEnabled, onComplete }: { signupEnabled: boolean; onComplete: CompleteSession }): JSX.Element {
  const { authStatus } = useAuth();
  const [mode, setMode] = useState<AuthMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const signup = mode === "signup" && signupEnabled;
  const { busy, passwordPending, passkeyPending, error, setError, submit } = useSessionForm(onComplete, signup ? "Account created" : "");

  const form = (
    <form
      className="space-y-3 pt-4"
      onSubmit={(event) =>
        void submit(event, signup ? newPasswordProblem(password, confirmation) : "", () =>
          post<LoginResponse>(signup ? "/api/auth/signup" : "/api/auth/login", { email: email.trim(), password }),
        )
      }
    >
      <FormError message={error} />
      <EmailField value={email} onChange={setEmail} />
      <PasswordField
        label="Password"
        value={password}
        onChange={setPassword}
        autoComplete={signup ? "new-password" : "current-password"}
        showStrength={signup}
      />
      {signup ? (
        <PasswordField label="Confirm password" value={confirmation} onChange={setConfirmation} autoComplete="new-password" />
      ) : null}
      <SubmitButton
        busy={passwordPending}
        disabled={passkeyPending}
        label={signup ? "Create account" : "Sign in"}
        busyLabel={signup ? "Creating account…" : "Signing in…"}
      />
      {!signup && authStatus.passkeys_enabled ? (
        <Button className="w-full" disabled={busy} onClick={(event) => void submit(event, "", () => signInWithPasskey(email.trim()), true)}>
          {passkeyPending ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Fingerprint aria-hidden="true" />}
          Sign in with Passkey
        </Button>
      ) : null}
    </form>
  );

  return (
    <AuthCard
      title={signup ? "Create your account" : "Sign in to Bloodfrost"}
      description={signup ? "You will join the workspace as a member." : "Manage models, keys and request logs."}
    >
      {signupEnabled ? (
        <Tabs
          value={mode}
          onValueChange={(next) => {
            setMode(next as AuthMode);
            setError("");
          }}
          items={[
            { value: "signin", label: "Sign in" },
            { value: "signup", label: "Create account" },
          ]}
        >
          <TabsContent key={mode} value={mode} className="pt-0">
            {form}
          </TabsContent>
        </Tabs>
      ) : (
        <div className="-mt-4">{form}</div>
      )}
    </AuthCard>
  );
}

function InviteGate({ token, onComplete, onLeave }: { token: string; onComplete: CompleteSession; onLeave: () => void }): JSX.Element {
  const invite = useInviteLookup(token);
  if (invite.data) return <InviteCard info={invite.data} token={token} onComplete={onComplete} />;
  if (invite.isPending) {
    return (
      <AuthCard title="Checking your invitation" description="This takes a moment.">
        <Loader2 className="size-4 animate-spin text-muted" aria-label="Loading" />
      </AuthCard>
    );
  }
  return (
    <AuthCard title="This invitation cannot be used" description="Ask the person who invited you for a new link.">
      <Alert>{errorMessage(invite.error)}</Alert>
      <Button className="mt-3 w-full" onClick={onLeave}>
        <ArrowLeft aria-hidden="true" />
        Back to sign in
      </Button>
    </AuthCard>
  );
}

export function AuthPage(): JSX.Element {
  const { inviteToken, authStatus, clearInvite, completeSession, theme, toggleTheme } = useAuth();
  const setup = !inviteToken && !authStatus.bootstrapped;

  useEffect(() => {
    document.title = `${inviteToken ? "Accept invitation" : setup ? "Set up" : "Sign in"} · Bloodfrost`;
  }, [inviteToken, setup]);

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-12 items-center justify-between px-4">
        <span className="flex items-center gap-2.5 text-body font-semibold">
          <BrandMark />
          Bloodfrost
        </span>
        <Button
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        >
          {theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </Button>
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pb-10 pt-[12vh]">
        {inviteToken ? (
          <InviteGate token={inviteToken} onComplete={completeSession} onLeave={clearInvite} />
        ) : setup ? (
          <BootstrapCard onComplete={completeSession} />
        ) : (
          <StandardCard signupEnabled={authStatus.signup_enabled} onComplete={completeSession} />
        )}
      </main>
    </div>
  );
}
