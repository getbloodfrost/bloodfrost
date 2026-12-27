import type * as React from "react";
import type { JSX } from "react";
import { Toast } from "@base-ui/react/toast";
import { AlertCircle, Check, Info, X } from "lucide-react";
import { cn } from "../../lib/utils";

export type ToastTone = "success" | "error" | "info";

const manager = Toast.createToastManager<{ tone: ToastTone }>();

const toneClasses: Record<ToastTone, string> = {
  success: "border-success/40",
  error: "border-danger/40",
  info: "border-frost/40",
};

export function toast(message: string, tone: ToastTone = "info"): void {
  manager.add({
    description: message,
    type: tone,
    data: { tone },
    priority: tone === "error" ? "high" : "low",
  });
}

function toneOf(value: string | undefined): ToastTone {
  return value === "success" || value === "error" ? value : "info";
}

function ToastIcon({ tone }: { tone: ToastTone }): JSX.Element {
  if (tone === "success") return <Check className="h-4 w-4 text-success" aria-hidden="true" />;
  if (tone === "error") return <AlertCircle className="h-4 w-4 text-danger" aria-hidden="true" />;
  return <Info className="h-4 w-4 text-frost" aria-hidden="true" />;
}

function ToastList(): JSX.Element {
  const { toasts } = Toast.useToastManager();
  return (
    <>
      {toasts.map((item) => {
        const tone = toneOf(item.type);
        return (
          <Toast.Root
            key={item.id}
            toast={item}
            className={cn(
              "pointer-events-auto relative w-full rounded-lg border bg-popover p-3 text-foreground shadow-xl",
              toneClasses[tone],
            )}
          >
            <Toast.Content className="flex items-start gap-3">
              <span className="mt-0.5 shrink-0">
                <ToastIcon tone={tone} />
              </span>
              <Toast.Description className="flex-1 text-sm leading-5">
                {item.description}
              </Toast.Description>
            </Toast.Content>
            <Toast.Close
              type="button"
              aria-label="Dismiss notification"
              className="absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Toast.Close>
          </Toast.Root>
        );
      })}
    </>
  );
}

export function AppToastProvider({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <Toast.Provider toastManager={manager} limit={4}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-full max-w-sm flex-col gap-2 outline-none">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
