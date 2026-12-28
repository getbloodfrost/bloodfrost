import type * as React from "react";
import type { JSX } from "react";
import { cn } from "../../lib/utils";

export function Card({ className, ...props }: React.HTMLAttributes<HTMLElement>): JSX.Element {
  return <section className={cn("min-w-0 rounded-md border border-border bg-surface", className)} {...props} />;
}

export function CardHeader({
  title,
  description,
  actions,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}): JSX.Element {
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-2">
      <div className="min-w-0">
        <h2 className="text-body font-semibold">{title}</h2>
        {description ? <p className="text-meta text-muted">{description}</p> : null}
      </div>
      {actions}
    </div>
  );
}

export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>): JSX.Element {
  return <div className={cn("p-4", className)} {...props} />;
}

/** Heading for a framed table that sits directly on the canvas. */
export function SectionHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}): JSX.Element {
  return (
    <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-body font-semibold">{title}</h2>
        {description ? <p className="text-meta text-muted">{description}</p> : null}
      </div>
      {actions}
    </div>
  );
}
