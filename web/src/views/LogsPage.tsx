import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Pause, Play, X } from "lucide-react";
import { LogInspector } from "@/components/LogInspector";
import { OutcomeChart, StorageBadge } from "@/components/Metrics";
import { Badge, Mono, OutcomeBadge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { InspectorDrawer, overlays } from "@/components/ui/drawer";
import { CopyButton, EmptyState, ErrorState } from "@/components/ui/feedback";
import { SearchInput, Select } from "@/components/ui/input";
import { useAuth } from "@/lib/auth";
import {
  bucketRange,
  filterLogs,
  hasLatency,
  OUTCOMES,
  outcomeLabels,
  STATUS_CLASSES,
  summarize,
  WINDOWS,
  windowSpec,
  type LogBucket,
  type LogFilters,
  type Outcome,
} from "@/lib/metrics";
import { queryKeys, useKeys, useLogDetail, useLogHead, useLogSnapshot, useLogTable, useStorageInfo, useTeams, useTimeseries } from "@/lib/queries";
import { cn, formatClock, formatCompact, formatDay, formatFull, formatMs, formatNumber, formatPercent, formatTimestamp, nowSecs, plural } from "@/lib/utils";
import type { LogsSearch } from "@/router";
import type { RequestLog, WindowId } from "@/types";

const route = getRouteApi("/logs");
const NO_FILTERS: LogFilters = {
  search: undefined,
  outcome: undefined,
  status: undefined,
  model: undefined,
  key_id: undefined,
  team_id: undefined,
  window: undefined,
  since: undefined,
  until: undefined,
};

function FilterSelect({
  label,
  any,
  value,
  options,
  onChange,
}: {
  label: string;
  any: string;
  value: string | number | undefined;
  options: Array<{ value: string | number; label: string }>;
  onChange: (value: string | undefined) => void;
}): JSX.Element {
  const known = value === undefined || options.some((option) => option.value === value);
  return (
    <Select
      aria-label={label}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value || undefined)}
      wrapperClassName="min-w-24 flex-1 sm:max-w-36"
      className={cn("text-table", value !== undefined && "border-frost text-frost")}
    >
      <option value="">{any}</option>
      {known ? null : <option value={value}>{value}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </Select>
  );
}

function isToday(epochSecs: number): boolean {
  return new Date(epochSecs * 1000).toDateString() === new Date().toDateString();
}

function mapGatewayOutcome(raw: string): Outcome {
  switch (raw) {
    case "ok":
      return "served";
    case "forbidden":
    case "rate_limited":
      return "blocked";
    case "upstream_error":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "error";
  }
}

function analyticsWindowForLogs(filters: LogFilters): WindowId {
  if (filters.window) return filters.window;
  if (filters.since && filters.since > 0) {
    const span = Math.max(1, nowSecs() - filters.since);
    if (span <= 3_600) return "1h";
    if (span <= 86_400) return "24h";
    if (span <= 7 * 86_400) return "7d";
    if (span <= 30 * 86_400) return "30d";
    if (span <= 90 * 86_400) return "90d";
  }
  return "365d";
}

export function LogsPage(): JSX.Element {
  const { log: selectedId, live, ...filters } = route.useSearch();
  const navigate = useNavigate({ from: "/logs" });
  const queryClient = useQueryClient();
  const { isGlobalAdmin } = useAuth();
  const admin = isGlobalAdmin();
  const keys = useKeys().data ?? [];
  const teams = useTeams().data ?? [];
  const storageInfo = useStorageInfo(admin).data;
  const classed = Boolean(filters.outcome || filters.status);
  const snapshot = useLogSnapshot(classed);
  const analyticsWindow = analyticsWindowForLogs(filters);
  const seriesQuery = useTimeseries(
    {
      window: analyticsWindow,
      group_by: "outcome",
      top: 12,
      team_id: filters.team_id,
      key_id: filters.key_id,
      model: filters.model,
      search: filters.search,
      since: filters.since,
      until: filters.until,
    },
    !classed,
  );
  const inspecting = selectedId !== undefined;
  const tableQuery = useLogTable(filters, live && !inspecting ? 2_500 : false);
  const rows = useMemo(() => tableQuery.data?.pages.flatMap((page) => page.rows) ?? [], [tableQuery.data]);
  const head = useLogHead(filters, Boolean(live && inspecting)).data ?? [];
  const firstPage = tableQuery.data?.pages[0];

  const update = useCallback(
    (patch: Partial<LogsSearch>, replace = true) =>
      void navigate({ to: "/logs", search: (prev) => ({ ...prev, ...patch }), replace }),
    [navigate],
  );

  // Typing filters after a short pause. The URL stays the source of truth.
  const [draft, setDraft] = useState(filters.search ?? "");
  const applied = useRef(filters.search ?? "");
  useEffect(() => {
    if ((filters.search ?? "") === applied.current) return;
    applied.current = filters.search ?? "";
    setDraft(applied.current);
  }, [filters.search]);
  useEffect(() => {
    const next = draft.trim();
    if (next === applied.current) return;
    const timer = setTimeout(() => {
      applied.current = next;
      update({ search: next || undefined });
    }, 250);
    return () => clearTimeout(timer);
  }, [draft, update]);

  const newest = rows[0]?.id;
  useEffect(() => {
    if (!newest) return;
    void queryClient.invalidateQueries({ queryKey: [...queryKeys.logs, "snapshot"] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.timeseries });
  }, [newest, queryClient]);

  const all = snapshot.data ?? [];
  const matched = classed ? filterLogs(all, filters) : [];
  const snapshotStats = summarize(matched);
  const series = seriesQuery.data;

  const { stats, chartBuckets, summaryPending } = useMemo(() => {
    if (classed) {
      return {
        stats: snapshotStats,
        chartBuckets: bucketRange(matched, filters),
        summaryPending: snapshot.isPending,
      };
    }
    const outcomeCounts: Record<Outcome, number> = { served: 0, blocked: 0, failed: 0, cancelled: 0, error: 0 };
    for (const item of series?.by_outcome ?? []) {
      outcomeCounts[mapGatewayOutcome(item.key || item.label)] += item.requests;
    }
    const attempted = outcomeCounts.served + outcomeCounts.failed;
    const step = series?.bucket_seconds ?? windowSpec[analyticsWindow].step;
    const buckets: LogBucket[] = (series?.buckets ?? []).map((bucket, idx) => {
      const counts: Record<Outcome, number> = { served: 0, blocked: 0, failed: 0, cancelled: 0, error: 0 };
      for (const grp of series?.grouped_series ?? []) {
        const pt = grp.points[idx];
        if (pt) counts[mapGatewayOutcome(grp.key || grp.label)] += pt.requests;
      }
      return {
        start: bucket.timestamp,
        end: bucket.timestamp + step - 1,
        total: bucket.requests,
        counts,
        tokens: bucket.total_tokens,
        p50: bucket.latency_samples ? (bucket.latency_p50_ms ?? null) : null,
        p95: bucket.latency_samples ? (bucket.latency_p95_ms ?? null) : null,
        reliability: counts.served + counts.failed ? counts.served / (counts.served + counts.failed) : null,
      };
    });
    const total = firstPage ? firstPage.matched : (series?.summary.requests ?? 0);
    const sampled = Boolean(series?.buckets.some((bucket) => bucket.latency_samples > 0));
    return {
      stats: {
        total,
        counts: outcomeCounts,
        reliability: attempted ? outcomeCounts.served / attempted : null,
        p50: sampled && series ? series.summary.latency_p50_ms : null,
        p95: sampled && series ? series.summary.latency_p95_ms : null,
        tokens: series?.summary.total_tokens ?? 0,
      },
      chartBuckets: buckets,
      summaryPending: seriesQuery.isPending && tableQuery.isPending,
    };
  }, [classed, snapshotStats, matched, filters, snapshot.isPending, series, analyticsWindow, firstPage, seriesQuery.isPending, tableQuery.isPending]);

  const models = useMemo(() => {
    const names = new Set<string>();
    for (const item of series?.by_model ?? []) {
      if (item.model) names.add(item.model);
    }
    for (const log of rows) {
      if (log.model) names.add(log.model);
    }
    for (const log of all) {
      if (log.model) names.add(log.model);
    }
    return Array.from(names).sort();
  }, [series, rows, all]);

  const totalRetained = firstPage ? firstPage.retained : all.length;
  const totalMatched = !classed && firstPage ? firstPage.matched : Math.max(rows.length, stats.total);
  const keyOf = (id: number) => keys.find((key) => key.id === id);
  const teamOf = (id: number) => teams.find((team) => team.id === id);
  const filtered = Object.values(filters).some((value) => value !== undefined);

  const local = rows.find((log) => log.id === selectedId) ?? all.find((log) => log.id === selectedId);
  const detail = useLogDetail(selectedId, inspecting && !local && (!classed || !snapshot.isPending));
  const selected = local ?? detail.data;

  const top = rows[0];
  const fresh = top ? head.filter((log) => log.timestamp > top.timestamp || (log.timestamp === top.timestamp && log.id > top.id)).length : head.length;

  const close = useCallback(() => update({ log: undefined }), [update]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = tableQuery;

  useEffect(() => {
    if (!inspecting) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const target = event.target as HTMLElement;
      if (target.closest('input, select, textarea, pre, [role="menu"], [role="alertdialog"], [role="combobox"]')) return;
      // The inspector may itself be a dialog. Anything else on top keeps its arrow keys.
      if (overlays().some((overlay) => !overlay.querySelector("[data-log-inspector]"))) return;
      event.preventDefault();
      const at = rows.findIndex((log) => log.id === selectedId);
      const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        update({ log: next.id });
        document.querySelector(`[data-row="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
      }
      if (at >= rows.length - 3 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inspecting, rows, selectedId, update, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const chips: Array<{ label: string; clear: Partial<LogsSearch> }> = [];
  if (filters.search) chips.push({ label: `Contains “${filters.search}”`, clear: { search: undefined } });
  if (filters.outcome) chips.push({ label: outcomeLabels[filters.outcome], clear: { outcome: undefined } });
  if (filters.status) chips.push({ label: `Status ${filters.status}`, clear: { status: undefined } });
  if (filters.model) chips.push({ label: `Model ${filters.model}`, clear: { model: undefined } });
  if (filters.key_id) chips.push({ label: `Key ${keyOf(filters.key_id)?.name ?? `#${filters.key_id}`}`, clear: { key_id: undefined } });
  if (filters.team_id) chips.push({ label: `Team ${teamOf(filters.team_id)?.name ?? `#${filters.team_id}`}`, clear: { team_id: undefined } });
  if (filters.window) chips.push({ label: `In the ${windowSpec[filters.window].label}`, clear: { window: undefined } });
  if (filters.since || filters.until) {
    const from = filters.since ? formatTimestamp(filters.since) : "the start";
    const to = filters.until ? formatTimestamp(filters.until + 1) : "now";
    chips.push({ label: `${from} to ${to}`, clear: { since: undefined, until: undefined } });
  }

  const columns: Array<Column<RequestLog>> = [
    {
      id: "time",
      header: "Time",
      className: "w-[84px] @4xl:w-32",
      cell: (log) => (
        <span title={formatFull(log.timestamp)} className="font-mono tabular-nums">
          {isToday(log.timestamp) || !log.timestamp ? null : <span className="hidden text-muted @4xl:inline">{formatDay(log.timestamp)} </span>}
          {formatClock(log.timestamp)}
        </span>
      ),
    },
    { id: "outcome", header: "Outcome", card: "head", className: "w-36", cell: (log) => <OutcomeBadge log={log} /> },
    { id: "model", header: "Model", cell: (log) => <Mono title={log.model}>{log.model || log.endpoint}</Mono> },
    { id: "key", header: "Key", cell: (log) => <span title={keyOf(log.key_id)?.name}>{keyOf(log.key_id)?.name ?? `#${log.key_id}`}</span> },
    {
      id: "upstream",
      header: "Upstream",
      className: "hidden @4xl:table-cell",
      cell: (log) =>
        log.upstream ? (
          <span>
            {log.upstream}
            {log.failovers ? <span className="text-warning"> · {plural(log.failovers, "failover")}</span> : null}
          </span>
        ) : (
          <span className="text-muted">{log.cache_status === "hit" ? "Cache" : "—"}</span>
        ),
    },
    { id: "latency", header: "Latency", card: "short", numeric: true, className: "w-20", cell: (log) => (hasLatency(log) ? formatMs(log.latency_ms) : "—") },
    { id: "tokens", header: "Tokens", card: "short", numeric: true, className: "w-[72px]", cell: (log) => (log.usage_known ? formatCompact(log.total_tokens) : "—") },
  ];

  const figures = [
    { label: "Requests", value: formatNumber(stats.total) },
    { label: "Reliability", value: stats.reliability === null ? "—" : formatPercent(stats.reliability) },
    { label: "Blocked", value: formatNumber(stats.counts.blocked) },
    { label: "Failed", value: formatNumber(stats.counts.failed) },
    { label: "P95", value: stats.p95 === null ? "—" : formatMs(stats.p95) },
    { label: "Tokens", value: formatCompact(stats.tokens) },
  ];

  return (
    <div className="flex flex-col gap-2 sm:h-full sm:min-h-[480px]">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <SearchInput
          aria-label="Search requests"
          placeholder="Search model, request ID, error"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          className="w-full sm:w-auto sm:min-w-52 sm:flex-[2]"
        />
        <FilterSelect
          label="Outcome"
          any="Any outcome"
          value={filters.outcome}
          options={OUTCOMES.map((value) => ({ value, label: outcomeLabels[value] }))}
          onChange={(value) => update({ outcome: value as LogFilters["outcome"] })}
        />
        <FilterSelect
          label="Status"
          any="Any status"
          value={filters.status}
          options={STATUS_CLASSES.map((value) => ({ value, label: value }))}
          onChange={(value) => update({ status: value as LogFilters["status"] })}
        />
        <FilterSelect
          label="Model"
          any="Any model"
          value={filters.model}
          options={models.map((value) => ({ value, label: value }))}
          onChange={(model) => update({ model })}
        />
        <FilterSelect
          label="Key"
          any="Any key"
          value={filters.key_id}
          options={keys.map((key) => ({ value: key.id, label: key.name }))}
          onChange={(value) => update({ key_id: value ? Number(value) : undefined })}
        />
        {isGlobalAdmin() || teams.length > 1 ? (
          <FilterSelect
            label="Team"
            any="Any team"
            value={filters.team_id}
            options={teams.map((team) => ({ value: team.id, label: team.name }))}
            onChange={(value) => update({ team_id: value ? Number(value) : undefined })}
          />
        ) : null}
        <FilterSelect
          label="Time"
          any="Any time"
          value={filters.window}
          options={WINDOWS.map((value) => ({ value, label: `Last ${value}` }))}
          onChange={(value) => update({ window: value as LogFilters["window"], since: undefined, until: undefined })}
        />
        <Button
          aria-pressed={Boolean(live)}
          onClick={() => update({ live: live ? undefined : true })}
          className={cn(live && "border-frost bg-frost/10 text-frost hover:bg-frost/20")}
        >
          {live && !inspecting ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          {live && inspecting ? "Live, paused" : "Live"}
        </Button>
      </div>

      {chips.length ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {chips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              aria-label={`Remove filter: ${chip.label}`}
              onClick={() => update(chip.clear)}
              className="inline-flex h-6 max-w-full items-center gap-1 rounded border border-frost/30 bg-frost/10 px-1.5 text-meta hover:bg-frost/20"
            >
              <span className="truncate">{chip.label}</span>
              <X className="size-3 shrink-0" aria-hidden="true" />
            </button>
          ))}
          <Button size="sm" variant="ghost" className="h-6" onClick={() => update(NO_FILTERS)}>
            Reset filters
          </Button>
        </div>
      ) : null}

      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 rounded-md border border-border bg-surface px-3 py-1.5">
        <dl className="flex flex-wrap gap-x-5 gap-y-1">
          {figures.map((figure) => (
            <div key={figure.label}>
              <dt className="text-meta text-muted">{figure.label}</dt>{" "}
              <dd className="font-semibold tabular-nums">{summaryPending ? "…" : figure.value}</dd>
            </div>
          ))}
        </dl>
        {firstPage ? (
          firstPage.limit > 0 ? (
            <Badge>Last {formatNumber(firstPage.limit)} retained requests</Badge>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <StorageBadge info={storageInfo} />
              <Badge>{formatNumber(firstPage.retained)} retained</Badge>
            </div>
          )
        ) : null}
        <div className="min-w-40 flex-1">
          <OutcomeChart buckets={chartBuckets} filters={filters} height={40} compact />
        </div>
      </div>

      {live && inspecting && fresh > 0 ? (
        <Button className="shrink-0 border-frost bg-frost/10 text-frost hover:bg-frost/20" onClick={close}>
          {fresh >= 50 ? "50+ new requests" : plural(fresh, "new request")} — Resume
        </Button>
      ) : null}

      <div className="flex min-h-0 flex-1 gap-3">
        <DataTable
          label="Requests"
          className={cn("flex-1 sm:overflow-y-auto", tableQuery.isPlaceholderData && "opacity-60")}
          columns={columns}
          rows={rows}
          rowKey={(log) => log.id}
          rowLabel={(log) => `request ${log.request_id || log.id}`}
          selected={selectedId}
          onRowClick={(log) => update({ log: log.id }, inspecting)}
          loading={tableQuery.isPending}
          error={tableQuery.error}
          onRetry={() => void tableQuery.refetch()}
          summary={`Showing ${formatNumber(rows.length)} of ${formatNumber(totalMatched)}, newest first`}
          more={{ available: hasNextPage, loading: isFetchingNextPage, load: () => void fetchNextPage() }}
          empty={
            filtered ? (
              <EmptyState
                title="No requests match these filters"
                description={`${plural(totalRetained, "request")} retained in total.`}
                action={<Button onClick={() => update(NO_FILTERS)}>Reset filters</Button>}
              />
            ) : (
              <EmptyState
                title="No requests yet"
                description="Requests appear here as soon as a virtual key is used."
                action={
                  <Link to="/playground" className={buttonClass("primary")}>
                    Send one from the Playground
                  </Link>
                }
              />
            )
          }
        />
        <InspectorDrawer
          docked
          open={inspecting}
          onClose={close}
          title={selected?.request_id || `Request #${selectedId}`}
          subtitle={selected ? formatFull(selected.timestamp) : null}
          actions={selected ? <CopyButton text={selected.request_id || String(selected.id)} label="Request ID" size="icon" variant="ghost" /> : null}
        >
          <div data-log-inspector>
            {selected ? (
              <LogInspector log={selected} apiKey={keyOf(selected.key_id)} team={teamOf(selected.team_id)} />
            ) : detail.error ? (
              detail.error instanceof Error && "status" in detail.error && detail.error.status === 404 ? (
                <EmptyState title="This request is not available" description="It may have aged out of the retained history, or belong to a key you cannot see." />
              ) : (
                <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
              )
            ) : (
              <p role="status" className="py-8 text-center text-muted">Loading request…</p>
            )}
          </div>
        </InspectorDrawer>
      </div>
    </div>
  );
}
