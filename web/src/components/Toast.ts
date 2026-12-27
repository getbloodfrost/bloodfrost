import { el, icon } from "../dom";

export type ToastTone = "success" | "error" | "info";

export function toast(message: string, tone: ToastTone = "info"): void {
  let root = document.getElementById("toast-root");
  if (!root) {
    root = el("div", {
      id: "toast-root",
      className: "toast-stack",
      attrs: { "aria-live": "polite", "aria-atomic": "false" },
    });
    document.body.appendChild(root);
  }
  root.classList.add("toast-stack");

  const toastIcon = tone === "success" ? "check" : tone === "error" ? "close" : "lock";
  let card: HTMLDivElement;
  let timer = 0;
  const dismiss = (): void => {
    if (timer) window.clearTimeout(timer);
    card.remove();
  };
  const closeButton = el(
    "button",
    {
      type: "button",
      className: "toast-close btn-icon",
      title: "Dismiss notification",
      attrs: { "aria-label": "Dismiss notification" },
      onClick: dismiss,
    },
    icon("close"),
  );
  card = el(
    "div",
    {
      className: `toast toast-${tone}`,
      role: tone === "error" ? "alert" : "status",
    },
    icon(toastIcon, "toast-icon"),
    el("span", { className: "toast-message" }, message),
    closeButton,
  );
  root.appendChild(card);
  timer = window.setTimeout(dismiss, 4500);
}
