import type * as React from "react";
import type { JSX } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { cn } from "../../lib/utils";
import { buttonClass } from "./button";

export const scrimClass = "fixed inset-0 z-50 bg-[var(--scrim)]";

export interface ModalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  titleAccessory?: React.ReactNode;
  description?: string;
  wide?: boolean;
  /** Keeps the dialog open on outside clicks and Escape, for content that cannot be shown again. */
  sticky?: boolean;
  children: React.ReactNode;
}

export function ModalDialog({
  open,
  onOpenChange,
  title,
  titleAccessory,
  description,
  wide = false,
  sticky = false,
  children,
}: ModalDialogProps): JSX.Element {
  return (
    <Dialog.Root
      open={open}
      disablePointerDismissal={sticky}
      onOpenChange={(next, details) => {
        if (sticky && details.reason === "escape-key") {
          details.cancel();
          return;
        }
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={scrimClass} />
        <Dialog.Popup
          className={cn(
            "fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-md border border-border bg-elevated text-foreground",
            wide ? "max-w-2xl" : "max-w-md",
          )}
        >
          <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-1.5">
                <Dialog.Title className="min-w-0 truncate text-title font-semibold">{title}</Dialog.Title>
                {titleAccessory}
              </div>
              {description ? (
                <Dialog.Description className="text-table text-muted">{description}</Dialog.Description>
              ) : null}
            </div>
            <Dialog.Close type="button" aria-label="Close dialog" className={buttonClass("ghost", "icon", "-mr-2 -mt-1")}>
              <X aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 overflow-y-auto p-4">{children}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function DialogActions({ children }: { children: React.ReactNode }): JSX.Element {
  return <div className="flex flex-wrap justify-end gap-2 pt-1">{children}</div>;
}
