import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import type { SceneFrame, SceneNode } from "@artiflow/domain/scene";

import { frameCenterPan } from "../canvas-address.ts";
import { frameBoxView, originShiftedPan, presetView, type SurfaceAnchor, type SurfaceArea } from "../canvas-zoom.ts";
import { PROPERTIES_PANEL_ID } from "../properties-target.ts";
import { fitScale, surfaceLayout, zoomBy } from "../scene-api.ts";

export type Point = { x: number; y: number };

export type PanDrag = {
  pointerId: number;
  startX: number;
  startY: number;
  origin: Point;
  scale: number;
  next: Point | null;
};

const WHEEL_ZOOM_STEP = 400;
const WHEEL_SETTLE_MS = 140;
const FLOATING_INSET = 56;

const wheelPan = (deltaX: number, deltaY: number, shiftKey: boolean): Point =>
  shiftKey ? { x: -deltaY, y: 0 } : { x: -deltaX, y: -deltaY };

export const anchoredZoom = (
  scale: number,
  view: Point,
  screenX: number,
  screenY: number,
  factor: number,
): { scale: number; view: Point } | null => {
  const next = zoomBy(scale, factor);
  if (next === scale) return null;
  const unit = scale === 0 ? 1 : scale;
  const originX = (screenX - view.x) / unit;
  const originY = (screenY - view.y) / unit;
  return { scale: next, view: { x: screenX - originX * next, y: screenY - originY * next } };
};

export function useViewport({
  stage,
  frames,
  visibleNotes,
  stageActive = true,
}: {
  stage: RefObject<HTMLDivElement | null>;
  frames: SceneFrame[];
  visibleNotes: SceneNode[];
  stageActive?: boolean;
}) {
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [fitted, setFitted] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const panDrag = useRef<PanDrag | null>(null);
  const spaceHeld = useRef(false);
  const transient = useRef<{ scale: number; view: Point } | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!stageActive) return;
    const element = stage.current;
    if (element === null) return;
    const measure = () => setViewport({ w: element.clientWidth, h: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [stageActive]);

  useEffect(() => () => clearTimeout(settleTimer.current), []);

  const layout = surfaceLayout(frames, visibleNotes);
  const hasSurface = frames.length > 0 || visibleNotes.length > 0;
  const fitZoom = fitScale(
    { w: layout.width, h: layout.height },
    { w: viewport.w, h: Math.max(0, viewport.h - FLOATING_INSET * 2) },
  );
  const scale = hasSurface ? (fitted ? fitZoom : zoom) : 1;
  const contentIds = [...frames.map((entry) => entry.id), ...visibleNotes.map((entry) => entry.id)];
  const [anchor, setAnchor] = useState<SurfaceAnchor>({ ...layout.origin, ids: contentIds });
  if (
    anchor.x !== layout.origin.x ||
    anchor.y !== layout.origin.y ||
    anchor.ids.length !== contentIds.length ||
    anchor.ids.some((id, index) => id !== contentIds[index])
  ) {
    const next: SurfaceAnchor = { ...layout.origin, ids: contentIds };
    setAnchor(next);
    const shifted = fitted ? null : originShiftedPan(pan, anchor, next, zoom);
    if (shifted !== null) setPan(shifted);
  }
  const fitPan = {
    x: Math.round((viewport.w - layout.width * fitZoom) / 2),
    y: Math.round((viewport.h - layout.height * fitZoom) / 2),
  };
  const view = fitted ? fitPan : pan;
  const placementOf = (id: string) =>
    layout.placements.find((entry) => entry.frameId === id) ?? { frameId: id, x: 0, y: 0 };

  const surfaceOf = (): HTMLElement | null => stage.current?.querySelector<HTMLElement>(".canvas-surface") ?? null;
  const paint = (next: Point, nextScale: number) => {
    const element = surfaceOf();
    if (element === null) return;
    element.style.transform = `translate(${next.x}px, ${next.y}px) scale(${nextScale})`;
  };
  const live = (): { scale: number; view: Point } => transient.current ?? { scale, view };
  const transientView = (next: Point, nextScale: number) => {
    transient.current = { scale: nextScale, view: next };
    paint(next, nextScale);
  };
  const commitTransient = () => {
    const pending = transient.current;
    if (pending === null) return;
    transient.current = null;
    setFitted(false);
    setZoom(pending.scale);
    setPan(pending.view);
  };
  const settleSoon = () => {
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(commitTransient, WHEEL_SETTLE_MS);
  };

  const zoomAt = useCallback(
    (screenX: number, screenY: number, factor: number) => {
      const step = anchoredZoom(scale, { x: view.x, y: view.y }, screenX, screenY, factor);
      if (step === null) return;
      transient.current = null;
      setFitted(false);
      setZoom(step.scale);
      setPan(step.view);
    },
    [scale, view.x, view.y],
  );

  const zoomTo = useCallback(
    (target: number) => {
      if (viewport.w === 0 || viewport.h === 0) return;
      const step = presetView(target, viewport, { scale, view });
      transient.current = null;
      setFitted(false);
      setZoom(step.scale);
      setPan(step.view);
    },
    [scale, view, viewport],
  );

  const fitBox = useCallback(
    (box: SurfaceArea) => {
      if (viewport.w === 0 || viewport.h === 0) return;
      const step = frameBoxView(box, viewport);
      transient.current = null;
      setFitted(false);
      setZoom(step.scale);
      setPan(step.view);
    },
    [viewport],
  );

  useEffect(() => {
    if (!stageActive) return;
    const element = stage.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent) => {
      if (event.target instanceof Element && event.target.closest(`#${PROPERTIES_PANEL_ID}`) !== null) return;
      if (!hasSurface) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const bounds = element.getBoundingClientRect();
        const screenX = event.clientX - bounds.left;
        const screenY = event.clientY - bounds.top;
        const current = live();
        const step = anchoredZoom(
          current.scale,
          current.view,
          screenX,
          screenY,
          Math.exp(-event.deltaY / WHEEL_ZOOM_STEP),
        );
        if (step === null) return;
        transientView(step.view, step.scale);
        settleSoon();
        return;
      }
      event.preventDefault();
      const moved = wheelPan(event.deltaX, event.deltaY, event.shiftKey);
      const current = live();
      transientView({ x: current.view.x + moved.x, y: current.view.y + moved.y }, current.scale);
      settleSoon();
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [hasSurface, scale, view.x, view.y, stageActive]);

  useEffect(() => {
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      target.closest('input, textarea, select, [role="combobox"], [contenteditable]') !== null;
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
    panDrag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: view,
      scale,
      next: null,
    };
    setZoom(scale);
    setFitted(false);
    setPan(view);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPanMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pending = panDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return;
    const next = {
      x: pending.origin.x + (event.clientX - pending.startX),
      y: pending.origin.y + (event.clientY - pending.startY),
    };
    pending.next = next;
    transientView(next, pending.scale);
  };
  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pending = panDrag.current;
    if (pending === null) return;
    panDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (pending.next === null) return;
    transient.current = null;
    setPan(pending.next);
  };

  const freezeView = () => {
    transient.current = null;
    setZoom(scale);
    setFitted(false);
    setPan(view);
  };

  const chooseFitted = (next: boolean) => {
    clearTimeout(settleTimer.current);
    transient.current = null;
    setFitted(next);
  };
  const centerOn = useCallback(
    (frameId: string) => {
      const target = frames.find((entry) => entry.id === frameId);
      if (target === undefined || viewport.w === 0 || viewport.h === 0) return;
      const nextScale = hasSurface ? (fitted ? fitZoom : zoom) : 1;
      const next = frameCenterPan({
        viewport,
        scale: nextScale,
        placement: placementOf(frameId),
        frame: target,
      });
      transient.current = null;
      setFitted(false);
      setZoom(nextScale);
      setPan(next);
    },
    [fitZoom, fitted, frames, hasSurface, placementOf, viewport, zoom],
  );

  const showArea = useCallback(
    (area: SurfaceArea, nextScale: number, next: Point) => {
      if (viewport.w === 0 || viewport.h === 0 || area.w <= 0 || area.h <= 0) return;
      clearTimeout(settleTimer.current);
      transient.current = null;
      setFitted(false);
      setZoom(nextScale);
      setPan(next);
    },
    [viewport.h, viewport.w],
  );

  return {
    viewport,
    fitted,
    showArea,
    setFitted: chooseFitted,
    layout,
    hasSurface,
    scale,
    view,
    placementOf,
    zoomAt,
    zoomTo,
    fitBox,
    startPan,
    onPanMove,
    endPan,
    panDrag,
    spaceHeld,
    freezeView,
    centerOn,
  };
}
