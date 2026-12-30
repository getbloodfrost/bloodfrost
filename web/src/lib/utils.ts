import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge({
  extend: { classGroups: { "font-size": [{ text: ["title", "body", "table", "meta"] }] } },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the textarea path used on plain HTTP origins.
    }
  }
  const previous = document.activeElement;
  // Modal focus traps reject focus outside the dialog, so stay inside it.
  const host = previous?.closest('[role="dialog"], [role="alertdialog"]') ?? document.body;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.readOnly = true;
  ta.setAttribute("aria-hidden", "true");
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  ta.style.top = "0";
  host.appendChild(ta);
  ta.focus({ preventScroll: true });
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  return ok;
}

const numberFormat = new Intl.NumberFormat();
const compactFormat = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

export function formatNumber(n: number): string {
  return numberFormat.format(n || 0);
}

export function formatCompact(n: number): string {
  return n < 10_000 ? formatNumber(n) : compactFormat.format(n);
}

export function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

export function formatPercent(ratio: number): string {
  const value = ratio * 100;
  if (value > 99.9 && value < 100) return "99.9%";
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${value.toFixed(value === 0 || value === 100 ? 0 : 1)}%`;
}

export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd === 0) return "$0.00";
  if (usd > 0 && usd < 0.01) {
    const value = usd.toFixed(4);
    return value === "0.0000" ? "<$0.01" : `$${value}`;
  }
  if (Math.abs(usd) < 1000) return `$${usd.toFixed(2)}`;
  return `$${(usd / 1000).toFixed(1)}k`;
}

export function formatShare(part: number, total: number): string {
  if (!Number.isFinite(part) || !Number.isFinite(total) || part <= 0 || total <= 0) return "0%";
  return formatPercent(part / total);
}

export function plural(count: number, noun: string, many = `${noun}s`): string {
  return `${formatNumber(count)} ${count === 1 ? noun : many}`;
}

export function nowSecs(): number {
  return Math.floor(Date.now() / 1000);
}

function format(epochSecs: number, options: Intl.DateTimeFormatOptions): string {
  if (!epochSecs) return "—";
  return new Date(epochSecs * 1000).toLocaleString(undefined, { hourCycle: "h23", ...options });
}

export function formatClock(epochSecs: number): string {
  return format(epochSecs, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function formatTimestamp(epochSecs: number): string {
  return format(epochSecs, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function formatFull(epochSecs: number): string {
  return format(epochSecs, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatDay(epochSecs: number): string {
  return format(epochSecs, { month: "short", day: "numeric" });
}

export function formatHour(epochSecs: number): string {
  return format(epochSecs, { hour: "2-digit", minute: "2-digit" });
}

function span(secs: number, round = Math.floor): string {
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${round(secs / 60)}m`;
  if (secs < 86400) return `${round(secs / 3600)}h`;
  return `${round(secs / 86400)}d`;
}

export function formatAgo(epochSecs: number, empty = "—"): string {
  if (!epochSecs) return empty;
  const secs = nowSecs() - epochSecs;
  return secs < 5 ? "just now" : `${span(secs)} ago`;
}

export function formatExpiry(epochSecs: number): string {
  if (!epochSecs) return "Never";
  const secs = epochSecs - nowSecs();
  return secs <= 0 ? "Expired" : `in ${span(secs, Math.round)}`;
}

export function toDatetimeLocal(epochSecs: number): string {
  if (!epochSecs) return "";
  const date = new Date(epochSecs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Text cells that a spreadsheet would run as a formula get a leading apostrophe.
// Check both the raw cell and its first non-whitespace/control character: CSV
// parsers and spreadsheet imports can ignore leading whitespace or control chars.
const CSV_FORMULA_START = /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/;
const CSV_IGNORED_PREFIX = /^[\s\u0000-\u001F\u007F-\u009F]*/;

export function csvCell(value: string | number): string {
  let text = String(value);
  if (typeof value === "string") {
    const trimmed = value.replace(CSV_IGNORED_PREFIX, "");
    if (CSV_FORMULA_START.test(value) || CSV_FORMULA_START.test(trimmed)) text = `'${value}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function downloadCsv(filename: string, header: string[], rows: Array<Array<string | number>>): void {
  const body = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([body, "\r\n"], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readLocal(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Preferences are optional.
  }
}

export function passwordStrength(pw: string): {
  score: number;
  label: string;
  tone: "muted" | "danger" | "warn" | "info" | "success";
} {
  if (!pw) return { score: 0, label: "Enter at least 8 characters", tone: "muted" };
  if (pw.length < 8) return { score: 1, label: "Too short (minimum 8 characters)", tone: "danger" };
  let score = 1;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) || /[^A-Za-z0-9]/.test(pw)) score++;
  if (score <= 2) return { score: 2, label: "Fair: add length or symbols", tone: "warn" };
  if (score === 3) return { score: 3, label: "Good password", tone: "info" };
  return { score: 4, label: "Strong password", tone: "success" };
}
