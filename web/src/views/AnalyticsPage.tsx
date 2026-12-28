import type { JSX } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { MetricStrip, ScopeBadge } from "@/components/Metrics";
import { KeyStatusBadge, Mono } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardContent, CardHeader, SectionHeader } from "@/components/ui/card";
import { Legend, TimeChart, type ChartSeries } from "@/components/ui/charts";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState, ErrorState, Quota } from "@/components/ui/feedback";
import { Select } from "@/components/ui/input";
import { Segmented } from "@/components/ui/tabs";
import { bucketLogs, filterLogs, keyStatus, WINDOWS, windowSpec } from "@/lib/metrics";
import { useKeyUsage, useLogSnapshot, useModels, useTeams, useTimeseries } from "@/lib/queries";
import { cn, downloadCsv, formatAgo, formatCompact, formatMs, formatNumber, plural } from "@/lib/utils";
import type { AnalyticsSearch } from "@/router";

const route = getRouteApi("/analytics");

function isoTime(epochSecs: number): string {
  return epochSecs ? new Date(epochSecs * 1000).toISOString() : "";
}

export function AnalyticsPage(): JSX.Element {
  const { window = "24h", ...scope } = route.useSearch();
  const navigate = useNavigate();
  const seriesQuery = useTimeseries({ window, ...scope });
  const snapshot = useLogSnapshot();
  const teams = useTeams().data ?? [];
  const keysQuery = useKeyUsage();
  const configured = useModels().data ?? [];
  const keys = keysQuery.data ?? [];
  const teamName = new Map(teams.map((team) => [team.id, team.name]));
  const update = (patch: AnalyticsSearch) =>
    void navigate({ to: "/analytics", search: (prev) => ({ ...prev, ...patch }), replace: true });

  const series = seriesQuery.data;
  const summary = series?.summary;
  const buckets = (series?.buckets ?? []).map((bucket) => ({
    ...bucket,
    start: bucket.timestamp,
    end: bucket.timestamp + (series?.bucket_seconds ?? 1) - 1,
  }));
  // The gateway reports one average per bucket. Percentiles come from the retained records.
  const { step, count, label } = windowSpec[window];
  const measured = bucketLogs(filterLogs(snapshot.data ?? [], scope), buckets[0]?.start ?? 0, step, count);
  const sampled = buckets.some((bucket) => bucket.latency_samples > 0);

  const tokenSeries: ChartSeries[] = [
    { id: "completion", label: "Completion", color: "var(--chart-served)", values: buckets.map((b) => b.completion_tokens) },
    { id: "prompt", label: "Prompt", color: "var(--chart-neutral)", values: buckets.map((b) => b.prompt_tokens) },
  ];
  const latencySeries: ChartSeries[] = [
    { id: "p95", label: "P95", color: "var(--chart-served)", values: buckets.map((_, i) => measured[i]?.p95 ?? null) },
    { id: "p50", label: "P50", color: "var(--text)", values: buckets.map((_, i) => measured[i]?.p50 ?? null) },
    { id: "avg", label: "Average", color: "var(--chart-neutral)", dashed: true, values: buckets.map((b) => (b.latency_samples ? b.latency_avg_ms : null)) },
  ];

  const modelOptions = Array.from(new Set([...configured, ...(series?.by_model.map((item) => item.model) ?? []), ...(scope.model ? [scope.model] : [])]))
    .filter(Boolean)
    .sort();
  const shownKeys = keys.filter(
    (key) => (!scope.team_id || key.team_id === scope.team_id) && (!scope.key_id || key.key_id === scope.key_id),
  );
  const scoped = Boolean(scope.team_id || scope.key_id || scope.model);
  const reset = () => update({ team_id: undefined, key_id: undefined, model: undefined });
  const stamp = new Date().toISOString().slice(0, 10);

  const exportSeries = () =>
    downloadCsv(
      `bloodfrost-usage-${window}-${stamp}.csv`,
      ["bucket_start", "bucket_seconds", "requests", "errors", "prompt_tokens", "completion_tokens", "total_tokens", "latency_avg_ms", "latency_p50_ms", "latency_p95_ms", "latency_samples"],
      buckets.map((b, i) => [
        isoTime(b.start), step, b.requests, b.errors, b.prompt_tokens, b.completion_tokens, b.total_tokens,
        b.latency_samples ? b.latency_avg_ms : "", measured[i]?.p50 ?? "", measured[i]?.p95 ?? "", b.latency_samples,
      ]),
    );
  const exportModels = () =>
    downloadCsv(
      `bloodfrost-models-${window}-${stamp}.csv`,
      ["model", "requests", "errors", "total_tokens", "latency_avg_ms"],
      (series?.by_model ?? []).map((m) => [m.model, m.requests, m.errors, m.total_tokens, m.latency_samples ? m.latency_avg_ms : ""]),
    );
  const exportKeys = () =>
    downloadCsv(
      `bloodfrost-keys-${stamp}.csv`,
      ["key", "key_prefix", "team", "status", "requests", "max_requests", "total_tokens", "max_tokens", "rpm_used", "rpm_limit", "last_used_at"],
      shownKeys.map((k) => [
        k.name, k.key_prefix, teamName.get(k.team_id) ?? String(k.team_id), keyStatus(k), k.requests, k.max_requests,
        k.total_tokens, k.max_tokens, k.rpm_used, k.rpm_limit, isoTime(k.last_used_at),
      ]),
    );

  const pick = (name: string, value: string | number | undefined, any: string, options: Array<[string | number, string]>, onPick: (value: string | undefined) => void) => (
    <Select
      aria-label={name}
      value={value ?? ""}
      onChange={(event) => onPick(event.target.value || undefined)}
      wrapperClassName="min-w-28 flex-1 sm:max-w-40"
      className={cn("text-table", value !== undefined && "border-frost text-frost")}
    >
      <option value="">{any}</option>
      {options.map(([id, text]) => (
        <option key={id} value={id}>
          {text}
        </option>
      ))}
    </Select>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Time window"
          value={window}
          options={WINDOWS.map((value) => ({ value, label: value }))}
          onChange={(value) => update({ window: value })}
        />
        {pick("Team", scope.team_id, "Any team", teams.map((team) => [team.id, team.name]), (v) => update({ team_id: v ? Number(v) : undefined }))}
        {pick("Key", scope.key_id, "Any key", keys.map((key) => [key.key_id, key.name]), (v) => update({ key_id: v ? Number(v) : undefined }))}
        {pick("Model", scope.model, "Any model", modelOptions.map((m) => [m, m]), (v) => update({ model: v }))}
        {scoped ? (
          <Button size="sm" variant="ghost" onClick={reset}>
            Reset filters
          </Button>
        ) : null}
        <span className="flex-1" />
        <ScopeBadge series={series} />
        <Button onClick={exportSeries} disabled={!series}>
          <Download aria-hidden="true" />
          Export CSV
        </Button>
      </div>

      {seriesQuery.isError ? (
        <Card>
          <ErrorState error={seriesQuery.error} onRetry={() => void seriesQuery.refetch()} />
        </Card>
      ) : (
        <>
          <MetricStrip
            metrics={[
              { label: "Requests", value: summary ? formatNumber(summary.requests) : "…", note: label },
              { label: "Errors", value: summary ? formatNumber(summary.errors) : "…", note: "Includes policy blocks" },
              { label: "Total tokens", value: summary ? formatCompact(summary.total_tokens) : "…", note: `${formatCompact(summary?.prompt_tokens ?? 0)} prompt · ${formatCompact(summary?.completion_tokens ?? 0)} completion` },
              { label: "Average latency", value: sampled && summary ? formatMs(summary.latency_avg_ms) : "—", note: sampled ? "Blocked requests excluded" : "No samples" },
              { label: "P50 / P95", value: sampled && summary ? `${formatMs(summary.latency_p50_ms)} / ${formatMs(summary.latency_p95_ms)}` : "—", note: sampled ? "Nearest rank" : "No samples" },
              { label: "Failovers", value: summary ? formatNumber(summary.failovers) : "…", note: "Moved to a later target" },
            ]}
          />
          <div className="grid gap-3 lg:grid-cols-2">
            <Card>
              <CardHeader title="Token throughput" description={`Tokens per ${{ "1h": "minute", "24h": "hour", "7d": "6 hours", "30d": "day" }[window]}`} />
              <CardContent>
                <TimeChart label="Token throughput" kind="bars" buckets={buckets} series={tokenSeries} format={formatCompact} empty="No token usage in this window" />
                <div className="mt-2"><Legend series={tokenSeries} /></div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader title="Latency" description="Time until the gateway finished each response" />
              <CardContent>
                <TimeChart label="Latency" kind="lines" buckets={buckets} series={latencySeries} format={formatMs} empty="No latency samples in this window" />
                <div className="mt-2"><Legend series={latencySeries} /></div>
              </CardContent>
            </Card>
          </div>
        </>
      )}

      <section>
        <SectionHeader
          title="Models"
          description={`Requests in the ${label}`}
          actions={
            series?.by_model.length ? (
              <Button size="sm" variant="ghost" onClick={exportModels} aria-label="Export models as CSV">
                <Download aria-hidden="true" />
                CSV
              </Button>
            ) : null
          }
        />
        <DataTable
          label="Models"
          loading={seriesQuery.isPending}
          error={seriesQuery.error}
          rows={[...(series?.by_model ?? [])].sort((a, b) => b.requests - a.requests)}
          rowKey={(item) => item.model}
          rowLabel={(item) => `model ${item.model}`}
          empty={
            scoped ? (
              <EmptyState title="No requests match these filters" action={<Button onClick={reset}>Reset filters</Button>} />
            ) : (
              <EmptyState title="No requests in this window" description="Choose a longer window, or send a request from the Playground." />
            )
          }
          columns={[
            {
              id: "model", header: "Model", sort: (m) => m.model,
              cell: (m) => (
                <Link to="/logs" search={{ model: m.model || undefined, window }} className="hover:text-frost hover:underline">
                  <Mono className="text-inherit">{m.model || "(none)"}</Mono>
                </Link>
              ),
            },
            { id: "requests", header: "Requests", numeric: true, className: "w-24", sort: (m) => m.requests, cell: (m) => formatNumber(m.requests) },
            { id: "errors", header: "Errors", numeric: true, className: "w-20", sort: (m) => m.errors, cell: (m) => formatNumber(m.errors) },
            { id: "tokens", header: "Tokens", numeric: true, className: "w-24", sort: (m) => m.total_tokens, cell: (m) => formatCompact(m.total_tokens) },
            { id: "latency", header: "Avg latency", numeric: true, className: "w-28", sort: (m) => (m.latency_samples ? m.latency_avg_ms : -1), cell: (m) => (m.latency_samples ? formatMs(m.latency_avg_ms) : "—") },
          ]}
        />
      </section>

      <section>
        <SectionHeader
          title="Key quotas"
          description="Lifetime consumption against each key's own limits. Not affected by the time window."
          actions={
            shownKeys.length ? (
              <Button size="sm" variant="ghost" onClick={exportKeys} aria-label="Export key quotas as CSV">
                <Download aria-hidden="true" />
                CSV
              </Button>
            ) : null
          }
        />
        <DataTable
          label="Key quotas"
          loading={keysQuery.isPending}
          error={keysQuery.error}
          onRetry={() => void keysQuery.refetch()}
          rows={shownKeys}
          rowKey={(key) => key.key_id}
          rowLabel={(key) => `key ${key.name}`}
          onRowClick={(key) => void navigate({ to: "/keys", search: { key: key.key_id } })}
          summary={plural(shownKeys.length, "key")}
          empty={
            keys.length ? (
              <EmptyState title="No keys match these filters" action={<Button onClick={reset}>Reset filters</Button>} />
            ) : (
              <EmptyState
                title="No keys yet"
                action={
                  <Link to="/keys" search={{ create: true }} className={buttonClass()}>
                    Create a key
                  </Link>
                }
              />
            )
          }
          columns={[
            { id: "key", header: "Key", sort: (k) => k.name, cell: (k) => <span>{k.name} <Mono className="text-muted">{k.key_prefix}</Mono></span> },
            { id: "team", header: "Team", className: "hidden @3xl:table-cell w-32", sort: (k) => teamName.get(k.team_id) ?? "", cell: (k) => teamName.get(k.team_id) ?? `#${k.team_id}` },
            { id: "rpm", header: "This minute", className: "w-36", sort: (k) => k.rpm_used, cell: (k) => <Quota used={k.rpm_used} cap={k.rpm_limit} unit="requests this minute" /> },
            { id: "requests", header: "Requests", className: "w-36", sort: (k) => k.requests, cell: (k) => <Quota used={k.requests} cap={k.max_requests} unit="requests" /> },
            { id: "tokens", header: "Tokens", className: "w-36", sort: (k) => k.total_tokens, cell: (k) => <Quota used={k.total_tokens} cap={k.max_tokens} unit="tokens" /> },
            { id: "last", header: "Last used", className: "hidden @4xl:table-cell w-28", sort: (k) => k.last_used_at, cell: (k) => <span className="text-muted">{formatAgo(k.last_used_at, "Never")}</span> },
            { id: "status", header: "Status", className: "hidden @4xl:table-cell w-28", sort: (k) => keyStatus(k), cell: (k) => <KeyStatusBadge status={keyStatus(k)} /> },
          ]}
        />
      </section>
    </div>
  );
}
