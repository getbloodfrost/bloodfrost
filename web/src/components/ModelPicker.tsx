import { useState, type JSX } from "react";
import { Check, Plus } from "lucide-react";
import { SearchInput } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export function ModelPicker({
  label,
  options,
  selected,
  onChange,
  allowCustom = false,
  disabled = false,
  configured,
}: {
  label: string;
  options: string[];
  selected: string[];
  onChange: (models: string[]) => void;
  /** Lets the filter text be added as a name that is not configured yet. */
  allowCustom?: boolean;
  disabled?: boolean;
  /** Configured gateway routes, used to distinguish stale team allowlist entries. */
  configured?: string[];
}): JSX.Element {
  const [filter, setFilter] = useState("");
  const all = Array.from(new Set([...options, ...selected]));
  const query = filter.trim();
  const visible = all.filter((model) => model.toLowerCase().includes(query.toLowerCase()));
  const canAdd = allowCustom && query !== "" && !all.includes(query);

  const toggle = (model: string) =>
    onChange(selected.includes(model) ? selected.filter((item) => item !== model) : [...selected, model]);
  const add = () => {
    onChange([...selected, query]);
    setFilter("");
  };

  return (
    <fieldset disabled={disabled} className="overflow-hidden rounded-md border border-border disabled:opacity-60">
      <legend className="sr-only">{label}</legend>
      <div className="border-b border-border p-1.5">
        <SearchInput
          aria-label={`Filter ${label.toLowerCase()}`}
          placeholder={allowCustom ? "Filter, or type a new name" : "Filter"}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (canAdd) add();
            else if (visible.length === 1) toggle(visible[0]);
          }}
        />
      </div>
      <div className="max-h-44 overflow-y-auto p-1">
        {visible.map((model) => {
          const on = selected.includes(model);
          const notConfigured = configured
            ? options.includes(model) && !configured.includes(model)
            : !options.includes(model);
          return (
            <label
              key={model}
              className={cn(
                "flex min-h-7 cursor-pointer items-center gap-2 rounded px-1.5 font-mono text-table hover:bg-hover has-focus-visible:outline-2 has-focus-visible:outline-frost",
                on && "bg-frost/10",
              )}
            >
              <input type="checkbox" className="sr-only" checked={on} onChange={() => toggle(model)} />
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-4 shrink-0 place-items-center rounded border",
                  on ? "border-frost bg-frost text-canvas" : "border-control",
                )}
              >
                {on ? <Check className="size-3" strokeWidth={3} /> : null}
              </span>
              <span className="min-w-0 break-all">{model}</span>
              {notConfigured ? <span className="ml-auto shrink-0 font-sans text-meta text-warning">not configured</span> : null}
            </label>
          );
        })}
        {canAdd ? (
          <button type="button" onClick={add} className="flex min-h-7 w-full items-center gap-2 rounded px-1.5 text-table text-frost hover:bg-hover">
            <Plus className="size-4" aria-hidden="true" />
            Add “{query}”
          </button>
        ) : visible.length ? null : (
          <p className="px-2 py-3 text-center text-table text-muted">{all.length ? "No models match" : "No models available"}</p>
        )}
      </div>
    </fieldset>
  );
}
