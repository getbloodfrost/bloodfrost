import type { JSX, ReactElement } from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";

export const TooltipProvider = BaseTooltip.Provider;

/** Wraps one focusable element. The element still needs its own accessible name. */
export function Tooltip({
  text,
  side = "bottom",
  disabled = false,
  children,
}: {
  text: string;
  side?: "top" | "right" | "bottom" | "left";
  disabled?: boolean;
  children: ReactElement;
}): JSX.Element {
  return (
    <BaseTooltip.Root disabled={disabled}>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6} className="z-[70]">
          <BaseTooltip.Popup role="tooltip" className="max-w-64 rounded border border-border bg-elevated px-2 py-1 text-meta text-foreground">
            {text}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
