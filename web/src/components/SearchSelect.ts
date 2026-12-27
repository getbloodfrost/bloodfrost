import { clear, el, icon } from "../dom";

export interface SelectOption {
  value: string;
  label: string;
  meta?: string;
}

export interface SearchSelectHandle {
  el: HTMLElement;
  getValue: () => string;
  setValue: (value: string) => void;
}

export interface MultiSelectHandle {
  el: HTMLElement;
  getValues: () => string[];
  setValues: (values: string[]) => void;
}

function optionMatches(option: SelectOption, query: string): boolean {
  if (!query) return true;
  return `${option.label} ${option.meta ?? ""} ${option.value}`.toLowerCase().includes(query);
}

function optionLabel(options: SelectOption[], value: string): string {
  const option = options.find((candidate) => candidate.value === value);
  if (option) return option.label;
  return /^\d+$/.test(value) ? "Selected option" : value;
}

export function createSearchSelect(opts: {
  options: SelectOption[];
  value?: string;
  placeholder?: string;
  emptyText?: string;
  onChange?: (value: string) => void;
}): SearchSelectHandle {
  let value = opts.value ?? "";
  let isOpen = false;
  let activeIndex = -1;
  let filtered: SelectOption[] = [];
  const placeholder = opts.placeholder ?? "Select an option";
  const emptyText = opts.emptyText ?? "No matches";
  const root = el("div", { className: "search-select" });
  const valueLabel = el("span", { className: "ss-value" });
  const trigger = el(
    "button",
    {
      type: "button",
      className: "ss-trigger",
      attrs: { "aria-haspopup": "listbox", "aria-expanded": "false" },
      onClick: () => {
        if (isOpen) closeDropdown();
        else openDropdown();
      },
      onKeyDown: (event) => {
        if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
          event.preventDefault();
          openDropdown();
        } else if (event.key === "Escape") {
          event.preventDefault();
          closeDropdown();
        }
      },
    },
    valueLabel,
    icon("chevron", "ss-chevron"),
  );
  const search = el("input", {
    type: "search",
    className: "ss-search",
    placeholder: "Search…",
    attrs: { "aria-label": "Search options" },
    onInput: () => {
      activeIndex = 0;
      renderList();
    },
    onKeyDown: handleListKeyDown,
  });
  const list = el("div", { className: "ss-list", role: "listbox" });
  const dropdown = el("div", { className: "ss-dropdown", hidden: true }, search, list);
  root.appendChild(trigger);
  root.appendChild(dropdown);

  function renderTrigger(): void {
    const selected = opts.options.find((option) => option.value === value);
    valueLabel.textContent = value ? optionLabel(opts.options, value) : placeholder;
    valueLabel.classList.toggle("ss-placeholder", !value);
    trigger.title = selected?.label ?? placeholder;
  }

  function renderList(): void {
    const query = search.value.trim().toLowerCase();
    filtered = opts.options.filter((option) => optionMatches(option, query));
    if (activeIndex >= filtered.length) activeIndex = filtered.length ? 0 : -1;
    clear(list);
    if (!filtered.length) {
      list.appendChild(el("div", { className: "ss-empty" }, emptyText));
      return;
    }
    filtered.forEach((option, index) => {
      const selected = option.value === value;
      const optionElement = el(
        "button",
        {
          type: "button",
          className: `ss-option${selected ? " selected" : ""}${index === activeIndex ? " active" : ""}`,
          role: "option",
          attrs: { "aria-selected": String(selected) },
          onClick: () => choose(option.value),
        },
        el("span", { className: "ss-option-label" }, option.label),
        option.meta ? el("span", { className: "ss-option-meta" }, option.meta) : null,
        selected ? icon("check", "ss-check") : null,
      );
      list.appendChild(optionElement);
    });
  }

  function choose(nextValue: string): void {
    value = nextValue;
    renderTrigger();
    renderList();
    closeDropdown();
    trigger.focus();
    opts.onChange?.(value);
  }

  function openDropdown(): void {
    if (isOpen) return;
    isOpen = true;
    dropdown.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    activeIndex = Math.max(
      0,
      opts.options.findIndex((option) => option.value === value),
    );
    renderList();
    search.focus();
  }

  function closeDropdown(): void {
    isOpen = false;
    dropdown.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    activeIndex = -1;
  }

  function moveActive(direction: number): void {
    if (!filtered.length) return;
    activeIndex = (activeIndex + direction + filtered.length) % filtered.length;
    renderList();
  }

  function handleListKeyDown(event: KeyboardEvent): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const option = filtered[activeIndex >= 0 ? activeIndex : 0];
      if (option) choose(option.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeDropdown();
      trigger.focus();
    }
  }

  document.addEventListener("click", (event) => {
    if (isOpen && !root.contains(event.target as Node)) closeDropdown();
  });
  renderTrigger();
  renderList();

  return {
    el: root,
    getValue: () => value,
    setValue: (nextValue: string) => {
      value = nextValue;
      renderTrigger();
      renderList();
    },
  };
}

export function createMultiSelect(opts: {
  options: SelectOption[];
  values?: string[];
  placeholder?: string;
  emptyText?: string;
  onChange?: (values: string[]) => void;
}): MultiSelectHandle {
  let values = Array.from(new Set(opts.values ?? []));
  let isOpen = false;
  let activeIndex = -1;
  let filtered: SelectOption[] = [];
  const placeholder = opts.placeholder ?? "Select options";
  const emptyText = opts.emptyText ?? "No matches";
  const root = el("div", { className: "search-select ss-multi" });
  const chips = el("div", { className: "ss-chips" });
  const placeholderLabel = el("span", { className: "ss-placeholder" }, placeholder);
  const trigger = el(
    "div",
    {
      className: "ss-trigger ss-chips-trigger",
      role: "combobox",
      tabIndex: 0,
      attrs: { "aria-haspopup": "listbox", "aria-expanded": "false" },
      onClick: () => {
        if (isOpen) closeDropdown();
        else openDropdown();
      },
      onKeyDown: (event) => {
        if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
          event.preventDefault();
          openDropdown();
        } else if (event.key === "Escape") {
          event.preventDefault();
          closeDropdown();
        }
      },
    },
    chips,
    placeholderLabel,
    icon("chevron", "ss-chevron"),
  );
  const search = el("input", {
    type: "search",
    className: "ss-search",
    placeholder: "Search…",
    attrs: { "aria-label": "Search options" },
    onInput: () => {
      activeIndex = 0;
      renderList();
    },
    onKeyDown: handleListKeyDown,
  });
  const list = el("div", { className: "ss-list", role: "listbox", attrs: { "aria-multiselectable": "true" } });
  const dropdown = el("div", { className: "ss-dropdown", hidden: true }, search, list);
  root.appendChild(trigger);
  root.appendChild(dropdown);

  function renderChips(): void {
    clear(chips);
    placeholderLabel.hidden = values.length > 0;
    for (const value of values) {
      const label = optionLabel(opts.options, value);
      const removeButton = el(
        "button",
        {
          type: "button",
          className: "chip-remove btn-icon",
          title: `Remove ${label}`,
          attrs: { "aria-label": `Remove ${label}` },
          onClick: (event) => {
            event.stopPropagation();
            removeValue(value);
          },
        },
        icon("close"),
      );
      chips.appendChild(
        el("span", { className: "chip chip-removable" }, el("span", {}, label), removeButton),
      );
    }
  }

  function renderList(): void {
    const query = search.value.trim().toLowerCase();
    filtered = opts.options.filter((option) => optionMatches(option, query));
    if (activeIndex >= filtered.length) activeIndex = filtered.length ? 0 : -1;
    clear(list);
    if (!filtered.length) {
      list.appendChild(el("div", { className: "ss-empty" }, emptyText));
      return;
    }
    filtered.forEach((option, index) => {
      const selected = values.includes(option.value);
      list.appendChild(
        el(
          "button",
          {
            type: "button",
            className: `ss-option${selected ? " selected" : ""}${index === activeIndex ? " active" : ""}`,
            role: "option",
            attrs: { "aria-selected": String(selected) },
            onClick: () => toggleValue(option.value),
          },
          el("span", { className: "ss-option-label" }, option.label),
          option.meta ? el("span", { className: "ss-option-meta" }, option.meta) : null,
          selected ? icon("check", "ss-check") : null,
        ),
      );
    });
  }

  function removeValue(value: string): void {
    values = values.filter((item) => item !== value);
    renderChips();
    renderList();
    opts.onChange?.([...values]);
  }

  function toggleValue(value: string): void {
    if (values.includes(value)) removeValue(value);
    else {
      values = [...values, value];
      renderChips();
      renderList();
      opts.onChange?.([...values]);
    }
    search.focus();
  }

  function openDropdown(): void {
    if (isOpen) return;
    isOpen = true;
    dropdown.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    activeIndex = 0;
    renderList();
    search.focus();
  }

  function closeDropdown(): void {
    isOpen = false;
    dropdown.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    activeIndex = -1;
  }

  function moveActive(direction: number): void {
    if (!filtered.length) return;
    activeIndex = (activeIndex + direction + filtered.length) % filtered.length;
    renderList();
  }

  function handleListKeyDown(event: KeyboardEvent): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const option = filtered[activeIndex >= 0 ? activeIndex : 0];
      if (option) toggleValue(option.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeDropdown();
      trigger.focus();
    }
  }

  document.addEventListener("click", (event) => {
    if (isOpen && !root.contains(event.target as Node)) closeDropdown();
  });
  renderChips();
  renderList();

  return {
    el: root,
    getValues: () => [...values],
    setValues: (nextValues: string[]) => {
      values = Array.from(new Set(nextValues));
      renderChips();
      renderList();
    },
  };
}
