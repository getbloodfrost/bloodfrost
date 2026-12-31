import { ArrowRight } from "lucide-react";
import { Mono } from "@/components/ui/badge";
import { plural } from "@/lib/utils";
import type { RouteInfo, RouteRule } from "@/types";

function TargetList({ targets }: Pick<RouteInfo, "targets">) {
  const weighted = targets.some((target) => target.weight);
  return (
    <ol className="flex flex-wrap items-center gap-1.5">
      {targets.map(({ upstream, model, weight }, i) => (
        <li key={i} className="flex min-w-0 items-center gap-1.5">
          {i && !weighted ? <ArrowRight className="size-3.5 shrink-0 text-muted" aria-hidden="true" /> : null}
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded border border-border bg-canvas px-1.5 py-0.5 text-meta">
            <span className="shrink-0 tabular-nums text-frost">
              {weighted ? (weight ? `Weight ${weight}` : "Fallback only") : `${i + 1}.`}
            </span>
            <span className="truncate">{upstream}</span>
            <span className="text-muted">/</span>
            <Mono className="truncate">{model}</Mono>
          </span>
        </li>
      ))}
    </ol>
  );
}

function condition(when: RouteRule["when"]) {
  return [
    when.team_id && `Team #${when.team_id}`,
    when.key_id && `Key #${when.key_id}`,
    when.path,
    when.stream == null ? "" : when.stream ? "Streaming" : "Non-streaming",
    when.min_body_bytes && `At least ${when.min_body_bytes} bytes`,
    when.max_body_bytes && `Up to ${when.max_body_bytes} bytes`,
    when.header && `${when.header} ${when.equals ? "matches configured value" : "present"}`,
  ].filter(Boolean).join(" · ");
}

export function RouteTargets({ route }: { route: RouteInfo }) {
  return (
    <>
      <TargetList targets={route.targets} />
      {route.rules?.length ? (
        <details className="mt-1.5 text-meta">
          <summary className="cursor-pointer text-frost">{plural(route.rules.length, "routing rule")} · first match wins</summary>
          {route.rules.map(({ when, targets }, index) => (
            <div key={index} className="mt-2 space-y-1">
              <div className="break-words text-muted">{index + 1}. {condition(when)}</div>
              <TargetList targets={targets} />
            </div>
          ))}
        </details>
      ) : null}
    </>
  );
}
