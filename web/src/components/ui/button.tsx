import type * as React from "react";
import type { JSX } from "react";
import { cn } from "../../lib/utils";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps extends React.ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "icon";
}

const variants: Record<ButtonVariant, string> = {
  primary: "bg-primary text-white hover:bg-primary-hover",
  secondary: "border border-control bg-surface text-foreground hover:bg-hover",
  ghost: "text-muted hover:bg-hover hover:text-foreground",
  danger: "bg-danger-solid text-white hover:bg-danger-solid-hover",
};

const sizes: Record<NonNullable<ButtonProps["size"]>, string> = {
  sm: "h-7 px-2 text-table",
  md: "h-8 px-3 text-body",
  icon: "h-8 w-8",
};

export function buttonClass(
  variant: ButtonVariant = "secondary",
  size: NonNullable<ButtonProps["size"]> = "md",
  className?: string,
): string {
  return cn(
    "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
    variants[variant],
    sizes[size],
    className,
  );
}

export function Button({ variant, size, className, type = "button", ...props }: ButtonProps): JSX.Element {
  return <button type={type} className={buttonClass(variant, size, className)} {...props} />;
}
