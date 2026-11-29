import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import type { SceneFrame, SceneNode } from "@artiflow/domain/scene";

import { fitScale, surfaceLayout, zoomBy } from "../scene-api.ts";

export type Point = { x: number; y: number };

export type PanDrag = { pointerId: number; startX: number; startY: number; origin: Point };

const WHEEL_ZOOM_STEP = 400;
const FLOATING_INSET = 56;

const wheelPan = (deltaX: number, deltaY: number, shiftKey: boolean): Point =>
  shiftKey ? { x: -deltaY, y: 0 } : { x: -deltaX, y: -deltaY };

export function useViewport({
  stage,
  frames,
  visibleNotes,
}: {
  stage: RefObject<HTMLDivElement | null>;
  frames: SceneFrame[];
  visibleNotes: SceneNode[];
}) {
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [fitted, setFitted] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const panDrag = useRef<PanDrag | null>(null);
  const spaceHeld = useRef(false);

  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const measure = () => setViewport({ w: element.clientWidth, h: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const layout = surfaceLayout(frames, visibleNotes);
  const hasSurface = frames.length > 0 || visibleNotes.length > 0;
  const fitZoom = fitScale(
    { w: layout.width, h: layout.height },
    { w: viewport.w, h: Math.max(0, viewport.h - FLOATING_INSET * 2) },
  );
  const scale = hasSurface ? (fitted ? fitZoom : zoom) : 1;
  const fitPan = {
    x: Math.round((viewport.w - layout.width * fitZoom) / 2),
    y: Math.round((viewport.h - layout.height * fitZoom) / 2),
  };
  const view = fitted ? fitPan : pan;
  const placementOf = (id: string) =>
    layout.placements.find((entry) => entry.frameId === id) ?? { frameId: id, x: 0, y: 0 };

  const zoomAt = useCallback(
    (screenX: number, screenY: number, factor: number) => {
      const next = zoomBy(scale, factor);
      if (next === scale) return;
      const unit = scale === 0 ? 1 : scale;
      const originX = (screenX - view.x) / unit;
      const originY = (screenY - view.y) / unit;
      setFitted(false);
      setZoom(next);
      setPan({ x: screenX - originX * next, y: screenY - originY * next });
    },
    [scale, view.x, view.y],
  );

  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent) => {
      if (!hasSurface) return;
      if (event.target instanceof Element && event.target.closest(".canvas-pages-panel, .canvas-dock")) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const bounds = element.getBoundingClientRect();
        zoomAt(event.clientX - bounds.left, event.clientY - bounds.top, Math.exp(-event.deltaY / WHEEL_ZOOM_STEP));
        return;
      }
      event.preventDefault();
      const moved = wheelPan(event.deltaX, event.deltaY, event.shiftKey);
      setZoom(scale);
      setFitted(false);
      setPan({ x: view.x + moved.x, y: view.y + moved.y });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [hasSurface, zoomAt, scale, view.x, view.y]);

  useEffect(() => {
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]") !== null;
    const down = (event: KeyboardEvent) => {
      if (event.code === "Space" && !typing(event.target)) spaceHeld.current = true;
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") spaceHeld.current = false;
    };
    const blur = () => {
      spaceHeld.current = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    panDrag.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, origin: view };
    setZoom(scale);
    setFitted(false);
    setPan(view);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPanMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pending = panDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return;
    setPan({
      x: pending.origin.x + (event.clientX - pending.startX),
      y: pending.origin.y + (event.clientY - pending.startY),
    });
  };
  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panDrag.current === null) return;
    panDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const freezeView = () => {
    setZoom(scale);
    setFitted(false);
    setPan(view);
  };

  return {
    viewport,
    fitted,
    setFitted,
    layout,
    hasSurface,
    scale,
    view,
    placementOf,
    zoomAt,
    startPan,
    onPanMove,
    endPan,
    panDrag,
    spaceHeld,
    freezeView,
  };
}
