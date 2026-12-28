import { useEffect, useRef, type RefObject } from "react";

import { Icon } from "@/components/ui/icon.tsx";
import { Popover } from "@/components/ui/popover.tsx";

export type ControlHint = {
  message: string;
  onDismiss: () => void;
};

export function HintPopover({
  hint,
  anchorRef,
  contentId,
}: {
  hint: ControlHint;
  anchorRef: RefObject<HTMLElement | null>;
  contentId: string;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(
    () => () => {
      const active = document.activeElement;
      if (active !== null && bodyRef.current?.contains(active) === true) {
        anchorRef.current?.focus({ preventScroll: true });
      }
    },
    [anchorRef],
  );
  return (
    <Popover
      open
      anchorRef={anchorRef}
      label={hint.message}
      role="presentation"
      contentId={contentId}
      side="top"
      align="center"
      sideOffset={8}
      outsideIgnoreRef={anchorRef}
      onOpenChange={(open) => {
        if (!open) hint.onDismiss();
      }}
      onFocusOutside={(event) => event.preventDefault()}
      onOpenAutoFocus={(event) => event.preventDefault()}
      className="doc-hint max-w-[calc(100vw-16px)] rounded-[11px] p-0 font-normal motion-reduce:animate-none"
    >
      <div
        ref={bodyRef}
        className="flex min-h-11 max-w-[calc(100vw-16px)] items-center gap-2 pr-0 pl-2.5 text-[13px] text-fg min-[681px]:min-h-9 min-[681px]:pr-1"
      >
        <Icon name="pointer" aria-hidden="true" className="size-4 shrink-0 text-accent-text" />
        <span className="min-w-0 flex-1 py-2 leading-[1.35] [overflow-wrap:anywhere]">{hint.message}</span>
        <button
          type="button"
          aria-label="Dismiss hint"
          className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent text-fg-muted hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent min-[681px]:size-7"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            const keyboard = event.detail === 0;
            hint.onDismiss();
            if (keyboard) {
              window.requestAnimationFrame(() => anchorRef.current?.focus({ preventScroll: true }));
            }
          }}
        >
          <Icon name="x" aria-hidden="true" className="size-[14px]" />
        </button>
      </div>
    </Popover>
  );
}
