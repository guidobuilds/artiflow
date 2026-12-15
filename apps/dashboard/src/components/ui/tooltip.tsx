import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils.ts";

export const TooltipProvider = (props: ComponentProps<typeof TooltipPrimitive.Provider>) => (
  <TooltipPrimitive.Provider delayDuration={350} skipDelayDuration={300} {...props} />
);

export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

const ALIGN: Record<string, string> = {
  start: "text-left",
  center: "text-center",
  end: "text-right",
};

export function TooltipContent({
  className,
  side,
  align = "center",
  sideOffset,
  onEscapeKeyDown,
  children,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Content>) {
  const offset = sideOffset ?? (side === "top" || side === undefined ? 10 : 8);
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        side={side}
        align={align}
        sideOffset={offset}
        onEscapeKeyDown={(event) => {
          onEscapeKeyDown?.(event);
          event.stopPropagation();
          event.stopImmediatePropagation();
        }}
        className={cn(
          "z-50 max-w-[240px] rounded-[7px] bg-fg px-2.5 py-1.5 text-[12.5px] leading-[1.4] font-normal whitespace-pre-line text-bg",
          ALIGN[align] ?? "text-center",
          className,
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}
