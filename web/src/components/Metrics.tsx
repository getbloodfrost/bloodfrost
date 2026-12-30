import type { JSX, ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Legend, TimeChart, type ChartSeries } from "@/components/ui/charts";
import { outcomeLabels, type LogBucket, type LogFilters, type Outcome } from "@/lib/metrics";
import { cn, formatDay, formatFull, formatNumber } from "@/lib/utils";
import type { StorageInfo, TimeSeries } from "@/types";

export interface Metric {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  tone?: "warn" | "danger";
}

/** One dense row of figures. Cells share hairlines, so the strip reads as one instrument. */
export function MetricStrip({ metrics, className }: { metrics: Metric[]; className?: string }): JSX.Element {
  return (
    <dl className={cn("flex flex-wrap gap-px overflow-hidden rounded-md border border-border bg-border", className)}>
      {metrics.map((metric) => (
        <div key={metric.label} className="min-w-0 grow basis-[45%] bg-surface px-3 py-2 sm:basis-[30%] lg:basis-0">
          <dt className="truncate text-meta text-muted">{metric.label}</dt>{" "}
          <dd>
            <span
              className={cn(
                "text-title font-semibold tabular-nums",
                metric.tone === "warn" && "text-warning",
                metric.tone === "danger" && "text-danger",
              )}
            >
              {metric.value}
            </span>
            {metric.note ? <span className="block text-pretty text-meta text-muted">{metric.note}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ScopeBadge({ series }: { series: TimeSeries | undefined }): JSX.Element | null {
  if (!series) return null;
  const coverageTitle = series.coverage_start
    ? `History starts ${formatFull(series.coverage_start)}.`
    : "No requests are retained yet.";
  const capped = series.retention_limit > 0;
  if (series.summary.rollup_backed) {
    return (
      <Badge variant={series.partial ? "muted" : "success"} title={coverageTitle}>
        {series.partial
          ? capped
            ? `Partial history (rollups + last ${formatNumber(series.retention_limit)} logs)`
            : series.coverage_start
              ? `Rollups since ${formatDay(series.coverage_start)}`
              : "Partial rollup history"
          : "Rollup-backed history"}
      </Badge>
    );
  }
  if (!series.partial) return null;
  if (!capped) {
    if (!series.coverage_start) return null;
    return (
      <Badge variant="muted" title={coverageTitle}>
        History since {formatDay(series.coverage_start)}
      </Badge>
    );
  }
  return (
    <Badge
      title={series.coverage_start ? `Older records are gone. ${coverageTitle}` : coverageTitle}
    >
      Last {formatNumber(series.retention_limit)} retained requests
    </Badge>
  );
}

export function StorageBadge({ info }: { info: StorageInfo | undefined }): JSX.Element | null {
  if (!info) return null;
  const driverLabel =
    info.driver === "sqlite"
      ? "SQLite"
      : info.driver === "postgres"
        ? "PostgreSQL"
        : "File";
  const retentionLabel =
    info.driver === "file"
      ? `${formatNumber(info.max_logs)} row cap`
      : info.log_retention_days === 0
        ? "Unlimited retention"
        : `${formatNumber(info.log_retention_days)}d retention`;
  const parts = [
    `Adapter: ${driverLabel} (${info.location})`,
    `Stored logs: ${formatNumber(info.total_logs)}`,
    `Hourly rollups: ${formatNumber(info.total_rollups)}`,
    info.oldest_log_at > 0 ? `Oldest log: ${formatFull(info.oldest_log_at)}` : "No logs recorded yet",
  ];
  return (
    <Badge variant={info.driver === "file" ? "muted" : "frost"} title={parts.join(" · ")}>
      {driverLabel} · {retentionLabel}
    </Badge>
  );
}

const outcomeColors: Record<"served" | "blocked" | "failed", string> = {
  served: "var(--chart-served)",
  blocked: "var(--chart-blocked)",
  failed: "var(--chart-failed)",
};

export function outcomeSeries(buckets: LogBucket[]): ChartSeries[] {
  const series: ChartSeries[] = (["served", "blocked", "failed"] as const).map((id) => ({
    id,
    label: outcomeLabels[id],
    color: outcomeColors[id],
    hatched: id === "blocked",
    values: buckets.map((bucket) => bucket.counts[id]),
  }));
  const other = buckets.map((bucket) => bucket.counts.cancelled + bucket.counts.error);
  if (other.some(Boolean)) {
    series.push({ id: "other", label: "Cancelled or invalid", color: "var(--chart-neutral)", values: other });
  }
  return series;
}

/** Request volume by outcome. Clicking a bar opens exactly those requests in the logs. */
export function OutcomeChart({
  buckets,
  filters = {},
  height,
  compact = false,
}: {
  buckets: LogBucket[];
  /** Carried along to the log page. */
  filters?: LogFilters;
  height?: number;
  compact?: boolean;
}): JSX.Element {
  const navigate = useNavigate();
  const series = outcomeSeries(buckets);
  return (
    <>
      <TimeChart
        label="Requests by outcome"
        kind="bars"
        buckets={buckets}
        series={series}
        format={formatNumber}
        height={height}
        compact={compact}
        empty="No requests in this window"
        onSelect={(bucket, seriesId) =>
          void navigate({
            to: "/logs",
            search: {
              ...filters,
              window: undefined,
              since: bucket.start,
              until: bucket.end,
              ...(seriesId && seriesId !== "other" ? { outcome: seriesId as Outcome } : {}),
            },
          })
        }
      />
      {compact ? null : (
        <div className="mt-2">
          <Legend series={series} />
        </div>
      )}
    </>
  );
}
