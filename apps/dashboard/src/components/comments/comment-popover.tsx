import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import {
  commentPopoverPlacement,
  placeNewCommentBox,
  STAGE_EDGE,
  type PopoverRect,
} from "@/components/comments/page-geometry.ts";

export type CommentPopoverProps = {
  frame: HTMLIFrameElement | null;
  scrollX: number;
  scrollY: number;
  anchorX: number;
  anchorY: number;
  zoom?: number;
  placement?: "beside" | "below";
  reserveBottom?: number;
  className?: string;
  autoFocus?: boolean;
  focusEnd?: boolean;
  children: ReactNode;
};

export function CommentPopover({
  frame,
  scrollX,
  scrollY,
  anchorX,
  anchorY,
  zoom = 1,
  placement = "beside",
  reserveBottom = 0,
  className,
  autoFocus = false,
  focusEnd = false,
  children,
}: CommentPopoverProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; hidden: boolean }>({
    left: 0,
    top: 0,
    hidden: true,
  });
  useLayoutEffect(() => {
    const popover = rootRef.current;
    if (popover === null) return;
    const below = placement === "below";
    const stage = below ? (popover.parentElement ?? frame?.parentElement ?? null) : (frame?.parentElement ?? null);
    if (stage === null) return;
    const rectOf = (element: Element | null): PopoverRect | null => {
      if (element === null) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    };
    const place = () => {
      const result = commentPopoverPlacement({
        placement,
        frameRect: rectOf(frame),
        frameParentRect: rectOf(frame?.parentElement ?? null),
        popoverParentRect: rectOf(popover.parentElement),
        anchorX,
        anchorY,
        scrollX,
        scrollY,
        zoom,
      });
      if (result === null) return;
      const { stageRect, pin, hidden } = result;
      const width = popover.offsetWidth;
      const height = popover.offsetHeight;
      if (hidden) {
        setPosition((current) => (current.hidden ? current : { left: current.left, top: current.top, hidden: true }));
        return;
      }
      if (below) {
        const placed = placeNewCommentBox({
          pinLeft: pin.x,
          pinTop: pin.y,
          stageWidth: stageRect.width,
          stageHeight: stageRect.height,
          width,
          height,
          reserveBottom,
        });
        setPosition((current) =>
          current.left === placed.left && current.top === placed.top && current.hidden === false
            ? current
            : { left: placed.left, top: placed.top, hidden: false },
        );
        return;
      }
      let left = pin.x + 12;
      let top = pin.y + 12;
      if (left + width > stageRect.width) left = pin.x - width - 12;
      if (top + height > stageRect.height) top = pin.y - height - 12;
      left = Math.max(STAGE_EDGE, Math.min(left, Math.max(STAGE_EDGE, stageRect.width - width - STAGE_EDGE)));
      top = Math.max(STAGE_EDGE, Math.min(top, Math.max(STAGE_EDGE, stageRect.height - height - STAGE_EDGE)));
      setPosition((current) =>
        current.left === Math.round(left) && current.top === Math.round(top) && current.hidden === false
          ? current
          : { left: Math.round(left), top: Math.round(top), hidden: false },
      );
    };
    place();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    observer?.observe(stage);
    observer?.observe(popover);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchorX, anchorY, frame, placement, reserveBottom, scrollX, scrollY, zoom]);
  useEffect(() => {
    if (position.hidden || !autoFocus) return;
    const field = rootRef.current?.querySelector<HTMLElement>("textarea, input");
    if (field === null || field === undefined) return;
    field.focus();
    if (focusEnd && field instanceof HTMLTextAreaElement)
      field.setSelectionRange(field.value.length, field.value.length);
  }, [autoFocus, focusEnd, position.hidden]);
  return (
    <div
      ref={rootRef}
      className={className}
      style={{
        position: "absolute",
        left: position.left,
        top: position.top,
        visibility: position.hidden ? "hidden" : undefined,
      }}
    >
      {children}
    </div>
  );
}
