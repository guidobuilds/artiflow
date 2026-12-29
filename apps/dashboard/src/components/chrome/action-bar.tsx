import { Fragment, type ReactElement, type ReactNode } from "react";

import { Toolbar, ToolbarButton, ToolbarSeparator, type ToolbarButtonProps } from "@/components/ui/toolbar.tsx";
import { cn } from "@/lib/utils.ts";

import { visibleBarItems, type BarItem } from "./action-bar-items.ts";

export type BarAction = Omit<ToolbarButtonProps, "disabledReason"> & {
  readonly render?: (button: ReactElement) => ReactNode;
};

export type ActionBarProps = {
  label: string;
  items: readonly BarItem<BarAction>[];
  placement: "float" | "dock-left" | "dock-right" | "corner";
};

const PLACEMENT: Record<ActionBarProps["placement"], string> = {
  float: cn(
    "absolute bottom-4 left-1/2 z-[15] -translate-x-1/2 gap-px rounded-[13px] border border-line-strong bg-bg-raised p-[5px] shadow-bar",
    "@min-[681px]:group-data-[panel=true]/frame:left-[calc(50%-160px)]",
    "@max-[681px]:right-3 @max-[681px]:left-[76px] @max-[681px]:translate-x-0 @max-[681px]:justify-start @max-[681px]:overflow-x-auto @max-[681px]:[scrollbar-width:none] @max-[681px]:[&::-webkit-scrollbar]:hidden",
    "@max-[681px]:[&_button]:h-11 @max-[681px]:[&_button]:min-w-[42px]",
    "@max-[681px]:group-data-[few=true]/frame:right-auto",
    "@max-[681px]:group-data-[mode=play]/frame:left-1/2 @max-[681px]:group-data-[mode=play]/frame:right-auto @max-[681px]:group-data-[mode=play]/frame:translate-x-[-50%] @max-[681px]:group-data-[mode=play]/frame:max-w-[calc(100%-24px)]",
    "@max-[681px]:group-data-[mode=full]/frame:left-1/2 @max-[681px]:group-data-[mode=full]/frame:right-auto @max-[681px]:group-data-[mode=full]/frame:translate-x-[-50%] @max-[681px]:group-data-[mode=full]/frame:max-w-[calc(100%-24px)]",
  ),
  "dock-left": cn(
    "absolute bottom-4 left-4 z-[14] gap-0 rounded-[13px] border border-line-strong bg-bg-raised p-[5px]",
    "@max-[681px]:left-3",
    "@max-[681px]:[&_button]:h-11 @max-[681px]:[&_button]:min-w-11",
  ),
  "dock-right": cn(
    "absolute right-4 bottom-4 z-[14] gap-0 rounded-[13px] border border-line-strong bg-bg-raised p-[5px]",
    "@min-[681px]:group-data-[panel=true]/frame:right-[336px]",
    "@max-[681px]:hidden",
  ),
  corner: cn(
    "absolute top-[68px] right-4 z-[17] gap-0 rounded-[13px] border border-line-strong bg-bg-raised p-[5px]",
    "@min-[681px]:group-data-[panel=true]/frame:right-[336px]",
    "@max-[681px]:top-16 @max-[681px]:right-3",
    "@max-[681px]:[&_button]:h-11 @max-[681px]:[&_button]:min-w-11",
  ),
};

const LAST_FLOAT_BUTTON = cn(
  "@max-[681px]:sticky @max-[681px]:right-[-5px] @max-[681px]:bg-bg-raised @max-[681px]:hover:bg-bg-raised",
  "@max-[681px]:aria-pressed:bg-fg @max-[681px]:aria-pressed:hover:bg-fg",
  "aria-disabled:bg-bg-raised aria-disabled:hover:bg-bg-raised",
  "@max-[681px]:group-data-[mode=play]/frame:static @max-[681px]:group-data-[mode=play]/frame:right-auto",
  "@max-[681px]:group-data-[mode=full]/frame:static @max-[681px]:group-data-[mode=full]/frame:right-auto",
);

export function ActionBar({ label, items, placement }: ActionBarProps) {
  const visible = visibleBarItems(items);
  if (visible.length === 0) return null;
  const actions = visible.filter((item) => item.type === "action");
  const firstId = actions[0]?.id;
  const lastId = actions[actions.length - 1]?.id;
  const side = placement === "corner" ? "bottom" : "top";
  return (
    <Toolbar label={label} tooltipSide={side} className={PLACEMENT[placement]}>
      {visible.map((item) => {
        if (item.type === "separator") {
          return <ToolbarSeparator key={item.id} className={cn("mx-[5px]", item.className)} />;
        }
        if (item.type === "text") {
          return (
            <span
              key={item.id}
              className="inline-flex min-w-11 shrink-0 items-center justify-center px-1.5 text-center text-[13px] text-fg tabular-nums"
            >
              {item.text}
            </span>
          );
        }
        const { render, ...action } = item.value;
        const align =
          placement === "corner" ? "end" : item.id === firstId ? "start" : item.id === lastId ? "end" : "center";
        const button = (
          <ToolbarButton
            {...action}
            label={action.label}
            disabledReason={item.control.kind === "blocked" ? item.control.reason : undefined}
            tooltipSide={side}
            tooltipAlign={align}
            className={cn(action.className, placement === "float" && item.id === lastId && LAST_FLOAT_BUTTON)}
          />
        );
        return <Fragment key={item.id}>{render ? render(button) : button}</Fragment>;
      })}
    </Toolbar>
  );
}
