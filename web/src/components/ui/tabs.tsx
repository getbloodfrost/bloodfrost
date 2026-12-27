import type * as React from "react";
import type { JSX } from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { cn } from "../../lib/utils";

export interface TabsProps {
  value: string;
  onValueChange: (value: string) => void;
  className?: string;
  children: React.ReactNode;
}

export function Tabs({ value, onValueChange, className, children }: TabsProps): JSX.Element {
  return (
    <BaseTabs.Root
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
      className={cn("w-full", className)}
    >
      {children}
    </BaseTabs.Root>
  );
}

export function TabsList({ className, ...props }: React.HTMLAttributes<HTMLDivElement>): JSX.Element {
  return (
    <BaseTabs.List
      className={cn(
        "inline-flex h-10 items-center rounded-md bg-hover p-1 text-muted",
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <BaseTabs.Tab
      value={value}
      className={cn(
        "inline-flex items-center justify-center whitespace-nowrap rounded px-3 py-1.5 text-sm font-medium transition-colors data-[active]:bg-card data-[active]:text-foreground data-[active]:shadow-sm",
        className,
      )}
    >
      {children}
    </BaseTabs.Tab>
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
    <BaseTabs.Panel value={value} className={cn("mt-4", className)}>
      {children}
    </BaseTabs.Panel>
  );
}
