import { useEffect, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

const PANEL = cn(
  "absolute top-[52px] right-0 bottom-0 z-16 w-[320px] overflow-y-auto border-l border-line bg-bg px-[14px] py-2",
  "@max-[681px]:top-[45%] @max-[681px]:right-0 @max-[681px]:bottom-0 @max-[681px]:left-0 @max-[681px]:z-26 @max-[681px]:w-auto",
  "@max-[681px]:border-l-0 @max-[681px]:border-t @max-[681px]:border-line-strong",
);

export type ArtifactPanelProps = {
  id: string;
  title: string;
  label?: string;
  detail?: string;
  actions?: ReactNode;
  onClose: () => void;
  busy?: boolean;
  titleRef?: Ref<HTMLHeadingElement>;
  stickyTitle?: boolean;
  tall?: boolean;
  bottomInset?: number;
  onBlur?: ComponentProps<"aside">["onBlur"];
  children: ReactNode;
};

export function ArtifactPanel({
  id,
  title,
  label,
  detail,
  actions,
  onClose,
  busy = false,
  titleRef,
  stickyTitle = false,
  tall = false,
  bottomInset = 0,
  onBlur,
  children,
}: ArtifactPanelProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const [opener] = useState<Element | null>(() => (typeof document === "undefined" ? null : document.activeElement));
  useEffect(
    () => () => {
      const active = document.activeElement;
      if (panelRef.current === null || active === null) return;
      if (!panelRef.current.contains(active)) return;
      if (!(opener instanceof HTMLElement) || !opener.isConnected) return;
      opener.focus({ preventScroll: true });
    },
    [opener],
  );
  useDismissLayer(true, onClose, DISMISS_LEVEL.panel);
  return (
    <aside
      ref={panelRef}
      id={id}
      aria-label={label ?? title}
      aria-busy={busy ? true : undefined}
      className={cn(PANEL, tall && "@max-[681px]:top-[12%]")}
      {...(bottomInset > 0 ? { style: { bottom: bottomInset } } : {})}
      onBlur={onBlur}
    >
      <div
        className={cn(
          "mr-[-6px] flex h-11 items-center gap-0.5",
          stickyTitle && "sticky -top-2 z-1 -mx-[14px] -mt-2 h-[52px] bg-bg pt-2 pr-2 pl-[14px]",
        )}
      >
        <div className="min-w-0 flex-1">
          <h2
            ref={titleRef}
            tabIndex={titleRef === undefined ? undefined : -1}
            className="m-0 truncate text-[15px] font-semibold outline-none"
          >
            {title}
          </h2>
          {detail === undefined ? null : <p className="m-0 truncate font-mono text-[11px] text-fg-subtle">{detail}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {actions}
          <ToolbarButton
            label="Close"
            icon="x"
            shortcut="Esc"
            tooltipAlign="end"
            onClick={onClose}
            className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
          />
        </div>
      </div>
      {children}
    </aside>
  );
}
