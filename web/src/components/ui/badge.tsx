import type * as React from "react";
import type { JSX } from "react";
import { cn } from "../../lib/utils";

export type BadgeVariant =
  | "default"
  | "admin"
  | "member"
  | "success"
  | "warn"
  | "danger"
  | "muted"
  | "info";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

const variants: Record<BadgeVariant, string> = {
  default: "border-border bg-hover text-muted",
  admin: "border-primary bg-primary text-white",
  member: "border-frost/30 bg-frost/10 text-frost",
  success: "border-success/30 bg-success/10 text-success",
  warn: "border-warning/30 bg-warning/10 text-warning",
  danger: "border-danger/30 bg-danger/10 text-danger",
  muted: "border-border bg-hover text-muted",
  info: "border-frost/30 bg-frost/10 text-frost",
};

export function Badge({ variant = "default", className, ...props }: BadgeProps): JSX.Element {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium leading-5",
        variants[variant],
        className,
      )}
      {...props}
    />
  );
}
