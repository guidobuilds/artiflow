import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import type { SurfaceArea } from "../canvas-zoom.ts";
import { placeSelectionBar, type PlacementRect, type SelectionPlacement } from "../selection-placement.ts";

export const BAR_GAP = 8;
export const BAR_MARGIN = 8;

const intersect = (a: PlacementRect, b: PlacementRect): PlacementRect | null => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.left + a.width, b.left + b.width);
  const bottom = Math.min(a.top + a.height, b.top + b.height);
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
};

const transformOf = (surface: HTMLElement | null): { x: number; y: number; scale: number } => {
  if (surface === null) return { x: 0, y: 0, scale: 1 };
  const match = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)\s*scale\(\s*(-?[\d.]+)\s*\)/.exec(
    surface.style.transform,
  );
  if (match === null) return { x: 0, y: 0, scale: 1 };
  const x = Number(match[1]);
  const y = Number(match[2]);
  const scale = Number(match[3]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(scale) || scale <= 0)
    return { x: 0, y: 0, scale: 1 };
  return { x, y, scale };
};

const stageRectOf = (stage: HTMLElement): { bounds: DOMRect; stage: PlacementRect } | null => {
  const bounds = stage.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  let left = 0;
  let top = 0;
  let right = bounds.width;
  let bottom = bounds.height;
  const viewport = typeof window === "undefined" ? null : window.visualViewport;
  if (viewport !== null && viewport !== undefined) {
    const visibleLeft = Math.max(bounds.left, viewport.offsetLeft);
    const visibleTop = Math.max(bounds.top, viewport.offsetTop);
    const visibleRight = Math.min(bounds.right, viewport.offsetLeft + viewport.width);
    const visibleBottom = Math.min(bounds.bottom, viewport.offsetTop + viewport.height);
    left = Math.max(0, visibleLeft - bounds.left);
    top = Math.max(0, visibleTop - bounds.top);
    right = Math.min(bounds.width, visibleRight - bounds.left);
    bottom = Math.min(bounds.height, visibleBottom - bounds.top);
  }
  if (right <= left || bottom <= top) return null;
  return { bounds, stage: { left, top, width: right - left, height: bottom - top } };
};

const obstacleElementsOf = (frame: HTMLElement, stage: HTMLElement): HTMLElement[] => {
  const direct = Array.from(frame.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
  return direct.flatMap((child) => (child === stage || child.contains(stage) ? [] : collectElements(child)));
};

const collectElements = (element: HTMLElement): HTMLElement[] => {
  const rect = element.getBoundingClientRect();
  const children = Array.from(element.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
  if (rect.width > 0 && rect.height > 0) return [element];
  return children.flatMap(collectElements);
};

const obstaclesOf = (stageElement: HTMLElement, bounds: DOMRect, stageRect: PlacementRect): PlacementRect[] => {
  const frame = stageElement.closest<HTMLElement>("[data-artifact-frame]");
  if (frame === null) return [];
  const obstacles: PlacementRect[] = [];
  for (const element of obstacleElementsOf(frame, stageElement)) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const converted: PlacementRect = {
      left: rect.left - bounds.left,
      top: rect.top - bounds.top,
      width: rect.width,
      height: rect.height,
    };
    const clipped = intersect(converted, stageRect);
    if (clipped !== null) obstacles.push(clipped);
  }
  return obstacles;
};

export function useBarPlacement({
  stage,
  element,
  selection,
  header = 0,
  hidden = false,
}: {
  readonly stage: RefObject<HTMLElement | null>;
  readonly element: RefObject<HTMLElement | null>;
  readonly selection: SurfaceArea | null;
  readonly header?: number;
  readonly hidden?: boolean;
}): SelectionPlacement["side"] | null {
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const headerRef = useRef(header);
  headerRef.current = header;
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const sideRef = useRef<SelectionPlacement["side"] | null>(null);
  const [side, setSide] = useState<SelectionPlacement["side"] | null>(null);

  const update = useCallback(() => {
    const elementElement = element.current;
    const stageElement = stage.current;
    if (elementElement === null || stageElement === null) return;
    const hide = () => {
      elementElement.style.visibility = "hidden";
      elementElement.inert = true;
      elementElement.setAttribute("inert", "");
      delete elementElement.dataset.side;
      if (sideRef.current !== null) {
        sideRef.current = null;
        setSide(null);
      }
    };
    const current = selectionRef.current;
    const barRect = elementElement.getBoundingClientRect();
    if (hiddenRef.current || current === null || barRect.width <= 0 || barRect.height <= 0) {
      hide();
      return;
    }
    const rects = stageRectOf(stageElement);
    if (rects === null) {
      hide();
      return;
    }
    const surface = stageElement.querySelector<HTMLElement>(".canvas-surface");
    const transform = transformOf(surface);
    const selectionRect: PlacementRect = {
      left: transform.x + current.x * transform.scale,
      top: transform.y + current.y * transform.scale,
      width: current.w * transform.scale,
      height: current.h * transform.scale,
    };
    const placement = placeSelectionBar({
      selection: selectionRect,
      bar: { left: 0, top: 0, width: barRect.width, height: barRect.height },
      stage: rects.stage,
      obstacles: obstaclesOf(stageElement, rects.bounds, rects.stage),
      header: headerRef.current,
      gap: BAR_GAP,
      margin: BAR_MARGIN,
    });
    if (placement === null) {
      hide();
      return;
    }
    elementElement.style.left = `${placement.left}px`;
    elementElement.style.top = `${placement.top}px`;
    elementElement.style.visibility = "visible";
    elementElement.inert = false;
    elementElement.removeAttribute("inert");
    elementElement.dataset.side = placement.side;
    if (sideRef.current !== placement.side) {
      sideRef.current = placement.side;
      setSide(placement.side);
    }
  }, [element, stage]);

  useLayoutEffect(() => {
    update();
  }, [selection, header, hidden, update]);

  useEffect(() => {
    const elementElement = element.current;
    const stageElement = stage.current;
    if (elementElement === null || stageElement === null) return;
    let frame: number | null = null;
    const nextFrame =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0);
    const cancelFrame = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : window.clearTimeout;
    const schedule = () => {
      if (frame !== null) return;
      frame = nextFrame(() => {
        frame = null;
        update();
      });
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(stageElement);
    resize.observe(elementElement);
    const frameElement = stageElement.closest<HTMLElement>("[data-artifact-frame]");
    const observed = new Set<HTMLElement>();
    const observeChrome = () => {
      if (frameElement === null) return;
      for (const chrome of obstacleElementsOf(frameElement, stageElement)) {
        if (observed.has(chrome)) continue;
        observed.add(chrome);
        resize.observe(chrome);
      }
    };
    observeChrome();
    const surface = stageElement.querySelector<HTMLElement>(".canvas-surface");
    const surfaceObserver = new MutationObserver(schedule);
    if (surface !== null) surfaceObserver.observe(surface, { attributes: true, attributeFilter: ["style"] });
    const chromeObserver =
      frameElement === null
        ? null
        : new MutationObserver((records) => {
            const outside = records.some((record) => !stageElement.contains(record.target));
            if (!outside) return;
            observeChrome();
            schedule();
          });
    chromeObserver?.observe(frameElement!, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "data-panel", "data-corner", "hidden", "inert", "aria-hidden"],
    });
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    return () => {
      if (frame !== null) cancelFrame(frame);
      resize.disconnect();
      surfaceObserver.disconnect();
      chromeObserver?.disconnect();
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [element, stage, update]);

  return side;
}
