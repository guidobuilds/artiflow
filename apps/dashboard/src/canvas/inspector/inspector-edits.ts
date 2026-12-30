import type { ControlState } from "@artiflow/domain/artifact-controls";
import {
  validateScene,
  type Scene,
  type SceneFrame,
  type SceneNode,
  type TextAlign,
  type TextStyle,
} from "@artiflow/domain/scene";

import { frameEditControlOf, nodesEditControlOf } from "../canvas-lock.ts";
import { STROKE_MAX_WIDTH, STROKE_MIN_WIDTH } from "../pencil.ts";

export const TEXT_SIZE_MIN = 4;
export const TEXT_SIZE_MAX = 400;
export const TEXT_WEIGHT_MIN = 100;
export const TEXT_WEIGHT_MAX = 900;
export const RADIUS_MIN = 0;
export const PATH_WIDTH_MIN = STROKE_MIN_WIDTH;
export const PATH_WIDTH_MAX = STROKE_MAX_WIDTH;

const ENABLED: ControlState = { kind: "enabled" };

export const clampShellValue = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export const frameWritable = (control: ControlState, frame: SceneFrame | null): boolean =>
  frameEditControlOf(control, frame).kind === "enabled";

export const nodesWritable = (control: ControlState, scene: Scene, ids: readonly string[]): boolean =>
  nodesEditControlOf(control, scene, ids).kind === "enabled";

const rewritten = (scene: Scene, update: (node: SceneNode) => SceneNode): Scene | null => {
  let changed = false;
  let framesChanged = false;
  const frames = scene.frames.map((frame) => {
    const nodes = (frame as SceneFrame).nodes;
    if (!Array.isArray(nodes)) return frame;
    let frameChanged = false;
    const next = nodes.map((node) => {
      const updated = update(node);
      if (updated !== node) {
        frameChanged = true;
        changed = true;
      }
      return updated;
    });
    if (!frameChanged) return frame;
    framesChanged = true;
    return { ...frame, nodes: next };
  });
  let canvasChanged = false;
  const canvas =
    scene.nodes === undefined
      ? undefined
      : scene.nodes.map((node) => {
          const updated = update(node);
          if (updated !== node) {
            canvasChanged = true;
            changed = true;
          }
          return updated;
        });
  if (!changed) return null;
  const nextScene: Scene = {
    ...scene,
    ...(framesChanged ? { frames } : {}),
    ...(canvasChanged && canvas !== undefined ? { nodes: canvas } : {}),
  };
  return validateScene(nextScene).ok ? nextScene : null;
};

export const updateNodesScene = (
  scene: Scene,
  ids: readonly string[],
  update: (node: SceneNode) => SceneNode,
  control: ControlState = ENABLED,
): Scene | null => {
  if (!nodesWritable(control, scene, ids)) return null;
  const wanted = new Set(ids);
  return rewritten(scene, (node) => (wanted.has(node.id) ? update(node) : node));
};

export const updateFrameScene = (
  scene: Scene,
  frameId: string,
  update: (frame: SceneFrame) => SceneFrame,
  control: ControlState = ENABLED,
): Scene | null => {
  const frame = scene.frames.find((entry) => entry.id === frameId) ?? null;
  if (!frameWritable(control, frame)) return null;
  const next = update(frame as SceneFrame);
  if (next === frame) return null;
  const nextScene: Scene = { ...scene, frames: scene.frames.map((entry) => (entry.id === frameId ? next : entry)) };
  return validateScene(nextScene).ok ? nextScene : null;
};

const withNodes = (
  scene: Scene,
  ids: readonly string[],
  patch: (node: SceneNode) => SceneNode,
  control?: ControlState,
): Scene | null => updateNodesScene(scene, ids, patch, control);

export const setRectFill = (
  scene: Scene,
  ids: readonly string[],
  fill: string,
  control?: ControlState,
): Scene | null => {
  const value = fill.trim();
  if (value === "") return null;
  return withNodes(scene, ids, (node) => (node.type === "rect" ? { ...node, fill: value } : node), control);
};

export const setRectRadius = (
  scene: Scene,
  ids: readonly string[],
  radius: number,
  control?: ControlState,
): Scene | null => {
  if (!Number.isFinite(radius)) return null;
  const value = Math.max(RADIUS_MIN, radius);
  return withNodes(scene, ids, (node) => (node.type === "rect" ? { ...node, radius: value } : node), control);
};

export const setTextContent = (
  scene: Scene,
  ids: readonly string[],
  text: string,
  control?: ControlState,
): Scene | null => withNodes(scene, ids, (node) => (node.type === "text" ? { ...node, text } : node), control);

export const setTextStyle = (
  scene: Scene,
  ids: readonly string[],
  patch: Partial<Pick<TextStyle, "fontSize" | "fontWeight" | "color" | "align">>,
  control?: ControlState,
): Scene | null => {
  const clean: Partial<Pick<TextStyle, "fontSize" | "fontWeight" | "color" | "align">> = {};
  if (patch.fontSize !== undefined) {
    if (!Number.isFinite(patch.fontSize) || patch.fontSize <= 0) return null;
    clean.fontSize = clampShellValue(patch.fontSize, TEXT_SIZE_MIN, TEXT_SIZE_MAX);
  }
  if (patch.fontWeight !== undefined) {
    if (!Number.isFinite(patch.fontWeight)) return null;
    clean.fontWeight = Math.round(clampShellValue(patch.fontWeight, TEXT_WEIGHT_MIN, TEXT_WEIGHT_MAX));
  }
  if (patch.color !== undefined) {
    const color = patch.color.trim();
    if (color === "") return null;
    clean.color = color;
  }
  if (patch.align !== undefined) clean.align = patch.align;
  if (Object.keys(clean).length === 0) return null;
  return withNodes(
    scene,
    ids,
    (node) => (node.type === "text" ? { ...node, style: { ...node.style, ...clean } } : node),
    control,
  );
};

export const setTextSize = (scene: Scene, ids: readonly string[], size: number, control?: ControlState) =>
  setTextStyle(scene, ids, { fontSize: size }, control);

export const setTextWeight = (scene: Scene, ids: readonly string[], weight: number, control?: ControlState) =>
  setTextStyle(scene, ids, { fontWeight: weight }, control);

export const setTextColor = (scene: Scene, ids: readonly string[], color: string, control?: ControlState) =>
  setTextStyle(scene, ids, { color }, control);

export const setTextAlign = (scene: Scene, ids: readonly string[], align: TextAlign, control?: ControlState) =>
  setTextStyle(scene, ids, { align }, control);

export const setPathStroke = (
  scene: Scene,
  ids: readonly string[],
  stroke: string,
  control?: ControlState,
): Scene | null => {
  const value = stroke.trim();
  if (value === "") return null;
  return withNodes(scene, ids, (node) => (node.type === "path" ? { ...node, stroke: value } : node), control);
};

export const setPathStrokeWidth = (
  scene: Scene,
  ids: readonly string[],
  width: number,
  control?: ControlState,
): Scene | null => {
  if (!Number.isFinite(width) || width <= 0) return null;
  const value = clampShellValue(width, PATH_WIDTH_MIN, PATH_WIDTH_MAX);
  return withNodes(scene, ids, (node) => (node.type === "path" ? { ...node, strokeWidth: value } : node), control);
};
