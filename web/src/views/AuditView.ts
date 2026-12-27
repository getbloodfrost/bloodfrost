import { errorMessage } from "../api";
import { toast } from "../components/Toast";
import { clear, el, icon } from "../dom";
import { state } from "../state";
import type { AuditLog } from "../types";

type Category = "all" | "auth" | "users" | "teams" | "keys";
type AuditEntry = AuditLog & { id?: number; timestamp?: number; created_at?: number };

function refreshButton(onRefresh: () => Promise<void>): HTMLButtonElement {
  const button = el("button", { type: "button", className: "btn btn-secondary btn-sm" }, icon("refresh"), "Refresh");
  button.addEventListener("click", () => {
    void (async () => {
      button.disabled = true;
      try {
        await onRefresh();
        toast("Audit logs refreshed", "success");
      } catch (err) {
        toast(errorMessage(err), "error");
      } finally {
        button.disabled = false;
      }
    })();
  });
  return button;
}

function categoryFor(action: string): Exclude<Category, "all"> | "other" {
  const value = action.toLowerCase();
  if (value.includes("invit") || value.includes("auth") || value.includes("login") || value.includes("logout") || value.includes("signup") || value.includes("bootstrap") || value.includes("password")) return "auth";
  if (value.includes("user")) return "users";
  if (value.includes("team")) return "teams";
  if (value.includes("key")) return "keys";
  return "other";
}

function categoryMatches(action: string, category: Category): boolean {
  return category === "all" || categoryFor(action) === category;
}

function actionBadge(action: string): HTMLElement {
  const category = categoryFor(action);
  const className = category === "keys" ? "badge badge-warn" : category === "users" ? "badge badge-admin" : category === "teams" ? "badge badge-info" : "badge badge-muted";
  return el("span", { className }, action);
}

export function renderAuditView(opts: { onRefresh: () => Promise<void> }): HTMLElement {
  const root = el("div", { className: "form-stack" });
  const tableHost = el("div");
  let query = "";
  let category: Category = "all";
  const entries = [...state.auditLogs].reverse() as AuditEntry[];
  entries.sort((a, b) => {
    const aTime = a.timestamp ?? a.created_at ?? a.id ?? 0;
    const bTime = b.timestamp ?? b.created_at ?? b.id ?? 0;
    return bTime - aTime;
  });

  const renderTable = (): void => {
    clear(tableHost);
    const normalized = query.trim().toLowerCase();
    const rows = entries.filter((entry) => {
      const matchesQuery =
        !normalized ||
        entry.actor.toLowerCase().includes(normalized) ||
        entry.action.toLowerCase().includes(normalized) ||
        entry.target.toLowerCase().includes(normalized) ||
        entry.detail.toLowerCase().includes(normalized);
      return matchesQuery && categoryMatches(entry.action, category);
    });
    if (rows.length === 0) {
      tableHost.appendChild(el("div", { className: "empty-state" }, "No audit events match these filters."));
      return;
    }
    const body = el("tbody");
    for (const entry of rows) {
      body.appendChild(
        el(
          "tr",
          {},
          el("td", {}, entry.actor),
          el("td", {}, actionBadge(entry.action)),
          el("td", { className: "mono" }, entry.target),
          el("td", {}, entry.detail),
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
              el("th", { attrs: { scope: "col" } }, "Actor"),
              el("th", { attrs: { scope: "col" } }, "Action"),
              el("th", { attrs: { scope: "col" } }, "Target"),
              el("th", { attrs: { scope: "col" } }, "Detail"),
            ),
          ),
          body,
        ),
      ),
    );
  };

  const search = el("input", {
    className: "input",
    type: "search",
    placeholder: "Search actor, action, target, or detail",
    attrs: { "aria-label": "Search audit logs" },
    onInput: (event) => {
      query = (event.target as HTMLInputElement).value;
      renderTable();
    },
  });
  const pills = el("div", { className: "filter-pills" });
  const filters: Array<{ id: Category; label: string }> = [
    { id: "all", label: "All" },
    { id: "auth", label: "Auth & Invites" },
    { id: "users", label: "Users" },
    { id: "teams", label: "Teams" },
    { id: "keys", label: "Keys" },
  ];
  for (const filter of filters) {
    const button = el(
      "button",
      {
        type: "button",
        className: filter.id === "all" ? "pill active" : "pill",
        attrs: { "aria-pressed": filter.id === "all" ? "true" : "false" },
        onClick: () => {
          category = filter.id;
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

  root.appendChild(
    el(
      "div",
      { className: "toolbar" },
      el("div", {}, el("h1", {}, "Audit Logs"), el("p", { className: "card-subtitle" }, "Administrative and authentication activity, newest first.")),
      el("div", { className: "toolbar" }, refreshButton(opts.onRefresh)),
    ),
  );
  root.appendChild(
    el(
      "div",
      { className: "card" },
      el(
        "div",
        { className: "card-body form-stack" },
        el("label", { className: "search-box" }, icon("search"), search),
        pills,
        tableHost,
      ),
    ),
  );
  renderTable();
  return root;
}
