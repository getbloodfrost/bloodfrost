import { useId, useRef, type JSX } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { formatFull, formatNumber, plural } from "@/lib/utils";
import type { CalendarPeriod, LimitScope, Team, UsageLimit } from "@/types";

const units = [[86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]] as const;
const periods: CalendarPeriod[] = ["day", "week", "month", "quarter", "year"];
const maxWindows = 8;
const capLabels = { requests: "Requests", tokens: "Tokens", cost: "Spend (USD)" };
const countError = "Use whole numbers from 0 to " + formatNumber(Number.MAX_SAFE_INTEGER) + ".";

export function parentChoices<T extends Pick<Team, "id" | "parent_team_id">>(teams: T[], id?: number): T[] {
  if (id && teams.some(team => team.parent_team_id === id)) return [];
  return teams.filter(team => team.id !== id && !team.parent_team_id);
}

// Split digits directly. Dividing by 1e6 can lose the last digit even for safe integers.
function dollars(micros: number): string {
  const digits = String(micros).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return digits.slice(0, -6) + (fraction ? "." + fraction : "");
}

function microdollars(value: string): number {
  if (!value) return 0;
  if (!/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(value)) return NaN;
  const [whole, fraction = ""] = value.split(".");
  return Number(whole + fraction.padEnd(6, "0"));
}

function durationOf(seconds: number) {
  const [unit, name] = units.find(([size]) => seconds % size === 0) ?? units[3];
  return { unit, name, count: seconds / unit };
}

interface Draft {
  id: number;
  duration: string;
  unit: number;
  calendar?: CalendarPeriod;
  requests: string;
  tokens: string;
  cost: string;
}

export function limitDrafts(limits: UsageLimit[] = []): Draft[] {
  return limits.map((rule, id) => {
    const { unit, count } = durationOf(rule.calendar ? 86400 : rule.window_seconds);
    return {
      id, duration: String(count), unit, calendar: rule.calendar,
      requests: String(rule.max_requests || ""),
      tokens: String(rule.max_tokens || ""),
      cost: rule.max_cost_microusd ? dollars(rule.max_cost_microusd) : "",
    };
  });
}

type Errors = Partial<Record<"duration" | "requests" | "tokens" | "cost" | "caps", string>>;

export function validateLimits(rows: Draft[]) {
  const errors: Errors[] = [];
  const seen = new Set<number | CalendarPeriod>();
  const integer = (value: string) => /^\d*$/.test(value) ? Number(value) : NaN;
  const limits = rows.map(row => {
    const error: Errors = {};
    const seconds = row.calendar ? 0 : integer(row.duration) * row.unit;
    const window = row.calendar ?? seconds;
    if (row.calendar && !periods.includes(row.calendar)) {
      error.duration = "Choose a calendar period.";
    } else if (!row.calendar && (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 31536000)) {
      error.duration = "Use whole units from 1 second to 365 days.";
    } else if (seen.has(window)) {
      error.duration = "This window already exists.";
    }
    seen.add(window);
    const requests = integer(row.requests);
    const tokens = integer(row.tokens);
    const cost = microdollars(row.cost);
    if (!Number.isSafeInteger(requests)) error.requests = countError;
    if (!Number.isSafeInteger(tokens)) error.tokens = countError;
    if (!Number.isSafeInteger(cost)) error.cost = "Use up to 6 decimal places, from $0 to $9007199254.740991.";
    if (requests === 0 && tokens === 0 && cost === 0) error.caps = "Set at least one cap above zero.";
    errors.push(error);
    return { window_seconds: seconds, ...(row.calendar && { calendar: row.calendar }), max_requests: requests, max_tokens: tokens, max_cost_microusd: cost };
  });
  const valid = rows.length <= maxWindows && errors.every(error => !Object.keys(error).length);
  return { errors, limits: valid ? limits : undefined };
}

// PATCH replaces the entire array. Only submit deliberate changes against the original policy.
export function limitPatch(initial: UsageLimit[] = [], current: UsageLimit[] = [], next: UsageLimit[]) {
  const same = (a: UsageLimit[], b: UsageLimit[]) => a.length === b.length && a.every((rule, i) =>
    rule.window_seconds === b[i].window_seconds && rule.calendar === b[i].calendar &&
    (rule.max_requests ?? 0) === (b[i].max_requests ?? 0) &&
    (rule.max_tokens ?? 0) === (b[i].max_tokens ?? 0) &&
    (rule.max_cost_microusd ?? 0) === (b[i].max_cost_microusd ?? 0));
  if (same(initial, next)) return {};
  return same(initial, current) ? { limits: next } : null;
}

export function LimitEditor({ rows, onChange, disabled, team }: {
  rows: Draft[];
  onChange: (rows: Draft[]) => void;
  disabled?: boolean;
  team?: boolean;
}): JSX.Element {
  const editorId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const { errors } = validateLimits(rows);
  const add = () => {
    const used = rows.filter(row => !row.calendar).map(row => Number(row.duration) * row.unit);
    const window_seconds = [3600, 86400, 60, 604800, 2592000, 300, 900, 31536000].find(n => !used.includes(n));
    if (!window_seconds) return;
    const [row] = limitDrafts([{ window_seconds }]);
    onChange([...rows, { ...row, id: (rows.at(-1)?.id ?? -1) + 1 }]);
  };
  const remove = (row: Draft) => {
    onChange(rows.filter(item => item !== row));
    // At the eight-window limit the add button is disabled until React commits.
    requestAnimationFrame(() => addButton.current?.focus());
  };
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2 border-t border-border pt-2 [overflow-wrap:anywhere]">
      <legend className="pr-2 text-table font-semibold">Usage limits</legend>
      <p className="text-meta text-muted">
        {team ? "All keys in this team and its child teams share these caps." : "Team limits still apply to this key."}
        {" "}Rolling windows release capacity as charges expire. Calendar windows reset at midnight UTC. Weeks start on Monday and quarters start in January, April, July and October.
      </p>
      {rows.map((row, i) => {
        const error = errors[i];
        const note = `${editorId}-caps-${row.id}`;
        const change = (patch: Partial<Draft>) => onChange(rows.map(item => item === row ? { ...row, ...patch } : item));
        return (
          <fieldset key={row.id} aria-describedby={error.caps ? note : undefined}
            className="min-w-0 space-y-2 rounded-md border border-border bg-canvas p-2.5">
            <legend className="sr-only">{row.calendar ? "Calendar" : "Rolling"} window {i + 1}</legend>
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] items-start gap-2">
              {!row.calendar && <Field label="Duration" error={error.duration}>
                {props => (
                  <Input {...props} inputMode="numeric" autoFocus={!row.requests && !row.tokens && !row.cost}
                    value={row.duration} onChange={event => change({ duration: event.target.value })} />
                )}
              </Field>}
              <Field label="Unit" className={row.calendar ? "col-span-2" : undefined} error={row.calendar ? error.duration : undefined}>
                {props => (
                  <Select {...props} value={row.calendar ?? row.unit} onChange={event => {
                    const value = event.target.value;
                    const calendar = periods.find(period => period === value);
                    change(calendar ? { calendar } : { calendar: undefined, unit: Number(value) });
                  }}>
                    <optgroup label="Rolling">
                      {units.map(([size, unit]) => <option key={size} value={size}>{unit}{row.duration === "1" ? "" : "s"}</option>)}
                    </optgroup>
                    <optgroup label="Calendar (UTC)">
                      {periods.map(period => <option key={period} value={period}>Calendar {period}</option>)}
                    </optgroup>
                  </Select>
                )}
              </Field>
              <Button variant="ghost" size="icon" className="mt-5" aria-label={`Remove window ${i + 1}`}
                onClick={() => remove(row)}>
                <X aria-hidden="true" />
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {(["requests", "tokens", "cost"] as const).map(field => (
                <Field key={field} label={capLabels[field]}
                  error={error[field]} className={field === "cost" ? "col-span-2 sm:col-span-1" : undefined}>
                  {props => <Input {...props} inputMode={field === "cost" ? "decimal" : "numeric"} placeholder="No cap"
                    value={row[field]} onChange={event => change({ [field]: event.target.value })} />}
                </Field>
              ))}
            </div>
            {error.caps && <p id={note} role="status" className="text-meta text-danger">{error.caps}</p>}
          </fieldset>
        );
      })}
      {rows.length > 0 && (
        <p className="text-meta text-muted">
          Blank or zero means no cap. Enter USD with up to six decimal places. Spend caps block models without pricing.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button ref={addButton} size="sm" disabled={rows.length >= maxWindows} onClick={add}>
          <Plus aria-hidden="true" /> Add window
        </Button>
        <span role="status" className="text-meta text-muted">{rows.length} of {maxWindows} windows</span>
      </div>
    </fieldset>
  );
}

export function LimitUsage({ scope, title = "Usage limits" }: { scope: LimitScope; title?: string }): JSX.Element | null {
  if (!scope.limits?.length) return null;
  return (
    <section className="space-y-1.5">
      <h3 className="text-table font-semibold [overflow-wrap:anywhere]">{title}</h3>
      <ul className="divide-y divide-border rounded-md border border-border bg-canvas">
        {scope.limits.map(rule => {
          const used = scope.limit_usage?.find(entry => entry.window_seconds === rule.window_seconds && entry.calendar === rule.calendar);
          const { count, name } = durationOf(rule.window_seconds);
          const metrics = [
            ["Requests", used?.requests, rule.max_requests, formatNumber],
            ["Tokens", used?.total_tokens, rule.max_tokens, formatNumber],
            ["Spend", used?.cost_microusd, rule.max_cost_microusd, (n: number) => "$" + dollars(n)],
          ] as const;
          return (
            <li key={rule.calendar ?? rule.window_seconds} className="space-y-1 px-3 py-2 text-table">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <p className="font-medium">{rule.calendar ? `Calendar ${rule.calendar} (UTC)` : `Last ${plural(count, name)}`}</p>
                <span className="text-meta text-muted">{used ? "Used / cap" : "Cap"}</span>
              </div>
              <dl className="space-y-1">
                {metrics.map(([label, amount, cap, format]) => cap || amount !== undefined ? (
                  <div key={label} className="flex flex-wrap justify-between gap-x-3">
                    <dt className="text-muted">{label}</dt>
                    <dd className="break-all tabular-nums">
                      {amount !== undefined && !!cap && amount >= cap && <span className="text-warning">Reached · </span>}
                      {amount !== undefined && format(amount) + " / "}{cap ? format(cap) : "No cap"}
                    </dd>
                  </div>
                ) : null)}
              </dl>
              {used?.next_expiry_at ? <p className="text-meta text-muted">Next expiry · {formatFull(used.next_expiry_at)}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
