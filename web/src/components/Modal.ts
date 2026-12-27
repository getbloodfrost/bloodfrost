import { clear, el, icon } from "../dom";

export interface ModalOptions {
  title: string;
  subtitle?: string;
  body: HTMLElement;
  footer?: HTMLElement;
  wide?: boolean;
  onClose?: () => void;
}

interface ActiveModal {
  backdrop: HTMLElement;
  panel: HTMLElement;
  previousFocus: HTMLElement | null;
  onClose?: () => void;
}

let activeModal: ActiveModal | null = null;

function getModalRoot(): HTMLElement {
  let root = document.getElementById("modal-root");
  if (!root) {
    root = el("div", { id: "modal-root" });
    document.body.appendChild(root);
  }
  return root;
}

function focusableElements(panel: HTMLElement): HTMLElement[] {
  return Array.from(
    panel.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
}

function handleModalKeyDown(event: KeyboardEvent): void {
  const current = activeModal;
  if (!current) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeModal();
    return;
  }
  if (event.key !== "Tab") return;
  const focusable = focusableElements(current.panel);
  if (!focusable.length) {
    event.preventDefault();
    current.panel.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function closeModal(): void {
  const current = activeModal;
  if (!current) return;
  activeModal = null;
  document.removeEventListener("keydown", handleModalKeyDown);
  current.backdrop.remove();
  if (current.previousFocus?.isConnected) {
    current.previousFocus.focus({ preventScroll: true });
  }
  current.onClose?.();
}

export function openModal(opts: ModalOptions): { close: () => void } {
  if (activeModal) closeModal();
  const root = getModalRoot();
  clear(root);
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const panel = el("section", {
    className: opts.wide ? "modal-panel modal-wide" : "modal-panel",
    role: "dialog",
    tabIndex: -1,
    attrs: {
      "aria-modal": "true",
      "aria-labelledby": "modal-title",
      ...(opts.subtitle ? { "aria-describedby": "modal-subtitle" } : {}),
    },
  });
  const heading = el("div", { className: "modal-heading" });
  heading.appendChild(el("h2", { id: "modal-title", className: "modal-title" }, opts.title));
  if (opts.subtitle) {
    heading.appendChild(
      el("p", { id: "modal-subtitle", className: "modal-subtitle" }, opts.subtitle),
    );
  }
  const closeButton = el(
    "button",
    {
      type: "button",
      className: "modal-close btn-icon",
      title: "Close dialog",
      attrs: { "aria-label": "Close dialog" },
      onClick: closeModal,
    },
    icon("close"),
  );
  panel.appendChild(el("div", { className: "modal-head" }, heading, closeButton));
  const body = el("div", { className: "modal-body" }, opts.body);
  panel.appendChild(body);
  if (opts.footer) {
    panel.appendChild(el("div", { className: "modal-foot" }, opts.footer));
  }
  const backdrop = el(
    "div",
    {
      className: "modal-backdrop",
      onClick: (event) => {
        if (event.target === event.currentTarget) closeModal();
      },
    },
    panel,
  );
  root.appendChild(backdrop);
  activeModal = { backdrop, panel, previousFocus, onClose: opts.onClose };
  document.addEventListener("keydown", handleModalKeyDown);
  const focusTarget =
    body.querySelector<HTMLElement>(
      "input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])",
    ) ??
    panel.querySelector<HTMLElement>("button:not([disabled])") ??
    panel;
  focusTarget.focus();

  return {
    close: () => {
      if (activeModal?.panel === panel) closeModal();
    },
  };
}
