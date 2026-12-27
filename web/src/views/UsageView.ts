import { errorMessage } from "../api";
import { toast } from "../components/Toast";
import { el, formatNumber, icon } from "../dom";
import { keyNameById, state, teamNameById } from "../state";
import type { UsageEntry } from "../types";

function refreshButton(onRefresh: () => Promise<void>):	HTMLButtonElement {
  const button = el("button", { type: "button", className: "btn btn-secondary btn-sm" }, icon("refresh"), "Refresh");
  button.addEventListener("click", () => {
    void (async () => {
      button.disabled = true;
      try {
        await onRefresh();
        toast("Usage refreshed", "success");
      } catch (err) {
        toast(errorMessage(err), "error");
      } finally {
        button.disabled = false;
      }
    })();
  });
  return button;
}

function kpiCard(label: string, value: number): HTMLElement {
  return el(
    "div",
    { className: "kpi-card" },
    el("div", { className: "kpi-label" }, label),
    el("div", { className: "kpi-value" }, formatNumber(value)),
  );
}

function progressBar(value: number, cap: number): HTMLElement {
  const fill = el("div", {
    className: cap > 0 && value / cap >= 0.9 ? "progress-fill danger" : cap > 0 && value / cap >= 0.75 ? "progress-fill warn" : "progress-fill",
  });
  fill.style.width = `${cap > 0 ? Math.min(100, Math.round((value / cap) * 100)) : 0}%`;
  return el("div", { className: "progress-track" }, fill);
}

function requestsCell(item: UsageEntry): HTMLElement {
  return el(
    "div",
    { className: "form-stack" },
    el("div", { className: "numeric" }, `${formatNumber(item.requests)} / ${item.max_requests > 0 ? formatNumber(item.max_requests) : "Unlimited"}`),
    item.max_requests > 0 ? progressBar(item.requests, item.max_requests) : null,
  );
}

function tokensCell(item: UsageEntry): HTMLElement {
  return el(
    "div",
    { className: "form-stack" },
    el("div", { className: "numeric" }, `Prompt ${formatNumber(item.prompt_tokens)}`),
    el("div", { className: "numeric" }, `Completion ${formatNumber(item.completion_tokens)}`),
    el("div", { className: "numeric" }, `Total ${formatNumber(item.total_tokens)} / ${item.max_tokens > 0 ? formatNumber(item.max_tokens) : "Unlimited"}`),
    item.max_tokens > 0 ? progressBar(item.total_tokens, item.max_tokens) : null,
  );
}

function barChart(): HTMLElement {
  if (state.usage.length === 0) return el("div", { className: "empty-state" }, "No usage is available for your accessible keys.");
  const rows = [...state.usage].sort((a, b) => b.total_tokens - a.total_tokens);
  const max = Math.max(1, ...rows.map((item) => item.total_tokens));
  return el(
    "div",
    { className: "bar-chart" },
    ...rows.map((item) => {
      const fill = el("span", { className: "progress-fill" });
      fill.style.width = `${Math.max(item.total_tokens > 0 ? 3 : 0, Math.round((item.total_tokens / max) * 100))}%`;
      return el(
        "div",
        { className: "bar-row" },
        el("span", { className: "bar-label" }, keyNameById(item.key_id)),
        el("div", { className: "bar-track" }, fill),
        el("span", { className: "bar-value numeric" }, formatNumber(item.total_tokens)),
      );
    }),
  );
}

export function renderUsageView(opts: { onRefresh: () => Promise<void> }): HTMLElement {
  const totalRequests = state.usage.reduce((sum, item) => sum + item.requests, 0);
  const promptTokens = state.usage.reduce((sum, item) => sum + item.prompt_tokens, 0);
  const completionTokens = state.usage.reduce((sum, item) => sum + item.completion_tokens, 0);
  const totalTokens = state.usage.reduce((sum, item) => sum + item.total_tokens, 0);
  const root = el("div", { className: "form-stack" });
  root.appendChild(
    el(
      "div",
      { className: "toolbar" },
      el("div", {}, el("h1", {}, "Usage & Budgets"), el("p", { className: "card-subtitle" }, "Token consumption and request budgets by virtual key.")),
      el("div", { className: "toolbar" }, refreshButton(opts.onRefresh)),
    ),
  );
  const kpis = el("div", { className: "kpi-grid" });
  kpis.appendChild(kpiCard("Total Requests", totalRequests));
  kpis.appendChild(kpiCard("Prompt Tokens", promptTokens));
  kpis.appendChild(kpiCard("Completion Tokens", completionTokens));
  kpis.appendChild(kpiCard("Total Tokens", totalTokens));
  root.appendChild(kpis);
  root.appendChild(
    el(
      "section",
      { className: "card" },
      el("div", { className: "card-head" }, el("h2", { className: "card-title" }, "Total Tokens by Virtual Key")),
      el("div", { className: "card-body" }, barChart()),
    ),
  );

  const body = el("tbody");
  for (const item of state.usage) {
    body.appendChild(
      el(
        "tr",
        {},
        el("td", {}, keyNameById(item.key_id)),
        el("td", {}, teamNameById(item.team_id)),
        el("td", {}, requestsCell(item)),
        el("td", {}, tokensCell(item)),
        el("td", { className: "numeric" }, item.rpm_limit > 0 ? formatNumber(item.rpm_limit) : "Unlimited"),
      ),
    );
  }
  root.appendChild(
    el(
      "section",
      { className: "card" },
      el("div", { className: "card-head" }, el("h2", { className: "card-title" }, "Detailed Usage & Budgets")),
      el(
        "div",
        { className: "card-body" },
        state.usage.length === 0
          ? el("div", { className: "empty-state" }, "No usage rows are available.")
          : el(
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
                    el("th", { attrs: { scope: "col" } }, "Team Name"),
                    el("th", { attrs: { scope: "col" } }, "Requests / Cap"),
                    el("th", { attrs: { scope: "col" } }, "Tokens"),
                    el("th", { attrs: { scope: "col" } }, "RPM Limit"),
                  ),
                ),
                body,
              ),
            ),
      ),
    ),
  );
  return root;
}
