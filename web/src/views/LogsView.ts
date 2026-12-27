import { errorMessage } from "../api";
import { toast } from "../components/Toast";
import { clear, el, formatNumber, formatTimestamp, icon } from "../dom";
import { keyNameById, state, teamNameById } from "../state";

type StatusFilter = "all" | "2xx" | "4xx" | "5xx";

function refreshButton(onRefresh: () => Promise<void>): HTMLButtonElement {
  const button = el("button", { type: "button", className: "btn btn-secondary btn-sm" }, icon("refresh"), "Refresh");
  button.addEventListener("click", () => {
    void (async () => {
      button.disabled = true;
      try {
        await onRefresh();
        toast("Request logs refreshed", "success");
      } catch (err) {
        toast(errorMessage(err), "error");
      } finally {
        button.disabled = false;
      }
    })();
  });
  return button;
}

function statusBadge(status: number): HTMLElement {
  const group = Math.floor(status / 100);
  const className = group === 2 ? "badge badge-success" : group === 5 ? "badge badge-danger" : group === 4 ? "badge badge-warn" : "badge badge-muted";
  return el("span", { className }, String(status));
}

function statusMatches(status: number, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  return Math.floor(status / 100) === Number(filter[0]);
}

export function renderLogsView(opts: { onRefresh: () => Promise<void> }): HTMLElement {
  const root = el("div", { className: "form-stack" });
  const tableHost = el("div");
  let query = "";
  let model = "all";
  let statusFilter: StatusFilter = "all";
  const modelNames = Array.from(new Set(state.logs.map((log) => log.model))).sort();
  const modelSelect = el(
    "select",
    {
      className: "select",
      attrs: { "aria-label": "Filter by model" },
      onChange: (event) => {
        model = (event.target as HTMLSelectElement).value;
        renderTable();
      },
    },
    el("option", { value: "all" }, "All models"),
    ...modelNames.map((name) => el("option", { value: name }, name)),
  );
  modelSelect.value = model;

  const renderTable = (): void => {
    clear(tableHost);
    const normalized = query.trim().toLowerCase();
    const rows = [...state.logs]
      .filter((log) => {
        const matchesQuery =
          !normalized ||
          log.model.toLowerCase().includes(normalized) ||
          keyNameById(log.key_id).toLowerCase().includes(normalized) ||
          teamNameById(log.team_id).toLowerCase().includes(normalized);
        return matchesQuery && (model === "all" || log.model === model) && statusMatches(log.status, statusFilter);
      })
      .sort((a, b) => b.id - a.id);
    if (rows.length === 0) {
      tableHost.appendChild(el("div", { className: "empty-state" }, "No request logs match these filters."));
      return;
    }
    const body = el("tbody");
    for (const log of rows) {
      body.appendChild(
        el(
          "tr",
          {},
          el("td", { className: "mono" }, formatTimestamp(log.timestamp)),
          el("td", {}, el("span", { className: "chip mono" }, log.model)),
          el("td", {}, keyNameById(log.key_id)),
          el("td", {}, teamNameById(log.team_id)),
          el("td", {}, statusBadge(log.status)),
          el("td", { className: "numeric tabular-nums" }, formatNumber(log.prompt_tokens)),
          el("td", { className: "numeric tabular-nums" }, formatNumber(log.completion_tokens)),
          el("td", { className: "numeric tabular-nums" }, formatNumber(log.total_tokens)),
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
              el("th", { attrs: { scope: "col" } }, "Time"),
              el("th", { attrs: { scope: "col" } }, "Model"),
              el("th", { attrs: { scope: "col" } }, "Key"),
              el("th", { attrs: { scope: "col" } }, "Team"),
              el("th", { attrs: { scope: "col" } }, "Status"),
              el("th", { attrs: { scope: "col" } }, "Prompt"),
              el("th", { attrs: { scope: "col" } }, "Completion"),
              el("th", { attrs: { scope: "col" } }, "Total"),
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
    placeholder: "Search model, key, or team",
    attrs: { "aria-label": "Search request logs" },
    onInput: (event) => {
      query = (event.target as HTMLInputElement).value;
      renderTable();
    },
  });
  const pills = el("div", { className: "filter-pills" });
  const filters: Array<{ id: StatusFilter; label: string }> = [
    { id: "all", label: "All" },
    { id: "2xx", label: "2xx" },
    { id: "4xx", label: "4xx" },
    { id: "5xx", label: "5xx" },
  ];
  for (const filter of filters) {
    const button = el(
      "button",
      {
        type: "button",
        className: filter.id === "all" ? "pill active" : "pill",
        attrs: { "aria-pressed": filter.id === "all" ? "true" : "false" },
        onClick: () => {
          statusFilter = filter.id;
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
      el("div", {}, el("h1", {}, "Request Logs"), el("p", { className: "card-subtitle" }, "Recent gateway requests, newest first.")),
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
        el("div", { className: "toolbar" }, el("label", { className: "search-box" }, icon("search"), search), modelSelect),
        pills,
        tableHost,
      ),
    ),
  );
  renderTable();
  return root;
}
