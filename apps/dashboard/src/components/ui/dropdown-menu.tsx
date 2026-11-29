import * as MenuPrimitive from "@radix-ui/react-dropdown-menu";
import { useCallback, useState, type ReactElement, type ReactNode } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { floatingSurfaceClass } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/utils.ts";

export function DropdownMenu({
  trigger,
  label,
  open: controlledOpen,
  onOpenChange,
  side = "bottom",
  align = "start",
  className,
  children,
}: {
  trigger: ReactElement;
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
  children: ReactNode;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = controlledOpen ?? innerOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInnerOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );
  useDismissLayer(open, () => setOpen(false), DISMISS_LEVEL.popover);
  return (
    <MenuPrimitive.Root open={open} onOpenChange={setOpen} modal={false}>
      <MenuPrimitive.Trigger asChild>{trigger}</MenuPrimitive.Trigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Content
          aria-label={label}
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          loop
          className={cn(floatingSurfaceClass, "min-w-[200px] p-1", className)}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          {children}
        </MenuPrimitive.Content>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}

const itemClass = (danger: boolean) =>
  cn(
    "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] outline-none select-none",
    "data-[highlighted]:bg-hover data-[disabled]:cursor-default data-[disabled]:text-fg-subtle",
    danger ? "text-danger-text" : "text-fg",
  );

export function DropdownMenuItem({
  icon,
  shortcut,
  danger = false,
  disabled,
  onSelect,
  children,
}: {
  icon?: IconName;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  children: ReactNode;
}) {
  return (
    <MenuPrimitive.Item className={itemClass(danger)} disabled={disabled} onSelect={() => onSelect?.()}>
      {icon === undefined ? null : (
        <Icon name={icon} className={cn("size-4", danger ? "text-current" : "text-fg-subtle")} />
      )}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut === undefined ? null : <span className="pl-4 font-mono text-[11px] text-fg-subtle">{shortcut}</span>}
    </MenuPrimitive.Item>
  );
}

export function DropdownMenuCheckboxItem({
  checked,
  disabled,
  onSelect,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <MenuPrimitive.CheckboxItem
      className={itemClass(false)}
      checked={checked}
      disabled={disabled}
      onSelect={() => onSelect()}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <MenuPrimitive.ItemIndicator>
        <Icon name="check" className="size-3.5" />
      </MenuPrimitive.ItemIndicator>
    </MenuPrimitive.CheckboxItem>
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
