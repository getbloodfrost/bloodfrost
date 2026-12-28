import type * as React from "react";
import { useId, type JSX } from "react";
import { ChevronDown, Search } from "lucide-react";
import { cn } from "../../lib/utils";

export const controlClass =
  "h-8 w-full min-w-0 rounded-md border border-control bg-surface px-2.5 text-body text-foreground placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-frost disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-danger";

// Only for text controls: the CSS :read-only state also matches every select.
const readOnlyClass = "read-only:border-border read-only:bg-canvas read-only:text-muted";

export function Input({ className, ...props }: React.ComponentPropsWithRef<"input">): JSX.Element {
  return <input className={cn(controlClass, readOnlyClass, className)} {...props} />;
}

export function Textarea({ className, ...props }: React.ComponentPropsWithRef<"textarea">): JSX.Element {
  return <textarea className={cn(controlClass, readOnlyClass, "h-auto resize-y py-1.5", className)} {...props} />;
}

export function SearchInput({ className, ...props }: React.ComponentPropsWithRef<"input">): JSX.Element {
  return (
    <div className={cn("relative min-w-0", className)}>
      <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted" aria-hidden="true" />
      <Input type="search" className="pl-8" {...props} />
    </div>
  );
}

export function Select({
  className,
  wrapperClassName,
  ...props
}: React.ComponentPropsWithRef<"select"> & { wrapperClassName?: string }): JSX.Element {
  return (
    <div className={cn("relative min-w-0", wrapperClassName)}>
      <select className={cn(controlClass, "appearance-none truncate pr-7 [&>option]:bg-elevated", className)} {...props} />
      <ChevronDown className="pointer-events-none absolute right-2 top-2 size-4 text-muted" aria-hidden="true" />
    </div>
  );
}

/** Label, control and hint in one aligned column. The render prop receives the control's id. */
export function Field({
  label,
  hint,
  error,
  className,
  children,
}: {
  label: string;
  hint?: React.ReactNode;
  error?: string;
  className?: string;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => React.ReactNode;
}): JSX.Element {
  const id = useId();
  const note = error || hint;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label htmlFor={id} className="text-table font-medium text-foreground">
        {label}
      </label>
      {children({
        id,
        ...(note ? { "aria-describedby": `${id}-note` } : {}),
        ...(error ? { "aria-invalid": true as const } : {}),
      })}
      {note ? (
        <p id={`${id}-note`} className={cn("text-meta", error ? "text-danger" : "text-muted")}>
          {note}
        </p>
      ) : null}
    </div>
  );
}
