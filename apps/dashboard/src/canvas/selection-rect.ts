import type { Scene, SurfacePlacement } from "@artiflow/domain/scene";

import type { SurfaceArea } from "./canvas-zoom.ts";
import type { InteriorSelection } from "./interior-selection.ts";
import type { PropertiesTarget } from "./properties-target.ts";
import { locateNode } from "./scene-api.ts";

export const ARTBOARD_HEADER_SCREEN_PX = 32;

export function selectionBarRectOf({
  target,
  scene,
  selected,
  placementOf,
  origin,
  interiorSelection,
}: {
  readonly target: PropertiesTarget;
  readonly scene: Scene;
  readonly selected: readonly string[];
  readonly placementOf: (id: string) => SurfacePlacement | { readonly x: number; readonly y: number };
  readonly origin: { readonly x: number; readonly y: number };
  readonly interiorSelection: InteriorSelection | null;
}): SurfaceArea | null {
  if (target.kind === "none") return null;
  if (target.kind === "artboard") {
    const at = placementOf(target.frame.id);
    return { x: at.x, y: at.y, w: target.frame.w, h: target.frame.h };
  }
  if (target.kind === "element") {
    if (
      interiorSelection === null ||
      interiorSelection.frameId !== target.frameId ||
      interiorSelection.hit.id !== target.nodeId
    )
      return null;
    const at = placementOf(target.frameId);
    const box = interiorSelection.hit.box;
    return { x: at.x + box.x, y: at.y + box.y, w: box.width, h: box.height };
  }
  const ids = selected.length > 0 ? selected : target.kind === "text" || target.kind === "path" ? [target.node.id] : [];
  const boxes: SurfaceArea[] = [];
  for (const id of ids) {
    const located = locateNode(scene, id);
    if (located === null) continue;
    const node = located.node;
    const at = located.frame === null ? { x: -origin.x, y: -origin.y } : placementOf(located.frame.id);
    boxes.push({ x: at.x + node.x, y: at.y + node.y, w: node.w, h: node.h });
  }
  if (boxes.length === 0) return null;
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.w));
  const bottom = Math.max(...boxes.map((box) => box.y + box.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}
