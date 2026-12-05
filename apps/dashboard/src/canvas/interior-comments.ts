import { isInteriorAnchor, type InteriorPointAnchor } from "@artiflow/domain/comment-anchors";
import {
  interiorAnchorAtPointOf,
  interiorNodeAtPointOf,
  interiorThreadPlacement,
  interiorThreadsToResolve,
} from "@artiflow/domain/interior-anchors";
import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";

export const INTERIOR_COMMENT_CHANGED = "Element changed";
export const INTERIOR_COMMENT_UNAVAILABLE = "This element is no longer on the artboard.";

export const COMMENT_DOCK_WIDTH = 280;
export const COMMENT_DOCK_HEIGHT = 220;
export const COMMENT_DOCK_MARGIN = 8;

export type InteriorCommentPlacement = { readonly x: number; readonly y: number };

export const interiorCommentPickingOf = ({
  selecting,
  canComment,
}: {
  selecting: boolean;
  canComment: boolean;
}): boolean => selecting && canComment;

export type InteriorCommentPin = {
  readonly id: string;
  readonly number: number;
  readonly left: number;
  readonly top: number;
  readonly changed: boolean;
};

export const interiorCommentThreadsOf = <T extends { anchor?: unknown }>(
  threads: readonly T[],
  frameId: string,
): (T & { anchor: InteriorPointAnchor })[] =>
  threads.flatMap((thread) =>
    isInteriorAnchor(thread.anchor) && thread.anchor.frameId === frameId ? [{ ...thread, anchor: thread.anchor }] : [],
  );

export const interiorCommentPinsOf = ({
  snapshot,
  frameId,
  threads,
}: {
  snapshot: InteriorSnapshot | null;
  frameId: string;
  threads: readonly { id: string; anchor?: unknown }[];
}): InteriorCommentPin[] =>
  interiorThreadPlacement(snapshot, frameId, threads).pins.map((pin) => ({
    id: pin.id,
    number: pin.number,
    left: pin.left,
    top: pin.top,
    changed: pin.changed,
  }));

export const interiorCommentChangedOf = (
  snapshot: InteriorSnapshot | null,
  frameId: string,
  threads: readonly { id: string; anchor?: unknown }[],
): string[] => interiorThreadPlacement(snapshot, frameId, threads).changed.map((entry) => entry.id);

const NON_ELEMENT_TAGS = new Set(["html", "head", "body", "script", "style", "meta", "link", "title"]);

const anchorableElementOf = (snapshot: InteriorSnapshot, point: { x: number; y: number }): InteriorNode | null => {
  const node = interiorNodeAtPointOf(snapshot, point);
  if (node === null || node.id === "0" || NON_ELEMENT_TAGS.has(node.tag.toLowerCase())) return null;
  return node;
};

export const interiorCommentAnchorAtOf = ({
  snapshot,
  frameId,
  point,
}: {
  snapshot: InteriorSnapshot | null;
  frameId: string;
  point: { x: number; y: number };
}): InteriorPointAnchor | null => {
  if (snapshot === null) return null;
  const node = anchorableElementOf(snapshot, point);
  return node === null ? null : interiorAnchorAtPointOf({ frameId, node, point });
};

export const commentDockAtOf = ({
  at,
  frameW,
  frameH,
  inverse,
}: {
  at: { x: number; y: number };
  frameW: number;
  frameH: number;
  inverse: number;
}): { x: number; y: number } => {
  const margin = COMMENT_DOCK_MARGIN * inverse;
  const right = Math.max(margin, frameW - COMMENT_DOCK_WIDTH * inverse - margin);
  const bottom = Math.max(margin, frameH - COMMENT_DOCK_HEIGHT * inverse - margin);
  return {
    x: Math.min(Math.max(at.x, margin), right),
    y: Math.min(Math.max(at.y, margin), bottom),
  };
};

export const interiorCommentPinAtOf = (
  snapshot: InteriorSnapshot | null,
  anchor: InteriorPointAnchor,
): { x: number; y: number } | null => {
  if (snapshot === null) return null;
  const node = interiorThreadPlacement(snapshot, anchor.frameId, [{ id: "pin", anchor }]).pins[0];
  return node === undefined ? null : { x: node.left, y: node.top };
};

export const interiorSnapshotTrustedOf = ({
  bridgeReady,
  writesSettled,
  pendingOperations,
  snapshot,
}: {
  bridgeReady: boolean;
  writesSettled: boolean;
  pendingOperations: number;
  snapshot: InteriorSnapshot;
}): boolean => bridgeReady && writesSettled && pendingOperations === 0 && snapshot.root.children.length > 0;

export const interiorCommentResolveOf = ({
  snapshot,
  frameId,
  threads,
  savedDigest,
}: {
  snapshot: InteriorSnapshot | null;
  frameId: string;
  threads: readonly { id: string; anchor?: unknown; resolvedAt?: string | null }[];
  savedDigest: string | null;
}): string[] => {
  const confirmed =
    snapshot !== null && savedDigest !== null && snapshot.digest === savedDigest && snapshot.root.children.length > 0;
  return interiorThreadsToResolve({
    snapshot,
    frameId,
    threads: threads.filter((thread) => thread.resolvedAt === null || thread.resolvedAt === undefined),
    confirmed,
  });
};
