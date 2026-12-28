import type { JSX, ReactNode } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Button, buttonClass } from "./button";
import { scrimClass } from "./dialog";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  danger = false,
  loading = false,
  onConfirm,
}: ConfirmDialogProps): JSX.Element {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        {/* Base UI skips nested backdrops by default, which blends this into a dialog behind it. */}
        <AlertDialog.Backdrop forceRender className={scrimClass} />
        <AlertDialog.Popup
          id="confirm-dialog"
          className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-md border border-border bg-elevated p-4 text-foreground"
        >
          <AlertDialog.Title className="text-title font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-1 break-words text-body text-muted">{description}</AlertDialog.Description>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialog.Close type="button" disabled={loading} className={buttonClass("secondary")}>
              Cancel
            </AlertDialog.Close>
            <Button variant={danger ? "danger" : "primary"} disabled={loading} onClick={onConfirm}>
              {loading ? "Please wait…" : confirmLabel}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
