import type { JSX } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Activity, ArrowRight, Check, KeyRound, Lock, TriangleAlert, X } from "lucide-react";
import { Badge, Mono } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SectionHeader } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/feedback";
import { SearchInput } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { errorMessage, isCurrentSession } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useHealthMutation, useHealthResults, useProviders, useTimeseries } from "@/lib/queries";
import { formatAgo, formatMs, formatNumber, plural } from "@/lib/utils";
import type { HealthCheck, UpstreamInfo } from "@/types";

const route = getRouteApi("/providers");

function isLoopback(addr: string): boolean {
  const host = addr.startsWith("[") ? addr.slice(1).split("]")[0] : addr.split(":").length > 2 ? addr : addr.split(":")[0];
  return /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(host);
}

function TransportBadge({ upstream }: { upstream: UpstreamInfo }): JSX.Element {
  if (upstream.tls) {
    return (
      <Badge variant="frost">
        <Lock aria-hidden="true" />
        TLS
      </Badge>
    );
  }
  if (!upstream.addr) return <Badge title="Only administrators can see the address">Plain HTTP</Badge>;
  if (isLoopback(upstream.addr)) return <Badge title="Traffic never leaves this machine">Loopback</Badge>;
  return (
    <Badge variant="warn" title="Requests to this upstream are not encrypted">
      <TriangleAlert aria-hidden="true" />
      No TLS
    </Badge>
  );
}

function CredentialBadge({ upstream }: { upstream: UpstreamInfo }): JSX.Element {
  if (!upstream.auth_declared) return <Badge>No credential</Badge>;
  if (upstream.auth_configured) {
    return (
      <Badge variant="frost" title="The credential resolves to a value. Whether the upstream accepts it is not tested.">
        <KeyRound aria-hidden="true" />
        Resolved
      </Badge>
    );
  }
  return (
    <Badge variant="warn" title="A credential is declared, but it is empty or its environment variable is not set">
      <TriangleAlert aria-hidden="true" />
      Missing
    </Badge>
  );
}

function HealthBadge({ check }: { check: HealthCheck | undefined }): JSX.Element {
  if (!check) return <span className="text-muted">Not tested</span>;
  const up = check.status === "reachable";
  return (
    <Badge variant={up ? "success" : "danger"} title={`Checked ${formatAgo(check.checked_at)}`}>
      {up ? <Check aria-hidden="true" /> : <X aria-hidden="true" />}
      {up ? `Reachable · ${formatMs(check.latency_ms)} (${check.check.toUpperCase()})` : `Unreachable (${check.error_code || "unknown"})`}
    </Badge>
  );
}

export function ProvidersPage(): JSX.Element {
  const admin = useAuth().isGlobalAdmin();
  const { q } = route.useSearch();
  const navigate = useNavigate();
  const providersQuery = useProviders();
  const stats = useTimeseries({ window: "24h", model_view: "route" }).data;
  const health = useHealthResults();
  const probe = useHealthMutation();
  const data = providersQuery.data;
  const upstreams = data?.upstreams ?? [];
  const setQuery = (value: string) => void navigate({ to: "/providers", search: { q: value || undefined }, replace: true });

  const words = (q ?? "").trim().toLowerCase();
  const routes = (data?.routes ?? []).filter((item) =>
    `${item.model} ${item.aliases?.join(" ") ?? ""} ${item.targets.map((t) => `${t.upstream} ${t.model}`).join(" ")}`.toLowerCase().includes(words),
  );

  const test = (upstream: string) =>
    probe.mutate(upstream, {
      onSuccess: (checks, _upstream, context) => {
        if (!isCurrentSession(context)) return;
        const down = checks.filter((check) => check.status !== "reachable");
        toast(
          down.length ? `${down.map((check) => check.name).join(", ")} did not answer` : checks.length === 1 ? `${checks[0].name} is reachable` : `All ${checks.length} upstreams are reachable`,
          down.length ? "error" : "success",
        );
      },
      onError: (err, _upstream, context) => {
        if (isCurrentSession(context)) toast(errorMessage(err), "error");
      },
    });
  const testing = (name: string) => probe.isPending && (probe.variables === name || probe.variables === "all");

  return (
    <div className="space-y-5">
      <section>
        <SectionHeader
          title="Upstreams"
          description={
            data ? (data.zero_log ? "Zero-log mode is on: prompts and responses are never written to disk." : "Request metadata is logged. Prompts and responses are not.") : undefined
          }
          actions={
            admin && upstreams.length ? (
              <Button variant="primary" disabled={probe.isPending} onClick={() => test("all")}>
                <Activity aria-hidden="true" />
                {probe.isPending && probe.variables === "all" ? "Testing…" : "Test all"}
              </Button>
            ) : null
          }
        />
        <DataTable
          label="Upstreams"
          loading={providersQuery.isPending}
          error={providersQuery.error}
          onRetry={() => void providersQuery.refetch()}
          rows={upstreams}
          rowKey={(item) => item.name}
          rowLabel={(item) => `upstream ${item.name}`}
          empty={<EmptyState title="No upstreams are configured" description="Add them to the file passed with --config, then restart the gateway." />}
          columns={[
            { id: "name", header: "Name", sort: (u) => u.name, cell: (u) => <span className="font-medium">{u.name}</span> },
            ...(admin ? [{ id: "addr", header: "Address", className: "hidden @4xl:table-cell", cell: (u: UpstreamInfo) => <Mono title={u.addr}>{u.addr}</Mono> }] : []),
            { id: "provider", header: "Provider", className: "hidden @2xl:table-cell w-36", sort: (u) => u.provider, cell: (u) => <Mono>{u.provider}</Mono> },
            { id: "tls", header: "Transport", className: "w-28", cell: (u) => <TransportBadge upstream={u} /> },
            { id: "auth", header: "Credential", className: "hidden @3xl:table-cell w-32", cell: (u) => <CredentialBadge upstream={u} /> },
            { id: "zerolog", header: "Zero-log", className: "hidden @5xl:table-cell w-24", cell: () => <Badge variant={data?.zero_log ? "frost" : "muted"}>{data?.zero_log ? "On" : "Metadata"}</Badge> },
            ...(admin
              ? [
                  { id: "health", header: "Health", className: "w-60", cell: (u: UpstreamInfo) => <HealthBadge check={health[u.name]} /> },
                  {
                    id: "test",
                    header: "Test",
                    className: "w-28 text-right",
                    cell: (u: UpstreamInfo) => (
                      <Button size="sm" disabled={probe.isPending} aria-label={`Test health of ${u.name}`} onClick={() => test(u.name)}>
                        {testing(u.name) ? "Testing…" : "Test health"}
                      </Button>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </section>

      <section>
        <SectionHeader
          title="Model routes"
          description="Clients can use the model name or any listed alias. Targets are tried in order."
          actions={
            <SearchInput aria-label="Search model routes" placeholder="Search models, aliases or targets" value={q ?? ""} onChange={(event) => setQuery(event.target.value)} className="w-full sm:w-60" />
          }
        />
        <DataTable
          label="Model routes"
          loading={providersQuery.isPending}
          error={providersQuery.error}
          rows={routes}
          rowKey={(item) => item.model}
          rowLabel={(item) => `route ${item.model}`}
          empty={
            data?.routes.length ? (
              <EmptyState title="No routes match this search" action={<Button onClick={() => setQuery("")}>Reset search</Button>} />
            ) : (
              <EmptyState title="No model routes are configured" description="Clients can only call models that have a route." />
            )
          }
          columns={[
            {
              id: "model",
              header: "Model",
              className: "w-1/3 whitespace-normal py-1.5",
              sort: (r) => r.model,
              cell: (r) => (
                <div className="break-all">
                  <Mono className="text-table">{r.model}</Mono>
                  {r.aliases?.length ? (
                    <div className="mt-0.5 text-meta text-muted">
                      {r.aliases.length === 1 ? "Alias" : "Aliases"} · <Mono className="text-muted">{r.aliases.join(", ")}</Mono>
                    </div>
                  ) : null}
                </div>
              ),
            },
            {
              id: "targets",
              header: "Fallback order",
              className: "whitespace-normal py-1.5",
              cell: (r) => (
                <ol className="flex flex-wrap items-center gap-1.5">
                  {r.targets.map((target, i) => (
                    <li key={`${target.upstream}/${target.model}/${i}`} className="flex min-w-0 items-center gap-1.5">
                      {i ? <ArrowRight className="size-3.5 shrink-0 text-muted" aria-hidden="true" /> : null}
                      <span className="inline-flex min-w-0 items-center gap-1.5 rounded border border-border bg-canvas px-1.5 py-0.5 text-meta">
                        <span className="tabular-nums text-frost">{i + 1}.</span>
                        <span className="truncate">{target.upstream}</span>
                        <span className="text-muted">/</span>
                        <Mono className="truncate">{target.model}</Mono>
                      </span>
                    </li>
                  ))}
                </ol>
              ),
            },
            {
              id: "traffic",
              header: "Last 24 hours",
              className: "hidden @2xl:table-cell w-44",
              sort: (r) => stats?.by_model.find((m) => m.model === r.model)?.requests ?? 0,
              cell: (r) => {
                const usage = stats?.by_model.find((m) => m.model === r.model);
                if (!usage) return <span className="text-muted">No requests</span>;
                return (
                  <Link to="/logs" search={{ model: r.model, model_view: r.aliases?.length ? "route" : undefined, window: "24h" }} className="tabular-nums hover:text-frost hover:underline">
                    {plural(usage.requests, "request")}
                    <span className="text-muted"> · {usage.errors ? plural(usage.errors, "error") : "no errors"}</span>
                  </Link>
                );
              },
            },
          ]}
        />
      </section>

      <section>
        <SectionHeader title="MCP servers" description="Tool servers reachable through /mcp with a team grant" />
        <DataTable
          label="MCP servers"
          loading={providersQuery.isPending}
          error={providersQuery.error}
          rows={data?.mcp_servers ?? []}
          rowKey={(item) => item.name}
          rowLabel={(item) => `MCP server ${item.name}`}
          empty={<EmptyState className="py-6" title="No MCP servers are configured" description="Add mcp_servers to the gateway config to expose tools." />}
          summary={data ? `${formatNumber(data.mcp_servers.filter((s) => s.enabled).length)} enabled` : null}
          columns={[
            { id: "name", header: "Name", sort: (s) => s.name, cell: (s) => <span className="font-medium">{s.name}</span> },
            { id: "prefix", header: "Tool prefix", className: "w-40", cell: (s) => <Mono>{s.prefix || "—"}</Mono> },
            ...(admin ? [{ id: "endpoint", header: "Endpoint", className: "hidden @2xl:table-cell", cell: (s: { endpoint: string }) => <Mono title={s.endpoint}>{s.endpoint}</Mono> }] : []),
            { id: "grant", header: "Team grant", className: "hidden @3xl:table-cell w-48", cell: (s) => <Mono className="text-muted">mcp:{s.name}</Mono> },
            { id: "enabled", header: "Status", className: "w-28", cell: (s) => (s.enabled ? <Badge variant="success"><Check aria-hidden="true" />Enabled</Badge> : <Badge>Disabled</Badge>) },
          ]}
        />
      </section>
    </div>
  );
}
