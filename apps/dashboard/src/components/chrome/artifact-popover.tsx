import { useRef, type ComponentProps, type ReactNode, type RefObject } from "react";

import { Popover } from "@/components/ui/popover.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { cn } from "@/lib/utils.ts";

export function ArtifactPopover({
  open,
  onOpenChange,
  title,
  width,
  portalContainer,
  returnFocus,
  shouldReturnFocus,
  autoFocus = true,
  outsideIgnoreRef,
  onFocusOutside,
  contentId,
  bodyClassName,
  align = "start",
  leading,
  titleRef,
  footer,
  onOpenFocus,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  width: 320 | 340 | 400;
  portalContainer?: HTMLElement | null;
  returnFocus?: RefObject<HTMLElement | null>;
  shouldReturnFocus?: () => boolean;
  autoFocus?: boolean;
  outsideIgnoreRef?: RefObject<HTMLElement | null>;
  onFocusOutside?: (event: Event) => void;
  contentId?: string;
  bodyClassName?: string;
  align?: "start" | "end";
  leading?: ReactNode;
  titleRef?: RefObject<HTMLHeadingElement | null>;
  footer?: ReactNode;
  onOpenFocus?: () => void;
  children: ReactNode;
}) {
  const windowRef = useRef<HTMLDivElement>(null);
  const anchor = (
    <span
      aria-hidden="true"
      className={cn("pointer-events-none absolute top-[50px] size-0", align === "end" ? "right-[8px]" : "left-[46px]")}
    />
  );
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      anchor={anchor}
      label={title}
      side="bottom"
      align={align}
      sideOffset={0}
      alignOffset={0}
      avoidCollisions={false}
      portalContainer={portalContainer}
      outsideIgnoreRef={outsideIgnoreRef}
      onFocusOutside={onFocusOutside}
      returnFocus={returnFocus}
      shouldReturnFocus={shouldReturnFocus}
      contentId={contentId}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        if (onOpenFocus !== undefined) onOpenFocus();
        else if (autoFocus) windowRef.current?.focus({ preventScroll: true });
      }}
      className={cn(
        "flex max-h-[calc(100dvh-58px)] max-w-[calc(100cqw-16px)] flex-col rounded-[12px] p-[8px_14px_14px] shadow-pop",
        width === 400 ? "w-[400px]" : width === 340 ? "w-[340px]" : "w-[320px]",
        footer !== undefined && "pb-0",
      )}
    >
      <div ref={windowRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        <header className="relative z-10 flex h-11 shrink-0 items-center gap-2">
          {leading}
          <h2
            ref={titleRef}
            tabIndex={titleRef === undefined ? undefined : -1}
            className="m-0 min-w-0 flex-1 truncate text-[15px] font-semibold outline-none"
          >
            {title}
          </h2>
          <ToolbarButton
            label="Close"
            icon="x"
            shortcut="Esc"
            onClick={() => onOpenChange(false)}
            size="md"
            className="-mr-1.5 w-9 @max-[681px]:h-11 @max-[681px]:w-11 @max-[681px]:min-w-11"
          />
        </header>
        <div className={cn("-m-2 min-h-0 overflow-y-auto p-2 text-[13px] text-fg-muted", bodyClassName)}>
          {children}
        </div>
        {footer === undefined ? null : (
          <footer className="-mx-[14px] mt-2 shrink-0 border-t border-line px-[14px] py-2.5">{footer}</footer>
        )}
      </div>
    </Popover>
  );
}

export function ArtifactWindowActions({ children }: { children: ReactNode }) {
  return <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>;
}

export function ArtifactWindowButton({
  primary = false,
  danger = false,
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & { primary?: boolean; danger?: boolean }) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex h-9 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium whitespace-nowrap transition-colors duration-120 disabled:cursor-default disabled:opacity-60",
        primary
          ? "border border-fg bg-fg text-bg enabled:hover:opacity-85"
          : "border border-line-strong bg-transparent text-fg enabled:hover:bg-surface-3",
        danger ? "text-danger-text" : "",
        className,
      )}
      {...props}
    />
  );
}
