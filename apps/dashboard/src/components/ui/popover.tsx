import * as PopoverPrimitive from "@radix-ui/react-popover";
import { useCallback, useState, type CSSProperties, type ReactElement, type ReactNode, type RefObject } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer, useFloatingDismissLevel } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

export const floatingSurfaceClass =
  "z-40 rounded-[11px] border border-line-strong bg-bg-raised text-fg shadow-floating animate-pop-in outline-none";

type PopoverBaseProps = {
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  alignOffset?: number;
  avoidCollisions?: boolean;
  collisionPadding?: number;
  hideWhenDetached?: boolean;
  portalContainer?: HTMLElement | null;
  outsideIgnoreRef?: RefObject<HTMLElement | null>;
  returnFocus?: RefObject<HTMLElement | null>;
  shouldReturnFocus?: () => boolean;
  contentId?: string;
  role?: string;
  onInteractOutside?: (event: Event) => void;
  onFocusOutside?: (event: Event) => void;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
};

export type PopoverAnchorRef = RefObject<{ getBoundingClientRect(): DOMRect } | null>;

type PopoverTargetProps =
  | { trigger: ReactElement; anchor?: never; anchorRef?: PopoverAnchorRef }
  | { anchor: ReactElement; trigger?: never; anchorRef?: never }
  | { anchorRef: PopoverAnchorRef; trigger?: never; anchor?: never };

export function Popover({
  trigger,
  anchor,
  anchorRef,
  label,
  open: controlledOpen,
  onOpenChange,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  alignOffset = 0,
  avoidCollisions = true,
  collisionPadding = 8,
  hideWhenDetached = false,
  portalContainer,
  outsideIgnoreRef,
  returnFocus,
  shouldReturnFocus,
  contentId,
  role = "dialog",
  onInteractOutside,
  onFocusOutside,
  onOpenAutoFocus,
  onCloseAutoFocus,
  className,
  style,
  children,
}: PopoverBaseProps & PopoverTargetProps) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = controlledOpen ?? innerOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInnerOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );
  useDismissLayer(open, () => setOpen(false), useFloatingDismissLevel(DISMISS_LEVEL.popover));
  const isIgnoredOutside = (target: EventTarget | null): boolean => {
    const ignored = outsideIgnoreRef?.current;
    return ignored !== null && ignored !== undefined && target instanceof Node && ignored.contains(target);
  };
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen} modal={false}>
      {anchorRef === undefined ? null : <PopoverPrimitive.Anchor virtualRef={anchorRef} />}
      {anchor === undefined ? null : <PopoverPrimitive.Anchor asChild>{anchor}</PopoverPrimitive.Anchor>}
      {trigger === undefined ? null : <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>}
      <PopoverPrimitive.Portal container={portalContainer ?? undefined}>
        <PopoverPrimitive.Content
          id={contentId}
          role={role}
          aria-label={role === "presentation" ? undefined : label}
          side={side}
          align={align}
          sideOffset={sideOffset}
          alignOffset={alignOffset}
          avoidCollisions={avoidCollisions}
          collisionPadding={collisionPadding}
          hideWhenDetached={hideWhenDetached}
          style={style}
          className={cn(floatingSurfaceClass, "p-2.5", className)}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onOpenAutoFocus={onOpenAutoFocus}
          onInteractOutside={(event) => {
            if (isIgnoredOutside(event.target)) {
              event.preventDefault();
              return;
            }
            onInteractOutside?.(event);
          }}
          onFocusOutside={(event) => {
            if (isIgnoredOutside(event.target)) event.preventDefault();
            onFocusOutside?.(event);
          }}
          onCloseAutoFocus={(event) => {
            onCloseAutoFocus?.(event);
            if (event.defaultPrevented) return;
            if (shouldReturnFocus !== undefined && !shouldReturnFocus()) {
              event.preventDefault();
              return;
            }
            if (returnFocus === undefined) {
              event.preventDefault();
              return;
            }
            event.preventDefault();
            const target = returnFocus.current;
            if (target !== null && target.isConnected) target.focus({ preventScroll: true });
          }}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
