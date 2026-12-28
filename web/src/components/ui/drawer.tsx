import type * as React from "react";
import { useEffect, useId, useState, type JSX } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { buttonClass } from "./button";
import { scrimClass } from "./dialog";

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export const DOCK_QUERY = "(min-width: 1440px)";

/** Dialogs, menus and listboxes that currently own the keyboard. */
export function overlays(): Element[] {
  return Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'));
}

export interface InspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  /** Sits beside the list on wide screens instead of covering it. */
  docked?: boolean;
  children: React.ReactNode;
}

export function InspectorDrawer({
  open,
  onClose,
  title,
  subtitle,
  actions,
  footer,
  docked = false,
  children,
}: InspectorDrawerProps): JSX.Element | null {
  const inline = useMediaQuery(DOCK_QUERY) && docked;
  const titleId = useId();

  useEffect(() => {
    if (!open || !inline) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !overlays().length) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, inline, onClose]);

  const head = (heading: React.ReactNode, close: React.ReactNode) => (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
        <div className="min-w-0 flex-1">
          {heading}
          {subtitle ? <div className="truncate text-meta text-muted">{subtitle}</div> : null}
        </div>
        {actions}
        {close}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
      {footer ? <div className="shrink-0 border-t border-border px-4 py-3">{footer}</div> : null}
    </>
  );
  const closeClass = buttonClass("ghost", "icon", "-mr-2");

  if (inline) {
    if (!open) return null;
    return (
      <aside
        aria-labelledby={titleId}
        className="flex w-[400px] shrink-0 flex-col overflow-hidden rounded-md border border-border bg-surface"
      >
        {head(
          <h2 id={titleId} className="truncate text-body font-semibold">
            {title}
          </h2>,
          <button type="button" aria-label="Close details" className={closeClass} onClick={onClose}>
            <X aria-hidden="true" />
          </button>,
        )}
      </aside>
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className={scrimClass} />
        <Dialog.Popup className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-border bg-surface text-foreground outline-none sm:max-w-[460px]">
          {head(
            <Dialog.Title className="truncate text-body font-semibold">{title}</Dialog.Title>,
            <Dialog.Close type="button" aria-label="Close details" className={closeClass}>
              <X aria-hidden="true" />
            </Dialog.Close>,
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
