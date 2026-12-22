import {
  isArtboardAnchor,
  isSceneAnchor,
  type ArtboardPointAnchor,
  type BoardPointAnchor,
  type SlidePointAnchor,
} from "./comment-anchors.ts";
import { frameNodesOf, sceneSubtree, type Scene, type SceneFrames, type SceneV2 } from "../scene/scene.ts";

export type SceneThreadPin = {
  id: string;
  number: number;
  frameId: string;
  nodeId: string;
  left: number;
  top: number;
};

export type SceneThreadOrphan = { id: string; number: number };

export type SceneThreadPlacement = { pins: SceneThreadPin[]; orphans: SceneThreadOrphan[] };

export const SCENE_ORPHAN_TITLE = "Threads without a node";

export const sceneOrphanLine = (number: number): string =>
  `Thread ${number} points at something that no longer exists in this canvas.`;

export function sceneThreadPlacement(
  scene: Scene | SceneV2 | SceneFrames,
  threads: readonly { id: string; anchor?: unknown }[],
): SceneThreadPlacement {
  const pins: SceneThreadPin[] = [];
  const orphans: SceneThreadOrphan[] = [];
  threads.forEach((thread, index) => {
    const anchor = isSceneAnchor(thread.anchor) ? thread.anchor : null;
    if (anchor === null) return;
    const number = index + 1;
    const frameId = anchor.kind === "board-point" ? anchor.boardId : anchor.slideId;
    const frame = sceneSubtree(scene, frameId);
    const node = frame === null ? undefined : frameNodesOf(frame).find((candidate) => candidate.id === anchor.nodeId);
    if (frame === null || node === undefined) {
      orphans.push({ id: thread.id, number });
      return;
    }
    pins.push({
      id: thread.id,
      number,
      frameId: frame.id,
      nodeId: node.id,
      left: node.x + anchor.x * node.w,
      top: node.y + anchor.y * node.h,
    });
  });
  return { pins, orphans };
}

export type ScenePinFrameIdentity =
  { readonly kind: "source"; readonly revisionId: string } | { readonly kind: "inline"; readonly htmlDigest: string };

export type ArtboardScenePin = {
  readonly id: string;
  readonly number: number;
  readonly frameId: string;
  readonly selector: string;
  readonly textHint: string;
  readonly x: number;
  readonly y: number;
};

const artboardPinIsCurrent = (anchor: ArtboardPointAnchor, identity: ScenePinFrameIdentity): boolean =>
  anchor.htmlDigest !== undefined
    ? identity.kind === "inline" && identity.htmlDigest === anchor.htmlDigest
    : identity.kind === "source" && identity.revisionId === anchor.revisionId;

export function artboardPinsOf(
  threads: readonly { id: string; anchor?: unknown }[],
  frameId: string,
  identity: ScenePinFrameIdentity | null,
): ArtboardScenePin[] {
  if (identity === null) return [];
  return threads.flatMap((thread, index) => {
    const anchor = thread.anchor;
    if (!isArtboardAnchor(anchor) || anchor.boardId !== frameId || !artboardPinIsCurrent(anchor, identity)) return [];
    return [
      {
        id: thread.id,
        number: index + 1,
        frameId,
        selector: anchor.selector,
        textHint: anchor.textHint,
        x: anchor.x,
        y: anchor.y,
      },
    ];
  });
}

export type ElementPinBox = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly scrollX?: number;
  readonly scrollY?: number;
};

export function elementPinOffset(box: ElementPinBox, x: number, y: number): { left: number; top: number } {
  return {
    left: Math.round(box.left + (box.scrollX ?? 0) + x * box.width),
    top: Math.round(box.top + (box.scrollY ?? 0) + y * box.height),
  };
}

export const scenePinViewportOffset = (
  placed: { readonly left: number; readonly top: number },
  scroll: { readonly x: number; readonly y: number },
): { left: number; top: number } => ({
  left: placed.left - scroll.x,
  top: placed.top - scroll.y,
});

export type SceneNodeBox = {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
};

const clampedRatio = (value: number, origin: number, size: number): number => {
  if (!(size > 0) || !Number.isFinite(value) || !Number.isFinite(origin)) return 0;
  const ratio = (value - origin) / size;
  if (ratio <= 0) return 0;
  if (ratio >= 1) return 1;
  return ratio;
};

export function sceneNodeAnchorAt(
  kind: "board-point" | "slide-point",
  frameId: string,
  nodes: readonly SceneNodeBox[],
  point: { readonly x: number; readonly y: number },
): BoardPointAnchor | SlidePointAnchor | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index];
    if (node === undefined || !(node.w > 0) || !(node.h > 0)) continue;
    if (point.x < node.x || point.y < node.y || point.x > node.x + node.w || point.y > node.y + node.h) continue;
    const x = clampedRatio(point.x, node.x, node.w);
    const y = clampedRatio(point.y, node.y, node.h);
    return kind === "board-point"
      ? { kind, boardId: frameId, nodeId: node.id, x, y }
      : { kind, slideId: frameId, nodeId: node.id, x, y };
  }
  return null;
}

export type SceneCommentPermission = {
  readonly create: boolean;
  readonly reply: boolean;
  readonly resolve: boolean;
};

export const sceneCommentPermission = (canComment: boolean): SceneCommentPermission => ({
  create: canComment === true,
  reply: canComment === true,
  resolve: canComment === true,
});
