import { useEffect, useRef, useState, type JSX, type ReactElement, type ReactNode } from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";

export const TooltipProvider = BaseTooltip.Provider;

/** Wraps one focusable element. The element still needs its own accessible name. */
export function Tooltip({
  text,
  side = "bottom",
  disabled = false,
  children,
}: {
  text: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  disabled?: boolean;
  children: ReactElement;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  // A click/tap pins the popup so leaving the trigger does not immediately
  // dismiss it. Hover and focus still work when the popup is not pinned.
  const pinned = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismissOutsidePress = (event: PointerEvent) => {
      if (!pinned.current || !(event.target instanceof Node)) return;
      if (triggerRef.current?.contains(event.target) || popupRef.current?.contains(event.target)) return;
      pinned.current = false;
      setOpen(false);
    };
    // A modal dialog is a separate Base UI layer, so its outside-press handler
    // does not dismiss a tooltip portalled outside that dialog.
    document.addEventListener("pointerdown", dismissOutsidePress, true);
    return () => document.removeEventListener("pointerdown", dismissOutsidePress, true);
  }, [open]);

  return (
    <BaseTooltip.Root
      disabled={disabled}
      open={open}
      onOpenChange={(next, details) => {
        if (
          !next &&
          pinned.current &&
          (details.reason === "trigger-hover" || details.reason === "trigger-focus")
        ) {
          return;
        }
        if (!next) pinned.current = false;
        setOpen(next);
      }}
    >
      <BaseTooltip.Trigger
        ref={triggerRef}
        render={children}
        closeOnClick={false}
        onClick={() => {
          if (disabled) return;
          if (open && pinned.current) {
            pinned.current = false;
            setOpen(false);
          } else {
            pinned.current = true;
            setOpen(true);
          }
        }}
      />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6} className="z-[70]">
          <BaseTooltip.Popup ref={popupRef} role="tooltip" className="max-w-64 rounded border border-border bg-elevated px-2 py-1 text-meta text-foreground">
            {text}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
