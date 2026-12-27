export type Child = Node | string | number | boolean | null | undefined;

export interface ElProps {
  className?: string;
  id?: string;
  title?: string;
  role?: string;
  type?: string;
  name?: string;
  value?: string;
  placeholder?: string;
  href?: string;
  disabled?: boolean;
  required?: boolean;
  readOnly?: boolean;
  checked?: boolean;
  selected?: boolean;
  hidden?: boolean;
  min?: string;
  max?: string;
  minLength?: number;
  autoComplete?: string;
  rows?: number;
  tabIndex?: number;
  attrs?: Record<string, string>;
  dataset?: Record<string, string>;
  onClick?: (e: MouseEvent) => void;
  onInput?: (e: Event) => void;
  onChange?: (e: Event) => void;
  onSubmit?: (e: SubmitEvent) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: ElProps | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props) {
    if (props.className) node.className = props.className;
    if (props.id) node.id = props.id;
    if (props.title !== undefined) node.title = props.title;
    if (props.role) node.setAttribute("role", props.role);
    if (props.hidden !== undefined) node.hidden = props.hidden;
    if (props.tabIndex !== undefined) node.tabIndex = props.tabIndex;

    if (props.href !== undefined && "href" in node) {
      (node as HTMLAnchorElement).href = props.href;
    }
    if (props.type !== undefined && "type" in node) {
      (node as HTMLInputElement).type = props.type;
    }
    if (props.name !== undefined && "name" in node) {
      (node as HTMLInputElement).name = props.name;
    }
    if (props.value !== undefined && "value" in node) {
      (node as HTMLInputElement).value = props.value;
    }
    if (props.placeholder !== undefined && "placeholder" in node) {
      (node as HTMLInputElement).placeholder = props.placeholder;
    }
    if (props.disabled !== undefined && "disabled" in node) {
      (node as HTMLButtonElement).disabled = props.disabled;
    }
    if (props.required !== undefined && "required" in node) {
      (node as HTMLInputElement).required = props.required;
    }
    if (props.readOnly !== undefined && "readOnly" in node) {
      (node as HTMLInputElement).readOnly = props.readOnly;
    }
    if (props.checked !== undefined && "checked" in node) {
      (node as HTMLInputElement).checked = props.checked;
    }
    if (props.selected !== undefined && "selected" in node) {
      (node as HTMLOptionElement).selected = props.selected;
    }
    if (props.min !== undefined && "min" in node) {
      (node as HTMLInputElement).min = props.min;
    }
    if (props.max !== undefined && "max" in node) {
      (node as HTMLInputElement).max = props.max;
    }
    if (props.minLength !== undefined && "minLength" in node) {
      (node as HTMLInputElement).minLength = props.minLength;
    }
    if (props.autoComplete !== undefined && "autocomplete" in node) {
      node.setAttribute("autocomplete", props.autoComplete);
    }
    if (props.rows !== undefined && "rows" in node) {
      (node as HTMLTextAreaElement).rows = props.rows;
    }
    if (props.attrs) {
      for (const [k, v] of Object.entries(props.attrs)) {
        node.setAttribute(k, v);
      }
    }
    if (props.dataset) {
      for (const [k, v] of Object.entries(props.dataset)) {
        node.dataset[k] = v;
      }
    }
    if (props.onClick) node.addEventListener("click", props.onClick as EventListener);
    if (props.onInput) node.addEventListener("input", props.onInput);
    if (props.onChange) node.addEventListener("change", props.onChange);
    if (props.onSubmit) node.addEventListener("submit", props.onSubmit as EventListener);
    if (props.onKeyDown) node.addEventListener("keydown", props.onKeyDown as EventListener);
  }
  appendChildren(node, children);
  return node;
}

export function appendChildren(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

export function clear(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function icon(name: string, className?: string): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = className ? `bf-icon ${className}` : "bf-icon";
  wrap.setAttribute("aria-hidden", "true");
  const tpl = document.getElementById(`icon-${name}`) as HTMLTemplateElement | null;
  if (tpl && tpl.content.firstElementChild) {
    wrap.appendChild(tpl.content.firstElementChild.cloneNode(true));
  }
  return wrap;
}

export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.readOnly = true;
  ta.setAttribute("aria-hidden", "true");
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  ta.style.top = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

let activeConfirmResolver: ((confirmed: boolean) => void) | null = null;
let confirmWired = false;

function wireConfirmDialog(): void {
  if (confirmWired) return;
  confirmWired = true;
  const dialog = document.getElementById("confirm-dialog") as HTMLDialogElement | null;
  const form = document.getElementById("confirm-form");
  const cancelBtn = document.getElementById("confirm-cancel");
  if (!dialog || !form || !cancelBtn) return;

  const finish = (ok: boolean) => {
    const resolve = activeConfirmResolver;
    activeConfirmResolver = null;
    if (dialog.open) dialog.close();
    if (resolve) resolve(ok);
  };

  cancelBtn.addEventListener("click", () => finish(false));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    finish(true);
  });
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    finish(false);
  });
}

export function confirmAction(opts: {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  wireConfirmDialog();
  const dialog = document.getElementById("confirm-dialog") as HTMLDialogElement | null;
  const titleEl = document.getElementById("confirm-title");
  const msgEl = document.getElementById("confirm-message");
  const submitBtn = document.getElementById("confirm-submit");
  if (!dialog || !titleEl || !msgEl || !submitBtn) {
    return Promise.resolve(false);
  }
  titleEl.textContent = opts.title;
  msgEl.textContent = opts.message;
  submitBtn.textContent = opts.confirmLabel ?? "Confirm";
  submitBtn.className = opts.danger === false ? "btn btn-primary" : "btn btn-danger";

  return new Promise<boolean>((resolve) => {
    activeConfirmResolver = resolve;
    dialog.showModal();
  });
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat(undefined).format(n || 0);
}

export function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n || 0);
}

export function formatTimestamp(epochSecs: number): string {
  if (!epochSecs) return "—";
  const d = new Date(epochSecs * 1000);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatExpiry(epochSecs: number): string {
  if (!epochSecs) return "No expiry";
  const diff = epochSecs - Math.floor(Date.now() / 1000);
  if (diff <= 0) return "Expired";
  if (diff < 3600) return `in ${Math.max(1, Math.round(diff / 60))}m`;
  if (diff < 86400) return `in ${Math.round(diff / 3600)}h`;
  return `in ${Math.round(diff / 86400)}d`;
}

export function passwordStrength(pw: string): { score: number; label: string; tone: string } {
  if (!pw) return { score: 0, label: "Enter at least 8 characters", tone: "muted" };
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) || /[^A-Za-z0-9]/.test(pw)) score++;
  if (pw.length < 8) return { score: 1, label: "Too short (minimum 8 characters)", tone: "danger" };
  if (score <= 2) return { score: 2, label: "Fair — add length or symbols", tone: "warn" };
  if (score === 3) return { score: 3, label: "Good password", tone: "info" };
  return { score: 4, label: "Strong password", tone: "success" };
}
