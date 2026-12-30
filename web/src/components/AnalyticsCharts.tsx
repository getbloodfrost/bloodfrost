import type { JSX } from "react";
import { Link } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import {
  CHART_OTHER_COLOR,
  CHART_PALETTE,
  ComparisonBarChart,
  Legend,
  TimeChart,
  seriesColor,
  type ChartBucket,
  type ChartSeries,
  type ComparisonRow,
  type DonutSlice,
} from "@/components/ui/charts";
import {
  cn,
  formatCompact,
  formatMs,
  formatNumber,
  formatPercent,
  formatUsd,
} from "@/lib/utils";
import type {
  AnalyticsMetric,
  DimensionStats,
  GroupedPoint,
  GroupedSeries,
  ModelUsage,
  WindowId,
} from "@/types";

export function metricValue(item: DimensionStats | ModelUsage, metric: AnalyticsMetric): number {
  switch (metric) {
    case "tokens":
      return item.total_tokens;
    case "requests":
      return item.requests;
    case "errors":
      return item.errors;
    case "cost":
      return item.cost_usd ?? (item.cost_microusd ?? 0) / 1_000_000;
  }
}

export function pointMetricValue(point: GroupedPoint, metric: AnalyticsMetric): number {
  switch (metric) {
    case "tokens":
      return point.total_tokens;
    case "requests":
      return point.requests;
    case "errors":
      return point.errors;
    case "cost":
      return (point.cost_microusd ?? 0) / 1_000_000;
  }
}

export function metricFormatter(metric: AnalyticsMetric): (value: number) => string {
  switch (metric) {
    case "tokens":
      return formatCompact;
    case "requests":
    case "errors":
      return formatNumber;
    case "cost":
      return formatUsd;
  }
}

export function metricLabel(metric: AnalyticsMetric): string {
  switch (metric) {
    case "tokens":
      return "Tokens";
    case "requests":
      return "Requests";
    case "errors":
      return "Errors";
    case "cost":
      return "Est. cost";
  }
}

/** Convert the model-shaped response into the common dimension shape used by charts. */
export function modelToDimension(item: ModelUsage): DimensionStats {
  const cost = item.cost_usd ?? (item.cost_microusd ?? 0) / 1_000_000;
  return {
    key: item.model,
    id: 0,
    label: item.model || "(none)",
    sublabel: "",
    team_id: 0,
    requests: item.requests,
    errors: item.errors,
    error_rate: item.error_rate ?? (item.requests ? item.errors / item.requests : 0),
    prompt_tokens: item.prompt_tokens ?? 0,
    completion_tokens: item.completion_tokens ?? 0,
    total_tokens: item.total_tokens,
    cost_microusd: item.cost_microusd ?? Math.round(cost * 1_000_000),
    cost_usd: cost,
    latency_avg_ms: item.latency_avg_ms,
    latency_p50_ms: item.latency_p50_ms ?? 0,
    latency_p95_ms: item.latency_p95_ms ?? 0,
    latency_samples: item.latency_samples,
    failovers: item.failovers ?? 0,
    cache_hits: item.cache_hits ?? 0,
  };
}

export function dimensionOrder(a: DimensionStats, b: DimensionStats, metric: AnalyticsMetric): number {
  const delta = metricValue(b, metric) - metricValue(a, metric);
  if (delta !== 0) return delta;
  if (b.total_tokens !== a.total_tokens) return b.total_tokens - a.total_tokens;
  if (b.requests !== a.requests) return b.requests - a.requests;
  const label = a.label.localeCompare(b.label);
  if (label !== 0) return label;
  return (a.key || String(a.id)).localeCompare(b.key || String(b.id));
}

export function buildColorMap(
  items: DimensionStats[],
  metric: AnalyticsMetric,
  prioritizedIds: number[] = [],
): Map<string, string> {
  const sorted = [...items].sort((a, b) => dimensionOrder(a, b, metric));
  const selectedSet = new Set(prioritizedIds);
  const prioritized = sorted.filter((item) => selectedSet.has(item.id));
  const rest = sorted.filter((item) => !selectedSet.has(item.id));
  const map = new Map<string, string>();
  let nextIndex = 0;
  for (const item of prioritized) {
    const id = item.key || String(item.id) || item.label;
    map.set(id, seriesColor(nextIndex));
    nextIndex += 1;
  }
  for (const item of rest) {
    const id = item.key || String(item.id) || item.label;
    map.set(id, seriesColor(nextIndex));
    nextIndex += 1;
  }
  return map;
}

/** Sort without mutating the query response and fold the long tail into Other. */
export function dimensionToDonutSlices(
  items: DimensionStats[],
  metric: AnalyticsMetric,
  maxSlices = 6,
  colorMap?: Map<string, string>,
): DonutSlice[] {
  const sorted = [...items]
    .filter((item) => metricValue(item, metric) > 0)
    .sort((a, b) => dimensionOrder(a, b, metric));
  const limit = Math.max(0, Math.trunc(maxSlices));
  const top = sorted.slice(0, limit);
  const slices: DonutSlice[] = top.map((item, index) => {
    const id = item.key || String(item.id) || item.label;
    return {
      id,
      label: item.label,
      sublabel: item.sublabel || undefined,
      value: metricValue(item, metric),
      color: colorMap?.get(id) ?? seriesColor(index),
    };
  });
  const otherValue = sorted
    .slice(limit)
    .reduce((sum, item) => sum + Math.max(0, metricValue(item, metric)), 0);
  if (otherValue > 0) {
    slices.push({
      id: "other",
      label: "Other",
      value: otherValue,
      color: CHART_OTHER_COLOR,
      isOther: true,
    });
  }
  return slices;
}

export function groupedSeriesToChartSeries(
  grouped: GroupedSeries[],
  metric: AnalyticsMetric,
  colorMap?: Map<string, string>,
): ChartSeries[] {
  return grouped.map((item, index) => {
    const id = item.key || String(item.id) || item.label;
    return {
      id,
      label: item.label,
      color: item.is_other ? CHART_OTHER_COLOR : (colorMap?.get(id) ?? seriesColor(index, item.is_other)),
      values: item.points.map((point) => pointMetricValue(point, metric)),
    };
  });
}

export interface EntityCompareBarProps {
  kind: "teams" | "keys";
  items: DimensionStats[];
  selectedIds: number[];
  onSelectedChange: (ids: number[]) => void;
  metric?: AnalyticsMetric;
  colorMap?: Map<string, string>;
}

/** A compact, keyboard-accessible picker capped at six side-by-side entities. */
export function EntityCompareBar({
  kind,
  items,
  selectedIds,
  onSelectedChange,
  metric = "requests",
  colorMap,
}: EntityCompareBarProps): JSX.Element {
  const sorted = [...items].sort((a, b) => dimensionOrder(a, b, metric));
  const noun = kind === "teams" ? "teams" : "keys";
  const toggle = (id: number) => {
    if (selectedIds.includes(id)) {
      onSelectedChange(selectedIds.filter((selected) => selected !== id));
      return;
    }
    if (selectedIds.length < 6) onSelectedChange([...selectedIds, id]);
  };
  return (
    <div className="rounded-md border border-border bg-surface p-3" aria-label={`Compare ${noun}`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-table font-medium">
          Compare {noun} <span className="font-normal text-muted">· select 2–6</span>
        </p>
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={!sorted.length}
            onClick={() => onSelectedChange(sorted.slice(0, 5).map((item) => item.id))}
          >
            Top 5
          </Button>
          <Button size="sm" variant="ghost" disabled={!selectedIds.length} onClick={() => onSelectedChange([])}>
            Clear
          </Button>
        </div>
      </div>
      {sorted.length ? (
        <div className="flex flex-wrap gap-1.5">
          {sorted.map((item, rankIndex) => {
            const selected = selectedIds.includes(item.id);
            const atLimit = selectedIds.length >= 6 && !selected;
            return (
              <button
                key={`${kind}-${item.id}`}
                type="button"
                aria-pressed={selected}
                aria-label={`${selected ? "Remove" : "Add"} ${item.label} ${selected ? "from" : "to"} comparison`}
                disabled={atLimit}
                title={atLimit ? "Remove an entity before selecting another" : item.sublabel || item.label}
                onClick={() => toggle(item.id)}
                className={cn(
                  "inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-left text-meta transition-colors",
                  selected
                    ? "border-frost/40 bg-frost/10 text-foreground"
                    : "border-border bg-surface text-muted hover:bg-hover hover:text-foreground",
                  atLimit && "cursor-not-allowed opacity-50",
                )}
              >
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor: selected
                      ? (colorMap?.get(item.key || String(item.id) || item.label) ?? seriesColor(rankIndex))
                      : "var(--chart-grid)",
                  }}
                />
                <span className="truncate">{item.label}</span>
                {item.sublabel ? <span className="hidden truncate text-muted sm:inline">{item.sublabel}</span> : null}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-table text-muted">No {noun} available in this window.</p>
      )}
    </div>
  );
}

function errorRate(item: DimensionStats | ModelUsage): number {
  if ("error_rate" in item && item.error_rate !== undefined) return item.error_rate;
  return item.requests > 0 ? item.errors / item.requests : 0;
}

function promptTokens(item: DimensionStats | ModelUsage): number {
  return "prompt_tokens" in item ? (item.prompt_tokens ?? 0) : 0;
}

function completionTokens(item: DimensionStats | ModelUsage): number {
  return "completion_tokens" in item ? (item.completion_tokens ?? 0) : 0;
}

function latencySamples(item: DimensionStats | ModelUsage): number {
  return item.latency_samples;
}

function latencyP95(item: DimensionStats | ModelUsage): number | undefined {
  return item.latency_p95_ms;
}

function entityId(item: DimensionStats | ModelUsage): string {
  return "key" in item ? item.key || String(item.id) || item.label : item.model || "(none)";
}

function entityLabel(item: DimensionStats | ModelUsage): string {
  return "key" in item ? item.label : item.model || "(none)";
}

function entitySublabel(item: DimensionStats | ModelUsage): string | undefined {
  return "key" in item ? item.sublabel || undefined : "Model";
}

/** Side-by-side cards with the same windowed metrics for every selected entity. */
export function CompareMatrix({
  items,
  kind,
  window,
  metric = "tokens",
  colorMap,
  teamNames,
}: {
  items: DimensionStats[];
  kind: "teams" | "keys";
  window?: WindowId;
  metric?: AnalyticsMetric;
  colorMap?: Map<string, string>;
  teamNames?: Map<number, string>;
}): JSX.Element {
  if (!items.length) {
    return <p className="rounded-md border border-border bg-surface p-4 text-table text-muted">Select teams or keys to compare.</p>;
  }
  const ranked = [...items].sort((a, b) => dimensionOrder(a, b, metric));
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={`Selected ${kind} comparison`}>
      {ranked.map((item, index) => {
        const dotColor = colorMap?.get(item.key || String(item.id) || item.label) ?? seriesColor(index);
        const prompt = Math.max(0, promptTokens(item));
        const completion = Math.max(0, completionTokens(item));
        const splitTotal = prompt + completion;
        const promptShare = splitTotal ? prompt / splitTotal : 0;
        const completionShare = splitTotal ? completion / splitTotal : 0;
        const rate = errorRate(item);
        const cost = item.cost_usd ?? item.cost_microusd / 1_000_000;
        const filterSearch = {
          window,
          tab: kind === "teams" ? ("teams" as const) : ("keys" as const),
          team_id: kind === "teams" ? item.id : undefined,
          key_id: kind === "keys" ? item.id : undefined,
          compare_teams: undefined,
          compare_keys: undefined,
        };
        const logSearch = {
          window,
          team_id: kind === "teams" ? item.id : undefined,
          key_id: kind === "keys" ? item.id : undefined,
        };
        return (
          <article key={`${kind}-${item.id}`} className="min-w-0 rounded-md border border-border bg-surface p-3">
            <div className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="mt-1.5 size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: dotColor }}
              />
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-body font-semibold" title={item.label}>
                  {item.label}
                </h3>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-meta text-muted">
                  {item.sublabel ? <span className="truncate">{item.sublabel}</span> : null}
                  {kind === "keys" ? <Badge variant="muted">{teamNames?.get(item.team_id) ?? `Team #${item.team_id}`}</Badge> : null}
                </div>
              </div>
            </div>

            <dl className="mt-3 space-y-2 text-table">
              <div>
                <dt className="text-meta text-muted">Total tokens</dt>
                <dd className="font-mono tabular-nums">{formatCompact(item.total_tokens)}</dd>
                <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden="true">
                  <span className="h-full bg-[var(--chart-neutral)]" style={{ width: `${promptShare * 100}%` }} />
                  <span className="h-full bg-[var(--chart-served)]" style={{ width: `${completionShare * 100}%` }} />
                </div>
                <dd className="mt-1 text-meta text-muted">
                  {formatPercent(promptShare)} prompt / {formatPercent(completionShare)} completion
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-meta text-muted">Requests</dt>
                <dd className="font-mono tabular-nums">{formatNumber(item.requests)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-meta text-muted">Error rate</dt>
                <dd className={cn("font-mono tabular-nums", rate > 0.05 && "font-semibold text-danger")}>
                  {formatPercent(rate)}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-meta text-muted">P50 / P95 latency</dt>
                <dd className="font-mono tabular-nums">
                  {latencySamples(item) > 0
                    ? `${formatMs(item.latency_p50_ms)} / ${formatMs(item.latency_p95_ms)}`
                    : "—"}
                </dd>
              </div>
              {item.cache_hits > 0 ? (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-meta text-muted">Cache hits</dt>
                  <dd className="font-mono tabular-nums">{formatNumber(item.cache_hits)}</dd>
                </div>
              ) : null}
              {cost > 0 ? (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-meta text-muted">Estimated cost</dt>
                  <dd className="font-mono tabular-nums">{formatUsd(cost)}</dd>
                </div>
              ) : null}
            </dl>
            <div className="mt-3 flex flex-wrap gap-1 border-t border-border pt-2">
              <Link to="/analytics" search={filterSearch} className={buttonClass("ghost", "sm")}>
                Filter to this
              </Link>
              <Link to="/logs" search={logSearch} className={buttonClass("ghost", "sm")}>
                Open logs
              </Link>
            </div>
          </article>
        );
      })}
    </div>
  );
}

/** Prompt/completion stacked bars with request, error, and latency context. */
export function TokenMixBars({
  items,
  label = "Prompt vs completion tokens",
  maxRows,
}: {
  items: Array<DimensionStats | ModelUsage>;
  label?: string;
  maxRows?: number;
}): JSX.Element {
  const sorted = [...items].sort((a, b) => b.total_tokens - a.total_tokens || entityLabel(a).localeCompare(entityLabel(b)));
  const shareTotal = sorted.reduce((sum, item) => sum + Math.max(0, item.total_tokens), 0);
  const rows: ComparisonRow[] = sorted.map((item, index) => {
    const prompt = Math.max(0, promptTokens(item));
    const completion = Math.max(0, completionTokens(item));
    const p95 = latencyP95(item);
    return {
      id: entityId(item),
      label: entityLabel(item),
      sublabel: entitySublabel(item),
      value: item.total_tokens,
      shareTotal,
      color: CHART_PALETTE[index % CHART_PALETTE.length],
      segments: [
        { id: "prompt", label: "Prompt", value: prompt, color: "var(--chart-neutral)" },
        { id: "completion", label: "Completion", value: completion, color: "var(--chart-served)" },
      ],
      meta: `${formatNumber(item.requests)} requests · ${formatPercent(errorRate(item))} errors · P95 ${
        latencySamples(item) > 0 && p95 !== undefined ? formatMs(p95) : "—"
      }`,
    };
  });
  const legend: ChartSeries[] = [
    { id: "prompt", label: "Prompt", color: "var(--chart-neutral)", values: [] },
    { id: "completion", label: "Completion", color: "var(--chart-served)", values: [] },
  ];
  return (
    <div>
      <ComparisonBarChart label={label} rows={rows} format={formatCompact} maxRows={maxRows} />
      <div className="mt-2">
        <Legend series={legend} />
      </div>
    </div>
  );
}

/** Shared grouped time-series renderer used by the overview and entity tabs. */
export function GroupedTimeChart({
  grouped,
  buckets,
  metric,
  kind,
  label,
  onSelect,
  showTotal = false,
  height,
  colorMap,
}: {
  grouped: GroupedSeries[];
  buckets: ChartBucket[];
  metric: AnalyticsMetric;
  kind: "bars" | "lines";
  label: string;
  onSelect?: (bucket: ChartBucket, seriesId?: string) => void;
  showTotal?: boolean;
  height?: number;
  colorMap?: Map<string, string>;
}): JSX.Element {
  const series = groupedSeriesToChartSeries(grouped, metric, colorMap);
  return (
    <div>
      <TimeChart
        label={label}
        kind={kind}
        buckets={buckets}
        series={series}
        format={metricFormatter(metric)}
        onSelect={onSelect}
        showTotal={showTotal}
        height={height}
        empty="No grouped usage in this window"
      />
      <div className="mt-2">
        <Legend series={series} />
      </div>
    </div>
  );
}

