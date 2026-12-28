import type * as React from "react";
import { useState, type JSX } from "react";
import { AlertCircle, Check, Copy } from "lucide-react";
import { quotaTone, type QuotaTone } from "../../lib/metrics";
import { errorMessage } from "../../lib/api";
import { cn, copyText, formatCompact, formatNumber, formatPercent } from "../../lib/utils";
import { Button, type ButtonProps } from "./button";
import { toast } from "./toast";

export function Alert({
  tone = "danger",
  className,
  children,
}: {
  tone?: "danger" | "warn" | "info";
  className?: string;
  children: React.ReactNode;
}): JSX.Element {
  const tones = {
    danger: "border-danger/40 bg-danger/10 text-danger",
    warn: "border-warning/40 bg-warning/10 text-warning",
    info: "border-frost/30 bg-frost/10 text-foreground",
  };
  return (
    <div
      role={tone === "danger" ? "alert" : "note"}
      className={cn("flex gap-2 rounded-md border px-3 py-2 text-table", tones[tone], className)}
    >
      <AlertCircle className="mt-px size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function FormError({ message }: { message: string }): JSX.Element | null {
  return message ? <Alert>{message}</Alert> : null;
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }): JSX.Element {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-4 py-10 text-center">
      <p className="max-w-md text-body text-danger">{errorMessage(error)}</p>
      {onRetry ? (
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  className,
}: {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div className={cn("flex flex-col items-center px-4 py-10 text-center", className)}>
      <p className="text-body font-medium">{title}</p>
      {description ? <p className="mt-0.5 max-w-md text-table text-muted">{description}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }): JSX.Element {
  return <span className={cn("block h-3 animate-pulse rounded bg-hover", className)} />;
}

export async function copyWithToast(text: string, label: string): Promise<boolean> {
  const ok = await copyText(text);
  toast(ok ? `${label} copied` : `Could not copy. Select the ${label.toLowerCase()} and copy it manually.`, ok ? "success" : "error");
  return ok;
}

export function CopyButton({
  text,
  label,
  children,
  ...props
}: ButtonProps & { text: string; label: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      aria-label={children ? undefined : `Copy ${label.toLowerCase()}`}
      {...props}
      onClick={() => {
        void copyWithToast(text, label).then((ok) => {
          setCopied(ok);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check className="text-success" aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {children}
    </Button>
  );
}

const quotaFill: Record<QuotaTone, string> = {
  frost: "bg-frost",
  amber: "bg-warning",
  blood: "bg-danger",
};

const quotaNote: Record<QuotaTone, string> = { frost: "", amber: "near limit", blood: "critical" };

/** Consumption against a cap. Without a cap it is plain text and draws no bar. */
export function Quota({
  used,
  cap,
  unit,
  showUnit = false,
  className,
}: {
  used: number;
  cap: number;
  unit: string;
  showUnit?: boolean;
  className?: string;
}): JSX.Element {
  if (cap <= 0) {
    return (
      <span className={cn("block truncate text-table", className)}>
        <span className="tabular-nums">{formatCompact(used)}</span> <span className="text-muted">· Unlimited</span>
      </span>
    );
  }
  const ratio = used / cap;
  const tone = quotaTone(ratio);
  return (
    <div className={cn("min-w-0", className)} title={`${formatNumber(used)} of ${formatNumber(cap)} ${unit}`}>
      <div className="flex items-baseline justify-between gap-2 text-table tabular-nums">
        <span className="truncate">
          {formatCompact(used)} <span className="text-muted">/ {formatCompact(cap)}{showUnit ? ` ${unit}` : ""}</span>
        </span>
        <span className={cn("text-meta", tone === "frost" ? "text-muted" : tone === "amber" ? "text-warning" : "text-danger")}>
          {formatPercent(ratio)}
        </span>
      </div>
      <div
        role="meter"
        aria-label={`${unit} used`}
        aria-valuemin={0}
        aria-valuemax={cap}
        aria-valuenow={Math.min(used, cap)}
        aria-valuetext={`${formatPercent(ratio)} ${quotaNote[tone]}`.trim()}
        className="mt-0.5 h-1 overflow-hidden rounded-full bg-hover"
      >
        <div className={cn("h-full rounded-full", quotaFill[tone])} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
      </div>
    </div>
  );
}

/** Definition grid used by inspectors and summaries. */
export function Facts({
  items,
  className,
}: {
  items: Array<{ label: string; value: React.ReactNode; mono?: boolean }>;
  className?: string;
}): JSX.Element {
  return (
    <dl className={cn("grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border", className)}>
      {items.map((item) => (
        <div key={item.label} className="min-w-0 bg-surface px-3 py-2">
          <dt className="text-meta text-muted">{item.label}</dt>{" "}
          <dd className={cn("break-words text-body", item.mono && "font-mono text-table tabular-nums")}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
