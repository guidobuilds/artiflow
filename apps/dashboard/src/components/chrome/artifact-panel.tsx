import { useEffect, useRef, useState, type ComponentProps, type ReactNode, type Ref, type RefObject } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

const PANEL = cn(
  "absolute top-[52px] right-0 bottom-0 z-16 w-[320px] overflow-y-auto border-l border-line bg-bg px-[14px] py-2",
  "@max-[681px]:top-[45%] @max-[681px]:right-0 @max-[681px]:bottom-0 @max-[681px]:left-0 @max-[681px]:z-26 @max-[681px]:w-auto",
  "@max-[681px]:border-l-0 @max-[681px]:border-t @max-[681px]:border-line-strong",
);

const FLOATING = cn(
  "absolute top-[124px] right-4 z-16 flex max-h-[min(calc(100%-200px),calc(100%-132px-var(--artifact-keyboard,0px)))] w-[320px] touch-pan-y flex-col overflow-hidden overscroll-contain",
  "rounded-[12px] border border-line-strong bg-bg-raised px-[14px] py-2 shadow-floating outline-none animate-pop-in motion-reduce:animate-none",
  "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
  "@max-[682px]:top-[max(min(45%,calc(100%-var(--artifact-keyboard,0px)-200px)),128px)] @max-[682px]:right-0 @max-[682px]:bottom-[var(--artifact-keyboard,0px)] @max-[682px]:left-0 @max-[682px]:z-26 @max-[682px]:max-h-none @max-[682px]:w-auto",
  "@max-[682px]:rounded-b-none @max-[682px]:border-x-0 @max-[682px]:border-b-0",
);

const KEYBOARD_VARIABLE = "--artifact-keyboard";

export const keyboardInsetOf = (layoutHeight: number, visibleHeight: number, offsetTop: number, scale = 1): number =>
  scale > 1.01 ? 0 : Math.max(0, Math.round(layoutHeight - visibleHeight - offsetTop));

function useFloatingSurface(surface: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = surface.current;
    if (element === null) return;
    const keepZoom = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) event.preventDefault();
    };
    element.addEventListener("wheel", keepZoom, { passive: false });
    const visible = window.visualViewport;
    const place = () => {
      if (visible === null || visible === undefined) return;
      const inset = keyboardInsetOf(window.innerHeight, visible.height, visible.offsetTop, visible.scale);
      element.style.setProperty(KEYBOARD_VARIABLE, `${inset}px`);
      const active = document.activeElement;
      if (inset > 0 && active instanceof HTMLElement && active !== element && element.contains(active))
        active.scrollIntoView({ block: "nearest" });
    };
    place();
    visible?.addEventListener("resize", place);
    visible?.addEventListener("scroll", place);
    return () => {
      element.removeEventListener("wheel", keepZoom);
      visible?.removeEventListener("resize", place);
      visible?.removeEventListener("scroll", place);
    };
  }, [surface]);
}

export type ArtifactFloatingPanelProps = {
  id: string;
  label: string;
  title: string;
  detail?: string;
  busy?: boolean;
  onClose: () => void;
  onBlur?: ComponentProps<"section">["onBlur"];
  panelRef: RefObject<HTMLElement | null>;
  bodyRef?: Ref<HTMLDivElement>;
  onBodyScroll?: ComponentProps<"div">["onScroll"];
  children: ReactNode;
};

function PanelHeader({
  title,
  detail,
  actions,
  onClose,
  titleRef,
  sticky = false,
  closeClassName = "@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3",
}: {
  title: string;
  detail?: string;
  actions?: ReactNode;
  onClose: () => void;
  titleRef?: Ref<HTMLHeadingElement>;
  sticky?: boolean;
  closeClassName?: string;
}) {
  return (
    <div
      className={cn(
        "mr-[-6px] flex h-11 shrink-0 items-center gap-0.5",
        sticky && "sticky -top-2 z-1 -mx-[14px] -mt-2 h-[52px] bg-bg pt-2 pr-2 pl-[14px]",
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
          className={closeClassName}
        />
      </div>
    </div>
  );
}

export function ArtifactFloatingPanel({
  id,
  label,
  title,
  detail,
  busy = false,
  onClose,
  onBlur,
  panelRef,
  bodyRef,
  onBodyScroll,
  children,
}: ArtifactFloatingPanelProps) {
  useDismissLayer(true, onClose, DISMISS_LEVEL.panel);
  useFloatingSurface(panelRef);
  return (
    <section
      ref={panelRef}
      id={id}
      tabIndex={-1}
      aria-label={label}
      aria-busy={busy ? true : undefined}
      data-artifact-floating-panel=""
      className={FLOATING}
      onBlur={onBlur}
    >
      <PanelHeader
        title={title}
        detail={detail}
        onClose={onClose}
        closeClassName="@max-[682px]:h-11 @max-[682px]:min-w-11 @max-[682px]:px-3"
      />
      <div
        ref={bodyRef}
        className="mr-[-14px] min-h-0 flex-1 overflow-y-auto overscroll-contain pr-[14px]"
        onScroll={onBodyScroll}
      >
        {children}
      </div>
    </section>
  );
}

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
      <PanelHeader
        title={title}
        detail={detail}
        actions={actions}
        onClose={onClose}
        titleRef={titleRef}
        sticky={stickyTitle}
      />
      {children}
    </aside>
  );
}
