import { api, errorMessage, setToken } from "../api";
import { clear, el, formatExpiry, icon, passwordStrength } from "../dom";
import { clearInviteUrl, state, toggleTheme } from "../state";
import type { LoginResponse, PublicInviteInfo } from "../types";
import { toast } from "../components/Toast";

interface AuthOptions {
  onAuthenticated: () => Promise<void>;
}

interface PasswordControl {
  field: HTMLLabelElement;
  input: HTMLInputElement;
}

function textField(
  labelText: string,
  input: HTMLInputElement | HTMLSelectElement,
  hint?: string,
): HTMLLabelElement {
  return el(
    "label",
    { className: "field" },
    el("span", { className: "field-label" }, labelText),
    input,
    hint ? el("span", { className: "field-hint" }, hint) : null,
  );
}

function passwordField(labelText: string, autoComplete: string): PasswordControl {
  const input = el("input", {
    type: "password",
    className: "input",
    required: true,
    minLength: 8,
    autoComplete,
  });
  const fill = el("div", { className: "strength-fill" });
  const hint = el("span", { className: "field-hint" });
  const updateStrength = (): void => {
    const strength = passwordStrength(input.value);
    hint.textContent = strength.label;
    fill.style.width = `${strength.score * 25}%`;
    fill.className = `strength-fill${strength.tone === "warn" ? " warn" : strength.tone === "danger" ? " danger" : ""}`;
  };
  input.addEventListener("input", updateStrength);
  updateStrength();
  const field = el(
    "label",
    { className: "field" },
    el("span", { className: "field-label" }, labelText),
    input,
    el("div", { className: "strength-bar", attrs: { "aria-hidden": "true" } }, fill),
    hint,
  );
  return { field, input };
}

function authAlert(): HTMLDivElement {
  return el("div", { id: "auth-error", className: "auth-alert", role: "alert", hidden: true });
}

function showAuthError(alert: HTMLElement, message: string): void {
  alert.textContent = message;
  alert.hidden = !message;
}

function authHeading(title: string, subtitle: string): HTMLDivElement {
  return el(
    "div",
    { className: "auth-heading" },
    el("h1", { className: "auth-title" }, title),
    el("p", { className: "auth-subtitle" }, subtitle),
  );
}

function validateCredentials(
  email: string,
  password: string,
  confirmation?: string,
  enforceMinimumLength = true,
): string {
  if (!email) return "Enter your email address.";
  if (!password) return "Enter your password.";
  if (enforceMinimumLength && password.length < 8) return "Password must be at least 8 characters.";
  if (confirmation !== undefined && password !== confirmation) return "Passwords do not match.";
  return "";
}

async function completeLogin(
  response: LoginResponse,
  opts: AuthOptions,
): Promise<void> {
  if (!response.token) throw new Error("The server did not return a session token.");
  setToken(response.token);
  if (response.user) state.user = response.user;
  await opts.onAuthenticated();
}

function buildLoginForm(opts: AuthOptions, alert: HTMLElement): HTMLFormElement {
  const email = el("input", {
    type: "email",
    className: "input",
    required: true,
    autoComplete: "email",
    placeholder: "you@example.com",
  });
  const password = el("input", {
    type: "password",
    className: "input",
    required: true,
    autoComplete: "current-password",
  });
  const submit = el("button", { type: "submit", className: "btn btn-primary btn-block" }, "Sign In");
  const form = el(
    "form",
    {
      className: "form-stack",
      onSubmit: (event) => {
        event.preventDefault();
        void submitForm();
      },
    },
    textField("Email", email),
    textField("Password", password),
    submit,
  );

  async function submitForm(): Promise<void> {
    showAuthError(alert, "");
    const message = validateCredentials(email.value.trim(), password.value, undefined, false);
    if (message) {
      showAuthError(alert, message);
      return;
    }
    submit.disabled = true;
    try {
      const response = await api<LoginResponse>("/api/auth/login", {
        method: "POST",
        auth: false,
        body: { email: email.value.trim(), password: password.value },
      });
      await completeLogin(response, opts);
    } catch (error) {
      showAuthError(alert, errorMessage(error));
    } finally {
      submit.disabled = false;
    }
  }
  return form;
}

function buildSignupForm(opts: AuthOptions, alert: HTMLElement): HTMLFormElement {
  const email = el("input", {
    type: "email",
    className: "input",
    required: true,
    autoComplete: "email",
    placeholder: "you@example.com",
  });
  const password = passwordField("Password", "new-password");
  const confirmation = passwordField("Confirm password", "new-password");
  const submit = el("button", { type: "submit", className: "btn btn-primary btn-block" }, "Create Account");
  const form = el(
    "form",
    {
      className: "form-stack",
      onSubmit: (event) => {
        event.preventDefault();
        void submitForm();
      },
    },
    textField("Email", email),
    password.field,
    confirmation.field,
    submit,
  );

  async function submitForm(): Promise<void> {
    showAuthError(alert, "");
    const message = validateCredentials(email.value.trim(), password.input.value, confirmation.input.value);
    if (message) {
      showAuthError(alert, message);
      return;
    }
    submit.disabled = true;
    try {
      const response = await api<LoginResponse>("/api/auth/signup", {
        method: "POST",
        auth: false,
        body: { email: email.value.trim(), password: password.input.value },
      });
      await completeLogin(response, opts);
    } catch (error) {
      showAuthError(alert, errorMessage(error));
    } finally {
      submit.disabled = false;
    }
  }
  return form;
}

function buildStandardCard(opts: AuthOptions): HTMLElement {
  const card = el("section", { className: "auth-card" });
  const alert = authAlert();
  const formHost = el("div", { className: "auth-form-host" });
  let mode: "signin" | "signup" = "signin";
  const signInTab = el(
    "button",
    {
      type: "button",
      className: "auth-tab active",
      role: "tab",
      attrs: { "aria-selected": "true" },
      onClick: () => {
        mode = "signin";
        renderMode();
      },
    },
    "Sign In",
  );
  const signupTab = el(
    "button",
    {
      type: "button",
      className: "auth-tab",
      role: "tab",
      attrs: { "aria-selected": "false" },
      onClick: () => {
        mode = "signup";
        renderMode();
      },
    },
    "Create Account",
  );
  const tabs = el("div", { className: "auth-tabs", role: "tablist" }, signInTab);
  if (state.authStatus.signup_enabled) tabs.appendChild(signupTab);

  function renderMode(): void {
    clear(formHost);
    showAuthError(alert, "");
    signInTab.classList.toggle("active", mode === "signin");
    signInTab.setAttribute("aria-selected", String(mode === "signin"));
    signupTab.classList.toggle("active", mode === "signup");
    signupTab.setAttribute("aria-selected", String(mode === "signup"));
    headingTitle.textContent = mode === "signup" ? "Create your account" : "Welcome back";
    headingSubtitle.textContent = mode === "signup"
      ? "Create an account to access your Bloodfrost workspace."
      : "Sign in to manage your models, teams, and keys.";
    formHost.appendChild(mode === "signup" ? buildSignupForm(opts, alert) : buildLoginForm(opts, alert));
  }

  const headingTitle = el("h1", { className: "auth-title" }, "Welcome back");
  const headingSubtitle = el(
    "p",
    { className: "auth-subtitle" },
    "Sign in to manage your models, teams, and keys.",
  );
  card.appendChild(el("div", { className: "auth-heading" }, headingTitle, headingSubtitle));
  card.appendChild(tabs);
  card.appendChild(alert);
  card.appendChild(formHost);
  renderMode();
  return card;
}

function buildBootstrapCard(opts: AuthOptions): HTMLElement {
  const card = el("section", { className: "auth-card" });
  const alert = authAlert();
  const email = el("input", {
    type: "email",
    className: "input",
    required: true,
    autoComplete: "email",
    placeholder: "admin@example.com",
  });
  const password = passwordField("Password", "new-password");
  const confirmation = passwordField("Confirm password", "new-password");
  const submit = el("button", { type: "submit", className: "btn btn-primary btn-block" }, "Create Admin & Sign In");
  const form = el(
    "form",
    {
      className: "form-stack",
      onSubmit: (event) => {
        event.preventDefault();
        void submitForm();
      },
    },
    textField("Email", email),
    password.field,
    confirmation.field,
    submit,
  );

  async function submitForm(): Promise<void> {
    showAuthError(alert, "");
    const message = validateCredentials(email.value.trim(), password.input.value, confirmation.input.value);
    if (message) {
      showAuthError(alert, message);
      return;
    }
    submit.disabled = true;
    try {
      const credentials = { email: email.value.trim(), password: password.input.value };
      await api<unknown>("/api/auth/bootstrap", { method: "POST", auth: false, body: credentials });
      const response = await api<LoginResponse>("/api/auth/login", {
        method: "POST",
        auth: false,
        body: credentials,
      });
      state.authStatus.bootstrapped = true;
      await completeLogin(response, opts);
      toast("Initial administrator created", "success");
    } catch (error) {
      showAuthError(alert, errorMessage(error));
    } finally {
      submit.disabled = false;
    }
  }

  card.appendChild(
    authHeading(
      "First-run setup",
      "Create the initial global admin account to secure your Bloodfrost console.",
    ),
  );
  card.appendChild(
    el(
      "div",
      { className: "auth-info" },
      icon("lock"),
      el("span", {}, "This setup can only be completed once. You will use these credentials to sign in."),
    ),
  );
  card.appendChild(alert);
  card.appendChild(form);
  return card;
}

function buildInviteLoading(): HTMLElement {
  return el(
    "section",
    { className: "auth-card auth-invite-card" },
    authHeading("Invitation", "Validating your invitation…"),
    el(
      "div",
      { className: "auth-loading", role: "status" },
      el("span", { className: "spinner", attrs: { "aria-hidden": "true" } }),
      el("span", {}, "Checking invitation details"),
    ),
  );
}

function buildInviteError(message: string, onBack: () => void): HTMLElement {
  const card = el("section", { className: "auth-card auth-invite-card" });
  const alert = el("div", { id: "auth-error", className: "auth-alert", role: "alert" }, message);
  card.appendChild(
    authHeading("Invitation unavailable", "This invitation could not be accepted."),
  );
  card.appendChild(alert);
  card.appendChild(
    el(
      "button",
      {
        type: "button",
        className: "btn btn-secondary btn-block",
        onClick: () => {
          state.inviteToken = "";
          clearInviteUrl();
          onBack();
        },
      },
      "Back to Sign In",
    ),
  );
  return card;
}

function buildInviteForm(
  info: PublicInviteInfo,
  opts: AuthOptions,
): HTMLElement {
  const card = el("section", { className: "auth-card auth-invite-card" });
  const alert = authAlert();
  const invitedEmail = el("input", {
    type: "email",
    className: "input",
    value: info.email,
    readOnly: true,
    attrs: { "aria-readonly": "true" },
  });
  const teams = el(
    "div",
    { className: "chip-list" },
    ...(info.team_names.length
      ? info.team_names.map((name) => el("span", { className: "chip" }, name))
      : [el("span", { className: "muted" }, "No teams assigned")]),
  );
  const details = el(
    "div",
    { className: "auth-info invite-details" },
    el(
      "div",
      { className: "invite-detail-row" },
      el("span", { className: "field-label" }, "Invited email"),
      invitedEmail,
    ),
    el(
      "div",
      { className: "invite-detail-row" },
      el("span", { className: "field-label" }, "Assigned role"),
      el("span", { className: `badge badge-${info.role}` }, info.role === "admin" ? "Admin" : "Member"),
    ),
    el(
      "div",
      { className: "invite-detail-row invite-teams" },
      el("span", { className: "field-label" }, "Teams"),
      teams,
    ),
    el("p", { className: "field-hint" }, `Expires ${formatExpiry(info.expires_at)}`),
  );
  const password = passwordField("Password", "new-password");
  const confirmation = passwordField("Confirm password", "new-password");
  const submit = el(
    "button",
    { type: "submit", className: "btn btn-primary btn-block" },
    "Accept Invitation & Sign In",
  );
  const form = el(
    "form",
    {
      className: "form-stack",
      onSubmit: (event) => {
        event.preventDefault();
        void submitForm();
      },
    },
    password.field,
    confirmation.field,
    submit,
  );

  async function submitForm(): Promise<void> {
    showAuthError(alert, "");
    const message = validateCredentials(info.email, password.input.value, confirmation.input.value);
    if (message) {
      showAuthError(alert, message);
      return;
    }
    submit.disabled = true;
    try {
      const response = await api<LoginResponse>("/api/auth/accept-invite", {
        method: "POST",
        auth: false,
        body: { token: state.inviteToken, password: password.input.value },
      });
      if (!response.token) throw new Error("The server did not return a session token.");
      setToken(response.token);
      if (response.user) state.user = response.user;
      state.inviteToken = "";
      clearInviteUrl();
      toast("Invitation accepted. Welcome to Bloodfrost!", "success");
      await opts.onAuthenticated();
    } catch (error) {
      showAuthError(alert, errorMessage(error));
    } finally {
      submit.disabled = false;
    }
  }

  card.appendChild(
    authHeading("You’re invited", "Accept your invitation to join this Bloodfrost workspace."),
  );
  card.appendChild(details);
  card.appendChild(alert);
  card.appendChild(form);
  return card;
}

export function renderAuthView(opts: {
  onAuthenticated: () => Promise<void>;
}): HTMLElement {
  const shell = el("main", { className: "auth-shell" });
  const cardHost = el("div", { className: "auth-card-host" });
  const themeButton = el(
    "button",
    {
      type: "button",
      className: "btn btn-ghost btn-icon auth-theme-toggle",
      title: state.theme === "dark" ? "Switch to light theme" : "Switch to dark theme",
      attrs: { "aria-label": state.theme === "dark" ? "Switch to light theme" : "Switch to dark theme" },
      onClick: () => {
        toggleTheme();
        const nextTheme = state.theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
        clear(themeButton);
        themeButton.appendChild(icon(state.theme === "dark" ? "sun" : "moon"));
        themeButton.title = nextTheme;
        themeButton.setAttribute("aria-label", nextTheme);
      },
    },
    icon(state.theme === "dark" ? "sun" : "moon"),
  );
  const brand = el(
    "div",
    { className: "auth-brand" },
    el("span", { className: "auth-brand-mark" }, icon("brand-mark")),
    el(
      "div",
      {},
      el("div", { className: "auth-brand-name" }, "Bloodfrost"),
      el("div", { className: "auth-brand-tagline" }, "Private model gateway"),
    ),
  );
  shell.appendChild(el("div", { className: "auth-top" }, brand, themeButton));
  shell.appendChild(cardHost);

  const showStandard = (): void => {
    clear(cardHost);
    cardHost.appendChild(buildStandardCard(opts));
  };
  if (state.inviteToken) {
    clear(cardHost);
    cardHost.appendChild(buildInviteLoading());
    void (async () => {
      try {
        const response = await api<PublicInviteInfo | { invite: PublicInviteInfo }>(
          `/api/auth/invite?token=${encodeURIComponent(state.inviteToken)}`,
          { auth: false },
        );
        const info = "invite" in response ? response.invite : response;
        clear(cardHost);
        cardHost.appendChild(buildInviteForm(info, opts));
      } catch (error) {
        clear(cardHost);
        cardHost.appendChild(buildInviteError(errorMessage(error), showStandard));
      }
    })();
  } else if (!state.authStatus.bootstrapped) {
    clear(cardHost);
    cardHost.appendChild(buildBootstrapCard(opts));
  } else {
    showStandard();
  }
  return shell;
}
