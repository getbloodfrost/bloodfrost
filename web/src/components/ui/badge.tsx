import type * as React from "react";
import type { JSX } from "react";
import { Ban, Check, CircleSlash, TriangleAlert, X } from "lucide-react";
import { outcomeLabels, outcomeOf, type KeyStatus, type Outcome } from "../../lib/metrics";
import { cn } from "../../lib/utils";
import type { RequestLog, UserRole } from "../../types";

export type BadgeVariant = "muted" | "frost" | "success" | "warn" | "danger";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

const variants: Record<BadgeVariant, string> = {
  muted: "border-border bg-hover/60 text-muted",
  frost: "border-frost/30 bg-frost/10 text-frost",
  success: "border-success/30 bg-success/10 text-success",
  warn: "border-warning/35 bg-warning/10 text-warning",
  danger: "border-danger/35 bg-danger/10 text-danger",
};

export function Badge({ variant = "muted", className, ...props }: BadgeProps): JSX.Element {
  return (
    <span
      className={cn(
        "inline-flex h-5 max-w-full items-center gap-1 whitespace-nowrap rounded border px-1.5 text-meta font-medium [&_svg]:size-3 [&_svg]:shrink-0",
        variants[variant],
        className,
      )}
      {...props}
    />
  );
}

const outcomeStyle: Record<Outcome, { variant: BadgeVariant; icon: typeof Check }> = {
  served: { variant: "success", icon: Check },
  blocked: { variant: "warn", icon: Ban },
  failed: { variant: "danger", icon: X },
  cancelled: { variant: "muted", icon: CircleSlash },
  error: { variant: "warn", icon: TriangleAlert },
};

export function OutcomeBadge({ log, code = true }: { log: RequestLog; code?: boolean }): JSX.Element {
  const outcome = outcomeOf(log);
  const { variant, icon: Icon } = outcomeStyle[outcome];
  return (
    <Badge variant={variant}>
      <Icon aria-hidden="true" />
      <span className="truncate">{outcome === "failed" ? "Failed" : outcomeLabels[outcome]}</span>
      {code ? <span className="font-mono tabular-nums opacity-80">{log.status}</span> : null}
    </Badge>
  );
}

export function RoleBadge({ role }: { role: UserRole }): JSX.Element {
  return <Badge variant={role === "admin" ? "frost" : "muted"}>{role === "admin" ? "Admin" : "Member"}</Badge>;
}

export function KeyStatusBadge({ status }: { status: KeyStatus }): JSX.Element {
  if (status === "active") {
    return (
      <Badge variant="success">
        <Check aria-hidden="true" />
        Active
      </Badge>
    );
  }
  return (
    <Badge variant={status === "expired" ? "warn" : "muted"}>
      <Ban aria-hidden="true" />
      {status === "expired" ? "Expired" : "Revoked"}
    </Badge>
  );
}

export function Mono({ className, ...props }: React.HTMLAttributes<HTMLElement>): JSX.Element {
  return <code className={cn("font-mono text-meta text-foreground", className)} {...props} />;
}
