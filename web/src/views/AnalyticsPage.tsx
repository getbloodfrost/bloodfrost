import { useState, type JSX, type ReactNode } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Download } from "lucide-react";
import {
  CompareMatrix,
  EntityCompareBar,
  GroupedTimeChart,
  TokenMixBars,
  buildColorMap,
  dimensionToDonutSlices,
  metricFormatter,
  metricLabel,
  metricValue,
  modelToDimension,
} from "@/components/AnalyticsCharts";
import { MetricStrip, ScopeBadge, StorageBadge } from "@/components/Metrics";
import { KeyStatusBadge, Mono } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardContent, CardHeader, SectionHeader } from "@/components/ui/card";
import {
  DonutChart,
  Legend,
  TimeChart,
  type ChartBucket,
  type ChartSeries,
  type DonutSlice,
} from "@/components/ui/charts";
import { DataTable, type Column } from "@/components/ui/data-table";
import { EmptyState, ErrorState, Quota } from "@/components/ui/feedback";
import { Select } from "@/components/ui/input";
import { Segmented } from "@/components/ui/tabs";
import { useAuth } from "@/lib/auth";
import { WINDOWS, keyStatus, windowSpec } from "@/lib/metrics";
import { useKeyUsage, useModels, useProviders, useStorageInfo, useTeams, useTimeseries } from "@/lib/queries";
import {
  cn,
  downloadCsv,
  formatAgo,
  formatCompact,
  formatMs,
  formatNumber,
  formatPercent,
  formatShare,
  formatUsd,
  plural,
} from "@/lib/utils";
import type {
  AnalyticsMetric,
  AnalyticsTab,
  DimensionStats,
  GroupByDim,
  GroupedSeries,
  ModelUsage,
  Team,
  VirtualKey,
  WindowId,
} from "@/types";
import type { AnalyticsSearch } from "@/router";

const route = getRouteApi("/analytics");

const TAB_OPTIONS: Array<{ value: AnalyticsTab; label: string }> = [
  { value: "overview", label: "Overview" },
  { value: "teams", label: "Teams" },
  { value: "keys", label: "Keys" },
  { value: "models", label: "Models" },
  { value: "providers", label: "Providers" },
  { value: "users", label: "Users" },
];
const METRIC_OPTIONS: Array<{ value: AnalyticsMetric; label: string }> = [
  { value: "tokens", label: "Tokens" },
  { value: "requests", label: "Requests" },
  { value: "errors", label: "Errors" },
  { value: "cost", label: "Cost" },
];
const TREND_GROUP_OPTIONS: Array<{ value: GroupByDim; label: string }> = [
  { value: "team", label: "Team" },
  { value: "key", label: "Key" },
  { value: "model", label: "Model" },
  { value: "provider", label: "Provider" },
  { value: "outcome", label: "Outcome" },
];

function isAnalyticsTab(value: unknown): value is AnalyticsTab {
  return TAB_OPTIONS.some((option) => option.value === value);
}

function isGroupBy(value: unknown): value is GroupByDim {
  return TREND_GROUP_OPTIONS.some((option) => option.value === value) || value === "upstream" || value === "user" || value === "none";
}

function groupForTab(tab: AnalyticsTab, requested: GroupByDim | undefined): GroupByDim {
  if (tab === "overview") return requested ?? "team";
  switch (tab) {
    case "teams":
      return "team";
    case "keys":
      return "key";
    case "models":
      return "model";
    case "providers":
      return "provider";
    case "users":
      return "user";
  }
}

function parseCompare(value: string | undefined): number[] {
  if (!value || value === "none") return [];
  return Array.from(
    new Set(
      value
        .split(",")
        .map((part) => Number(part))
        .filter((id) => Number.isSafeInteger(id) && id > 0),
    ),
  ).slice(0, 6);
}

function compareParam(ids: number[]): string {
  return ids.length ? ids.join(",") : "none";
}

function isoTime(epochSecs: number): string {
  return epochSecs ? new Date(epochSecs * 1000).toISOString() : "";
}

type ProviderRow = DimensionStats & { rowKind: "provider" | "upstream" };

function costOf(item: DimensionStats | ModelUsage): number {
  return item.cost_usd ?? (item.cost_microusd ?? 0) / 1_000_000;
}

function rateOf(item: DimensionStats | ModelUsage): number {
  if ("error_rate" in item && item.error_rate !== undefined) return item.error_rate;
  return item.requests > 0 ? item.errors / item.requests : 0;
}

function latencyOf(value: number | undefined, samples: number): string {
  return samples > 0 && value !== undefined ? formatMs(value) : "—";
}

function teamToDimension(team: Team): DimensionStats {
  return {
    key: String(team.id),
    id: team.id,
    label: team.name,
    sublabel: plural(team.members.length, "member"),
    team_id: team.id,
    requests: 0,
    errors: 0,
    error_rate: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    cost_microusd: 0,
    cost_usd: 0,
    latency_avg_ms: 0,
    latency_p50_ms: 0,
    latency_p95_ms: 0,
    latency_samples: 0,
    failovers: 0,
    cache_hits: 0,
  };
}

function keyToDimension(key: VirtualKey): DimensionStats {
  return {
    key: String(key.key_id),
    id: key.key_id,
    label: key.name,
    sublabel: key.key_prefix,
    team_id: key.team_id,
    requests: key.requests,
    errors: 0,
    error_rate: 0,
    prompt_tokens: key.prompt_tokens,
    completion_tokens: key.completion_tokens,
    total_tokens: key.total_tokens,
    cost_microusd: key.cost_microusd ?? 0,
    cost_usd: (key.cost_microusd ?? 0) / 1_000_000,
    latency_avg_ms: 0,
    latency_p50_ms: 0,
    latency_p95_ms: 0,
    latency_samples: 0,
    failovers: 0,
    cache_hits: 0,
  };
}

function DonutCard({
  title,
  slices,
  format,
  onSelect,
  actions,
  size = 152,
  maxLegend = 6,
  empty,
}: {
  title: string;
  slices: DonutSlice[];
  format: (value: number) => string;
  onSelect?: (slice: DonutSlice) => void;
  actions?: ReactNode;
  size?: number;
  maxLegend?: number;
  empty?: string;
}): JSX.Element {
  return (
    <Card>
      <CardHeader title={title} actions={actions} />
      <CardContent>
        <DonutChart
          label={title}
          slices={slices}
          format={format}
          onSelect={onSelect}
          size={size}
          maxLegend={maxLegend}
          empty={empty}
        />
      </CardContent>
    </Card>
  );
}

function TrendCard({
  title,
  description,
  grouped,
  buckets,
  metric,
  onSelect,
  groupBy,
  onGroupBy,
  showGroupBy = false,
  colorMap,
}: {
  title: string;
  description?: string;
  grouped: GroupedSeries[] | undefined;
  buckets: ChartBucket[];
  metric: AnalyticsMetric;
  onSelect?: (bucket: ChartBucket) => void;
  groupBy?: GroupByDim;
  onGroupBy?: (group: GroupByDim) => void;
  showGroupBy?: boolean;
  colorMap?: Map<string, string>;
}): JSX.Element {
  const [mode, setMode] = useState<"stacked" | "lines">("stacked");
  const kind = mode === "stacked" ? "bars" : "lines";
  return (
    <Card>
      <CardHeader
        title={title}
        description={description}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {showGroupBy && groupBy && onGroupBy ? (
              <Select
                aria-label="Group by"
                value={groupBy}
                onChange={(event) => onGroupBy(event.target.value as GroupByDim)}
                wrapperClassName="w-32"
                className="text-table"
              >
                {TREND_GROUP_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            ) : null}
            <Segmented
              label="Chart mode"
              value={mode}
              options={[
                { value: "stacked", label: "Stacked" },
                { value: "lines", label: "Compare lines" },
              ]}
              onChange={setMode}
            />
          </div>
        }
      />
      <CardContent>
        <GroupedTimeChart
          grouped={grouped ?? []}
          buckets={buckets}
          metric={metric}
          kind={kind}
          label={title}
          onSelect={onSelect}
          showTotal={mode === "stacked"}
          colorMap={colorMap}
        />
      </CardContent>
    </Card>
  );
}

function OverviewMixCard({
  teams,
  keys,
  models,
}: {
  teams: DimensionStats[];
  keys: DimensionStats[];
  models: ModelUsage[];
}): JSX.Element {
  const [dimension, setDimension] = useState<"teams" | "keys" | "models">("teams");
  const items = dimension === "teams" ? teams : dimension === "keys" ? keys : models;
  return (
    <Card>
      <CardHeader
        title="Top teams / keys breakdown"
        actions={
          <Segmented
            label="Token mix dimension"
            value={dimension}
            options={[
              { value: "teams", label: "Teams" },
              { value: "keys", label: "Keys" },
              { value: "models", label: "Models" },
            ]}
            onChange={setDimension}
          />
        }
      />
      <CardContent>
        <TokenMixBars items={items} label={`Prompt vs completion by ${dimension}`} maxRows={6} />
      </CardContent>
    </Card>
  );
}

export function AnalyticsPage(): JSX.Element {
  const search = route.useSearch();
  const requestedTab = isAnalyticsTab(search.tab) ? search.tab : "overview";
  const window: WindowId = search.window ?? "24h";
  const metric: AnalyticsMetric = search.metric ?? "tokens";
  const navigate = useNavigate();
  const { isGlobalAdmin } = useAuth();
  const compareTeamIds = parseCompare(search.compare_teams);
  const compareKeyIds = parseCompare(search.compare_keys);
  const activeGroup = groupForTab(requestedTab, isGroupBy(search.group_by) ? search.group_by : undefined);
  const comparingTeams = requestedTab === "teams" && compareTeamIds.length > 0;
  const comparingKeys = requestedTab === "keys" && compareKeyIds.length > 0;

  const seriesQuery = useTimeseries({
    window,
    group_by: activeGroup,
    model_view: "canonical",
    metric,
    team_id: search.team_id,
    key_id: search.key_id,
    model: search.model,
    provider: search.provider,
    upstream: search.upstream,
    ...(comparingTeams ? { team_ids: compareTeamIds.join(",") } : {}),
    ...(comparingKeys ? { key_ids: compareKeyIds.join(",") } : {}),
  });
  // Keep an unfiltered picker available while the comparison charts are scoped.
  const pickerQuery = useTimeseries(
    {
      window,
      group_by: requestedTab === "keys" ? "key" : "team",
      metric,
      ...(requestedTab === "keys" && search.team_id ? { team_id: search.team_id } : {}),
    },
    requestedTab === "teams" || requestedTab === "keys",
  );
  const teamsQuery = useTeams();
  const keysQuery = useKeyUsage();
  const storageInfo = useStorageInfo(isGlobalAdmin()).data;
  const configured = useModels().data?.names ?? [];
  const providersDocument = useProviders().data;
  const teams = teamsQuery.data ?? [];
  const keys = keysQuery.data ?? [];
  const series = seriesQuery.data;
  const canSeeUsers = isGlobalAdmin() || (series?.by_user?.length ?? 0) > 1;
  const tab: AnalyticsTab = requestedTab === "users" && !canSeeUsers ? "overview" : requestedTab;
  const update = (patch: AnalyticsSearch) =>
    void navigate({ to: "/analytics", search: (prev) => ({ ...prev, ...patch }), replace: true });

  const buckets = (series?.buckets ?? []).map((bucket) => ({
    ...bucket,
    start: bucket.timestamp,
    end: bucket.timestamp + (series?.bucket_seconds ?? 1) - 1,
  }));
  const summary = series?.summary;
  const { label } = windowSpec[window];
  const sampled =
    buckets.some((bucket) => bucket.latency_samples > 0) ||
    Boolean(summary && (summary.latency_avg_ms > 0 || summary.latency_p50_ms > 0 || summary.latency_p95_ms > 0));
  const tokenSeries: ChartSeries[] = [
    { id: "prompt", label: "Prompt", color: "var(--chart-neutral)", values: buckets.map((bucket) => bucket.prompt_tokens) },
    { id: "completion", label: "Completion", color: "var(--chart-served)", values: buckets.map((bucket) => bucket.completion_tokens) },
  ];
  const latencySeries: ChartSeries[] = [
    { id: "p95", label: "P95", color: "var(--chart-served)", values: buckets.map((bucket) => (bucket.latency_samples ? (bucket.latency_p95_ms ?? null) : null)) },
    { id: "p50", label: "P50", color: "var(--text)", values: buckets.map((bucket) => (bucket.latency_samples ? (bucket.latency_p50_ms ?? null) : null)) },
    { id: "avg", label: "Average", color: "var(--chart-neutral)", dashed: true, values: buckets.map((bucket) => (bucket.latency_samples ? bucket.latency_avg_ms : null)) },
  ];

  const byTeam = series?.by_team ?? [];
  const byKey = series?.by_key ?? [];
  const byModel = series?.by_model ?? [];
  const byProvider = series?.by_provider ?? [];
  const byUpstream = series?.by_upstream ?? [];
  const byUser = series?.by_user ?? [];
  const byOutcome = series?.by_outcome ?? [];
  const byCache = series?.by_cache_status ?? [];
  const grouped = series?.grouped_series ?? [];
  const modelDimensions = byModel.map(modelToDimension);
  const teamPickerItems = pickerQuery.data?.by_team?.length ? pickerQuery.data.by_team : teams.map(teamToDimension);
  const keyPickerItems = pickerQuery.data?.by_key?.length
    ? pickerQuery.data.by_key
    : keys.filter((key) => !search.team_id || key.team_id === search.team_id).map(keyToDimension);
  const teamCompareSource = series ? byTeam : teamPickerItems;
  const keyCompareSource = series ? byKey : keyPickerItems;
  const topTeamIds = [...teamPickerItems]
    .sort((a, b) => metricValue(b, "requests") - metricValue(a, "requests"))
    .slice(0, 5)
    .map((item) => item.id);
  const topKeyIds = [...keyPickerItems]
    .sort((a, b) => metricValue(b, "requests") - metricValue(a, "requests"))
    .slice(0, 5)
    .map((item) => item.id);
  const selectedTeamIds = search.compare_teams === undefined ? topTeamIds : compareTeamIds;
  const selectedKeyIds = search.compare_keys === undefined ? topKeyIds : compareKeyIds;
  const selectedTeams = selectedTeamIds
    .map((id) => teamCompareSource.find((item) => item.id === id))
    .filter((item): item is DimensionStats => Boolean(item));
  const selectedKeys = selectedKeyIds
    .map((id) => keyCompareSource.find((item) => item.id === id))
    .filter((item): item is DimensionStats => Boolean(item));

  const teamName = new Map(teams.map((team) => [team.id, team.name]));
  const shownKeys = keys.filter(
    (key) => (!search.team_id || key.team_id === search.team_id) && (!search.key_id || key.key_id === search.key_id),
  );
  const keyFilterOptions = keys.filter((key) => !search.team_id || key.team_id === search.team_id);
  const aliases = new Map(series?.model_aliases?.map(({ alias, model }) => [alias, model]));
  const selectedModel = search.model && (aliases.get(search.model) ?? search.model);
  const modelLogSearch = (model?: string) => ({
    model,
    model_view: series?.model_aliases?.some((pair) => pair.model === model) ? ("canonical" as const) : undefined,
  });
  const modelOptions = Array.from(
    new Set([...configured.map((name) => aliases.get(name) ?? name), ...byModel.map((item) => item.model), ...(selectedModel ? [selectedModel] : [])]),
  )
    .filter(Boolean)
    .sort();
  const providerOptions = Array.from(
    new Set([
      ...(providersDocument?.upstreams.map((upstream) => upstream.provider) ?? []),
      ...byProvider.map((item) => item.label),
      ...(search.provider ? [search.provider] : []),
    ]),
  )
    .filter(Boolean)
    .sort();
  const upstreamOptions = Array.from(
    new Set([
      ...(providersDocument?.upstreams.map((upstream) => upstream.name) ?? []),
      ...byUpstream.map((item) => item.label),
      ...(search.upstream ? [search.upstream] : []),
    ]),
  )
    .filter(Boolean)
    .sort();
  const scoped = Boolean(search.team_id || search.key_id || search.model || search.provider || search.upstream);
  const reset = () =>
    update({
      team_id: undefined,
      key_id: undefined,
      model: undefined,
      provider: undefined,
      upstream: undefined,
      compare_teams: undefined,
      compare_keys: undefined,
    });
  const stamp = new Date().toISOString().slice(0, 10);
  const exportRows = (name: string, header: string[], rows: Array<Array<string | number>>) =>
    downloadCsv(`bloodfrost-${name}-${window}-${stamp}.csv`, header, rows);
  const exportSeries = () =>
    exportRows(
      "usage",
      ["bucket_start", "bucket_seconds", "requests", "errors", "prompt_tokens", "completion_tokens", "total_tokens", "cache_hits", "failovers", "cost_usd", "latency_avg_ms", "latency_p50_ms", "latency_p95_ms", "latency_samples"],
      buckets.map((bucket) => [
        isoTime(bucket.start),
        series?.bucket_seconds ?? 1,
        bucket.requests,
        bucket.errors,
        bucket.prompt_tokens,
        bucket.completion_tokens,
        bucket.total_tokens,
        bucket.cache_hits ?? 0,
        bucket.failovers ?? 0,
        (bucket.cost_microusd ?? 0) / 1_000_000,
        bucket.latency_samples ? bucket.latency_avg_ms : "",
        bucket.latency_samples ? (bucket.latency_p50_ms ?? "") : "",
        bucket.latency_samples ? (bucket.latency_p95_ms ?? "") : "",
        bucket.latency_samples,
      ]),
    );
  const openBucket = (bucket: ChartBucket) =>
    void navigate({
      to: "/logs",
      search: {
        window: undefined,
        since: bucket.start,
        until: bucket.end,
        team_id: search.team_id,
        key_id: search.key_id,
        ...modelLogSearch(selectedModel),
      },
    });
  const setCompareTeams = (ids: number[]) => update({ compare_teams: compareParam(ids), team_id: undefined });
  const setCompareKeys = (ids: number[]) => update({ compare_keys: compareParam(ids), key_id: undefined });
  const toggleTeam = (id: number) =>
    setCompareTeams(selectedTeamIds.includes(id) ? selectedTeamIds.filter((selected) => selected !== id) : [...selectedTeamIds, id].slice(0, 6));
  const toggleKey = (id: number) =>
    setCompareKeys(selectedKeyIds.includes(id) ? selectedKeyIds.filter((selected) => selected !== id) : [...selectedKeyIds, id].slice(0, 6));

  const pick = (
    name: string,
    value: string | number | undefined,
    any: string,
    options: Array<[string | number, string]>,
    onPick: (value: string | undefined) => void,
  ) => (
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

  const format = metricFormatter(metric);
  const empty = <EmptyState title="No requests match these filters" action={<Button onClick={reset}>Reset filters</Button>} />;
  const cacheHitRate = summary
    ? (summary.cache_hit_rate ?? (summary.requests ? (summary.cache_hits ?? 0) / summary.requests : 0))
    : 0;
  const cost = summary ? (summary.cost_usd ?? (summary.cost_microusd ?? 0) / 1_000_000) : 0;

  const [overviewDonut, setOverviewDonut] = useState<"providers" | "cache" | "outcomes">("providers");
  const trendGroup: GroupByDim =
    isGroupBy(search.group_by) && ["team", "key", "model", "provider", "outcome"].includes(search.group_by)
      ? search.group_by
      : "team";
  const dimensionFromSlice = (items: DimensionStats[], slice: DonutSlice) =>
    items.find((item) => (item.key || String(item.id) || item.label) === slice.id);

  const overviewContent = (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <DonutCard
          title={`By team · ${metricLabel(metric)}`}
          slices={dimensionToDonutSlices(byTeam, metric)}
          format={format}
          onSelect={(slice) => {
            const item = dimensionFromSlice(byTeam, slice);
            if (item && item.id > 0) {
              update({ team_id: item.id, compare_teams: undefined, compare_keys: undefined, tab: "teams" });
            }
          }}
        />
        <DonutCard
          title={`By virtual key · ${metricLabel(metric)}`}
          slices={dimensionToDonutSlices(byKey, metric)}
          format={format}
          onSelect={(slice) => {
            const item = dimensionFromSlice(byKey, slice);
            if (item && item.id > 0) {
              update({ key_id: item.id, compare_keys: undefined, tab: "keys" });
            }
          }}
        />
        <DonutCard
          title={`By model · ${metricLabel(metric)}`}
          slices={dimensionToDonutSlices(modelDimensions, metric)}
          format={format}
          onSelect={(slice) => {
            const item = dimensionFromSlice(modelDimensions, slice);
            if (item) update({ model: item.key || undefined, tab: "models" });
          }}
        />
        <DonutCard
          title="Outcomes & Cache"
          actions={
            <Segmented
              label="Overview breakdown"
              value={overviewDonut}
              options={[
                { value: "providers", label: "Providers" },
                { value: "cache", label: "Cache" },
                { value: "outcomes", label: "Outcomes" },
              ]}
              onChange={setOverviewDonut}
            />
          }
          slices={dimensionToDonutSlices(
            overviewDonut === "providers" ? byProvider : overviewDonut === "cache" ? byCache : byOutcome,
            metric,
          )}
          format={format}
          onSelect={
            overviewDonut === "providers"
              ? (slice) => {
                  const item = dimensionFromSlice(byProvider, slice);
                  if (item) update({ provider: item.key || item.label, tab: "providers" });
                }
              : undefined
          }
        />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <TrendCard
          title="Grouped over time"
          description={`${metricLabel(metric)} by the selected dimension`}
          grouped={grouped}
          buckets={buckets}
          metric={metric}
          onSelect={openBucket}
          groupBy={trendGroup}
          onGroupBy={(group) => update({ group_by: group })}
          showGroupBy
        />
        <Card>
          <CardHeader title="Latency (P50 / P95 / Avg)" description="Server-computed bucket percentiles" />
          <CardContent>
            <TimeChart
              label="Latency percentiles"
              kind="lines"
              buckets={buckets}
              series={latencySeries}
              format={formatMs}
              onSelect={openBucket}
              empty="No latency samples in this window"
            />
            <div className="mt-2">
              <Legend series={latencySeries} />
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader title="Prompt vs completion throughput" description="Tokens per time bucket" />
          <CardContent>
            <TimeChart
              label="Prompt vs completion throughput"
              kind="bars"
              buckets={buckets}
              series={tokenSeries}
              format={formatCompact}
              showTotal
              onSelect={openBucket}
              empty="No token usage in this window"
            />
            <div className="mt-2">
              <Legend series={tokenSeries} />
            </div>
          </CardContent>
        </Card>
        <OverviewMixCard teams={byTeam} keys={byKey} models={byModel} />
      </div>
    </div>
  );

  const teamRows = byTeam;
  const teamColumns: Array<Column<DimensionStats>> = [
    {
      id: "team",
      header: "Team",
      sort: (item) => item.label,
      cell: (item) => (
        <span className="block min-w-0">
          <span className="block truncate">{item.label}</span>
          {item.sublabel ? <span className="block truncate text-meta text-muted">{item.sublabel}</span> : null}
        </span>
      ),
    },
    { id: "requests", header: "Requests", numeric: true, sort: (item) => item.requests, cell: (item) => formatNumber(item.requests) },
    {
      id: "errors",
      header: "Error rate",
      numeric: true,
      sort: rateOf,
      cell: (item) => <span className={rateOf(item) > 0.05 ? "text-danger" : undefined}>{formatPercent(rateOf(item))}</span>,
    },
    { id: "prompt", header: "Prompt tokens", numeric: true, sort: (item) => item.prompt_tokens, cell: (item) => formatCompact(item.prompt_tokens) },
    { id: "completion", header: "Completion tokens", numeric: true, sort: (item) => item.completion_tokens, cell: (item) => formatCompact(item.completion_tokens) },
    { id: "tokens", header: "Total tokens", numeric: true, sort: (item) => item.total_tokens, cell: (item) => formatCompact(item.total_tokens) },
    {
      id: "share",
      header: "Share %",
      numeric: true,
      sort: (item) => item.total_tokens,
      cell: (item) => formatShare(item.total_tokens, summary?.total_tokens ?? 0),
    },
    {
      id: "latency",
      header: "Avg / P95 latency",
      numeric: true,
      sort: (item) => (item.latency_samples ? item.latency_p95_ms : -1),
      cell: (item) => (item.latency_samples ? `${formatMs(item.latency_avg_ms)} / ${formatMs(item.latency_p95_ms)}` : "—"),
    },
    ...(teamRows.some((item) => costOf(item) > 0)
      ? [
          {
            id: "cost",
            header: "Est. cost",
            numeric: true as const,
            sort: costOf,
            cell: (item: DimensionStats) => (costOf(item) > 0 ? formatUsd(costOf(item)) : "—"),
          },
        ]
      : []),
    {
      id: "actions",
      header: "Actions",
      cell: (item) => (
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="ghost" aria-pressed={selectedTeamIds.includes(item.id)} onClick={() => toggleTeam(item.id)}>
            {selectedTeamIds.includes(item.id) ? "Uncompare" : "Compare"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => update({ team_id: item.id, compare_teams: undefined, tab: "teams" })}>
            Filter
          </Button>
          <Link to="/logs" search={{ team_id: item.id, window }} className={buttonClass("ghost", "sm")}>
            Logs
          </Link>
        </div>
      ),
    },
  ];
  const teamColorMap = buildColorMap(teamPickerItems, metric, selectedTeamIds);
  const keyColorMap = buildColorMap(keyPickerItems, metric, selectedKeyIds);
  const teamsContent = (
    <div className="space-y-3">
      <EntityCompareBar
        kind="teams"
        items={teamPickerItems}
        selectedIds={selectedTeamIds}
        onSelectedChange={setCompareTeams}
        metric={metric}
        colorMap={teamColorMap}
      />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <DonutCard
          title={`Team share · ${metricLabel(metric)}`}
          slices={dimensionToDonutSlices(teamRows, metric, 6, teamColorMap)}
          format={format}
          onSelect={(slice) => {
            const item = dimensionFromSlice(teamRows, slice);
            if (item && item.id > 0) update({ team_id: item.id, compare_teams: undefined, tab: "teams" });
          }}
        />
        <TrendCard
          title="Teams over time"
          description="Compare team usage across the selected window"
          grouped={grouped}
          buckets={buckets}
          metric={metric}
          onSelect={openBucket}
          colorMap={teamColorMap}
        />
      </div>
      <section>
        <SectionHeader title="Team comparison" description="Windowed totals for the selected teams" />
        <CompareMatrix items={selectedTeams} kind="teams" window={window} metric={metric} colorMap={teamColorMap} />
      </section>
      <Card>
        <CardHeader title="Prompt vs completion by team" description="Stacked token mix with request and latency context" />
        <CardContent>
          <TokenMixBars items={teamRows} label="Prompt vs completion by team" />
        </CardContent>
      </Card>
      <section>
        <SectionHeader
          title="Teams windowed breakdown"
          description={`Requests and usage in the ${label}`}
          actions={
            <Button size="sm" variant="ghost" disabled={!teamRows.length} onClick={() => exportRows("teams", ["team", "requests", "errors", "error_rate", "prompt_tokens", "completion_tokens", "total_tokens", "share", "latency_avg_ms", "latency_p95_ms", "cost_usd"], teamRows.map((item) => [item.label, item.requests, item.errors, rateOf(item), item.prompt_tokens, item.completion_tokens, item.total_tokens, formatShare(item.total_tokens, summary?.total_tokens ?? 0), item.latency_samples ? item.latency_avg_ms : "", item.latency_samples ? item.latency_p95_ms : "", costOf(item)]))}>
              <Download aria-hidden="true" />
              CSV
            </Button>
          }
        />
        <DataTable
          label="Teams windowed breakdown"
          loading={seriesQuery.isPending}
          error={seriesQuery.error}
          onRetry={() => void seriesQuery.refetch()}
          rows={teamRows}
          rowKey={(item) => item.id}
          rowLabel={(item) => `team ${item.label}`}
          columns={teamColumns}
          summary={plural(teamRows.length, "team")}
          empty={empty}
        />
      </section>
    </div>
  );
  const keyRows = byKey;
  const keyColumns: Array<Column<DimensionStats>> = [
    {
      id: "key",
      header: "Key",
      sort: (item) => item.label,
      cell: (item) => (
        <span className="block min-w-0">
          <span className="block truncate">{item.label}</span>
          {item.sublabel ? <Mono className="block truncate text-muted">{item.sublabel}</Mono> : null}
        </span>
      ),
    },
    {
      id: "team",
      header: "Team",
      sort: (item) => teamName.get(item.team_id) ?? String(item.team_id),
      cell: (item) => teamName.get(item.team_id) ?? `#${item.team_id}`,
    },
    { id: "requests", header: "Requests", numeric: true, sort: (item) => item.requests, cell: (item) => formatNumber(item.requests) },
    {
      id: "errors",
      header: "Error rate",
      numeric: true,
      sort: rateOf,
      cell: (item) => <span className={rateOf(item) > 0.05 ? "text-danger" : undefined}>{formatPercent(rateOf(item))}</span>,
    },
    { id: "prompt", header: "Prompt", numeric: true, sort: (item) => item.prompt_tokens, cell: (item) => formatCompact(item.prompt_tokens) },
    { id: "completion", header: "Completion", numeric: true, sort: (item) => item.completion_tokens, cell: (item) => formatCompact(item.completion_tokens) },
    { id: "tokens", header: "Total tokens", numeric: true, sort: (item) => item.total_tokens, cell: (item) => formatCompact(item.total_tokens) },
    {
      id: "share",
      header: "Share %",
      numeric: true,
      sort: (item) => item.total_tokens,
      cell: (item) => formatShare(item.total_tokens, summary?.total_tokens ?? 0),
    },
    {
      id: "p95",
      header: "P95 latency",
      numeric: true,
      sort: (item) => (item.latency_samples ? item.latency_p95_ms : -1),
      cell: (item) => latencyOf(item.latency_p95_ms, item.latency_samples),
    },
    ...(keyRows.some((item) => costOf(item) > 0)
      ? [
          {
            id: "cost",
            header: "Cost",
            numeric: true as const,
            sort: costOf,
            cell: (item: DimensionStats) => (costOf(item) > 0 ? formatUsd(costOf(item)) : "—"),
          },
        ]
      : []),
    {
      id: "actions",
      header: "Actions",
      cell: (item) => (
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="ghost" aria-pressed={selectedKeyIds.includes(item.id)} onClick={() => toggleKey(item.id)}>
            {selectedKeyIds.includes(item.id) ? "Uncompare" : "Compare"}
          </Button>
          <Link to="/logs" search={{ key_id: item.id, window }} className={buttonClass("ghost", "sm")}>
            Logs
          </Link>
        </div>
      ),
    },
  ];
  const keysContent = (
    <div className="space-y-3">
      <EntityCompareBar
        kind="keys"
        items={keyPickerItems}
        selectedIds={selectedKeyIds}
        onSelectedChange={setCompareKeys}
        metric={metric}
        colorMap={keyColorMap}
      />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <DonutCard
          title={`Virtual key share · ${metricLabel(metric)}`}
          slices={dimensionToDonutSlices(keyRows, metric, 6, keyColorMap)}
          format={format}
          onSelect={(slice) => {
            const item = dimensionFromSlice(keyRows, slice);
            if (item && item.id > 0) update({ key_id: item.id, compare_keys: undefined, tab: "keys" });
          }}
        />
        <TrendCard
          title="Keys over time"
          description="Windowed key activity, independent of lifetime quotas"
          grouped={grouped}
          buckets={buckets}
          metric={metric}
          onSelect={openBucket}
          colorMap={keyColorMap}
        />
      </div>
      <section>
        <SectionHeader title="Key comparison" description="Windowed totals for the selected virtual keys" />
        <CompareMatrix items={selectedKeys} kind="keys" window={window} metric={metric} colorMap={keyColorMap} teamNames={teamName} />
      </section>
      <section>
        <SectionHeader
          title="Windowed key activity"
          description={`Usage in the ${label}; lifetime quotas are shown separately below`}
          actions={
            <Button size="sm" variant="ghost" disabled={!keyRows.length} onClick={() => exportRows("key-activity", ["key", "key_prefix", "team", "requests", "errors", "error_rate", "prompt_tokens", "completion_tokens", "total_tokens", "share", "latency_p95_ms", "cost_usd"], keyRows.map((item) => [item.label, item.sublabel, teamName.get(item.team_id) ?? String(item.team_id), item.requests, item.errors, rateOf(item), item.prompt_tokens, item.completion_tokens, item.total_tokens, formatShare(item.total_tokens, summary?.total_tokens ?? 0), item.latency_samples ? item.latency_p95_ms : "", costOf(item)]))}>
              <Download aria-hidden="true" />
              CSV
            </Button>
          }
        />
        <DataTable
          label="Windowed key activity"
          loading={seriesQuery.isPending}
          error={seriesQuery.error}
          onRetry={() => void seriesQuery.refetch()}
          rows={keyRows}
          rowKey={(item) => item.id}
          rowLabel={(item) => `key ${item.label}`}
          columns={keyColumns}
          summary={plural(keyRows.length, "key")}
          empty={empty}
        />
      </section>
      <section>
        <SectionHeader
          title="Key quotas (lifetime)"
          description="Lifetime consumption against each key's own limits. Not affected by the time window."
          actions={
            <Button size="sm" variant="ghost" disabled={!shownKeys.length} onClick={() => exportRows("key-quotas", ["key", "key_prefix", "team", "status", "requests", "max_requests", "total_tokens", "max_tokens", "rpm_used", "rpm_limit", "last_used_at"], shownKeys.map((key) => [key.name, key.key_prefix, teamName.get(key.team_id) ?? String(key.team_id), keyStatus(key), key.requests, key.max_requests, key.total_tokens, key.max_tokens, key.rpm_used, key.rpm_limit, isoTime(key.last_used_at)]))}>
              <Download aria-hidden="true" />
              CSV
            </Button>
          }
        />
        <DataTable
          label="Key quotas (lifetime)"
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
              <EmptyState title="No keys yet" action={<Link to="/keys" search={{ create: true }} className={buttonClass()}>Create a key</Link>} />
            )
          }
          columns={[
            { id: "key", header: "Key", sort: (key) => key.name, cell: (key) => <span>{key.name} <Mono className="text-muted">{key.key_prefix}</Mono></span> },
            { id: "team", header: "Team", className: "hidden @3xl:table-cell w-32", sort: (key) => teamName.get(key.team_id) ?? "", cell: (key) => teamName.get(key.team_id) ?? `#${key.team_id}` },
            { id: "rpm", header: "This minute", className: "w-36", sort: (key) => key.rpm_used, cell: (key) => <Quota used={key.rpm_used} cap={key.rpm_limit} unit="requests this minute" /> },
            { id: "requests", header: "Requests", className: "w-36", sort: (key) => key.requests, cell: (key) => <Quota used={key.requests} cap={key.max_requests} unit="requests" /> },
            { id: "tokens", header: "Tokens", className: "w-36", sort: (key) => key.total_tokens, cell: (key) => <Quota used={key.total_tokens} cap={key.max_tokens} unit="tokens" /> },
            { id: "last", header: "Last used", className: "hidden @4xl:table-cell w-28", sort: (key) => key.last_used_at, cell: (key) => <span className="text-muted">{formatAgo(key.last_used_at, "Never")}</span> },
            { id: "status", header: "Status", className: "hidden @4xl:table-cell w-28", sort: (key) => keyStatus(key), cell: (key) => <KeyStatusBadge status={keyStatus(key)} /> },
          ]}
        />
      </section>
    </div>
  );
  const modelRows = byModel;
  const modelColumns: Array<Column<ModelUsage>> = [
    {
      id: "model",
      header: "Model",
      sort: (item) => item.model,
      cell: (item) => (
        <Link to="/logs" search={{ ...modelLogSearch(item.model || undefined), window }} className="hover:text-frost hover:underline">
          <Mono className="text-inherit">{item.model || "(none)"}</Mono>
        </Link>
      ),
    },
    { id: "requests", header: "Requests", numeric: true, sort: (item) => item.requests, cell: (item) => formatNumber(item.requests) },
    {
      id: "errors",
      header: "Errors & rate",
      numeric: true,
      sort: (item) => item.errors,
      cell: (item) => (
        <span className={rateOf(item) > 0.05 ? "text-danger" : undefined}>
          {formatNumber(item.errors)} · {formatPercent(rateOf(item))}
        </span>
      ),
    },
    { id: "prompt", header: "Prompt", numeric: true, sort: (item) => item.prompt_tokens ?? 0, cell: (item) => formatCompact(item.prompt_tokens ?? 0) },
    { id: "completion", header: "Completion", numeric: true, sort: (item) => item.completion_tokens ?? 0, cell: (item) => formatCompact(item.completion_tokens ?? 0) },
    { id: "tokens", header: "Total tokens", numeric: true, sort: (item) => item.total_tokens, cell: (item) => formatCompact(item.total_tokens) },
    {
      id: "share",
      header: "Share %",
      numeric: true,
      sort: (item) => item.total_tokens,
      cell: (item) => formatShare(item.total_tokens, summary?.total_tokens ?? 0),
    },
    {
      id: "latency",
      header: "Avg & P95 latency",
      numeric: true,
      sort: (item) => (item.latency_samples ? (item.latency_p95_ms ?? item.latency_avg_ms) : -1),
      cell: (item) =>
        item.latency_samples
          ? `${formatMs(item.latency_avg_ms)} / ${latencyOf(item.latency_p95_ms, item.latency_samples)}`
          : "—",
    },
    { id: "cache", header: "Cache hits", numeric: true, sort: (item) => item.cache_hits ?? 0, cell: (item) => formatNumber(item.cache_hits ?? 0) },
    {
      id: "cost",
      header: "Cost",
      numeric: true,
      sort: costOf,
      cell: (item) => (costOf(item) > 0 ? formatUsd(costOf(item)) : "—"),
    },
  ];
  const modelsContent = (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <DonutCard
          title={`Model share · ${metricLabel(metric)}`}
          slices={dimensionToDonutSlices(modelDimensions, metric)}
          format={format}
          onSelect={(slice) => {
            const item = dimensionFromSlice(modelDimensions, slice);
            if (item) update({ model: item.key || undefined, tab: "models" });
          }}
        />
        <TrendCard
          title="Models over time"
          description="Stacked bars or side-by-side model lines"
          grouped={grouped}
          buckets={buckets}
          metric={metric}
          onSelect={openBucket}
        />
      </div>
      <Card>
        <CardHeader title="Prompt vs completion by model" description="Token mix with request, error, and latency context" />
        <CardContent>
          <TokenMixBars items={modelRows} label="Prompt vs completion by model" />
        </CardContent>
      </Card>
      <section>
        <SectionHeader
          title="Models windowed breakdown"
          description={`Requests and usage in the ${label}`}
          actions={
            <Button size="sm" variant="ghost" disabled={!modelRows.length} onClick={() => exportRows("models", ["model", "requests", "errors", "error_rate", "prompt_tokens", "completion_tokens", "total_tokens", "share", "latency_avg_ms", "latency_p95_ms", "cache_hits", "cost_usd"], modelRows.map((item) => [item.model, item.requests, item.errors, rateOf(item), item.prompt_tokens ?? 0, item.completion_tokens ?? 0, item.total_tokens, formatShare(item.total_tokens, summary?.total_tokens ?? 0), item.latency_samples ? item.latency_avg_ms : "", item.latency_samples ? (item.latency_p95_ms ?? "") : "", item.cache_hits ?? 0, costOf(item)]))}>
              <Download aria-hidden="true" />
              CSV
            </Button>
          }
        />
        <DataTable
          label="Models windowed breakdown"
          loading={seriesQuery.isPending}
          error={seriesQuery.error}
          onRetry={() => void seriesQuery.refetch()}
          rows={modelRows}
          rowKey={(item) => item.model || "(none)"}
          rowLabel={(item) => `model ${item.model || "(none)"}`}
          columns={modelColumns}
          summary={plural(modelRows.length, "model")}
          empty={empty}
        />
      </section>
    </div>
  );
  const providerRows: ProviderRow[] = [
    ...byProvider.map((item) => ({ ...item, rowKind: "provider" as const })),
    ...byUpstream.map((item) => ({ ...item, rowKind: "upstream" as const })),
  ];
  const providerColumns: Array<Column<ProviderRow>> = [
    { id: "name", header: "Name", sort: (item) => item.label, cell: (item) => <span className="truncate">{item.label}</span> },
    {
      id: "provider",
      header: "Provider",
      sort: (item) => (item.rowKind === "provider" ? item.label : item.sublabel),
      cell: (item) => (item.rowKind === "provider" ? item.label : item.sublabel || "—"),
    },
    { id: "requests", header: "Requests", numeric: true, sort: (item) => item.requests, cell: (item) => formatNumber(item.requests) },
    {
      id: "errors",
      header: "Error rate",
      numeric: true,
      sort: rateOf,
      cell: (item) => <span className={rateOf(item) > 0.05 ? "text-danger" : undefined}>{formatPercent(rateOf(item))}</span>,
    },
    { id: "tokens", header: "Tokens", numeric: true, sort: (item) => item.total_tokens, cell: (item) => formatCompact(item.total_tokens) },
    {
      id: "latency",
      header: "Avg / P95 latency",
      numeric: true,
      sort: (item) => (item.latency_samples ? item.latency_p95_ms : -1),
      cell: (item) => (item.latency_samples ? `${formatMs(item.latency_avg_ms)} / ${formatMs(item.latency_p95_ms)}` : "—"),
    },
    { id: "failovers", header: "Failovers", numeric: true, sort: (item) => item.failovers, cell: (item) => formatNumber(item.failovers) },
    { id: "cost", header: "Cost", numeric: true, sort: costOf, cell: (item) => (costOf(item) > 0 ? formatUsd(costOf(item)) : "—") },
  ];
  const providersContent = (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <DonutCard
          title={`Providers share · ${metricLabel(metric)}`}
          slices={dimensionToDonutSlices(byProvider, metric)}
          format={format}
          onSelect={(slice) => {
            const item = dimensionFromSlice(byProvider, slice);
            if (item) update({ provider: item.key || item.label, tab: "providers" });
          }}
        />
        <DonutCard
          title={`Upstreams share · ${metricLabel(metric)}`}
          slices={dimensionToDonutSlices(byUpstream, metric)}
          format={format}
          onSelect={(slice) => {
            const item = dimensionFromSlice(byUpstream, slice);
            if (item) update({ upstream: item.key || item.label, tab: "providers" });
          }}
        />
        <Card>
          <CardHeader title="Cache & outcomes" description="Request disposition in this window" />
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="mb-2 text-table font-medium">Cache status</h3>
              <DonutChart label="Cache status" slices={dimensionToDonutSlices(byCache, metric)} format={format} />
            </div>
            <div>
              <h3 className="mb-2 text-table font-medium">Outcomes</h3>
              <DonutChart label="Outcomes" slices={dimensionToDonutSlices(byOutcome, metric)} format={format} />
            </div>
          </CardContent>
        </Card>
      </div>
      <TrendCard
        title="Providers over time"
        description="Provider usage across the selected window"
        grouped={grouped}
        buckets={buckets}
        metric={metric}
        onSelect={openBucket}
      />
      <section>
        <SectionHeader
          title="Upstreams & providers"
          description={`Windowed routing and reliability in the ${label}`}
          actions={
            <Button size="sm" variant="ghost" disabled={!providerRows.length} onClick={() => exportRows("providers", ["name", "kind", "provider", "requests", "errors", "error_rate", "total_tokens", "latency_avg_ms", "latency_p95_ms", "failovers", "cost_usd"], providerRows.map((item) => [item.label, item.rowKind, item.rowKind === "provider" ? item.label : item.sublabel, item.requests, item.errors, rateOf(item), item.total_tokens, item.latency_samples ? item.latency_avg_ms : "", item.latency_samples ? item.latency_p95_ms : "", item.failovers, costOf(item)]))}>
              <Download aria-hidden="true" />
              CSV
            </Button>
          }
        />
        <DataTable
          label="Upstreams and providers"
          loading={seriesQuery.isPending}
          error={seriesQuery.error}
          onRetry={() => void seriesQuery.refetch()}
          rows={providerRows}
          rowKey={(item) => `${item.rowKind}-${item.key || item.label}`}
          rowLabel={(item) => `${item.rowKind} ${item.label}`}
          columns={providerColumns}
          summary={plural(providerRows.length, "row")}
          empty={empty}
        />
      </section>
    </div>
  );
  const userColumns: Array<Column<DimensionStats>> = [
    {
      id: "user",
      header: "User",
      sort: (item) => item.label,
      cell: (item) => (
        <span className="block min-w-0">
          <span className="block truncate">{item.label}</span>
          {item.sublabel ? <span className="block truncate text-meta text-muted">{item.sublabel}</span> : null}
        </span>
      ),
    },
    { id: "requests", header: "Requests", numeric: true, sort: (item) => item.requests, cell: (item) => formatNumber(item.requests) },
    {
      id: "errors",
      header: "Error rate",
      numeric: true,
      sort: rateOf,
      cell: (item) => <span className={rateOf(item) > 0.05 ? "text-danger" : undefined}>{formatPercent(rateOf(item))}</span>,
    },
    { id: "prompt", header: "Prompt", numeric: true, sort: (item) => item.prompt_tokens, cell: (item) => formatCompact(item.prompt_tokens) },
    { id: "completion", header: "Completion", numeric: true, sort: (item) => item.completion_tokens, cell: (item) => formatCompact(item.completion_tokens) },
    { id: "tokens", header: "Total tokens", numeric: true, sort: (item) => item.total_tokens, cell: (item) => formatCompact(item.total_tokens) },
    {
      id: "share",
      header: "Share %",
      numeric: true,
      sort: (item) => item.total_tokens,
      cell: (item) => formatShare(item.total_tokens, summary?.total_tokens ?? 0),
    },
    {
      id: "latency",
      header: "Avg / P95 latency",
      numeric: true,
      sort: (item) => (item.latency_samples ? item.latency_p95_ms : -1),
      cell: (item) => (item.latency_samples ? `${formatMs(item.latency_avg_ms)} / ${formatMs(item.latency_p95_ms)}` : "—"),
    },
    { id: "cost", header: "Cost", numeric: true, sort: costOf, cell: (item) => (costOf(item) > 0 ? formatUsd(costOf(item)) : "—") },
  ];
  const usersContent = (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <DonutCard
          title={`User share · ${metricLabel(metric)}`}
          slices={dimensionToDonutSlices(byUser, metric)}
          format={format}
        />
        <TrendCard
          title="Users over time"
          description="RBAC-safe user labels supplied by the gateway"
          grouped={grouped}
          buckets={buckets}
          metric={metric}
          onSelect={openBucket}
        />
      </div>
      <section>
        <SectionHeader
          title="Users windowed breakdown"
          description={`Usage in the ${label}`}
          actions={
            <Button size="sm" variant="ghost" disabled={!byUser.length} onClick={() => exportRows("users", ["user", "requests", "errors", "error_rate", "prompt_tokens", "completion_tokens", "total_tokens", "share", "latency_avg_ms", "latency_p95_ms", "cost_usd"], byUser.map((item) => [item.label, item.requests, item.errors, rateOf(item), item.prompt_tokens, item.completion_tokens, item.total_tokens, formatShare(item.total_tokens, summary?.total_tokens ?? 0), item.latency_samples ? item.latency_avg_ms : "", item.latency_samples ? item.latency_p95_ms : "", costOf(item)]))}>
              <Download aria-hidden="true" />
              CSV
            </Button>
          }
        />
        <DataTable
          label="Users windowed breakdown"
          loading={seriesQuery.isPending}
          error={seriesQuery.error}
          onRetry={() => void seriesQuery.refetch()}
          rows={byUser}
          rowKey={(item) => item.key || String(item.id)}
          rowLabel={(item) => `user ${item.label}`}
          columns={userColumns}
          summary={plural(byUser.length, "user")}
          empty={empty}
        />
      </section>
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Time window"
            value={window}
            options={WINDOWS.map((value) => ({ value, label: value === "365d" ? "1y" : value }))}
            onChange={(value) => update({ window: value })}
          />
          <div className="max-w-full overflow-x-auto">
            <Segmented
              label="Dimension view"
              value={tab}
              options={TAB_OPTIONS.filter((option) => option.value !== "users" || canSeeUsers)}
              onChange={(value) => update({ tab: value as AnalyticsTab })}
            />
          </div>
          <Segmented
            label="Analytics metric"
            value={metric}
            options={METRIC_OPTIONS}
            onChange={(value) => update({ metric: value })}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pick("Team", search.team_id, "Any team", teams.map((team) => [team.id, team.name] as [number, string]), (value) => update({ team_id: value ? Number(value) : undefined, compare_teams: undefined, compare_keys: undefined }))}
          {pick("Key", search.key_id, "Any key", keyFilterOptions.map((key) => [key.key_id, key.name] as [number, string]), (value) => update({ key_id: value ? Number(value) : undefined, compare_keys: undefined }))}
          {pick("Model", selectedModel, "Any model", modelOptions.map((model) => [model, model] as [string, string]), (value) => update({ model: value }))}
          {pick("Provider", search.provider, "Any provider", providerOptions.map((provider) => [provider, provider] as [string, string]), (value) => update({ provider: value }))}
          {pick("Upstream", search.upstream, "Any upstream", upstreamOptions.map((upstream) => [upstream, upstream] as [string, string]), (value) => update({ upstream: value }))}
          {scoped ? (
            <Button size="sm" variant="ghost" onClick={reset}>
              Reset filters
            </Button>
          ) : null}
          <span className="flex-1" />
          <StorageBadge info={storageInfo} />
          <ScopeBadge series={series} />
          <Button onClick={exportSeries} disabled={!series}>
            <Download aria-hidden="true" />
            Export CSV
          </Button>
        </div>
      </div>

      <MetricStrip
        metrics={[
          { label: "Requests", value: summary ? formatNumber(summary.requests) : "…", note: label },
          {
            label: "Errors",
            value: summary ? `${formatNumber(summary.errors)} · ${formatPercent(summary.error_rate)}` : "…",
            note: "Count · error rate",
            tone: summary && summary.error_rate > 0.05 ? "danger" : undefined,
          },
          {
            label: "Total tokens",
            value: summary ? formatCompact(summary.total_tokens) : "…",
            note: `${formatCompact(summary?.prompt_tokens ?? 0)} prompt · ${formatCompact(summary?.completion_tokens ?? 0)} completion`,
          },
          {
            label: "Latency P50 / P95",
            value: sampled && summary ? `${formatMs(summary.latency_p50_ms)} / ${formatMs(summary.latency_p95_ms)}` : "—",
            note:
              sampled && summary
                ? `Avg ${formatMs(summary.latency_avg_ms)}${summary.latency_p99_ms !== undefined ? ` · P99 ${formatMs(summary.latency_p99_ms)}` : ""}`
                : "No samples",
          },
          {
            label: "Cache & Failovers",
            value: summary ? `${formatPercent(cacheHitRate)} hits` : "…",
            note: `${formatNumber(summary?.cache_hits ?? 0)} cache hits · ${formatNumber(summary?.failovers ?? 0)} failovers`,
          },
          cost > 0 && summary
            ? {
                label: "Est. cost",
                value: formatUsd(cost),
                note: `${formatNumber(summary.active_teams ?? 0)} teams · ${formatNumber(summary.active_keys ?? 0)} keys active`,
              }
            : {
                label: "Active entities",
                value: summary
                  ? `${formatNumber(summary.active_teams ?? 0)} teams · ${formatNumber(summary.active_keys ?? 0)} keys · ${formatNumber(summary.active_models ?? 0)} models`
                  : "…",
                note: "In this window",
              },
        ]}
      />

      {seriesQuery.isError ? (
        <Card>
          <ErrorState error={seriesQuery.error} onRetry={() => void seriesQuery.refetch()} />
        </Card>
      ) : null}
      {seriesQuery.isError ? null : (
        <>
          {tab === "overview" ? overviewContent : null}
          {tab === "teams" ? teamsContent : null}
          {tab === "keys" ? keysContent : null}
          {tab === "models" ? modelsContent : null}
          {tab === "providers" ? providersContent : null}
          {tab === "users" ? usersContent : null}
        </>
      )}
    </div>
  );
}
