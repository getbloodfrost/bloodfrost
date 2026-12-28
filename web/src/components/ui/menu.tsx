import type * as React from "react";
import type { JSX } from "react";
import { Menu } from "@base-ui/react/menu";
import { Ellipsis } from "lucide-react";
import { cn } from "../../lib/utils";
import { buttonClass } from "./button";

export interface MenuAction {
  label: string;
  /** Names the target too, such as "Revoke key Production", for assistive technology. */
  ariaLabel?: string;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export const menuPopupClass =
  "min-w-44 max-w-72 rounded-md border border-border bg-elevated p-1 text-foreground outline-none";

export function MenuItems({ actions }: { actions: MenuAction[] }): JSX.Element {
  return (
    <>
      {actions.map((action) => (
        <Menu.Item
          key={action.label}
          aria-label={action.ariaLabel}
          disabled={action.disabled}
          onClick={action.onSelect}
          className={cn(
            "flex h-8 cursor-pointer select-none items-center gap-2 rounded px-2 text-body outline-none data-[highlighted]:bg-hover data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
            action.danger ? "text-danger" : "[&_svg]:text-muted",
          )}
        >
          {action.icon}
          {action.label}
        </Menu.Item>
      ))}
    </>
  );
}

export function DropdownMenu({
  label,
  trigger,
  triggerClassName,
  header,
  actions,
}: {
  label: string;
  trigger: React.ReactNode;
  triggerClassName?: string;
  header?: React.ReactNode;
  actions: MenuAction[];
}): JSX.Element {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger type="button" aria-label={label} className={triggerClassName ?? buttonClass("ghost", "icon", "size-7")}>
        {trigger}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className="z-[60]">
          <Menu.Popup className={menuPopupClass}>
            {header}
            <MenuItems actions={actions} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function RowMenu({ label, actions }: { label: string; actions: MenuAction[] }): JSX.Element | null {
  if (!actions.length) return null;
  return <DropdownMenu label={label} trigger={<Ellipsis aria-hidden="true" />} actions={actions} />;
}
