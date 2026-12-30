import { nowSecs } from "./utils";
import type { RequestLog, VirtualKey, WindowId } from "../types";

export type Outcome = "served" | "blocked" | "failed" | "cancelled" | "error";

export const OUTCOMES: Outcome[] = ["served", "blocked", "failed", "cancelled", "error"];

export const outcomeLabels: Record<Outcome, string> = {
  served: "Served",
  blocked: "Blocked",
  failed: "Upstream failed",
  cancelled: "Cancelled",
  error: "Error",
};

// The gateway outcome decides, so an upstream 429 is a failure and never a policy
// block. Imported records without an outcome fall back to their HTTP status.
export function outcomeOf(log: Pick<RequestLog, "outcome" | "status">): Outcome {
  switch (log.outcome) {
    case "ok":
      return "served";
    case "forbidden":
    case "rate_limited":
      return "blocked";
    case "upstream_error":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "error":
      return "error";
  }
  if (log.status >= 500) return "failed";
  if (log.status === 403 || log.status === 429) return "blocked";
  return log.status >= 400 ? "error" : "served";
}

export function hasLatency(log: RequestLog): boolean {
  return log.metadata_version > 0 && outcomeOf(log) !== "blocked";
}

export const WINDOWS: WindowId[] = ["1h", "24h", "7d", "30d", "90d", "365d"];

export const windowSpec: Record<WindowId, { step: number; count: number; label: string }> = {
  "1h": { step: 60, count: 60, label: "last hour" },
  "24h": { step: 3600, count: 24, label: "last 24 hours" },
  "7d": { step: 21600, count: 28, label: "last 7 days" },
  "30d": { step: 86400, count: 30, label: "last 30 days" },
  "90d": { step: 86400, count: 90, label: "last 90 days" },
  "365d": { step: 86400, count: 365, label: "last 12 months" },
};

export function windowStart(window: WindowId): number {
  const { step, count } = windowSpec[window];
  return nowSecs() - step * count + 1;
}

export type StatusClass = "2xx" | "4xx" | "5xx";
export const STATUS_CLASSES: StatusClass[] = ["2xx", "4xx", "5xx"];

export interface LogFilters {
  search?: string;
  outcome?: Outcome;
  status?: StatusClass;
  model?: string;
  key_id?: number;
  team_id?: number;
  window?: WindowId;
  since?: number;
  until?: number;
}

// Outcome and status classes span several exact server values, so they are matched here.
export function matchesClass(log: RequestLog, f: LogFilters): boolean {
  return (
    (!f.outcome || outcomeOf(log) === f.outcome) && (!f.status || Math.floor(log.status / 100) === Number(f.status[0]))
  );
}

export function logRange(f: LogFilters): { since: number; until: number } {
  return {
    since: f.since ?? (f.window ? windowStart(f.window) : 0),
    until: f.until ?? Number.POSITIVE_INFINITY,
  };
}

// Mirrors the server's log filter so summaries agree with the paged table.
export function filterLogs(logs: RequestLog[], f: LogFilters): RequestLog[] {
  const { since, until } = logRange(f);
  const search = f.search?.toLowerCase();
  return logs.filter(
    (log) =>
      log.timestamp >= since &&
      log.timestamp <= until &&
      (!f.model || log.model === f.model) &&
      (!f.key_id || log.key_id === f.key_id) &&
      (!f.team_id || log.team_id === f.team_id) &&
      matchesClass(log, f) &&
      (!search || JSON.stringify(log).toLowerCase().includes(search)),
  );
}

// Nearest-rank percentile, matching the gateway's own summary.
export function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil((sorted.length * p) / 100) - 1)];
}

export interface LogSummary {
  total: number;
  counts: Record<Outcome, number>;
  tokens: number;
  p50: number | null;
  p95: number | null;
  /** Served share of the requests that reached an upstream, or null without any. */
  reliability: number | null;
}

export function summarize(logs: RequestLog[]): LogSummary {
  const counts: Record<Outcome, number> = { served: 0, blocked: 0, failed: 0, cancelled: 0, error: 0 };
  const latencies: number[] = [];
  let tokens = 0;
  for (const log of logs) {
    counts[outcomeOf(log)] += 1;
    tokens += log.total_tokens;
    if (hasLatency(log)) latencies.push(log.latency_ms);
  }
  latencies.sort((a, b) => a - b);
  const attempted = counts.served + counts.failed;
  return {
    total: logs.length,
    counts,
    tokens,
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    reliability: attempted ? counts.served / attempted : null,
  };
}

export interface LogBucket extends LogSummary {
  start: number;
  end: number;
}

export function bucketLogs(logs: RequestLog[], start: number, step: number, count: number): LogBucket[] {
  const groups: RequestLog[][] = Array.from({ length: count }, () => []);
  for (const log of logs) {
    const at = Math.floor((log.timestamp - start) / step);
    if (at >= 0 && at < count) groups[at].push(log);
  }
  return groups.map((group, i) => ({ ...summarize(group), start: start + i * step, end: start + (i + 1) * step - 1 }));
}

const NICE_STEPS = [1, 5, 10, 30, 60, 300, 600, 1800, 3600, 10800, 21600, 43200, 86400, 604800];

// Buckets a filtered set over its own time range when no fixed window applies.
export function bucketRange(logs: RequestLog[], f: LogFilters, target = 48): LogBucket[] {
  const dated = logs.filter((log) => log.timestamp > 0);
  const range = logRange(f);
  if (!dated.length) return [];
  const first = range.since || Math.min(...dated.map((log) => log.timestamp));
  const last = Number.isFinite(range.until) ? range.until : f.window ? nowSecs() : Math.max(...dated.map((l) => l.timestamp));
  const span = Math.max(last - first + 1, 1);
  const step = NICE_STEPS.find((s) => span / s <= target) ?? Math.ceil(span / target);
  const start = range.since ? first : Math.floor(first / step) * step;
  return bucketLogs(dated, start, step, Math.max(1, Math.ceil((last - start + 1) / step)));
}

export type KeyStatus = "active" | "expired" | "revoked";

export function keyStatus(key: VirtualKey): KeyStatus {
  if (key.revoked) return "revoked";
  return key.expires_at && key.expires_at <= nowSecs() ? "expired" : "active";
}

export type QuotaTone = "frost" | "amber" | "blood";

export function quotaTone(ratio: number): QuotaTone {
  if (ratio >= 0.9) return "blood";
  return ratio >= 0.75 ? "amber" : "frost";
}

/** Highest share used across a key's request, token and RPM limits. Zero when unlimited. */
export function keyPressure(key: VirtualKey): number {
  const ratio = (used: number, cap: number) => (cap > 0 ? used / cap : 0);
  return Math.max(
    ratio(key.requests, key.max_requests),
    ratio(key.total_tokens, key.max_tokens),
    ratio(key.rpm_used, key.rpm_limit),
  );
}

export function isMcpGrant(model: string): boolean {
  return model.startsWith("mcp:");
}

// A key can call a configured model only when its team allows it and its own list does too.
export function callableModels(configured: string[], teamModels: string[], keyModels: string[]): string[] {
  return configured.filter(
    (model) => !isMcpGrant(model) && teamModels.includes(model) && (!keyModels.length || keyModels.includes(model)),
  );
}
