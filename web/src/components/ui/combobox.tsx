import type { JSX } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, X } from "lucide-react";

export interface ComboboxOption {
  value: string;
  label: string;
  meta?: string;
}

export interface SearchComboboxProps {
  options: ComboboxOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  emptyText?: string;
}

export interface MultiComboboxProps {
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
      className="relative flex cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-2 text-sm outline-none data-[highlighted]:bg-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate">{option.label}</span>
        {option.meta ? <span className="block truncate text-xs text-muted">{option.meta}</span> : null}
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
      <Combobox.Positioner sideOffset={6} align="start" className="z-50">
        <Combobox.Popup className="max-h-64 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-md border border-border bg-popover p-1 text-foreground shadow-xl">
          <Combobox.Empty className="px-3 py-6 text-center text-sm text-muted">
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
          className="flex h-10 w-full rounded-md border border-control bg-card px-3 py-2 pr-9 text-sm text-foreground shadow-sm placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-frost"
        />
        <Combobox.Trigger
          type="button"
          aria-label="Toggle options"
          className="absolute right-1 top-1 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-foreground"
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Combobox.Trigger>
      </div>
      <Popup emptyText={emptyText} />
    </Combobox.Root>
  );
}

export function MultiCombobox({
  options,
  values,
  onChange,
  placeholder = "Select…",
  emptyText = "No results",
}: MultiComboboxProps): JSX.Element {
  const selected = values.map(
    (value) => options.find((option) => option.value === value) ?? { value, label: "Selected item" },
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
        <Combobox.Chips className="flex min-h-10 w-full flex-wrap items-center gap-1 rounded-md border border-control bg-card p-1.5 pr-10 shadow-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-frost">
          {selected.map((option) => (
            <Combobox.Chip
              key={option.value}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-hover px-2 py-1 text-xs text-foreground"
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
            placeholder={selected.length ? "" : placeholder}
            className="min-w-24 flex-1 bg-transparent px-1 py-1 text-sm text-foreground outline-none placeholder:text-muted"
          />
        </Combobox.Chips>
        <Combobox.Trigger
          type="button"
          aria-label="Toggle options"
          className="absolute right-1 top-1 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-foreground"
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Combobox.Trigger>
      </div>
      <Popup emptyText={emptyText} />
    </Combobox.Root>
  );
}
