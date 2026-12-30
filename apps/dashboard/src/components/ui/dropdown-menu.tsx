import * as MenuPrimitive from "@radix-ui/react-dropdown-menu";
import {
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer, useFloatingDismissLevel } from "@/components/ui/use-dismiss-layer.ts";
import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { floatingSurfaceClass } from "@/components/ui/popover.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/utils.ts";

type MenuSize = "sm" | "lg";

type MenuConfig = {
  size: MenuSize;
  touch: boolean;
  portalContainer?: HTMLElement | null;
  submenuOpenId: string | null;
  setSubmenuOpenId: Dispatch<SetStateAction<string | null>>;
  submenuTriggerRef: RefObject<HTMLDivElement | null>;
  submenuTriggers: RefObject<Map<string, RefObject<HTMLDivElement | null>>>;
};

const DEFAULT_SUBMENU_TRIGGERS: RefObject<Map<string, RefObject<HTMLDivElement | null>>> = { current: new Map() };

const MenuConfigContext = createContext<MenuConfig>({
  size: "sm",
  touch: false,
  submenuOpenId: null,
  setSubmenuOpenId: () => {},
  submenuTriggerRef: { current: null },
  submenuTriggers: DEFAULT_SUBMENU_TRIGGERS,
});

export function DropdownMenu({
  trigger,
  label,
  open: controlledOpen,
  onOpenChange,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  alignOffset = 0,
  avoidCollisions = true,
  size = "sm",
  touch = false,
  portalContainer,
  returnFocus,
  shouldReturnFocus,
  keepFocusOnPointerOpen = false,
  className,
  children,
}: {
  trigger: ReactElement;
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  alignOffset?: number;
  avoidCollisions?: boolean;
  size?: MenuSize;
  touch?: boolean;
  portalContainer?: HTMLElement | null;
  returnFocus?: RefObject<HTMLElement | null>;
  shouldReturnFocus?: () => boolean;
  keepFocusOnPointerOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const [submenuOpenId, setSubmenuOpenId] = useState<string | null>(null);
  const submenuTriggers = useRef(new Map<string, RefObject<HTMLDivElement | null>>());
  const pointerOpenedRef = useRef(false);
  const open = controlledOpen ?? innerOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInnerOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );
  useEffect(() => {
    if (!open) setSubmenuOpenId(null);
  }, [open]);
  const closeTop = useCallback(() => {
    if (submenuOpenId !== null) {
      const trigger = submenuTriggers.current.get(submenuOpenId)?.current;
      setSubmenuOpenId(null);
      trigger?.focus({ preventScroll: true });
      return;
    }
    setOpen(false);
  }, [setOpen, submenuOpenId]);
  useDismissLayer(open, closeTop, useFloatingDismissLevel(DISMISS_LEVEL.popover));
  const trackedTrigger = isValidElement(trigger)
    ? cloneElement(
        trigger as ReactElement<{
          onPointerDownCapture?: (event: ReactPointerEvent<HTMLElement>) => void;
          onKeyDownCapture?: (event: ReactKeyboardEvent<HTMLElement>) => void;
        }>,
        {
          onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => {
            pointerOpenedRef.current = true;
            (
              trigger.props as { onPointerDownCapture?: (event: ReactPointerEvent<HTMLElement>) => void }
            ).onPointerDownCapture?.(event);
          },
          onKeyDownCapture: (event: ReactKeyboardEvent<HTMLElement>) => {
            pointerOpenedRef.current = false;
            (
              trigger.props as { onKeyDownCapture?: (event: ReactKeyboardEvent<HTMLElement>) => void }
            ).onKeyDownCapture?.(event);
          },
        },
      )
    : trigger;
  return (
    <MenuConfigContext.Provider
      value={{
        size,
        touch,
        portalContainer,
        submenuOpenId,
        setSubmenuOpenId,
        submenuTriggerRef: { current: null },
        submenuTriggers,
      }}
    >
      <MenuPrimitive.Root open={open} onOpenChange={setOpen} modal={false}>
        <MenuPrimitive.Trigger asChild>{trackedTrigger}</MenuPrimitive.Trigger>
        <MenuPrimitive.Portal container={portalContainer ?? undefined}>
          <MenuPrimitive.Content
            aria-label={label}
            aria-labelledby={undefined}
            side={side}
            align={align}
            sideOffset={sideOffset}
            alignOffset={alignOffset}
            avoidCollisions={avoidCollisions}
            collisionPadding={8}
            loop
            className={cn(
              floatingSurfaceClass,
              "data-[state=closed]:pointer-events-none data-[state=closed]:animate-none",
              size === "lg" ? "min-w-0 rounded-[12px] p-[6px] shadow-pop" : "min-w-[200px] p-1",
              className,
            )}
            onEscapeKeyDown={(event) => event.preventDefault()}
            {...{
              onOpenAutoFocus: (event: Event) => {
                if (keepFocusOnPointerOpen && pointerOpenedRef.current) event.preventDefault();
              },
            }}
            onMouseDown={(event) => {
              if (keepFocusOnPointerOpen && pointerOpenedRef.current) event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              if (shouldReturnFocus !== undefined && !shouldReturnFocus()) {
                event.preventDefault();
                return;
              }
              if (returnFocus === undefined) return;
              event.preventDefault();
              const target = returnFocus.current;
              if (target === null || !target.isConnected) return;
              const active = document.activeElement;
              const content = event.currentTarget as HTMLElement | null;
              const focusInsideContent = content !== null && active !== null && content.contains(active);
              const focusStayed =
                active === null ||
                active === document.body ||
                active === target ||
                target.contains(active) ||
                focusInsideContent;
              if (focusStayed) target.focus({ preventScroll: true });
            }}
          >
            {children}
          </MenuPrimitive.Content>
        </MenuPrimitive.Portal>
      </MenuPrimitive.Root>
    </MenuConfigContext.Provider>
  );
}

const itemClass = (danger: boolean, size: MenuSize, touch: boolean) =>
  size === "lg"
    ? cn(
        "flex h-[38px] w-full cursor-pointer items-center gap-[10px] rounded-[8px] px-[10px] text-[14px] outline-none select-none",
        "data-[highlighted]:bg-surface-3",
        "aria-disabled:cursor-not-allowed aria-disabled:text-fg-disabled aria-disabled:hover:bg-transparent aria-disabled:data-[highlighted]:bg-transparent",
        "data-[disabled]:cursor-default data-[disabled]:text-fg-disabled",
        "@max-[681px]:h-11",
        danger ? "text-danger-text" : "text-fg",
      )
    : cn(
        "flex w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 outline-none select-none",
        touch ? "h-11 text-[14px]" : "h-8 text-[13px]",
        "data-[highlighted]:bg-hover data-[disabled]:cursor-default data-[disabled]:text-fg-subtle",
        danger ? "text-danger-text" : "text-fg",
      );

export function DropdownMenuItem({
  icon,
  shortcut,
  danger = false,
  disabled,
  disabledReason,
  onSelect,
  children,
}: {
  icon?: IconName;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onSelect?: () => void;
  children: ReactNode;
}) {
  const { size, touch } = useContext(MenuConfigContext);
  const blocked = disabled === true || disabledReason !== undefined;
  const item = (
    <MenuPrimitive.Item
      className={itemClass(danger, size, touch)}
      {...(disabledReason === undefined ? {} : { "aria-disabled": true })}
      disabled={disabled === true}
      onSelect={(event) => {
        if (blocked) {
          event.preventDefault();
          return;
        }
        onSelect?.();
      }}
    >
      {icon === undefined ? null : (
        <Icon
          name={icon}
          className={cn(
            size === "lg" ? "size-[18px]" : "size-4",
            size === "lg" || danger ? "text-current" : "text-fg-subtle",
          )}
        />
      )}
      <span className={cn("min-w-0 flex-1 truncate", size === "lg" && blocked ? "text-fg-disabled" : "")}>
        {children}
      </span>
      {shortcut === undefined ? null : (
        <span
          className={cn(
            size === "lg" ? "pl-4 text-[12px] text-fg-muted" : "pl-4 font-mono text-[11px] text-fg-subtle",
            blocked && size === "lg" ? "text-fg-disabled" : "",
          )}
        >
          {shortcut}
        </span>
      )}
    </MenuPrimitive.Item>
  );
  if (disabledReason === undefined) return item;
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>{item}</TooltipTrigger>
      <TooltipContent side="right">{disabledReason}</TooltipContent>
    </Tooltip>
  );
}

export function DropdownMenuCheckboxItem({
  checked,
  disabled,
  disabledReason,
  onSelect,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  const { size, touch } = useContext(MenuConfigContext);
  const blocked = disabled === true || disabledReason !== undefined;
  const item = (
    <MenuPrimitive.CheckboxItem
      className={itemClass(false, size, touch)}
      checked={checked}
      aria-checked={checked}
      {...(disabledReason === undefined ? {} : { "aria-disabled": true })}
      disabled={disabled === true}
      onSelect={(event) => {
        if (blocked) {
          event.preventDefault();
          return;
        }
        onSelect();
      }}
    >
      {size === "lg" ? (
        <span className="grid size-[18px] shrink-0 place-items-center">
          <MenuPrimitive.ItemIndicator>
            <Icon name="check" className="size-[18px]" />
          </MenuPrimitive.ItemIndicator>
        </span>
      ) : null}
      <span className={cn("min-w-0 flex-1 truncate", size === "lg" && blocked ? "text-fg-disabled" : "")}>
        {children}
      </span>
      {size === "lg" ? null : (
        <MenuPrimitive.ItemIndicator>
          <Icon name="check" className="size-3.5" />
        </MenuPrimitive.ItemIndicator>
      )}
    </MenuPrimitive.CheckboxItem>
  );
  if (disabledReason === undefined) return item;
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>{item}</TooltipTrigger>
      <TooltipContent side="right">{disabledReason}</TooltipContent>
    </Tooltip>
  );
}

export function DropdownMenuRadioGroup({
  value,
  onValueChange,
  children,
}: {
  value: string;
  onValueChange?: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <MenuPrimitive.RadioGroup value={value} onValueChange={onValueChange}>
      {children}
    </MenuPrimitive.RadioGroup>
  );
}

export function DropdownMenuRadioItem({
  value,
  icon,
  description,
  disabled,
  disabledReason,
  onSelect,
  children,
}: {
  value: string;
  icon?: IconName;
  description?: string;
  disabled?: boolean;
  disabledReason?: string;
  onSelect?: () => void;
  children: ReactNode;
}) {
  const { size, touch } = useContext(MenuConfigContext);
  const blocked = disabled === true || disabledReason !== undefined;
  const twoLine = description !== undefined;
  const item = (
    <MenuPrimitive.RadioItem
      value={value}
      className={cn(
        itemClass(false, size, touch),
        twoLine && "h-auto min-h-[48px] items-center gap-3 py-1.5 pr-2.5 pl-2.5",
        twoLine && size === "lg" && blocked && "text-fg-disabled",
      )}
      {...(disabledReason === undefined ? {} : { "aria-disabled": true })}
      disabled={disabled === true}
      onSelect={(event) => {
        if (blocked) {
          event.preventDefault();
          return;
        }
        onSelect?.();
      }}
    >
      {icon === undefined ? null : (
        <Icon
          name={icon}
          className={cn(
            twoLine ? "size-[18px] shrink-0" : size === "lg" ? "size-[18px]" : "size-4",
            twoLine ? "text-current" : size === "lg" ? "text-current" : "text-fg-subtle",
          )}
        />
      )}
      {twoLine ? (
        <span className="min-w-0 flex-1">
          <span
            className={cn("block truncate", size === "lg" ? "text-[14px] leading-[20px] font-medium" : "text-[13px]")}
          >
            {children}
          </span>
          <span
            className={cn(
              "block truncate",
              size === "lg" ? "text-[12.5px] leading-[17px]" : "text-[11.5px]",
              blocked ? "text-fg-disabled" : "text-fg-muted",
            )}
          >
            {description}
          </span>
        </span>
      ) : (
        <span className={cn("min-w-0 flex-1 truncate", size === "lg" && blocked ? "text-fg-disabled" : "")}>
          {children}
        </span>
      )}
      <MenuPrimitive.ItemIndicator>
        <Icon
          name="check"
          className={twoLine || size === "lg" ? "size-[18px] shrink-0 text-fg" : "size-3.5 shrink-0"}
        />
      </MenuPrimitive.ItemIndicator>
    </MenuPrimitive.RadioItem>
  );
  if (disabledReason === undefined) return item;
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>{item}</TooltipTrigger>
      <TooltipContent side="right">{disabledReason}</TooltipContent>
    </Tooltip>
  );
}

export function DropdownMenuSub({ children }: { children: ReactNode }) {
  const parent = useContext(MenuConfigContext);
  const id = useId();
  const triggerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const triggers = parent.submenuTriggers.current;
    triggers.set(id, triggerRef);
    return () => {
      triggers.delete(id);
    };
  }, [id, parent.submenuTriggers]);
  const open = parent.submenuOpenId === id;
  const onOpenChange = (next: boolean) => {
    parent.setSubmenuOpenId((current) => {
      if (next) return id;
      return current === id ? null : current;
    });
  };
  return (
    <MenuConfigContext.Provider value={{ ...parent, submenuTriggerRef: triggerRef }}>
      <MenuPrimitive.Sub open={open} onOpenChange={onOpenChange}>
        {children}
      </MenuPrimitive.Sub>
    </MenuConfigContext.Provider>
  );
}

export function DropdownMenuSubTrigger({
  icon,
  shortcut,
  disabled,
  disabledReason,
  children,
}: {
  icon?: IconName;
  shortcut?: string;
  disabled?: boolean;
  disabledReason?: string;
  children: ReactNode;
}) {
  const { size, touch, submenuTriggerRef } = useContext(MenuConfigContext);
  const blocked = disabled === true || disabledReason !== undefined;
  const item = (
    <MenuPrimitive.SubTrigger
      ref={(node) => {
        submenuTriggerRef.current = node;
      }}
      className={itemClass(false, size, touch)}
      {...(disabledReason === undefined ? {} : { "aria-disabled": true })}
      disabled={disabled === true}
    >
      {icon === undefined ? null : (
        <Icon name={icon} className={cn(size === "lg" ? "size-[18px] text-current" : "size-4 text-fg-subtle")} />
      )}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut === undefined ? null : (
        <span
          className={cn(
            size === "lg" ? "pl-4 text-[12px] text-fg-muted" : "pl-4 font-mono text-[11px] text-fg-subtle",
            blocked ? "text-fg-disabled" : "",
          )}
        >
          {shortcut}
        </span>
      )}
      <Icon name="right" className={cn(size === "lg" ? "size-[16px] text-current" : "size-3.5 text-fg-subtle")} />
    </MenuPrimitive.SubTrigger>
  );
  if (disabledReason === undefined) return item;
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>{item}</TooltipTrigger>
      <TooltipContent side="right">{disabledReason}</TooltipContent>
    </Tooltip>
  );
}

type SubmenuPlacement = { readonly sideOffset: number; readonly alignOffset: number };

const submenuPlacementOf = (
  portalContainer: HTMLElement | null | undefined,
  trigger: HTMLElement | null,
): SubmenuPlacement => {
  const width =
    portalContainer !== null && portalContainer !== undefined
      ? portalContainer.getBoundingClientRect().width
      : typeof window === "undefined"
        ? Number.POSITIVE_INFINITY
        : window.innerWidth;
  if (width > 680) return { sideOffset: 6, alignOffset: -6 };
  const rowWidth = trigger?.getBoundingClientRect().width ?? 232;
  return { sideOffset: -Math.round(rowWidth), alignOffset: 44 };
};

export function DropdownMenuSubContent({
  label,
  className,
  children,
}: {
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  const { size, portalContainer, submenuTriggerRef } = useContext(MenuConfigContext);
  const [placement, setPlacement] = useState<SubmenuPlacement>(() =>
    submenuPlacementOf(portalContainer, submenuTriggerRef.current),
  );
  useLayoutEffect(() => {
    const next = submenuPlacementOf(portalContainer, submenuTriggerRef.current);
    setPlacement((current) =>
      current.sideOffset === next.sideOffset && current.alignOffset === next.alignOffset ? current : next,
    );
  }, [portalContainer, submenuTriggerRef]);
  return (
    <MenuPrimitive.Portal container={portalContainer ?? undefined}>
      <MenuPrimitive.SubContent
        aria-label={label}
        sideOffset={placement.sideOffset}
        alignOffset={placement.alignOffset}
        avoidCollisions
        collisionPadding={8}
        className={cn(
          floatingSurfaceClass,
          size === "lg"
            ? "min-w-[200px] max-w-[calc(100cqw-16px)] rounded-[12px] p-[6px] shadow-pop"
            : "min-w-[180px] p-1",
          className,
        )}
        onEscapeKeyDown={(event) => event.preventDefault()}
      >
        {children}
      </MenuPrimitive.SubContent>
    </MenuPrimitive.Portal>
  );
}

export function DropdownMenuLabel({ children }: { children: ReactNode }) {
  return (
    <MenuPrimitive.Label className="px-2.5 pt-2 pb-1 font-mono text-[10.5px] tracking-[0.08em] text-fg-subtle uppercase">
      {children}
    </MenuPrimitive.Label>
  );
}

export function DropdownMenuSeparator() {
  return <MenuPrimitive.Separator className="mx-0.5 my-1 h-px bg-line" />;
}
