import { errorMessage } from "../api";
import { toast } from "../components/Toast";
import { el, icon } from "../dom";
import { state } from "../state";
import type { ProvidersDocument, RouteInfo, UpstreamInfo } from "../types";

function refreshButton(onRefresh: () => Promise<void>): HTMLButtonElement {
  const button = el("button", { type: "button", className: "btn btn-secondary btn-sm" }, icon("refresh"), "Refresh");
  button.addEventListener("click", () => {
    void (async () => {
      button.disabled = true;
      try {
        await onRefresh();
        toast("Routing configuration refreshed", "success");
      } catch (err) {
        toast(errorMessage(err), "error");
      } finally {
        button.disabled = false;
      }
    })();
  });
  return button;
}

function pageHeader(...actions: HTMLElement[]): HTMLElement {
  return el(
    "div",
    { className: "toolbar" },
    el("div", {}, el("h1", {}, "Providers & Routing"), el("p", { className: "card-subtitle" }, "Upstreams, model aliases, and failover targets.")),
    el("div", { className: "toolbar" }, ...actions),
  );
}

function upstreamCard(upstream: UpstreamInfo): HTMLElement {
  return el(
    "article",
    { className: "card" },
    el(
      "div",
      { className: "card-head" },
      el("div", {}, el("h2", { className: "card-title" }, upstream.name), el("p", { className: "card-subtitle mono" }, upstream.addr || "No address configured")),
      el("span", { className: upstream.tls ? "badge badge-success" : "badge badge-muted" }, upstream.tls ? "TLS" : "TLS off"),
    ),
    el(
      "div",
      { className: "card-body form-stack" },
      el("div", {}, el("span", { className: "field-label" }, "Provider"), el("span", { className: "badge badge-info" }, upstream.provider || "default")),
      el("div", {}, el("span", { className: "field-label" }, "Base path"), el("p", { className: "mono" }, upstream.base_path || "—")),
    ),
  );
}

function routeRow(route: RouteInfo): HTMLElement {
  const targets = el("div", { className: "chip-list" });
  if (route.targets.length === 0) {
    targets.appendChild(el("span", { className: "card-subtitle" }, "No targets configured"));
  } else {
    route.targets.forEach((target, index) => {
      if (index > 0) targets.appendChild(el("span", { className: "card-subtitle" }, "→"));
      targets.appendChild(el("span", { className: "chip mono" }, `${target.upstream} → ${target.model}`));
    });
  }
  return el(
    "tr",
    {},
    el("td", {}, el("span", { className: "chip mono" }, route.model)),
    el("td", {}, targets),
  );
}

function emptyState(message: string): HTMLElement {
  return el("div", { className: "empty-state" }, message);
}

export function renderProvidersView(opts: { onRefresh: () => Promise<void> }): HTMLElement {
  const root = el("div", { className: "form-stack" });
  root.appendChild(pageHeader(refreshButton(opts.onRefresh)));
  const providers: ProvidersDocument | null = state.providers;
  if (!providers) {
    root.appendChild(emptyState("Provider configuration is not available yet."));
    return root;
  }

  const upstreams = providers.upstreams || [];
  const upstreamGrid = el("div", { className: "panel-grid" });
  if (upstreams.length === 0) {
    upstreamGrid.appendChild(emptyState("No upstream providers are configured."));
  } else {
    for (const upstream of upstreams) upstreamGrid.appendChild(upstreamCard(upstream));
  }
  root.appendChild(
    el(
      "section",
      { className: "card" },
      el("div", { className: "card-head" }, el("h2", { className: "card-title" }, "Upstreams")),
      el("div", { className: "card-body" }, upstreamGrid),
    ),
  );

  const routeBody = el("tbody");
  for (const route of providers.routes || []) routeBody.appendChild(routeRow(route));
  root.appendChild(
    el(
      "section",
      { className: "card" },
      el("div", { className: "card-head" }, el("h2", { className: "card-title" }, "Model Routes"), el("p", { className: "card-subtitle" }, "Targets are evaluated in the configured order.")),
      el(
        "div",
        { className: "card-body" },
        (providers.routes || []).length === 0
          ? emptyState("No model routes are configured.")
          : el(
              "div",
              { className: "table-wrap" },
              el(
                "table",
                { className: "data-table" },
                el("thead", {}, el("tr", {}, el("th", { attrs: { scope: "col" } }, "Public alias"), el("th", { attrs: { scope: "col" } }, "Fallback chain"))),
                routeBody,
              ),
            ),
      ),
    ),
  );

  const servers = providers.mcp_servers || [];
  root.appendChild(
    el(
      "section",
      { className: "card" },
      el("div", { className: "card-head" }, el("h2", { className: "card-title" }, "MCP Servers"), el("p", { className: "card-subtitle" }, "Configured tool servers and their mount points.")),
      el(
        "div",
        { className: "card-body" },
        servers.length === 0
          ? emptyState("No MCP servers are configured.")
          : el(
              "div",
              { className: "panel-grid" },
              ...servers.map((server) =>
                el(
                  "article",
                  { className: "card" },
                  el("div", { className: "card-head" }, el("h3", { className: "card-title" }, server.name)),
                  el(
                    "div",
                    { className: "card-body form-stack" },
                    el("p", { className: "mono" }, server.addr),
                    el("p", { className: "card-subtitle" }, [server.prefix, server.path].filter(Boolean).join(" ") || "No mount path"),
                  ),
                ),
              ),
            ),
      ),
    ),
  );
  return root;
}
