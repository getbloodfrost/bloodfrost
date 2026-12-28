import type { JSX } from "react";
import { cn } from "@/lib/utils";

export function BrandMark({ className }: { className?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 64 64" className={cn("size-6 shrink-0", className)} aria-hidden="true">
      <path fill="#ef4444" d="M32 2 47.2 21H27L39 36 20.4 59.25C13.3 55.2 8.5 47.7 8.5 39 8.5 33.5 10.4 29 14.4 24Z" />
      <path fill="#cf3036" d="M27 21 39 36 20.4 59.25Z" />
      <path fill="#93c5fd" d="M39 26H51.2C54.1 29.8 55.5 34.2 55.5 39 55.5 52 45 62.5 32 62.5 30 62.5 28 62.25 26.4 61.75L47 36Z" />
      <path fill="#eef2f8" fillOpacity="0.6" d="M39 26H51.2L47 36Z" />
    </svg>
  );
}
