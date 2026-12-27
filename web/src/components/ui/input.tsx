import type * as React from "react";
import type { JSX } from "react";
import { cn } from "../../lib/utils";

const controlClasses =
  "flex h-10 w-full rounded-md border border-control bg-card px-3 py-2 text-sm text-foreground shadow-sm transition-colors placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-frost disabled:cursor-not-allowed disabled:opacity-50";

export function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>): JSX.Element {
  return <input className={cn(controlClasses, className)} {...props} />;
}

export function Select({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>): JSX.Element {
  return <select className={cn(controlClasses, "cursor-pointer pr-8", className)} {...props} />;
}
