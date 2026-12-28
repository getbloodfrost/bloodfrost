import type { JSX } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, X } from "lucide-react";
import { cn } from "../../lib/utils";
import { controlClass } from "./input";

export interface ComboboxOption {
  value: string;
  label: string;
  meta?: string;
}

export interface SearchComboboxProps {
  id?: string;
  options: ComboboxOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  emptyText?: string;
}

export interface MultiComboboxProps {
  id?: string;
  options: ComboboxOption[];
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  emptyText?: string;
}

function filterOption(option: ComboboxOption, query: string): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return true;
  return `${option.label} ${option.meta ?? ""}`.toLocaleLowerCase().includes(normalized);
}

function sameOption(left: ComboboxOption, right: ComboboxOption): boolean {
  return left.value === right.value;
}

function optionLabel(option: ComboboxOption): string {
  return option.label;
}

function OptionItem({ option }: { option: ComboboxOption }): JSX.Element {
  return (
    <Combobox.Item
      value={option}
      className="relative flex cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-body outline-none data-[highlighted]:bg-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate">{option.label}</span>
        {option.meta ? <span className="block truncate text-meta text-muted">{option.meta}</span> : null}
      </span>
      <Combobox.ItemIndicator className="inline-flex text-frost">
        <Check className="h-4 w-4" aria-hidden="true" />
      </Combobox.ItemIndicator>
    </Combobox.Item>
  );
}

function Popup({ emptyText }: { emptyText: string }): JSX.Element {
  return (
    <Combobox.Portal>
      <Combobox.Positioner sideOffset={4} align="start" className="z-[60]">
        <Combobox.Popup className="max-h-64 w-[var(--anchor-width)] min-w-48 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-md border border-border bg-elevated p-1 text-foreground">
          <Combobox.Empty className="px-3 py-4 text-center text-table text-muted empty:hidden">
            {emptyText}
          </Combobox.Empty>
          <Combobox.List className="outline-none">
            {(option: ComboboxOption) => <OptionItem key={option.value} option={option} />}
          </Combobox.List>
        </Combobox.Popup>
      </Combobox.Positioner>
    </Combobox.Portal>
  );
}

export function SearchCombobox({
  id,
  options,
  value,
  onChange,
  placeholder = "Search…",
  emptyText = "No results",
}: SearchComboboxProps): JSX.Element {
  const selected = options.find((option) => option.value === value) ?? null;
  return (
    <Combobox.Root<ComboboxOption, false, ComboboxOption>
      items={options}
      value={selected}
      onValueChange={(next) => onChange(next?.value ?? "")}
      filter={filterOption}
      isItemEqualToValue={sameOption}
      itemToStringLabel={optionLabel}
    >
      <div className="relative">
        <Combobox.Input
          placeholder={placeholder}
          id={id}
          className={cn(controlClass, "pr-9")}
        />
        <Combobox.Trigger
          type="button"
          aria-label="Toggle options"
          className="absolute right-0.5 top-0.5 inline-flex size-7 items-center justify-center rounded text-muted transition-colors hover:text-foreground"
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Combobox.Trigger>
      </div>
      <Popup emptyText={emptyText} />
    </Combobox.Root>
  );
}

export function MultiCombobox({
  id,
  options,
  values,
  onChange,
  placeholder = "Select…",
  emptyText = "No results",
}: MultiComboboxProps): JSX.Element {
  const selected = values.map(
    (value) => options.find((option) => option.value === value) ?? { value, label: value },
  );
  return (
    <Combobox.Root<ComboboxOption, true, ComboboxOption>
      multiple
      items={options}
      value={selected}
      onValueChange={(next) => onChange(next.map((option) => option.value))}
      filter={filterOption}
      isItemEqualToValue={sameOption}
      itemToStringLabel={optionLabel}
    >
      <div className="relative">
        <Combobox.Chips className="flex min-h-8 w-full flex-wrap items-center gap-1 rounded-md border border-control bg-surface p-0.5 pr-8 focus-within:outline-2 focus-within:outline-frost">
          {selected.map((option) => (
            <Combobox.Chip
              key={option.value}
              className="inline-flex max-w-full items-center gap-1 rounded border border-frost/30 bg-frost/10 px-1.5 text-table text-foreground"
            >
              <span className="truncate">{option.label}</span>
              <Combobox.ChipRemove
                type="button"
                aria-label={`Remove ${option.label}`}
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted hover:bg-border hover:text-foreground"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </Combobox.ChipRemove>
            </Combobox.Chip>
          ))}
          <Combobox.Input
            id={id}
            placeholder={selected.length ? "" : placeholder}
            className="min-w-24 flex-1 bg-transparent px-1.5 text-body text-foreground outline-none placeholder:text-muted"
          />
        </Combobox.Chips>
        <Combobox.Trigger
          type="button"
          aria-label="Toggle options"
          className="absolute right-0.5 top-0.5 inline-flex size-7 items-center justify-center rounded text-muted transition-colors hover:text-foreground"
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Combobox.Trigger>
      </div>
      <Popup emptyText={emptyText} />
    </Combobox.Root>
  );
}
