import type { JSX, ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowDown, EyeOff } from "lucide-react";
import { CodeBlock } from "@/components/Snippets";
import { Badge, Mono, OutcomeBadge } from "@/components/ui/badge";
import { Facts } from "@/components/ui/feedback";
import { hasLatency, outcomeLabels, outcomeOf } from "@/lib/metrics";
import { useProviders } from "@/lib/queries";
import { logCurl } from "@/lib/snippets";
import { cn, formatFull, formatMs, formatNumber, plural } from "@/lib/utils";
import type { RequestLog, Team, VirtualKey } from "@/types";

const linkClass = "font-medium text-frost underline-offset-2 hover:underline";

function blockReason(log: RequestLog): ReactNode {
  switch (log.error_code) {
    case "model_not_allowed":
      return <>model <Mono>{log.model}</Mono> is not permitted for this key</>;
    case "mcp_forbidden":
      return "this key has no grant for the MCP server";
    case "rpm_exceeded":
      return "the key passed its requests-per-minute limit";
    case "request_budget_exceeded":
      return "the key has used its whole request budget";
    case "token_budget_exceeded":
      return "the key has used its whole token budget";
    default:
      return log.error_code ? <Mono>{log.error_code}</Mono> : "the request was not permitted";
  }
}

function Verdict({ log }: { log: RequestLog }): JSX.Element {
  const outcome = outcomeOf(log);
  const failovers = log.failovers > 0 ? ` after ${plural(log.failovers, "failover")}` : "";
  const took = hasLatency(log) ? ` in ${formatMs(log.latency_ms)}` : "";
  const tone = {
    served: "border-success/30 bg-success/10",
    blocked: "border-warning/35 bg-warning/10",
    failed: "border-danger/35 bg-danger/10",
    cancelled: "border-border bg-hover/50",
    error: "border-warning/35 bg-warning/10",
  }[outcome];

  let text: ReactNode;
  if (outcome === "served") {
    const tokens = log.usage_known ? ` · ${plural(log.total_tokens, "token")}` : "";
    text =
      log.cache_status === "hit" ? (
        <>Served from cache{took}{tokens}</>
      ) : (
        <>
          Served
          {log.upstream ? <> via <Mono>{log.upstream}</Mono></> : null}
          {log.upstream_model ? <> (<Mono>{log.upstream_model}</Mono>)</> : null}
          {failovers}{took}{tokens}
        </>
      );
  } else if (outcome === "blocked") {
    text = (
      <>
        Blocked by policy (<Mono>{log.status}</Mono>){failovers}: {blockReason(log)}.{" "}
        <Link to="/keys" search={{ key: log.key_id }} className={linkClass}>
          Review the key
        </Link>
        {log.error_code === "model_not_allowed" || log.error_code === "mcp_forbidden" ? (
          <>
            {" or "}
            <Link to="/teams" search={{ team: log.team_id }} className={linkClass}>
              its team
            </Link>
          </>
        ) : null}
      </>
    );
  } else if (outcome === "failed") {
    text = (
      <>
        Upstream failed (<Mono>{log.status}</Mono>)
        {failovers || (log.attempts ? ` after ${plural(log.attempts, "attempt")}` : "")}
        {took}
      </>
    );
  } else if (outcome === "cancelled") {
    text = <>The client disconnected{took ? ` after ${formatMs(log.latency_ms)}` : ""}, before the response finished{failovers && ` and${failovers}`}</>;
  } else {
    text = <>The request could not be processed (<Mono>{log.error_code || log.status}</Mono>){failovers}</>;
  }
  return <p className={cn("rounded-md border px-3 py-2 text-body", tone)}>{text}</p>;
}

interface Step {
  title: string;
  detail: ReactNode;
  badge?: ReactNode;
  tone?: "danger" | "warn" | "good";
}

function RoutePath({ log, apiKey }: { log: RequestLog; apiKey: VirtualKey | undefined }): JSX.Element {
  const outcome = outcomeOf(log);
  const steps: Step[] = [
    { title: "Client", detail: <>{apiKey?.name ?? `Key #${log.key_id}`} {apiKey?.key_prefix ? <Mono className="text-muted">{apiKey.key_prefix}…</Mono> : null}</> },
    {
      title: "Bloodfrost",
      detail: <Mono>{log.model || log.endpoint}</Mono>,
      badge: outcome === "blocked" ? <Badge variant="warn">Stopped here</Badge> : null,
      tone: outcome === "blocked" ? "warn" : undefined,
    },
  ];
  if (log.failovers > 0) {
    steps.push({
      title: plural(log.failovers, "earlier target"),
      detail: "Did not answer, so the route moved on",
      badge: <Badge variant="warn">{plural(log.failovers, "failover")}</Badge>,
      tone: "warn",
    });
  }
  if (log.cache_status === "hit") {
    steps.push({ title: "Response cache", detail: "No upstream call was made", badge: <Badge variant="frost">Hit</Badge>, tone: "good" });
  } else if (log.upstream) {
    steps.push({
      title: log.upstream,
      detail: <Mono>{log.upstream_model || log.provider}</Mono>,
      badge: log.attempts ? <Badge>{log.attempts === 1 ? "1st attempt" : `Attempt ${log.attempts}`}</Badge> : null,
      tone: outcome === "failed" ? "danger" : outcome === "served" ? "good" : undefined,
    });
  } else if (outcome !== "blocked") {
    steps.push({ title: "Upstream", detail: log.metadata_version ? "No target answered" : "Not recorded for this request" });
  }
  const dot = { danger: "border-danger bg-danger", warn: "border-warning bg-warning", good: "border-success bg-success" };
  return (
    <ol>
      {steps.map((step, i) => (
        <li key={step.title + i}>
          {i ? <ArrowDown className="my-0.5 ml-[11px] size-3.5 text-muted" aria-hidden="true" /> : null}
          <div className="flex items-center gap-2.5 rounded-md border border-border bg-canvas px-3 py-1.5">
            <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full border", step.tone ? dot[step.tone] : "border-control")} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-table font-medium">{step.title}</div>
              <div className="truncate text-meta text-muted">{step.detail}</div>
            </div>
            {step.badge}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section>
      <h3 className="mb-1.5 text-table font-semibold">{title}</h3>
      {children}
    </section>
  );
}

export function LogInspector({
  log,
  apiKey,
  team,
}: {
  log: RequestLog;
  apiKey: VirtualKey | undefined;
  team: Team | undefined;
}): JSX.Element {
  const zeroLog = useProviders().data?.zero_log;
  const tokens = (n: number) => (log.usage_known ? formatNumber(n) : "Not reported");
  return (
    <div className="space-y-4">
      <Verdict log={log} />
      <Section title="Route taken">
        <RoutePath log={log} apiKey={apiKey} />
      </Section>
      <Facts
        items={[
          { label: "HTTP status", value: log.status, mono: true },
          { label: "Outcome", value: <span title={outcomeLabels[outcomeOf(log)]}><OutcomeBadge log={log} code={false} /></span> },
          { label: "Latency", value: hasLatency(log) ? formatMs(log.latency_ms) : "Not measured", mono: true },
          { label: "Response type", value: log.stream ? "SSE stream" : "JSON" },
          { label: "Prompt tokens", value: tokens(log.prompt_tokens), mono: true },
          { label: "Completion tokens", value: tokens(log.completion_tokens), mono: true },
          { label: "Total tokens", value: tokens(log.total_tokens), mono: true },
          { label: "Cache", value: { hit: "Hit", miss: "Miss", bypass: "Bypassed" }[log.cache_status] ?? "Not recorded" },
          { label: "Endpoint", value: log.endpoint || "Not recorded", mono: true },
          { label: "Provider", value: log.provider || "Not recorded", mono: true },
          { label: "Requested model", value: log.model || "Not recorded", mono: true },
          { label: "Canonical model", value: log.canonical_model || "Not recorded", mono: true },
          { label: "Upstream model", value: log.upstream_model || "Not recorded", mono: true },
          { label: "Team", value: team?.name ?? `#${log.team_id}` },
          { label: "Time", value: formatFull(log.timestamp) },
        ]}
      />
      <div className="flex gap-2.5 rounded-md border border-border bg-canvas px-3 py-2 text-table">
        <EyeOff className="mt-0.5 size-4 shrink-0 text-frost" aria-hidden="true" />
        <p>
          <span className="font-medium">Prompt and response bodies are not stored.</span>{" "}
          <span className="text-muted">Only metadata is kept{zeroLog ? " (zero-log mode)" : ""}.</span>
        </p>
      </div>
      <Section title="Send a similar request">
        <CodeBlock label="cURL template" code={logCurl(log.endpoint, log.model, log.stream)} />
      </Section>
    </div>
  );
}
