import { errorMessage } from "../api";
import { toast } from "../components/Toast";
import { copyText, el, formatCompact, formatNumber, icon } from "../dom";
import { isGlobalAdmin, keyNameById, state } from "../state";
import type { ViewId } from "../types";

interface OverviewOptions {
  onNavigate: (view: ViewId) => void;
  onOpenCreateKey: () => void;
  onOpenInvite: () => void;
  onRefresh: () => Promise<void>;
}

interface UsageRow {
  label: string;
  value: number;
}

function refreshButton(onRefresh: () => Promise<void>): HTMLButtonElement {
  const button = el("button", { type: "button", className: "btn btn-secondary btn-sm" }, icon("refresh"), "Refresh");
  button.addEventListener("click", () => {
    void (async () => {
      button.disabled = true;
      try {
        await onRefresh();
        toast("Dashboard refreshed", "success");
      } catch (err) {
        toast(errorMessage(err), "error");
      } finally {
        button.disabled = false;
      }
    })();
  });
  return button;
}

function pageHeader(title: string, subtitle: string, ...actions: HTMLElement[]): HTMLElement {
  return el(
    "div",
    { className: "toolbar" },
    el("div", {}, el("h1", {}, title), el("p", { className: "card-subtitle" }, subtitle)),
    el("div", { className: "toolbar" }, ...actions),
  );
}

function kpiCard(label: string, value: string, sub: string): HTMLElement {
  return el(
    "div",
    { className: "kpi-card" },
    el("div", { className: "kpi-label" }, label),
    el("div", { className: "kpi-value" }, value),
    el("div", { className: "kpi-sub" }, sub),
  );
}

function usageRows(): UsageRow[] {
  if (state.logs.length > 0) {
    const byModel = new Map<string, number>();
    for (const log of state.logs) {
      byModel.set(log.model, (byModel.get(log.model) ?? 0) + log.total_tokens);
    }
    return Array.from(byModel, ([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  }
  return state.usage
    .map((item) => ({ label: keyNameById(item.key_id), value: item.total_tokens }))
    .sort((a, b) => b.value - a.value);
}

function barChart(rows: UsageRow[]): HTMLElement {
  if (rows.length === 0) {
    return el("div", { className: "empty-state" }, "No token usage has been recorded yet.");
  }
  const chartRows = rows.slice(0, 8);
  const max = Math.max(1, ...chartRows.map((row) => row.value));
  return el(
    "div",
    { className: "bar-chart" },
    ...chartRows.map((row) => {
      const fill = el("span", { className: "progress-fill" });
      fill.style.width = `${Math.max(row.value > 0 ? 3 : 0, Math.round((row.value / max) * 100))}%`;
      return el(
        "div",
        { className: "bar-row" },
        el("span", { className: "bar-label" }, row.label),
        el("div", { className: "bar-track" }, fill),
        el("span", { className: "bar-value numeric" }, formatCompact(row.value)),
      );
    }),
  );
}

export function renderOverviewView(opts: OverviewOptions): HTMLElement {
  const admin = isGlobalAdmin();
  const activeKeys = state.keys.filter((key) => !key.revoked).length;
  const totalRequests = state.usage.reduce((sum, item) => sum + item.requests, 0);
  const promptTokens = state.usage.reduce((sum, item) => sum + item.prompt_tokens, 0);
  const completionTokens = state.usage.reduce((sum, item) => sum + item.completion_tokens, 0);
  const totalTokens = state.usage.reduce((sum, item) => sum + item.total_tokens, 0);
  const accessibleModels = new Set(state.teams.flatMap((team) => team.allowed_models)).size;
  const pendingInvitations = state.invitations.filter((item) => item.status === "pending").length;
  const modelNames = Array.from(
    new Set([...state.models.map((model) => model.id), ...state.teams.flatMap((team) => team.allowed_models)]),
  ).sort();
  const baseUrl = window.location.origin + "/v1";

  const root = el("div", { className: "form-stack" });
  root.appendChild(
    pageHeader(
      "Overview",
      "A live view of gateway access, usage, and routing.",
      refreshButton(opts.onRefresh),
    ),
  );

  const kpis = el("div", { className: "kpi-grid" });
  kpis.appendChild(kpiCard("Active Keys", String(activeKeys), `${state.keys.length} total keys`));
  kpis.appendChild(kpiCard("Teams", String(state.teams.length), `${accessibleModels} accessible models`));
  kpis.appendChild(kpiCard("Total Requests", formatNumber(totalRequests), "Across accessible virtual keys"));
  kpis.appendChild(
    kpiCard(
      "Total Tokens",
      formatCompact(totalTokens),
      `${formatNumber(promptTokens)} prompt + ${formatNumber(completionTokens)} completion`,
    ),
  );
  if (admin) {
    kpis.appendChild(kpiCard("Pending Invitations", String(pendingInvitations), `${state.users.length} total users`));
  }
  root.appendChild(kpis);

  const quickActions = el("div", { className: "toolbar" });
  quickActions.appendChild(
    el(
      "button",
      {
        type: "button",
        className: "btn btn-primary",
        onClick: () => opts.onOpenCreateKey(),
      },
      icon("plus"),
      "Create Virtual Key",
    ),
  );
  if (admin) {
    quickActions.appendChild(
      el(
        "button",
        {
          type: "button",
          className: "btn btn-secondary",
          onClick: () => opts.onOpenInvite(),
        },
        icon("mail"),
        "Invite User",
      ),
    );
  }
  quickActions.appendChild(
    el(
      "button",
      {
        type: "button",
        className: "btn btn-ghost",
        onClick: () => opts.onNavigate("providers"),
      },
      "Explore Providers",
    ),
  );
  quickActions.appendChild(
    el(
      "button",
      {
        type: "button",
        className: "btn btn-ghost",
        onClick: () => opts.onNavigate("logs"),
      },
      "View Request Logs",
    ),
  );
  root.appendChild(quickActions);

  const grid = el("div", { className: "panel-grid-2" });
  grid.appendChild(
    el(
      "section",
      { className: "card" },
      el(
        "div",
        { className: "card-head" },
        el("h2", { className: "card-title" }, "Token Usage by Model"),
        el("p", { className: "card-subtitle" }, "Total tokens grouped from the latest request logs."),
      ),
      el("div", { className: "card-body" }, barChart(usageRows())),
    ),
  );

  const copyButton = el(
    "button",
    { type: "button", className: "btn btn-secondary btn-sm" },
    icon("copy"),
    "Copy",
  );
  copyButton.addEventListener("click", () => {
    void copyText(baseUrl).then((copied) => {
      toast(copied ? "Gateway URL copied" : "Copy unavailable", copied ? "success" : "error");
    });
  });
  const modelChips = el("div", { className: "chip-list" });
  if (modelNames.length === 0) {
    modelChips.appendChild(el("span", { className: "card-subtitle" }, "No models are configured yet."));
  } else {
    for (const model of modelNames) {
      modelChips.appendChild(el("span", { className: "chip" }, model));
    }
  }
  grid.appendChild(
    el(
      "section",
      { className: "card" },
      el(
        "div",
        { className: "card-head" },
        el("h2", { className: "card-title" }, "Gateway Quickstart"),
        el("p", { className: "card-subtitle" }, "Use this base URL with a virtual key and an allowed model."),
      ),
      el(
        "div",
        { className: "card-body form-stack" },
        el("div", { className: "secret-box" }, el("code", {}, baseUrl)),
        el("div", { className: "toolbar" }, copyButton),
        modelChips,
        el(
          "button",
          {
            type: "button",
            className: "btn btn-primary",
            onClick: () => opts.onOpenCreateKey(),
          },
          icon("key"),
          "Create a " + "bfrost_" + " Virtual Key",
        ),
      ),
    ),
  );
  root.appendChild(grid);
  return root;
}
