import type { Editor } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";

import { Button } from "@/components/ui/button.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { Popover, type PopoverAnchorRef } from "@/components/ui/popover.tsx";
import { FloatingDismissLevel } from "@/components/ui/use-dismiss-layer.ts";
import { intersectDocImageRects, type DocImageRect, type DocImageSize } from "./doc-image-bar-layout.ts";
import { placeDocLinkPanel, type DocLinkPanelSide } from "./doc-link-panel-layout.ts";
import { getDocLinkTarget, type DocLinkTargetRange } from "./doc-link-target-marks.ts";
import type { DocLinkTargetMode } from "./doc-link-target.ts";

export type DocLinkPanelProps = {
  editor: Editor | null;
  mode: DocLinkTargetMode;
  value: string;
  error: string;
  touch: boolean;
  scrollerRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  layoutSignal: unknown;
  zoom: number;
  outsideIgnoreRef?: RefObject<HTMLElement | null>;
  onValueChange: (value: string) => void;
  onApply: () => boolean;
  onOpenLink: () => boolean;
  onRemove: () => void;
  onCancel: () => void;
  onOutsideClose: () => void;
  onToggle: () => void;
};

type LinkPanelLayout = {
  ready: boolean;
  side: DocLinkPanelSide;
  left: number;
  top: number;
  width: number;
  visible: DocImageRect;
};

const EMPTY_RECT: DocImageRect = { left: 0, top: 0, right: 0, bottom: 0 };

const rectOf = (measured: DOMRect): DocImageRect => ({
  left: measured.left,
  top: measured.top,
  right: measured.right,
  bottom: measured.bottom,
});

const zeroRectAt = (left: number, top: number): DOMRect =>
  ({
    x: left,
    y: top,
    left,
    top,
    right: left,
    bottom: top,
    width: 0,
    height: 0,
    toJSON: () => ({}),
  }) as DOMRect;

const initialWidth = (): number => {
  if (typeof window === "undefined") return 360;
  return Math.min(360, Math.max(0, window.innerWidth - 16));
};

const mergeLineRects = (rects: DocImageRect[]): DocImageRect[] => {
  const sorted = [...rects].sort((left, right) => left.top - right.top || left.left - right.left);
  const lines: DocImageRect[] = [];
  for (const rect of sorted) {
    const line = lines.find((candidate) => rect.top < candidate.bottom && rect.bottom > candidate.top);
    if (line === undefined) {
      lines.push({ ...rect });
      continue;
    }
    line.left = Math.min(line.left, rect.left);
    line.top = Math.min(line.top, rect.top);
    line.right = Math.max(line.right, rect.right);
    line.bottom = Math.max(line.bottom, rect.bottom);
  }
  return lines.sort((left, right) => left.top - right.top || left.left - right.left);
};

const lineBoxesOf = (editor: Editor, range: DocLinkTargetRange): { first: DocImageRect; last: DocImageRect } | null => {
  if (range.from >= range.to) return null;
  try {
    const start = editor.view.domAtPos(range.from);
    const end = editor.view.domAtPos(range.to);
    const domRange = document.createRange();
    domRange.setStart(start.node, start.offset);
    domRange.setEnd(end.node, end.offset);
    const rects = Array.from(domRange.getClientRects())
      .map(rectOf)
      .filter((rect) => rect.right > rect.left && rect.bottom > rect.top);
    if (rects.length === 0) return null;
    const lines = mergeLineRects(rects);
    if (lines.length === 0) return null;
    return { first: lines[0] as DocImageRect, last: lines[lines.length - 1] as DocImageRect };
  } catch {
    return null;
  }
};

const viewportBoxOf = (): DocImageRect => {
  const viewport = window.visualViewport;
  return viewport === null || viewport === undefined
    ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
    : {
        left: viewport.offsetLeft,
        top: viewport.offsetTop,
        right: viewport.offsetLeft + viewport.width,
        bottom: viewport.offsetTop + viewport.height,
      };
};

const visibleAreaOf = (scroller: HTMLDivElement): DocImageRect => {
  const viewportBox = viewportBoxOf();
  const intersection = intersectDocImageRects(rectOf(scroller.getBoundingClientRect()), viewportBox);
  if (intersection.right <= intersection.left || intersection.bottom <= intersection.top) return viewportBox;
  return intersection;
};

const elementOf = (target: EventTarget | null): Element | null => {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
};

const isNotificationTarget = (target: EventTarget | null): boolean => {
  const element = elementOf(target);
  return element !== null && element.closest("[data-toast-id]") !== null;
};

const notificationObstacle = (): DocImageRect | null => {
  if (typeof document === "undefined") return null;
  const region = document.querySelector("[data-toast-region]");
  if (!(region instanceof HTMLElement)) return null;
  const viewport = viewportBoxOf();
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  let found = false;
  for (const card of Array.from(region.querySelectorAll<HTMLElement>("[data-toast-id]"))) {
    const style = window.getComputedStyle(card);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const box = rectOf(card.getBoundingClientRect());
    if (box.right <= box.left || box.bottom <= box.top) continue;
    if (box.right <= viewport.left || box.left >= viewport.right) continue;
    if (box.bottom <= viewport.top || box.top >= viewport.bottom) continue;
    left = Math.min(left, box.left);
    top = Math.min(top, box.top);
    right = Math.max(right, box.right);
    bottom = Math.max(bottom, box.bottom);
    found = true;
  }
  return found ? { left, top, right, bottom } : null;
};

export function DocLinkPanel({
  editor,
  mode,
  value,
  error,
  touch,
  scrollerRef,
  stageRef,
  layoutSignal,
  zoom,
  outsideIgnoreRef,
  onValueChange,
  onApply,
  onOpenLink,
  onRemove,
  onCancel,
  onOutsideClose,
  onToggle,
}: DocLinkPanelProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelObserverRef = useRef<ResizeObserver | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const frameRequestRef = useRef<number | null>(null);
  const pressStartExemptRef = useRef<boolean | null>(null);
  const closedRef = useRef(false);
  const [layout, setLayout] = useState<LinkPanelLayout>(() => ({
    ready: false,
    side: "below",
    left: 0,
    top: 0,
    width: initialWidth(),
    visible: EMPTY_RECT,
  }));
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const computeLayoutRef = useRef<() => void>(() => {});
  const scheduleLayout = useCallback((): void => {
    if (frameRequestRef.current !== null) return;
    frameRequestRef.current = window.requestAnimationFrame(() => {
      frameRequestRef.current = null;
      computeLayoutRef.current();
    });
  }, []);

  const setPanelRef = useCallback(
    (node: HTMLDivElement | null): void => {
      panelRef.current = node;
      panelObserverRef.current?.disconnect();
      panelObserverRef.current = null;
      if (node === null) return;
      if (typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(scheduleLayout);
        observer.observe(node);
        panelObserverRef.current = observer;
      }
      scheduleLayout();
    },
    [scheduleLayout],
  );

  const computeLayout = useCallback((): void => {
    const scroller = scrollerRef.current;
    const panel = panelRef.current;
    if (scroller === null || panel === null || editor === null || editor.isDestroyed) return;
    const range = getDocLinkTarget(editor.state);
    if (range === null) return;
    const lines = lineBoxesOf(editor, range);
    if (lines === null) return;
    const visible = visibleAreaOf(scroller);
    if (visible.right <= visible.left || visible.bottom <= visible.top) return;
    const targetWidth = Math.min(360, Math.max(0, visible.right - visible.left - 16));
    const outer = panel.parentElement ?? panel;
    const panelBox = rectOf(outer.getBoundingClientRect());
    const measuredWidth = panelBox.right - panelBox.left;
    const measuredHeight = panelBox.bottom - panelBox.top;
    if (Math.abs(measuredWidth - targetWidth) > 0.5) {
      setLayout((current) => ({ ...current, ready: false, width: targetWidth, visible }));
      scheduleLayout();
      return;
    }
    if (measuredWidth <= 0 || measuredHeight <= 0) return;
    const panelSize: DocImageSize = { width: measuredWidth, height: measuredHeight };
    const placed = placeDocLinkPanel({
      visible,
      first: lines.first,
      last: lines.last,
      panel: panelSize,
      previousSide: layoutRef.current.ready ? layoutRef.current.side : null,
      obstacle: notificationObstacle(),
    });
    setLayout((current) => {
      if (
        current.ready &&
        current.side === placed.side &&
        Math.abs(current.left - placed.left) < 0.5 &&
        Math.abs(current.top - placed.top) < 0.5 &&
        Math.abs(current.width - targetWidth) < 0.5 &&
        current.visible.left === visible.left &&
        current.visible.top === visible.top &&
        current.visible.right === visible.right &&
        current.visible.bottom === visible.bottom
      ) {
        return current;
      }
      return { ready: true, side: placed.side, left: placed.left, top: placed.top, width: targetWidth, visible };
    });
  }, [editor, scheduleLayout, scrollerRef]);

  computeLayoutRef.current = computeLayout;

  useEffect(() => {
    scheduleLayout();
  }, [layoutSignal, scheduleLayout, touch, zoom]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const stage = stageRef.current;
    if (scroller === null || stage === null) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleLayout);
    observer?.observe(scroller);
    observer?.observe(stage);
    scroller.addEventListener("scroll", scheduleLayout, { passive: true });
    window.addEventListener("resize", scheduleLayout);
    window.visualViewport?.addEventListener("resize", scheduleLayout);
    window.visualViewport?.addEventListener("scroll", scheduleLayout);
    const onTransaction = (): void => scheduleLayout();
    editor?.on("transaction", onTransaction);
    return () => {
      observer?.disconnect();
      scroller.removeEventListener("scroll", scheduleLayout);
      window.removeEventListener("resize", scheduleLayout);
      window.visualViewport?.removeEventListener("resize", scheduleLayout);
      window.visualViewport?.removeEventListener("scroll", scheduleLayout);
      editor?.off("transaction", onTransaction);
    };
  }, [editor, scheduleLayout, scrollerRef, stageRef]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const region = document.querySelector("[data-toast-region]");
    if (!(region instanceof HTMLElement)) return;
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleLayout);
    const observedCards = new Set<Element>();
    const syncCards = (): void => {
      const cards = new Set<Element>(region.querySelectorAll("[data-toast-id]"));
      for (const card of observedCards) {
        if (cards.has(card)) continue;
        resizeObserver?.unobserve(card);
        observedCards.delete(card);
      }
      for (const card of cards) {
        if (observedCards.has(card)) continue;
        resizeObserver?.observe(card);
        observedCards.add(card);
      }
    };
    const mutationObserver = new MutationObserver(() => {
      syncCards();
      scheduleLayout();
    });
    mutationObserver.observe(region, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-toast-id", "data-toast-tone", "style", "class"],
    });
    const onAnimation = (): void => scheduleLayout();
    region.addEventListener("animationstart", onAnimation, true);
    region.addEventListener("animationend", onAnimation, true);
    region.addEventListener("transitionend", onAnimation, true);
    resizeObserver?.observe(region);
    syncCards();
    scheduleLayout();
    return () => {
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      observedCards.clear();
      region.removeEventListener("animationstart", onAnimation, true);
      region.removeEventListener("animationend", onAnimation, true);
      region.removeEventListener("transitionend", onAnimation, true);
    };
  }, [scheduleLayout]);

  const isExemptTarget = useCallback(
    (target: EventTarget | null): boolean => {
      const element = elementOf(target);
      if (element === null) return false;
      const panel = panelRef.current;
      if (panel !== null) {
        if (panel.contains(element)) return true;
        const dialog = panel.closest('[role="dialog"]');
        if (dialog !== null && dialog.contains(element)) return true;
      }
      if (isNotificationTarget(element)) return true;
      const ignore = outsideIgnoreRef?.current;
      return ignore !== null && ignore !== undefined && (ignore === element || ignore.contains(element));
    },
    [outsideIgnoreRef],
  );

  const closeOutsideOnce = useCallback((): void => {
    if (closedRef.current) return;
    closedRef.current = true;
    onOutsideClose();
  }, [onOutsideClose]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      pressStartExemptRef.current = isExemptTarget(event.target);
    };
    const onClick = (event: MouseEvent): void => {
      const startExempt = event.detail === 0 ? false : (pressStartExemptRef.current ?? false);
      pressStartExemptRef.current = null;
      if (closedRef.current || startExempt || isExemptTarget(event.target)) return;
      closeOutsideOnce();
    };
    const onPointerCancel = (): void => {
      pressStartExemptRef.current = null;
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("pointercancel", onPointerCancel, true);
    };
  }, [closeOutsideOnce, isExemptTarget]);

  useEffect(
    () => () => {
      if (frameRequestRef.current !== null) {
        window.cancelAnimationFrame(frameRequestRef.current);
        frameRequestRef.current = null;
      }
      panelObserverRef.current?.disconnect();
      panelObserverRef.current = null;
    },
    [],
  );

  const anchor = useMemo(() => ({ getBoundingClientRect: () => zeroRectAt(layout.left, layout.top) }), [layout]);
  const anchorRef = useMemo<PopoverAnchorRef>(() => ({ current: anchor }), [anchor]);

  const describedBy = [mode === "multiple" ? "doc-link-multiple-links" : null, error === "" ? null : "doc-link-error"]
    .filter((entry): entry is string => entry !== null)
    .join(" ");

  const submitApply = (): void => {
    if (onApply()) return;
    inputRef.current?.focus({ preventScroll: true });
  };

  const submitOpen = (): void => {
    if (onOpenLink()) return;
    inputRef.current?.focus({ preventScroll: true });
  };

  const contentStyle: CSSProperties = {
    width: `${layout.width}px`,
    opacity: layout.ready ? 1 : 0,
    pointerEvents: layout.ready ? undefined : "none",
  };

  return (
    <FloatingDismissLevel.Provider value={DISMISS_LEVEL.commentMenu}>
      <Popover
        label="Link editor"
        open
        onOpenChange={(open) => {
          if (open || closedRef.current) return;
          closedRef.current = true;
          onCancel();
        }}
        anchorRef={anchorRef}
        side="bottom"
        align="start"
        sideOffset={0}
        alignOffset={0}
        avoidCollisions={false}
        outsideIgnoreRef={outsideIgnoreRef}
        onInteractOutside={(event) => {
          if (event.defaultPrevented) return;
          const original = (event as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent;
          event.preventDefault();
          if (closedRef.current || isExemptTarget(original?.target ?? event.target)) return;
          closeOutsideOnce();
        }}
        onFocusOutside={(event) => {
          event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const input = inputRef.current;
          if (input === null) return;
          input.focus({ preventScroll: true });
          if (mode === "edit") input.select();
        }}
        className={layout.ready ? "" : "animate-none"}
        style={contentStyle}
      >
        <div
          ref={setPanelRef}
          data-doc-link-panel=""
          data-touch={touch ? "true" : undefined}
          className="doc-link-panel"
          onKeyDown={(event) => {
            if (
              (event.metaKey || event.ctrlKey) &&
              !event.shiftKey &&
              !event.altKey &&
              event.key.toLowerCase() === "k"
            ) {
              event.preventDefault();
              event.stopPropagation();
              onToggle();
            }
          }}
        >
          <div className="doc-link-panel-header">
            <label className="doc-link-panel-label" htmlFor="doc-link-url">
              Link URL
            </label>
            {mode === "multiple" ? (
              <p id="doc-link-multiple-links" className="doc-link-panel-multiple">
                Multiple links
              </p>
            ) : null}
          </div>
          <div className="doc-link-panel-row">
            <input
              ref={inputRef}
              id="doc-link-url"
              type="text"
              placeholder="Paste or type a URL"
              autoComplete="off"
              className="doc-link-panel-input"
              value={value}
              aria-invalid={error === "" ? undefined : true}
              aria-describedby={describedBy === "" ? undefined : describedBy}
              onChange={(event) => onValueChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                if (event.nativeEvent.isComposing || event.keyCode === 229 || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                submitApply();
              }}
            />
            <button
              type="button"
              className="doc-primary-button doc-link-panel-action"
              aria-label="Apply link"
              onClick={submitApply}
            >
              Apply
            </button>
          </div>
          {error === "" ? null : (
            <p id="doc-link-error" role="alert" className="doc-link-panel-error">
              <Icon name="alert" aria-hidden="true" className="size-4 shrink-0 text-danger-text" />
              <span>{error}</span>
            </p>
          )}
          {mode === "edit" ? (
            <div className="doc-link-panel-secondary">
              <Button type="button" variant="ghost" size="sm" className="doc-link-panel-action" onClick={submitOpen}>
                <Icon name="ext" aria-hidden="true" className="size-4" />
                Open link
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="doc-link-panel-action doc-link-panel-remove"
                onClick={onRemove}
              >
                <Icon name="unlink" aria-hidden="true" className="size-4" />
                Remove link
              </Button>
            </div>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="doc-link-panel-cancel"
            aria-label="Cancel"
            onClick={onCancel}
          >
            <Icon name="x" aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </Popover>
    </FloatingDismissLevel.Provider>
  );
}
