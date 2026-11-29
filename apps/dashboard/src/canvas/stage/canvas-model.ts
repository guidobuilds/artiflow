import type { CSSProperties } from "react";

import type { Scene, SceneNode } from "@artiflow/domain/scene";

import type { Point } from "../hooks/useViewport.ts";

export type Mode = "move" | "width" | "height" | "both";

export type Drag = {
  nodeId: string;
  ids: string[];
  mode: Mode | "group";
  startX: number;
  startY: number;
  snapshot: Scene;
  origin: { x: number; y: number; w: number; h: number };
};

export type SelectionBox = { x: number; y: number; w: number; h: number };

export type FrameDrag = {
  frameId: string;
  pointerId: number;
  startX: number;
  startY: number;
  unit: number;
  snapshot: Scene;
};

export type LayerDrag = {
  id: string;
  pointerId: number;
  startY: number;
  rowHeight: number;
  index: number;
  count: number;
  snapshot: Scene;
};

export const MARQUEE_THRESHOLD = 4;
export const DRAG_THRESHOLD = 2;
export const LAYER_THRESHOLD = 4;

export const NO_OFFSET: Point = { x: 0, y: 0 };

export const nodeStyle = (node: SceneNode, offset: Point = NO_OFFSET): CSSProperties => {
  const box: CSSProperties = { left: node.x - offset.x, top: node.y - offset.y, width: node.w, height: node.h };
  if (node.type === "rect") return { ...box, background: node.fill, borderRadius: node.radius ?? 0 };
  if (node.type === "text") {
    const style = node.style ?? {};
    return {
      ...box,
      fontSize: style.fontSize ?? 16,
      fontWeight: style.fontWeight ?? 400,
      color: style.color ?? "#111111",
      textAlign: style.align ?? "left",
    };
  }
  return box;
};

export const nodeLabel = (node: SceneNode): string => {
  if (node.type === "text") return `Text node: ${node.text.slice(0, 60)}`;
  if (node.type === "rect") return "Rectangle node";
  if (node.type === "image") return "Image node";
  return "Path node";
};
