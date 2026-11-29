import type { ComponentProps, KeyboardEvent, ReactNode } from "react";

import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { Kbd } from "@/components/ui/kbd.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/utils.ts";

export type ToolbarButtonSize = "md" | "lg";

const SIZE: Record<ToolbarButtonSize, string> = {
  md: "h-8 min-w-8 rounded-[7px] px-1.5",
  lg: "h-9 min-w-9 rounded-[9px] px-2",
};

export const toolbarButtonClass = (size: ToolbarButtonSize = "md", tone: "default" | "danger" = "default") =>
  cn(
    "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 text-[12.5px] font-medium whitespace-nowrap text-fg-muted transition-colors duration-120",
    "hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fg-muted",
    "aria-pressed:bg-selected aria-pressed:text-fg data-[state=open]:bg-selected data-[state=open]:text-fg",
    "aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-muted",
    tone === "danger" && "hover:text-danger-text",
    SIZE[size],
  );

export type ToolbarButtonProps = Omit<ComponentProps<"button">, "children"> & {
  label: string;
  icon?: IconName;
  shortcut?: string;
  size?: ToolbarButtonSize;
  tone?: "default" | "danger";
  pressed?: boolean;
  disabledReason?: string;
  showLabel?: boolean;
  trailing?: ReactNode;
};

export function ToolbarButton({
  label,
  icon,
  shortcut,
  size = "md",
  tone = "default",
  pressed,
  disabledReason,
  showLabel = false,
  trailing,
  className,
  onClick,
  ...props
}: ToolbarButtonProps) {
  const blocked = disabledReason !== undefined;
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={showLabel ? undefined : label}
          aria-pressed={pressed}
          aria-disabled={blocked || undefined}
          className={cn(toolbarButtonClass(size, tone), className)}
          onClick={(event) => {
            if (blocked) {
              event.preventDefault();
              return;
            }
            onClick?.(event);
          }}
          {...props}
        >
          {icon === undefined ? null : <Icon name={icon} className="size-[18px]" />}
          {showLabel ? <span>{label}</span> : null}
          {trailing}
        </button>
      </TooltipTrigger>
      <TooltipContent className="flex items-center gap-2">
        <span>{label}</span>
        {blocked ? <span className="text-fg-subtle">· {disabledReason}</span> : null}
        {shortcut === undefined ? null : <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

const FOCUSABLE = "button:not([aria-disabled='true']):not(:disabled), select:not(:disabled), input:not(:disabled)";

const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  if (step === 0) return;
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (at === -1) return;
  event.preventDefault();
  items[(at + step + items.length) % items.length]?.focus();
};

export function Toolbar({
  label,
  floating = false,
  className,
  onKeyDown,
  ...props
}: ComponentProps<"div"> & { label: string; floating?: boolean }) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      className={cn(
        "flex items-center gap-0.5",
        floating && "rounded-[11px] border border-line-strong bg-bg-raised p-[3px] shadow-floating",
        className,
      )}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (!event.defaultPrevented) moveFocus(event);
      }}
      {...props}
    />
  );
}

export function ToolbarSeparator({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("mx-[3px] h-5 w-px shrink-0 bg-line-strong", className)} />;
}
