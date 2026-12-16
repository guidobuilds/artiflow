import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type CommentPopoverProps = {
  frame: HTMLIFrameElement | null;
  scrollX: number;
  scrollY: number;
  anchorX: number;
  anchorY: number;
  className?: string;
  autoFocus?: boolean;
  children: ReactNode;
};

export function CommentPopover({
  frame,
  scrollX,
  scrollY,
  anchorX,
  anchorY,
  className,
  autoFocus = false,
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
    const stage = frame?.parentElement ?? null;
    if (popover === null || stage === null) return;
    const place = () => {
      const frameRect = frame?.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      if (frameRect === undefined) return;
      const pinLeft = anchorX - scrollX + (frameRect.left - stageRect.left);
      const pinTop = anchorY - scrollY + (frameRect.top - stageRect.top);
      const width = popover.offsetWidth;
      const height = popover.offsetHeight;
      const hidden = pinTop < 0 || pinTop > (frame?.clientHeight ?? 0);
      if (hidden) {
        setPosition((current) => (current.hidden ? current : { left: current.left, top: current.top, hidden: true }));
        return;
      }
      let left = pinLeft + 12;
      let top = pinTop + 12;
      if (left + width > stageRect.width) left = pinLeft - width - 12;
      if (top + height > stageRect.height) top = pinTop - height - 12;
      left = Math.max(8, Math.min(left, Math.max(8, stageRect.width - width - 8)));
      top = Math.max(8, Math.min(top, Math.max(8, stageRect.height - height - 8)));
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
  }, [anchorX, anchorY, frame, scrollX, scrollY]);
  useEffect(() => {
    if (position.hidden || !autoFocus) return;
    rootRef.current?.querySelector<HTMLElement>("textarea, input")?.focus();
  }, [autoFocus, position.hidden]);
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
