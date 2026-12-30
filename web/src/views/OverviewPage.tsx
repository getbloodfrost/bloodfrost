import { useEffect, useState, type JSX, type ReactNode } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Check, Mail, Plus, X } from "lucide-react";
import { dimensionToDonutSlices, modelToDimension } from "@/components/AnalyticsCharts";
import { CreateKeyDialog, SecretRevealDialog } from "@/components/KeyForms";
import { MetricStrip, OutcomeChart, ScopeBadge } from "@/components/Metrics";
import { Mono, OutcomeBadge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardContent, CardHeader, SectionHeader } from "@/components/ui/card";
import { DonutChart } from "@/components/ui/charts";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState, ErrorState, Quota, Skeleton } from "@/components/ui/feedback";
import { Segmented } from "@/components/ui/tabs";
import { useAuth } from "@/lib/auth";
import { hasLatency, keyPressure, keyStatus, WINDOWS, windowSpec, type LogBucket, type Outcome } from "@/lib/metrics";
import { useHealthMutation, useHealthResults, useKeys, useProviders, useRecentLogs, useTeams, useTimeseries } from "@/lib/queries";
import { cn, formatClock, formatCompact, formatFull, formatMs, formatNumber, formatPercent, plural, readLocal, writeLocal } from "@/lib/utils";
import type { KeySecretResponse, WindowId } from "@/types";
import { InviteUserDialog } from "@/views/UsersInvitesPage";

const route = getRouteApi("/");

type SetupState = "" | "active" | "done";

function setupKey(userId: number | undefined): string {
  return `bf_setup_${userId ?? 0}`;
}

function SetupChecklist({ onCreateKey }: { onCreateKey: () => void }): JSX.Element | null {
  const { user } = useAuth();
  const providers = useProviders().data;
  const teams = useTeams().data;
  const keys = useKeys().data;
  const servedLogs = useRecentLogs({ limit: 1, outcome: "served" }).data;
  const health = useHealthResults();
  const probe = useHealthMutation();
  const [state, setState] = useState<SetupState>(() => readLocal(setupKey(user?.id)) as SetupState);

  const ready = Boolean(providers && teams && keys && servedLogs);
  const served = (servedLogs?.total_matched ?? 0) > 0;
  const fresh = ready && (!teams?.length || !keys?.some((key) => keyStatus(key) === "active") || !served);
  const save = (next: SetupState) => {
    writeLocal(setupKey(user?.id), next);
    setState(next);
  };
  useEffect(() => {
    if (fresh && state === "") save("active");
  });

  if (!ready || state === "done" || (!fresh && state !== "active")) return null;

  const checks = Object.values(health);
  const reachable = served || checks.some((check) => check.status === "reachable");
  const failed = !reachable && checks.length > 0;
  const steps: Array<{ label: string; done: boolean; note?: string; action?: ReactNode }> = [
    {
      label: "Reach an upstream",
      done: reachable,
      note: failed ? "No upstream answered. Check its address on Models & Providers." : undefined,
      action: (
        <Button size="sm" disabled={probe.isPending} onClick={() => probe.mutate("all")}>
          {probe.isPending ? "Testing…" : failed ? "Test again" : "Test connection"}
        </Button>
      ),
    },
    {
      label: "Create a team",
      done: Boolean(teams?.length),
      action: (
        <Link to="/teams" search={{ create: true }} className={buttonClass("secondary", "sm")}>
          Create team
        </Link>
      ),
    },
    {
      label: "Create a virtual key",
      done: Boolean(keys?.length),
      action: teams?.length ? (
        <Button size="sm" onClick={onCreateKey}>
          Create key
        </Button>
      ) : null,
    },
    {
      label: "Send a request",
      done: served,
      action: keys?.length ? (
        <Link to="/playground" className={buttonClass("secondary", "sm")}>
          Open Playground
        </Link>
      ) : null,
    },
    {
      label: "Find it in the logs",
      done: false,
      action: servedLogs?.logs.length ? (
        <Link to="/logs" search={{ log: servedLogs.logs[0].id }} onClick={() => save("done")} className={buttonClass("secondary", "sm")}>
          Open logs
        </Link>
      ) : null,
    },
  ];
  const next = steps.findIndex((step) => !step.done);

  return (
    <Card>
      <CardHeader
        title="Set up your gateway"
        description={`${steps.filter((step) => step.done).length} of ${steps.length} done`}
        actions={
          <Button variant="ghost" size="icon" aria-label="Dismiss setup checklist" onClick={() => save("done")}>
            <X aria-hidden="true" />
          </Button>
        }
      />
      <ol className="grid gap-px bg-border sm:grid-cols-2 lg:grid-cols-5">
        {steps.map((step, i) => (
          <li key={step.label} aria-current={i === next ? "step" : undefined} className="flex flex-col gap-1.5 bg-surface px-4 py-2.5 last:rounded-br-md first:rounded-bl-md">
            <span className="flex items-center gap-2 text-table font-medium">
              <span
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-full border text-meta",
                  step.done ? "border-frost bg-frost/15 text-frost" : i === next ? "border-frost text-frost" : "border-border text-muted",
                )}
              >
                {step.done ? <Check className="size-3" aria-label="Done" /> : i + 1}
              </span>
              <span className={step.done ? "text-muted" : undefined}>{step.label}</span>
            </span>
            {step.done ? null : (
              <>
                {step.note ? <span className="text-meta text-muted">{step.note}</span> : null}
                {step.action ? <span>{step.action}</span> : null}
              </>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function mapGatewayOutcome(raw: string): Outcome {
  switch (raw) {
    case "ok":
    case "":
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

export function OverviewPage(): JSX.Element {
  const { isGlobalAdmin } = useAuth();
  const admin = isGlobalAdmin();
  const navigate = useNavigate();
  const window: WindowId = route.useSearch().window ?? "24h";
  const seriesQuery = useTimeseries({ window, group_by: "outcome", top: 12, model_view: "canonical" });
  const logsQuery = useRecentLogs({ limit: 8 });
  const keysQuery = useKeys({ live: true });
  const [createOpen, setCreateOpen] = useState(false);
  const [tokenDimension, setTokenDimension] = useState<"models" | "teams" | "keys">("models");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [secret, setSecret] = useState<KeySecretResponse | null>(null);

  const series = seriesQuery.data;
  const recentLogs = logsQuery.data?.logs ?? [];
  const keys = keysQuery.data ?? [];
  const keyName = new Map(keys.map((key) => [key.id, key.name]));
  const { label } = windowSpec[window];
  const step = series?.bucket_seconds ?? windowSpec[window].step;
  // Derive outcome counts and buckets directly from the rollup-backed timeseries so
  // high-volume gateways never truncate Overview metrics at the 5,000-log retention cap.
  const outcomeCounts: Record<Outcome, number> = { served: 0, blocked: 0, failed: 0, cancelled: 0, error: 0 };
  for (const item of series?.by_outcome ?? []) {
    outcomeCounts[mapGatewayOutcome(item.key || item.label)] += item.requests;
  }
  const attempted = outcomeCounts.served + outcomeCounts.failed;
  const stats = {
    counts: outcomeCounts,
    reliability: attempted ? outcomeCounts.served / attempted : null,
  };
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
  const summary = series?.summary;
  const sampled = series?.buckets.some((bucket) => bucket.latency_samples > 0);
  const loading = seriesQuery.isPending;
  const show = (value: string) => (loading ? <Skeleton className="my-1.5 w-14" /> : value);

  const tokenItems =
    tokenDimension === "models"
      ? (series?.by_model ?? []).map(modelToDimension)
      : tokenDimension === "teams"
        ? (series?.by_team ?? [])
        : (series?.by_key ?? []);
  const tokenSlices = dimensionToDonutSlices(tokenItems, "tokens", 5);
  const pressed = keys
    .filter((key) => keyStatus(key) === "active" && keyPressure(key) >= 0.75)
    .sort((a, b) => keyPressure(b) - keyPressure(a));
  const failure = seriesQuery.error ?? logsQuery.error;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Time window"
          value={window}
          options={WINDOWS.map((value) => ({ value, label: value }))}
          onChange={(value) => void navigate({ to: "/", search: { window: value }, replace: true })}
        />
        <ScopeBadge series={series} />
        <span className="flex-1" />
        {admin ? (
          <Button onClick={() => setInviteOpen(true)}>
            <Mail aria-hidden="true" />
            Invite user
          </Button>
        ) : null}
        <Button variant="primary" onClick={() => setCreateOpen(true)}>
          <Plus aria-hidden="true" />
          Create key
        </Button>
      </div>

      {admin ? <SetupChecklist onCreateKey={() => setCreateOpen(true)} /> : null}

      {failure ? (
        <Card>
          <ErrorState
            error={failure}
            onRetry={() => {
              void seriesQuery.refetch();
              void logsQuery.refetch();
            }}
          />
        </Card>
      ) : (
        <>
          <MetricStrip
            metrics={[
              { label: "Requests", value: show(formatNumber(summary?.requests ?? 0)), note: label },
              {
                label: "Upstream reliability",
                value: show(stats.reliability === null ? "—" : formatPercent(stats.reliability)),
                note: stats.reliability === null ? "No upstream calls" : plural(stats.counts.failed, "upstream failure"),
                tone: stats.counts.failed && (stats.reliability ?? 1) < 0.95 ? "danger" : undefined,
              },
              { label: "Policy blocks", value: show(formatNumber(stats.counts.blocked)), note: "403 and 429, not failures" },
              {
                label: "P95 latency",
                value: show(sampled && summary ? formatMs(summary.latency_p95_ms) : "—"),
                note: sampled && summary ? `P50 ${formatMs(summary.latency_p50_ms)}` : "No samples",
              },
              {
                label: "Total tokens",
                value: show(formatCompact(summary?.total_tokens ?? 0)),
                note: `${formatCompact(summary?.prompt_tokens ?? 0)} prompt · ${formatCompact(summary?.completion_tokens ?? 0)} completion`,
              },
            ]}
          />

          <div className="grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Card>
              <CardHeader title="Requests by outcome" description="Select a bar to open its requests" />
              <CardContent>
                <OutcomeChart buckets={buckets} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader
                title={`Tokens by ${tokenDimension === "models" ? "model" : tokenDimension === "teams" ? "team" : "key"}`}
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    <Segmented
                      label="Token breakdown"
                      value={tokenDimension}
                      options={[
                        { value: "models", label: "Models" },
                        { value: "teams", label: "Teams" },
                        { value: "keys", label: "Keys" },
                      ]}
                      onChange={setTokenDimension}
                    />
                    <Link to="/analytics" search={{ window }} className="text-table text-frost hover:underline">
                      Analytics
                    </Link>
                  </div>
                }
              />
              <CardContent className="p-3">
                <DonutChart
                  label={`Tokens by ${tokenDimension}`}
                  slices={tokenSlices}
                  format={formatCompact}
                  size={132}
                  maxLegend={6}
                  empty="No token usage in this window"
                  onSelect={(slice) => {
                    const item = tokenItems.find((candidate) => (candidate.key || String(candidate.id) || candidate.label) === slice.id);
                    if (!item || slice.isOther) return;
                    if (tokenDimension === "models") {
                      void navigate({ to: "/analytics", search: { window, tab: "overview", model: item.key || undefined } });
                    } else if (tokenDimension === "teams") {
                      void navigate({ to: "/analytics", search: { window, tab: "teams", team_id: item.id } });
                    } else {
                      void navigate({ to: "/analytics", search: { window, tab: "keys", key_id: item.id } });
                    }
                  }}
                />
              </CardContent>
            </Card>
          </div>
        </>
      )}

      <div className="grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="min-w-0">
          <SectionHeader
            title="Recent requests"
            actions={
              <Link to="/logs" className="text-table text-frost hover:underline">
                All logs
              </Link>
            }
          />
          <DataTable
            label="Recent requests"
            rows={recentLogs}
            rowKey={(log) => log.id}
            rowLabel={(log) => `request ${log.request_id || log.id}`}
            onRowClick={(log) => void navigate({ to: "/logs", search: { log: log.id } })}
            loading={logsQuery.isPending}
            error={logsQuery.error}
            empty={
              <EmptyState
                title="No requests yet"
                description="Send one from the Playground or point an OpenAI client at this gateway."
                action={
                  <Link to="/playground" className={buttonClass()}>
                    Open Playground
                  </Link>
                }
              />
            }
            columns={[
              { id: "time", header: "Time", className: "w-24", cell: (log) => <span title={formatFull(log.timestamp)} className="font-mono tabular-nums">{formatClock(log.timestamp)}</span> },
              { id: "outcome", header: "Outcome", card: "head", className: "w-36", cell: (log) => <OutcomeBadge log={log} /> },
              { id: "model", header: "Model", cell: (log) => <Mono>{log.model || log.endpoint}</Mono> },
              { id: "key", header: "Key", className: "hidden @2xl:table-cell", cell: (log) => keyName.get(log.key_id) ?? `#${log.key_id}` },
              { id: "latency", header: "Latency", card: "short", numeric: true, className: "w-24", cell: (log) => (hasLatency(log) ? formatMs(log.latency_ms) : "—") },
              { id: "tokens", header: "Tokens", card: "short", numeric: true, className: "w-20", cell: (log) => (log.usage_known ? formatCompact(log.total_tokens) : "—") },
            ]}
          />
        </section>
        <section className="min-w-0">
          <SectionHeader
            title="Keys nearing limits"
            actions={
              <Link to="/keys" className="text-table text-frost hover:underline">
                All keys
              </Link>
            }
          />
          <Card>
            {pressed.length ? (
              <ul className="divide-y divide-border">
                {pressed.slice(0, 5).map((key) => (
                  <li key={key.id}>
                    <Link to="/keys" search={{ key: key.id }} className="block px-4 py-2.5 hover:bg-hover/50">
                      <span className="mb-1 flex justify-between gap-2">
                        <span className="truncate font-medium">{key.name}</span>
                        <Mono className="text-muted">{key.key_prefix}</Mono>
                      </span>
                      <span className="grid gap-1.5">
                        {key.max_requests && key.requests / key.max_requests >= 0.75 ? <Quota used={key.requests} cap={key.max_requests} unit="requests" showUnit /> : null}
                        {key.max_tokens && key.total_tokens / key.max_tokens >= 0.75 ? <Quota used={key.total_tokens} cap={key.max_tokens} unit="tokens" showUnit /> : null}
                        {key.rpm_limit && key.rpm_used / key.rpm_limit >= 0.75 ? <Quota used={key.rpm_used} cap={key.rpm_limit} unit="requests this minute" showUnit /> : null}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                title={keys.length ? "All keys are below 75%" : "No keys yet"}
                description={keys.length ? "Keys appear here before they run into a budget or rate limit." : "Create a key to start tracking its limits."}
              />
            )}
          </Card>
        </section>
      </div>

      <CreateKeyDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={setSecret} />
      <SecretRevealDialog secret={secret} onClose={() => setSecret(null)} />
      {admin ? <InviteUserDialog open={inviteOpen} onOpenChange={setInviteOpen} /> : null}
    </div>
  );
}
