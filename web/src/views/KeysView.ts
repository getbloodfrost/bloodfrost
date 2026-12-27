import { api, errorMessage } from "../api";
import { toast } from "../components/Toast";
import { openModal } from "../components/Modal";
import { createSearchSelect } from "../components/SearchSelect";
import { clear, confirmAction, copyText, el, formatNumber, icon } from "../dom";
import { state, teamNameById, userEmailById } from "../state";
import type { KeySecretResponse, VirtualKey } from "../types";

interface ModalHandle {
  close: () => void;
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

function copyValue(value: string, label: string): void {
  void copyText(value).then((copied) => {
    toast(copied ? `${label} copied` : "Copy unavailable", copied ? "success" : "error");
  });
}

function progressBar(value: number, cap: number): HTMLElement {
  const ratio = cap > 0 ? value / cap : 0;
  const fill = el("div", {
    className: ratio >= 0.9 ? "progress-fill danger" : ratio >= 0.75 ? "progress-fill warn" : "progress-fill",
  });
  fill.style.width = `${cap > 0 ? Math.min(100, Math.round(ratio * 100)) : 0}%`;
  return el("div", { className: "progress-track" }, fill);
}

function usageCell(value: number, cap: number): HTMLElement {
  return el(
    "div",
    { className: "form-stack" },
    el("div", { className: "numeric" }, `${formatNumber(value)} / ${cap > 0 ? formatNumber(cap) : "Unlimited"}`),
    cap > 0 ? progressBar(value, cap) : null,
  );
}

function numberValue(input: HTMLInputElement): number {
  return Math.max(0, Math.floor(Number(input.value) || 0));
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

function snippetsFor(res: KeySecretResponse): Array<{ label: string; code: string }> {
  const team = state.teams.find((item) => item.id === res.team_id);
  const model = team?.allowed_models[0] || state.models[0]?.id || "default-model";
  const baseUrl = window.location.origin + "/v1";
  return [
    {
      label: "cURL",
      code: `curl -X POST "${baseUrl}/chat/completions" -H "Authorization: Bearer ${res.key}" -H "Content-Type: application/json" -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}]}'`,
    },
    {
      label: "OpenAI Python",
      code: `from openai import OpenAI\nclient = OpenAI(base_url="${baseUrl}", api_key="${res.key}")\nresponse = client.chat.completions.create(\n    model="${model}",\n    messages=[{"role": "user", "content": "Hello"}],\n)`,
    },
    {
      label: "OpenAI JS/TS",
      code: `const client = new OpenAI({ baseURL: "${baseUrl}", apiKey: "${res.key}" });\nconst response = await client.chat.completions.create({\n  model: "${model}",\n  messages: [{ role: "user", content: "Hello" }],\n});`,
    },
    {
      label: "fx Config",
      code: JSON.stringify({ baseUrl, apiKey: res.key, model }, null, 2),
    },
  ].map(({ label, code }) => ({ label, code }));
}

function openSecretRevealModal(res: KeySecretResponse): void {
  const snippets = snippetsFor(res);
  let activeIndex = 0;
  const code = el("code");
  code.textContent = snippets[0].code;
  const tabs = el("div", { className: "code-tabs", attrs: { role: "tablist" } });
  const tabButtons: HTMLButtonElement[] = [];
  const selectTab = (index: number): void => {
    activeIndex = index;
    code.textContent = snippets[index].code;
    tabButtons.forEach((button, buttonIndex) => {
      const active = buttonIndex === index;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
  };
  snippets.forEach((snippet, index) => {
    const button = el(
      "button",
      {
        type: "button",
        className: index === 0 ? "code-tab active" : "code-tab",
        attrs: { role: "tab", "aria-selected": index === 0 ? "true" : "false" },
        onClick: () => selectTab(index),
      },
      snippet.label,
    );
    tabButtons.push(button);
    tabs.appendChild(button);
  });
  const copySnippet = el(
    "button",
    { type: "button", className: "btn btn-secondary btn-sm", onClick: () => copyValue(snippets[activeIndex].code, "Snippet") },
    icon("copy"),
    "Copy Snippet",
  );
  const body = el(
    "div",
    { className: "form-stack" },
    el("p", { className: "field-hint" }, "Warning: this secret will not be shown again. Copy it now and store it securely."),
    el("div", { className: "secret-box" }, el("code", {}, res.key)),
    el(
      "button",
      { type: "button", className: "btn btn-primary", onClick: () => copyValue(res.key, "Key") },
      icon("copy"),
      "Copy Key",
    ),
    tabs,
    el("pre", { className: "code-block" }, code),
    el("div", { className: "toolbar" }, copySnippet),
  );
  openModal({
    title: `${res.name} secret`,
    subtitle: "One-time credential reveal",
    body,
    wide: true,
  });
}

async function rotateKey(key: VirtualKey, onRefresh: () => Promise<void>): Promise<void> {
  const confirmed = await confirmAction({
    title: "Rotate Virtual Key",
    message: `Rotate ${key.name}? The current secret will stop working.`,
    confirmLabel: "Rotate Key",
  });
  if (!confirmed) return;
  try {
    const res = await api<KeySecretResponse>(`/api/virtual-keys/${key.id}/rotate`, { method: "POST" });
    try {
      await onRefresh();
    } catch (err) {
      toast(errorMessage(err), "error");
    }
    openSecretRevealModal(res);
    toast("Virtual key rotated", "success");
  } catch (err) {
    toast(errorMessage(err), "error");
  }
}

async function revokeKey(key: VirtualKey, onRefresh: () => Promise<void>): Promise<void> {
  const confirmed = await confirmAction({
    title: "Revoke Virtual Key",
    message: `Revoke ${key.name}? Requests using this key will be rejected.`,
    confirmLabel: "Revoke Key",
    danger: true,
  });
  if (!confirmed) return;
  try {
    await api<Record<string, unknown>>(`/api/virtual-keys/${key.id}`, { method: "DELETE" });
    await onRefresh();
    toast("Virtual key revoked", "success");
  } catch (err) {
    toast(errorMessage(err), "error");
  }
}

export function openCreateKeyModal(onDone: () => Promise<void>): void {
  const teamPicker = createSearchSelect({
    options: state.teams.map((team) => ({
      value: String(team.id),
      label: team.name,
      meta: team.allowed_models.length > 0 ? team.allowed_models.join(", ") : "No models allowed",
    })),
    placeholder: "Choose a team",
    emptyText: "No teams are available",
  });
  const nameInput = el("input", { className: "input", required: true, placeholder: "Production key" });
  const maxRequests = el("input", { className: "input", type: "number", min: "0", value: "0" });
  const maxTokens = el("input", { className: "input", type: "number", min: "0", value: "0" });
  const rpmLimit = el("input", { className: "input", type: "number", min: "0", value: "0" });
  const error = el("p", { className: "form-error", hidden: true });
  let modal: ModalHandle | null = null;
  const submit = el("button", { type: "submit", className: "btn btn-primary" }, "Create Key");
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
            const teamId = Number(teamPicker.getValue());
            const name = nameInput.value.trim();
            if (!teamId || !name) throw new Error("Choose a team and enter a key name");
            const res = await api<KeySecretResponse>("/api/virtual-keys", {
              method: "POST",
              body: {
                team_id: teamId,
                name,
                max_requests: numberValue(maxRequests),
                max_tokens: numberValue(maxTokens),
                rpm_limit: numberValue(rpmLimit),
              },
            });
            modal?.close();
            try {
              await onDone();
            } catch (err) {
              toast(errorMessage(err), "error");
            }
            openSecretRevealModal(res);
            toast("Virtual key created", "success");
          } catch (err) {
            error.textContent = errorMessage(err);
            error.hidden = false;
          } finally {
            submit.disabled = false;
          }
        })();
      },
    },
    field("Team", teamPicker.el, "Only teams available to your account are shown."),
    field("Key Name", nameInput),
    el(
      "div",
      { className: "form-grid-2" },
      field("Max Requests", maxRequests, "0 = unlimited"),
      field("Max Tokens", maxTokens, "0 = unlimited"),
    ),
    field("RPM Limit", rpmLimit, "0 = unlimited"),
    error,
    el("div", { className: "toolbar" }, submit, el("button", { type: "button", className: "btn btn-secondary", onClick: () => modal?.close() }, "Cancel")),
  );
  modal = openModal({ title: "Create Virtual Key", subtitle: "Budgets default to unlimited when set to zero.", body: form });
}

export function renderKeysView(opts: { onRefresh: () => Promise<void> }): HTMLElement {
  const root = el("div", { className: "form-stack" });
  const tableHost = el("div");
  let query = "";
  let status: "all" | "active" | "revoked" = "all";
  const search = el("input", {
    className: "input",
    type: "search",
    placeholder: "Search key, team, or owner",
    attrs: { "aria-label": "Search virtual keys" },
    onInput: (event) => {
      query = (event.target as HTMLInputElement).value;
      renderTable();
    },
  });
  const pills = el("div", { className: "filter-pills" });
  const filters: Array<{ id: "all" | "active" | "revoked"; label: string }> = [
    { id: "all", label: "All" },
    { id: "active", label: "Active" },
    { id: "revoked", label: "Revoked" },
  ];
  for (const filter of filters) {
    const button = el(
      "button",
      {
        type: "button",
        className: filter.id === "all" ? "pill active" : "pill",
        attrs: { "aria-pressed": filter.id === "all" ? "true" : "false" },
        onClick: () => {
          status = filter.id;
          for (const pill of pills.querySelectorAll("button")) {
            const active = pill === button;
            pill.classList.toggle("active", active);
            pill.setAttribute("aria-pressed", active ? "true" : "false");
          }
          renderTable();
        },
      },
      filter.label,
    );
    pills.appendChild(button);
  }

  const renderTable = (): void => {
    clear(tableHost);
    const normalized = query.trim().toLowerCase();
    const rows = state.keys.filter((key) => {
      const matchesQuery =
        !normalized ||
        key.name.toLowerCase().includes(normalized) ||
        teamNameById(key.team_id).toLowerCase().includes(normalized) ||
        userEmailById(key.owner_user_id).toLowerCase().includes(normalized);
      const matchesStatus = status === "all" || (status === "active" ? !key.revoked : key.revoked);
      return matchesQuery && matchesStatus;
    });
    if (rows.length === 0) {
      const empty = el("div", { className: "empty-state" });
      if (state.keys.length === 0) {
        empty.appendChild(el("p", {}, "Create your first Virtual Key to start routing requests."));
        empty.appendChild(
          el(
            "button",
            { type: "button", className: "btn btn-primary", onClick: () => openCreateKeyModal(opts.onRefresh) },
            icon("plus"),
            "Create your first Virtual Key",
          ),
        );
      } else {
        empty.appendChild(el("p", {}, "No virtual keys match these filters."));
      }
      tableHost.appendChild(empty);
      return;
    }
    const body = el("tbody");
    for (const key of rows) {
      const actions = el("div", { className: "toolbar" });
      if (!key.revoked) {
        actions.appendChild(
          el(
            "button",
            { type: "button", className: "btn btn-secondary btn-sm", onClick: () => void rotateKey(key, opts.onRefresh) },
            "Rotate",
          ),
        );
        actions.appendChild(
          el(
            "button",
            { type: "button", className: "btn btn-danger btn-sm", onClick: () => void revokeKey(key, opts.onRefresh) },
            "Revoke",
          ),
        );
      }
      body.appendChild(
        el(
          "tr",
          {},
          el(
            "td",
            {},
            el("div", {}, key.name),
            el("span", { className: "badge badge-info mono" }, "bfrost_"),
          ),
          el("td", {}, teamNameById(key.team_id)),
          el("td", {}, userEmailById(key.owner_user_id)),
          el("td", {}, usageCell(key.requests, key.max_requests)),
          el("td", {}, usageCell(key.total_tokens, key.max_tokens)),
          el("td", { className: "numeric" }, key.rpm_limit > 0 ? formatNumber(key.rpm_limit) : "Unlimited"),
          el("td", {}, el("span", { className: key.revoked ? "badge badge-muted" : "badge badge-success" }, key.revoked ? "Revoked" : "Active")),
          el("td", {}, actions),
        ),
      );
    }
    tableHost.appendChild(
      el(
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
              el("th", { attrs: { scope: "col" } }, "Key Name"),
              el("th", { attrs: { scope: "col" } }, "Team"),
              el("th", { attrs: { scope: "col" } }, "Owner"),
              el("th", { attrs: { scope: "col" } }, "Requests"),
              el("th", { attrs: { scope: "col" } }, "Tokens"),
              el("th", { attrs: { scope: "col" } }, "RPM Cap"),
              el("th", { attrs: { scope: "col" } }, "Status"),
              el("th", { attrs: { scope: "col" } }, "Actions"),
            ),
          ),
          body,
        ),
      ),
    );
  };

  root.appendChild(
    el(
      "div",
      { className: "toolbar" },
      el("div", {}, el("h1", {}, "Virtual Keys"), el("p", { className: "card-subtitle" }, "Keys, budgets, and one-time secret rotation.")),
      el(
        "div",
        { className: "toolbar" },
        el("button", { type: "button", className: "btn btn-primary", onClick: () => openCreateKeyModal(opts.onRefresh) }, icon("plus"), "Create Virtual Key"),
        refreshButton(opts.onRefresh),
      ),
    ),
  );
  root.appendChild(
    el(
      "div",
      { className: "card" },
      el(
        "div",
        { className: "card-body form-stack" },
        el("div", { className: "toolbar" }, el("label", { className: "search-box" }, icon("search"), search), pills),
        tableHost,
      ),
    ),
  );
  renderTable();
  return root;
}
