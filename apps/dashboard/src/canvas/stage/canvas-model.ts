import type { CSSProperties } from "react";

import type { Scene, SceneNode } from "@artiflow/domain/scene";

import type { Point } from "../hooks/useViewport.ts";
import { NOTE_COLOR, NOTE_FONT_SIZE } from "../scene-api.ts";

export type Mode = "move" | "width" | "height" | "both";

export type Drag = {
  nodeId: string;
  ids: string[];
  mode: Mode | "group";
  startX: number;
  startY: number;
  snapshot: Scene;
  origin: { x: number; y: number; w: number; h: number };
  locked?: boolean;
};

export type SelectionBox = { x: number; y: number; w: number; h: number };

export type FrameDrag = {
  frameId: string;
  pointerId: number;
  startX: number;
  startY: number;
  unit: number;
  snapshot: Scene;
  locked?: boolean;
};

export type LayerDrag = {
  id: string;
  pointerId: number;
  startY: number;
  rowHeight: number;
  index: number;
  count: number;
  snapshot: Scene;
  locked?: boolean;
};

export const MARQUEE_THRESHOLD = 4;
export const DRAG_THRESHOLD = 2;
export const LAYER_THRESHOLD = 4;

export const NO_OFFSET: Point = { x: 0, y: 0 };

export const isNoteNode = (node: SceneNode): boolean =>
  node.type === "text" && (node as { annotation?: { kind?: string } }).annotation?.kind === "note";

export const nodeStyle = (node: SceneNode, offset: Point = NO_OFFSET): CSSProperties => {
  const box: CSSProperties = { left: node.x - offset.x, top: node.y - offset.y, width: node.w, height: node.h };
  if (node.type === "rect") return { ...box, background: node.fill, borderRadius: node.radius ?? 0 };
  if (node.type === "text") {
    const style = node.style ?? {};
    const note = isNoteNode(node);
    return {
      ...box,
      fontSize: style.fontSize ?? (note ? NOTE_FONT_SIZE : 16),
      fontWeight: style.fontWeight ?? 400,
      color: style.color ?? (note ? NOTE_COLOR : "#111111"),
      textAlign: style.align ?? "left",
    };
  }
  return box;
};

export const nodeLabel = (node: SceneNode): string => {
  if (node.type === "text") return `${isNoteNode(node) ? "Note" : "Text node"}: ${node.text.slice(0, 60)}`;
  if (node.type === "rect") return "Rectangle node";
  if (node.type === "image") return "Image node";
  return "Path node";
};
