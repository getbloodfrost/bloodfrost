import { api, errorMessage } from "../api";
import { toast } from "../components/Toast";
import { openModal } from "../components/Modal";
import { createSearchSelect } from "../components/SearchSelect";
import { clear, confirmAction, el, icon } from "../dom";
import { isGlobalAdmin, state, userEmailById } from "../state";
import type { Team, TeamMember, UserRole } from "../types";

interface ModalHandle {
  close: () => void;
}

interface ModelPicker {
  el: HTMLElement;
  getValues: () => string[];
}

function refreshButton(onRefresh: () => Promise<void>): HTMLButtonElement {
  const button = el("button", { type: "button", className: "btn btn-secondary btn-sm" }, icon("refresh"), "Refresh");
  button.addEventListener("click", () => {
    void (async () => {
      button.disabled = true;
      try {
        await onRefresh();
      } catch (err) {
        toast(errorMessage(err), "error");
      } finally {
        button.disabled = false;
      }
    })();
  });
  return button;
}

function field(labelText: string, control: HTMLElement, hint?: string): HTMLElement {
  return el(
    "label",
    { className: "field" },
    el("span", { className: "field-label" }, labelText),
    control,
    hint ? el("span", { className: "field-hint" }, hint) : null,
  );
}

function modelPicker(initial: string[]): ModelPicker {
  const selected = new Set(initial);
  const allModels = Array.from(new Set([...state.models.map((model) => model.id), ...initial])).sort();
  const search = el("input", {
    className: "input",
    type: "search",
    placeholder: "Filter models",
    attrs: { "aria-label": "Filter available models" },
  });
  const customInput = el("input", { className: "input", placeholder: "Custom model alias" });
  const chipHost = el("div", { className: "chip-list" });
  const renderChips = (): void => {
    clear(chipHost);
    const query = search.value.trim().toLowerCase();
    const visible = allModels.filter((model) => !query || model.toLowerCase().includes(query));
    if (visible.length === 0) {
      chipHost.appendChild(el("span", { className: "field-hint" }, "No matching models. Add a custom alias below."));
    }
    for (const model of visible) {
      const button = el(
        "button",
        {
          type: "button",
          className: selected.has(model) ? "chip-toggle active" : "chip-toggle",
          attrs: { "aria-pressed": selected.has(model) ? "true" : "false" },
          onClick: () => {
            if (selected.has(model)) selected.delete(model);
            else selected.add(model);
            renderChips();
          },
        },
        model,
      );
      chipHost.appendChild(button);
    }
  };
  search.addEventListener("input", renderChips);
  const addCustom = (): void => {
    const value = customInput.value.trim();
    if (!value) return;
    selected.add(value);
    if (!allModels.includes(value)) allModels.push(value);
    allModels.sort();
    customInput.value = "";
    renderChips();
  };
  const addButton = el("button", { type: "button", className: "btn btn-secondary btn-sm", onClick: addCustom }, "Add");
  customInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addCustom();
    }
  });
  const root = el(
    "div",
    { className: "form-stack" },
    search,
    chipHost,
    el("div", { className: "toolbar" }, customInput, addButton),
  );
  renderChips();
  return { el: root, getValues: () => Array.from(selected) };
}

function openTeamModal(team: Team | undefined, onRefresh: () => Promise<void>): void {
  const picker = modelPicker(team?.allowed_models ?? []);
  const nameInput = el("input", { className: "input", required: true, value: team?.name ?? "" });
  const error = el("p", { className: "form-error", hidden: true });
  let modal: ModalHandle | null = null;
  const submit = el("button", { type: "submit", className: "btn btn-primary" }, team ? "Save Team" : "Create Team");
  const form = el(
    "form",
    {
      className: "form-stack",
      onSubmit: (event) => {
        event.preventDefault();
        void (async () => {
          submit.disabled = true;
          error.hidden = true;
          try {
            const name = nameInput.value.trim();
            if (!name) throw new Error("Enter a team name");
            await api<Team>(team ? `/api/teams/${team.id}` : "/api/teams", {
              method: team ? "PUT" : "POST",
              body: { name, allowed_models: picker.getValues() },
            });
            modal?.close();
            try {
              await onRefresh();
            } catch (err) {
              toast(errorMessage(err), "error");
            }
            toast(team ? "Team updated" : "Team created", "success");
          } catch (err) {
            error.textContent = errorMessage(err);
            error.hidden = false;
          } finally {
            submit.disabled = false;
          }
        })();
      },
    },
    field("Team Name", nameInput),
    field("Allowed Models", picker.el, "Select models or add any custom alias."),
    error,
    el("div", { className: "toolbar" }, submit, el("button", { type: "button", className: "btn btn-secondary", onClick: () => modal?.close() }, "Cancel")),
  );
  modal = openModal({ title: team ? "Edit Team" : "Create Team", body: form, wide: true });
}

function openAddMemberModal(team: Team, onRefresh: () => Promise<void>): void {
  const userPicker = createSearchSelect({
    options: state.users.map((user) => ({
      value: String(user.id),
      label: user.email,
      meta: `Global role: ${user.role}`,
    })),
    placeholder: "Choose a user",
    emptyText: "No users are available",
  });
  const roleSelect = el(
    "select",
    { className: "select" },
    el("option", { value: "member", selected: true }, "member"),
    el("option", { value: "admin" }, "admin"),
  );
  const error = el("p", { className: "form-error", hidden: true });
  let modal: ModalHandle | null = null;
  const submit = el("button", { type: "submit", className: "btn btn-primary" }, "Add Member");
  const form = el(
    "form",
    {
      className: "form-stack",
      onSubmit: (event) => {
        event.preventDefault();
        void (async () => {
          submit.disabled = true;
          error.hidden = true;
          try {
            const userId = Number(userPicker.getValue());
            if (!userId) throw new Error("Choose a user");
            await api<TeamMember>(`/api/teams/${team.id}/members`, {
              method: "POST",
              body: { user_id: userId, role: roleSelect.value as UserRole },
            });
            modal?.close();
            try {
              await onRefresh();
            } catch (err) {
              toast(errorMessage(err), "error");
            }
            toast("Team member saved", "success");
          } catch (err) {
            error.textContent = errorMessage(err);
            error.hidden = false;
          } finally {
            submit.disabled = false;
          }
        })();
      },
    },
    field("User", userPicker.el, "Select an existing account; no numeric ID is needed."),
    field("Team Role", roleSelect),
    error,
    el("div", { className: "toolbar" }, submit, el("button", { type: "button", className: "btn btn-secondary", onClick: () => modal?.close() }, "Cancel")),
  );
  modal = openModal({ title: `Add Member to ${team.name}`, body: form });
}

async function toggleRole(team: Team, member: TeamMember, onRefresh: () => Promise<void>): Promise<void> {
  try {
    await api<TeamMember>(`/api/teams/${team.id}/members`, {
      method: "POST",
      body: { user_id: member.user_id, role: member.role === "admin" ? "member" : "admin" },
    });
    await onRefresh();
    toast("Team role updated", "success");
  } catch (err) {
    toast(errorMessage(err), "error");
  }
}

async function removeMember(team: Team, member: TeamMember, onRefresh: () => Promise<void>): Promise<void> {
  const confirmed = await confirmAction({
    title: "Remove Team Member",
    message: `Remove ${userEmailById(member.user_id)} from ${team.name}?`,
    confirmLabel: "Remove Member",
    danger: true,
  });
  if (!confirmed) return;
  try {
    await api<Record<string, unknown>>(`/api/teams/${team.id}/members/${member.user_id}`, { method: "DELETE" });
    await onRefresh();
    toast("Team member removed", "success");
  } catch (err) {
    toast(errorMessage(err), "error");
  }
}

function membersTable(team: Team, admin: boolean, onRefresh: () => Promise<void>): HTMLElement {
  const members = team.members || [];
  if (members.length === 0) return el("div", { className: "empty-state" }, "No members have been added to this team.");
  const body = el("tbody");
  for (const member of members) {
    const actions = el("div", { className: "toolbar" });
    if (admin) {
      actions.appendChild(
        el(
          "button",
          { type: "button", className: "btn btn-secondary btn-sm", onClick: () => void toggleRole(team, member, onRefresh) },
          member.role === "admin" ? "Make Member" : "Make Admin",
        ),
      );
      actions.appendChild(
        el(
          "button",
          { type: "button", className: "btn btn-danger btn-sm", onClick: () => void removeMember(team, member, onRefresh) },
          "Remove",
        ),
      );
    }
    body.appendChild(
      el(
        "tr",
        {},
        el("td", {}, userEmailById(member.user_id)),
        el("td", {}, el("span", { className: member.role === "admin" ? "badge badge-admin" : "badge badge-member" }, member.role)),
        admin ? el("td", {}, actions) : null,
      ),
    );
  }
  return el(
    "div",
    { className: "table-wrap" },
    el(
      "table",
      { className: "data-table" },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { attrs: { scope: "col" } }, "User"),
          el("th", { attrs: { scope: "col" } }, "Team Role"),
          admin ? el("th", { attrs: { scope: "col" } }, "Actions") : null,
        ),
      ),
      body,
    ),
  );
}

function teamCard(team: Team, admin: boolean, onRefresh: () => Promise<void>): HTMLElement {
  const modelChips = el("div", { className: "chip-list" });
  if ((team.allowed_models || []).length === 0) {
    modelChips.appendChild(el("span", { className: "field-hint" }, "No model aliases allowed."));
  } else {
    for (const model of team.allowed_models) modelChips.appendChild(el("span", { className: "chip mono" }, model));
  }
  const actions = el("div", { className: "toolbar" });
  if (admin) {
    actions.appendChild(
      el("button", { type: "button", className: "btn btn-secondary btn-sm", onClick: () => openTeamModal(team, onRefresh) }, "Edit Team"),
    );
    actions.appendChild(
      el("button", { type: "button", className: "btn btn-primary btn-sm", onClick: () => openAddMemberModal(team, onRefresh) }, "Add Member"),
    );
  }
  return el(
    "section",
    { className: "card" },
    el(
      "div",
      { className: "card-head" },
      el(
        "div",
        {},
        el("h2", { className: "card-title" }, team.name),
        el("p", { className: "card-subtitle" }, `${(team.members || []).length} members`),
      ),
      el("span", { className: "badge badge-info" }, `${(team.members || []).length} members`),
      actions,
    ),
    el(
      "div",
      { className: "card-body form-stack" },
      modelChips,
      el("h3", { className: "card-title" }, "Members"),
      membersTable(team, admin, onRefresh),
    ),
  );
}

export function renderTeamsView(opts: { onRefresh: () => Promise<void> }): HTMLElement {
  const root = el("div", { className: "form-stack" });
  const cardsHost = el("div", { className: "form-stack" });
  let query = "";
  const admin = isGlobalAdmin();
  const search = el("input", {
    className: "input",
    type: "search",
    placeholder: "Search team or model",
    attrs: { "aria-label": "Search teams" },
    onInput: (event) => {
      query = (event.target as HTMLInputElement).value;
      renderCards();
    },
  });
  const renderCards = (): void => {
    clear(cardsHost);
    const normalized = query.trim().toLowerCase();
    const teams = state.teams.filter(
      (team) =>
        !normalized ||
        team.name.toLowerCase().includes(normalized) ||
        (team.allowed_models || []).some((model) => model.toLowerCase().includes(normalized)),
    );
    if (teams.length === 0) {
      cardsHost.appendChild(el("div", { className: "empty-state" }, state.teams.length === 0 ? "No teams are available yet." : "No teams match this search."));
      return;
    }
    for (const team of teams) cardsHost.appendChild(teamCard(team, admin, opts.onRefresh));
  };
  const headerActions = el("div", { className: "toolbar" });
  if (admin) {
    headerActions.appendChild(
      el("button", { type: "button", className: "btn btn-primary", onClick: () => openTeamModal(undefined, opts.onRefresh) }, icon("plus"), "Create Team"),
    );
  }
  headerActions.appendChild(refreshButton(opts.onRefresh));
  root.appendChild(
    el(
      "div",
      { className: "toolbar" },
      el("div", {}, el("h1", {}, "Teams & Models"), el("p", { className: "card-subtitle" }, "Team membership and allowed model aliases.")),
      headerActions,
    ),
  );
  root.appendChild(el("label", { className: "search-box" }, icon("search"), search));
  root.appendChild(cardsHost);
  renderCards();
  return root;
}
