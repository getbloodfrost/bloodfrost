import type * as React from "react";
import type { JSX } from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { cn } from "../../lib/utils";

export interface TabItem {
  value: string;
  label: string;
  count?: number;
}

/** Underlined tab bar with its panels. Pass one TabsContent per item as children. */
export function Tabs({
  value,
  onValueChange,
  items,
  actions,
  className,
  children,
}: {
  value: string;
  onValueChange: (value: string) => void;
  items: TabItem[];
  actions?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <BaseTabs.Root value={value} onValueChange={(next) => onValueChange(String(next))} className={className}>
      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border">
        <BaseTabs.List className="-mb-px flex gap-4">
          {items.map((item) => (
            <BaseTabs.Tab
              key={item.value}
              value={item.value}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 border-b-2 border-transparent text-body font-medium text-muted transition-colors hover:text-foreground data-[active]:border-frost data-[active]:text-foreground"
            >
              {item.label}
              {item.count === undefined ? null : (
                <span className="rounded bg-hover px-1.5 text-meta tabular-nums text-muted">{item.count}</span>
              )}
            </BaseTabs.Tab>
          ))}
        </BaseTabs.List>
        {actions}
      </div>
      {children}
    </BaseTabs.Root>
  );
}

export function TabsContent({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <BaseTabs.Panel value={value} className={cn("pt-3", className)}>
      {children}
    </BaseTabs.Panel>
  );
}

/** One-of-many switch for short option sets such as time windows. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}): JSX.Element {
  return (
    <div role="group" aria-label={label} className="inline-flex h-8 shrink-0 rounded-md border border-border bg-surface p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded px-2.5 text-table font-medium transition-colors",
            option.value === value ? "bg-frost/15 text-frost" : "text-muted hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
