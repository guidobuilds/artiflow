import {
  createContext,
  useContext,
  useId,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { HintPopover, type ControlHint } from "@/components/ui/hint.tsx";
import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { withoutActivationHandlers } from "@/components/ui/toolbar-activation.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/utils.ts";

export type ToolbarButtonSize = "sm" | "md" | "touch";
export type ToolbarButtonTone = "default" | "danger" | "hot" | "exit";
export type ToolbarTooltipSideValue = "top" | "bottom";
export type ToolbarTooltipAlign = "start" | "center" | "end";

export const ToolbarTooltipSide = createContext<ToolbarTooltipSideValue | undefined>(undefined);

const SIZE: Record<ToolbarButtonSize, string> = {
  sm: "h-8 min-w-8 rounded-md px-1.5",
  md: "h-9 min-w-9 rounded-md px-2",
  touch: "h-11 min-w-11 rounded-md px-2",
};

const TONE: Record<ToolbarButtonTone, string> = {
  default: "",
  danger: "hover:text-danger-text",
  hot: "bg-accent-wash text-accent-text hover:bg-accent-wash hover:text-accent-text",
  exit: "bg-fg text-bg hover:bg-fg hover:text-bg hover:opacity-[0.85]",
};

export const toolbarButtonClass = (size: ToolbarButtonSize = "md", tone: ToolbarButtonTone = "default") =>
  cn(
    "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 border-0 text-[14px] font-normal whitespace-nowrap text-fg transition-[background-color] duration-120 motion-reduce:transition-none",
    "hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
    "aria-pressed:bg-fg aria-pressed:text-bg aria-pressed:hover:bg-fg aria-pressed:hover:text-bg",
    "data-[state=open]:bg-fg data-[state=open]:text-bg data-[state=open]:hover:bg-fg data-[state=open]:hover:text-bg",
    TONE[tone],
    SIZE[size],
  );

export type ToolbarButtonProps = Omit<ComponentProps<"button">, "children" | "disabled" | "aria-disabled"> & {
  label: string;
  icon?: IconName;
  shortcut?: string;
  size?: ToolbarButtonSize;
  tone?: ToolbarButtonTone;
  pressed?: boolean;
  disabledReason?: string;
  showLabel?: boolean;
  trailing?: ReactNode;
  chevron?: boolean;
  text?: ReactNode;
  tooltipSide?: ToolbarTooltipSideValue;
  tooltipAlign?: ToolbarTooltipAlign;
  tooltip?: string;
  iconClassName?: string;
  hint?: ControlHint;
  ref?: Ref<HTMLButtonElement>;
};

const BLOCKED_CLASS =
  "aria-disabled:bg-transparent aria-disabled:text-fg-disabled aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-disabled";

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
  chevron = false,
  text,
  tooltipSide,
  tooltipAlign,
  tooltip: tooltipOverride,
  iconClassName,
  hint,
  ref: elementRef,
  className,
  onClick,
  ...props
}: ToolbarButtonProps) {
  const hintId = useId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const blocked = disabledReason !== undefined;
  const contextSide = useContext(ToolbarTooltipSide);
  const side = tooltipSide ?? contextSide ?? "bottom";
  const align = tooltipAlign ?? "center";
  const tooltip =
    tooltipOverride !== undefined
      ? blocked
        ? [tooltipOverride, disabledReason].join("\n")
        : tooltipOverride
      : blocked
        ? [label, disabledReason].join("\n")
        : shortcut === undefined
          ? label
          : `${label}\u2003${shortcut}`;
  const forwardedProps = blocked ? withoutActivationHandlers({ ...props, onClick }) : props;
  const assignRef = (node: HTMLButtonElement | null) => {
    buttonRef.current = node;
    if (elementRef === null || elementRef === undefined) return;
    if (typeof elementRef === "function") elementRef(node);
    else (elementRef as { current: HTMLButtonElement | null }).current = node;
  };
  const describedBy =
    hint === undefined
      ? props["aria-describedby"]
      : [props["aria-describedby"], hintId].filter((entry) => entry !== undefined && entry !== "").join(" ");
  return (
    <>
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>
          <button
            {...forwardedProps}
            ref={assignRef}
            type="button"
            disabled={undefined}
            aria-label={label}
            aria-pressed={hint === undefined ? pressed : undefined}
            aria-disabled={blocked ? true : undefined}
            aria-describedby={describedBy === "" ? undefined : describedBy}
            data-hint-open={hint === undefined ? undefined : "true"}
            className={cn(
              toolbarButtonClass(size, tone),
              blocked && BLOCKED_CLASS,
              hint !== undefined && "bg-surface-3 hover:bg-surface-3",
              className,
            )}
            onClick={(event) => {
              if (blocked) {
                event.preventDefault();
                event.stopPropagation();
                return;
              }
              onClick?.(event);
            }}
          >
            {icon === undefined ? null : <Icon name={icon} className={cn("size-[18px]", iconClassName)} />}
            {showLabel ? <span>{label}</span> : null}
            {text === undefined ? null : <span>{text}</span>}
            {trailing}
            {chevron ? <Icon name="chev" className="size-[13px] -ml-0.5" /> : null}
          </button>
        </TooltipTrigger>
        {hint === undefined ? (
          <TooltipContent side={side} align={align}>
            {tooltip}
          </TooltipContent>
        ) : null}
      </Tooltip>
      {hint === undefined ? null : <HintPopover hint={hint} anchorRef={buttonRef} contentId={hintId} />}
    </>
  );
}

const FOCUSABLE = "button:not(:disabled), select:not(:disabled), input:not(:disabled)";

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
  tooltipSide,
  className,
  onKeyDown,
  children,
  ref: elementRef,
  ...props
}: ComponentProps<"div"> & {
  label: string;
  floating?: boolean;
  tooltipSide?: ToolbarTooltipSideValue;
}) {
  const parentSide = useContext(ToolbarTooltipSide);
  const side = tooltipSide ?? parentSide;
  return (
    <ToolbarTooltipSide.Provider value={side}>
      <div
        {...props}
        ref={elementRef}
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
      >
        {children}
      </div>
    </ToolbarTooltipSide.Provider>
  );
}

export function ToolbarSeparator({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("mx-[3px] h-5 w-px shrink-0 bg-line-strong", className)} />;
}
