import { api, errorMessage } from "../api";
import {
  clear,
  confirmAction,
  copyText,
  el,
  formatExpiry,
  formatTimestamp,
  icon,
  passwordStrength,
} from "../dom";
import { state } from "../state";
import type { CreatedInvitation, Invitation, InvitationStatus, User, UserRole } from "../types";
import { closeModal, openModal } from "../components/Modal";
import { createMultiSelect } from "../components/SearchSelect";
import { toast } from "../components/Toast";

interface PasswordControl {
  field: HTMLLabelElement;
  input: HTMLInputElement;
}

function textField(
  labelText: string,
  input: HTMLElement,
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

function passwordField(labelText: string): PasswordControl {
  const input = el("input", {
    type: "password",
    className: "input",
    required: true,
    minLength: 8,
    autoComplete: "new-password",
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
  return {
    input,
    field: el(
      "label",
      { className: "field" },
      el("span", { className: "field-label" }, labelText),
      input,
      el("div", { className: "strength-bar", attrs: { "aria-hidden": "true" } }, fill),
      hint,
    ),
  };
}

function formError(): HTMLDivElement {
  return el("div", { className: "form-error", role: "alert", hidden: true });
}

function showFormError(target: HTMLElement, message: string): void {
  target.textContent = message;
  target.hidden = !message;
}

function roleBadge(role: UserRole): HTMLSpanElement {
  return el(
    "span",
    { className: `badge badge-${role}` },
    role === "admin" ? "Admin" : "Member",
  );
}

function teamChips(names: string[]): HTMLDivElement {
  return el(
    "div",
    { className: "chip-list" },
    ...(names.length
      ? names.map((name) => el("span", { className: "chip" }, name))
      : [el("span", { className: "muted" }, "No teams")]),
  );
}

function userTeamNames(user: User): string[] {
  return state.teams
    .filter((team) => team.members.some((member) => member.user_id === user.id))
    .map((team) => team.name);
}

function invitationStatus(invitation: Invitation): InvitationStatus {
  return invitation.revoked ? "revoked" : invitation.status;
}

function invitationStatusBadge(status: InvitationStatus): HTMLSpanElement {
  const label = status.charAt(0).toUpperCase() + status.slice(1);
  const tone = status === "accepted" ? "success" : status === "pending" ? "warn" : status === "revoked" ? "danger" : "muted";
  return el("span", { className: `badge badge-${tone}` }, label);
}

function showCreatedInvitation(created: CreatedInvitation): void {
  const inviteUrl = window.location.origin + created.invite_path;
  const copyButton = el(
    "button",
    {
      type: "button",
      className: "btn btn-primary",
      onClick: () => {
        void copyInvite();
      },
    },
    icon("copy"),
    "Copy Invite Link",
  );

  async function copyInvite(): Promise<void> {
    const copied = await copyText(inviteUrl);
    toast(copied ? "Invite link copied" : "Could not copy the invite link", copied ? "success" : "error");
  }

  const body = el(
    "div",
    { className: "form-stack invite-created" },
    el(
      "div",
      { className: "auth-info" },
      icon("check"),
      el("span", {}, "The invitation was created successfully. Share this one-time link with your teammate."),
    ),
    el(
      "label",
      { className: "field" },
      el("span", { className: "field-label" }, "One-time invite link"),
      el("div", { className: "secret-box mono" }, el("code", {}, inviteUrl)),
    ),
    copyButton,
    el(
      "div",
      { className: "invite-summary" },
      el("div", { className: "invite-summary-row" }, el("span", { className: "field-label" }, "Email"), el("span", {}, created.email)),
      el("div", { className: "invite-summary-row" }, el("span", { className: "field-label" }, "Role"), roleBadge(created.role)),
      el("div", { className: "invite-summary-row" }, el("span", { className: "field-label" }, "Teams"), teamChips(created.team_names)),
      el("div", { className: "invite-summary-row" }, el("span", { className: "field-label" }, "Expires"), el("span", { className: "numeric" }, `${formatTimestamp(created.expires_at)} · ${formatExpiry(created.expires_at)}`)),
    ),
    el(
      "p",
      { className: "field-hint" },
      "For security, the token and full invite link are shown only once. Copy it now.",
    ),
  );
  openModal({
    title: "Invitation created",
    subtitle: `Invite ${created.email} to join Bloodfrost.`,
    body,
    wide: true,
    footer: el(
      "button",
      { type: "button", className: "btn btn-secondary", onClick: closeModal },
      "Done",
    ),
  });
}

export function openInviteUserModal(onDone: () => Promise<void>): void {
  const email = el("input", {
    type: "email",
    className: "input",
    required: true,
    autoComplete: "email",
    placeholder: "teammate@example.com",
  });
  const role = el(
    "select",
    { className: "select", required: true },
    el("option", { value: "member", selected: true }, "Member"),
    el("option", { value: "admin" }, "Admin"),
  );
  const teamSelect = createMultiSelect({
    options: state.teams.map((team) => ({
      value: String(team.id),
      label: team.name,
      meta: `${team.allowed_models.length} models`,
    })),
    placeholder: "Select teams",
    emptyText: "No teams available",
  });
  const expiry = el(
    "select",
    { className: "select", required: true },
    el("option", { value: "24" }, "24 hours"),
    el("option", { value: "72", selected: true }, "72 hours (default)"),
    el("option", { value: "168" }, "7 days"),
    el("option", { value: "720" }, "30 days"),
  );
  expiry.value = "72";
  const error = formError();
  const submit = el("button", { type: "submit", className: "btn btn-primary" }, "Create Invitation");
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
    el("div", { className: "form-grid-2" }, textField("Global role", role), textField("Expiry", expiry)),
    textField("Teams", teamSelect.el, "Choose the teams this teammate can access."),
    error,
    el("div", { className: "modal-actions" }, submit),
  );

  async function submitForm(): Promise<void> {
    showFormError(error, "");
    if (!email.value.trim()) {
      showFormError(error, "Enter an email address.");
      return;
    }
    submit.disabled = true;
    try {
      const created = await api<CreatedInvitation>("/api/invitations", {
        method: "POST",
        body: {
          email: email.value.trim(),
          role: role.value,
          team_ids: teamSelect.getValues().map((value) => Number(value)),
          expires_in_hours: Number(expiry.value),
        },
      });
      closeModal();
      showCreatedInvitation(created);
      toast("Invitation created", "success");
      try {
        await onDone();
      } catch (refreshError) {
        toast(errorMessage(refreshError), "error");
      }
    } catch (requestError) {
      showFormError(error, errorMessage(requestError));
    } finally {
      submit.disabled = false;
    }
  }

  openModal({
    title: "Invite user",
    subtitle: "Send a secure, expiring invitation to a teammate.",
    body: form,
    wide: true,
  });
}

function openAddUserModal(onDone: () => Promise<void>): void {
  const email = el("input", {
    type: "email",
    className: "input",
    required: true,
    autoComplete: "email",
    placeholder: "teammate@example.com",
  });
  const password = passwordField("Password");
  const role = el(
    "select",
    { className: "select", required: true },
    el("option", { value: "member", selected: true }, "Member"),
    el("option", { value: "admin" }, "Admin"),
  );
  const error = formError();
  const submit = el("button", { type: "submit", className: "btn btn-primary" }, "Add User");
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
    textField("Global role", role),
    error,
    el("div", { className: "modal-actions" }, submit),
  );

  async function submitForm(): Promise<void> {
    showFormError(error, "");
    if (!email.value.trim()) {
      showFormError(error, "Enter an email address.");
      return;
    }
    if (password.input.value.length < 8) {
      showFormError(error, "Password must be at least 8 characters.");
      return;
    }
    submit.disabled = true;
    try {
      await api<User>("/api/users", {
        method: "POST",
        body: { email: email.value.trim(), password: password.input.value, role: role.value },
      });
      closeModal();
      toast("User added", "success");
      await onDone();
    } catch (requestError) {
      showFormError(error, errorMessage(requestError));
    } finally {
      submit.disabled = false;
    }
  }

  openModal({
    title: "Add user",
    subtitle: "Create a user account with an initial password.",
    body: form,
  });
}

export function renderUsersInvitesView(opts: {
  onRefresh: () => Promise<void>;
}): HTMLElement {
  const root = el("div", { className: "users-invites-view" });
  const inviteButton = el(
    "button",
    {
      type: "button",
      className: "btn btn-primary",
      onClick: () => openInviteUserModal(opts.onRefresh),
    },
    icon("plus"),
    "Invite User",
  );
  const addUserButton = el(
    "button",
    {
      type: "button",
      className: "btn btn-secondary",
      onClick: () => openAddUserModal(opts.onRefresh),
    },
    icon("users"),
    "Add User",
  );
  root.appendChild(
    el(
      "div",
      { className: "page-head" },
      el(
        "div",
        {},
        el("h1", { className: "page-title" }, "Users & invitations"),
        el("p", { className: "page-subtitle" }, "Manage workspace access and team invitations."),
      ),
      el("div", { className: "page-actions" }, addUserButton, inviteButton),
    ),
  );

  let invitationFilter: "all" | InvitationStatus = "all";
  const invitationBody = el("div", { className: "card-body" });
  const invitationCard = el(
    "section",
    { className: "card" },
    el(
      "div",
      { className: "card-head" },
      el(
        "div",
        {},
        el("h2", { className: "card-title" }, "Invitations"),
        el("p", { className: "card-subtitle" }, "Review pending invites and previous responses."),
      ),
    ),
    invitationBody,
  );

  async function revokeInvitation(invitation: Invitation): Promise<void> {
    const confirmed = await confirmAction({
      title: "Revoke invitation",
      message: `Revoke the invitation for ${invitation.email}? This cannot be undone.`,
      confirmLabel: "Revoke",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api<unknown>(`/api/invitations/${invitation.id}`, { method: "DELETE" });
      toast("Invitation revoked", "success");
      await opts.onRefresh();
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }

  function renderInvitations(): void {
    clear(invitationBody);
    const filters: Array<{ value: "all" | InvitationStatus; label: string }> = [
      { value: "all", label: "All" },
      { value: "pending", label: "Pending" },
      { value: "accepted", label: "Accepted" },
      { value: "expired", label: "Expired" },
      { value: "revoked", label: "Revoked" },
    ];
    const pills = el("div", { className: "filter-pills" });
    for (const filter of filters) {
      pills.appendChild(
        el(
          "button",
          {
            type: "button",
            className: `pill${invitationFilter === filter.value ? " active" : ""}`,
            attrs: { "aria-pressed": String(invitationFilter === filter.value) },
            onClick: () => {
              invitationFilter = filter.value;
              renderInvitations();
            },
          },
          filter.label,
        ),
      );
    }
    invitationBody.appendChild(pills);
    const invitations = state.invitations.filter((invitation) =>
      invitationFilter === "all" ? true : invitationStatus(invitation) === invitationFilter,
    );
    if (!state.invitations.length) {
      invitationBody.appendChild(
        el(
          "div",
          { className: "empty-state" },
          icon("mail", "empty-state-icon"),
          el("h3", {}, "No invitations yet"),
          el("p", {}, "Invite a teammate to give them secure access to your workspace."),
          el(
            "button",
            {
              type: "button",
              className: "btn btn-primary",
              onClick: () => openInviteUserModal(opts.onRefresh),
            },
            "Invite your first teammate",
          ),
        ),
      );
      return;
    }
    if (!invitations.length) {
      invitationBody.appendChild(
        el(
          "div",
          { className: "empty-state" },
          icon("search", "empty-state-icon"),
          el("h3", {}, "No invitations in this view"),
          el("p", {}, "Choose another status filter to see more invitations."),
          el(
            "button",
            {
              type: "button",
              className: "btn btn-secondary btn-sm",
              onClick: () => {
                invitationFilter = "all";
                renderInvitations();
              },
            },
            "Show all",
          ),
        ),
      );
      return;
    }
    const table = el("table", { className: "data-table" });
    table.appendChild(
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { attrs: { scope: "col" } }, "Email"),
          el("th", { attrs: { scope: "col" } }, "Role"),
          el("th", { attrs: { scope: "col" } }, "Teams"),
          el("th", { attrs: { scope: "col" } }, "Status"),
          el("th", { attrs: { scope: "col" } }, "Expires / Accepted"),
          el("th", { attrs: { scope: "col" } }, "Created by"),
          el("th", { attrs: { scope: "col" } }, "Actions"),
        ),
      ),
    );
    const tbody = el("tbody");
    for (const invitation of invitations) {
      const status = invitationStatus(invitation);
      const date = invitation.accepted_at
        ? `Accepted ${formatTimestamp(invitation.accepted_at)}`
        : `Expires ${formatTimestamp(invitation.expires_at)} · ${formatExpiry(invitation.expires_at)}`;
      const action = status === "pending"
        ? el(
            "button",
            {
              type: "button",
              className: "btn btn-ghost btn-sm btn-danger",
              onClick: () => {
                void revokeInvitation(invitation);
              },
            },
            "Revoke",
          )
        : el("span", { className: "muted" }, "—");
      tbody.appendChild(
        el(
          "tr",
          {},
          el("td", {}, el("div", { className: "user-email" }, invitation.email)),
          el("td", {}, roleBadge(invitation.role)),
          el("td", {}, teamChips(invitation.team_names)),
          el("td", {}, invitationStatusBadge(status)),
          el("td", { className: "numeric" }, date),
          el("td", {}, invitation.created_by),
          el("td", { className: "row-actions" }, action),
        ),
      );
    }
    table.appendChild(tbody);
    invitationBody.appendChild(el("div", { className: "table-wrap" }, table));
  }

  const userSearch = el("input", {
    type: "search",
    className: "input",
    placeholder: "Search email or role",
    attrs: { "aria-label": "Search users by email or role" },
    onInput: () => renderUserRows(),
  });
  const userTableHost = el("div");
  const userCard = el(
    "section",
    { className: "card" },
    el(
      "div",
      { className: "card-head" },
      el(
        "div",
        {},
        el("h2", { className: "card-title" }, "Users"),
        el("p", { className: "card-subtitle" }, "Manage global roles and account status."),
      ),
    ),
    el(
      "div",
      { className: "card-body" },
      el("div", { className: "toolbar" }, el("div", { className: "search-box" }, icon("search"), userSearch)),
      userTableHost,
    ),
  );

  async function setUserStatus(user: User): Promise<void> {
    const disabled = !user.disabled;
    const confirmed = await confirmAction({
      title: disabled ? "Disable user" : "Enable user",
      message: `${disabled ? "Disable" : "Enable"} ${user.email}?`,
      confirmLabel: disabled ? "Disable" : "Enable",
      danger: disabled,
    });
    if (!confirmed) return;
    try {
      await api<User>(`/api/users/${user.id}/status`, {
        method: "PUT",
        body: { disabled },
      });
      toast(disabled ? "User disabled" : "User enabled", "success");
      await opts.onRefresh();
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }

  function renderUserRows(): void {
    clear(userTableHost);
    const query = userSearch.value.trim().toLowerCase();
    const users = state.users.filter((user) =>
      `${user.email} ${user.role}`.toLowerCase().includes(query),
    );
    if (!state.users.length) {
      userTableHost.appendChild(
        el(
          "div",
          { className: "empty-state" },
          icon("users", "empty-state-icon"),
          el("h3", {}, "No users yet"),
          el("p", {}, "Add a user to start building your workspace."),
          el(
            "button",
            {
              type: "button",
              className: "btn btn-secondary",
              onClick: () => openAddUserModal(opts.onRefresh),
            },
            "Add your first user",
          ),
        ),
      );
      return;
    }
    if (!users.length) {
      userTableHost.appendChild(
        el(
          "div",
          { className: "empty-state" },
          icon("search", "empty-state-icon"),
          el("h3", {}, "No matching users"),
          el("p", {}, "Try a different email address or role."),
        ),
      );
      return;
    }
    const table = el("table", { className: "data-table" });
    table.appendChild(
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { attrs: { scope: "col" } }, "Email"),
          el("th", { attrs: { scope: "col" } }, "Global Role"),
          el("th", { attrs: { scope: "col" } }, "Teams"),
          el("th", { attrs: { scope: "col" } }, "Status"),
          el("th", { attrs: { scope: "col" } }, "Actions"),
        ),
      ),
    );
    const tbody = el("tbody");
    for (const user of users) {
      const isCurrentUser = state.user?.id === user.id;
      const email = el(
        "div",
        { className: "user-email" },
        el("span", {}, user.email),
        isCurrentUser ? el("span", { className: "badge badge-info" }, "You") : null,
      );
      const action = el(
        "button",
        {
          type: "button",
          className: user.disabled ? "btn btn-secondary btn-sm" : "btn btn-ghost btn-sm btn-danger",
          onClick: () => {
            void setUserStatus(user);
          },
        },
        user.disabled ? "Enable" : "Disable",
      );
      tbody.appendChild(
        el(
          "tr",
          {},
          el("td", {}, email),
          el("td", {}, roleBadge(user.role)),
          el("td", {}, teamChips(userTeamNames(user))),
          el("td", {}, el("span", { className: `badge badge-${user.disabled ? "danger" : "success"}` }, user.disabled ? "Disabled" : "Active")),
          el("td", { className: "row-actions" }, action),
        ),
      );
    }
    table.appendChild(tbody);
    userTableHost.appendChild(el("div", { className: "table-wrap" }, table));
  }

  root.appendChild(invitationCard);
  root.appendChild(userCard);
  renderInvitations();
  renderUserRows();
  return root;
}
