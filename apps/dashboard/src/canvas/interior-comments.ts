import { isInteriorAnchor, type InteriorPointAnchor } from "@artiflow/domain/comment-anchors";
import {
  interiorAnchorAtPointOf,
  interiorNodeAtPointOf,
  interiorThreadPlacement,
  interiorThreadsToResolve,
} from "@artiflow/domain/interior-anchors";
import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import { NEW_COMMENT_BOTTOM, placeNewCommentBox } from "../components/comments/page-geometry.ts";

export const INTERIOR_COMMENT_CHANGED = "Element changed";
export const INTERIOR_COMMENT_UNAVAILABLE = "This element is no longer on the artboard.";

export const canvasCommentBoxPlacement = ({
  anchorX,
  anchorY,
  stageWidth,
  stageHeight,
  width,
  height,
  reserveBottom = NEW_COMMENT_BOTTOM,
}: {
  anchorX: number;
  anchorY: number;
  stageWidth: number;
  stageHeight: number;
  width: number;
  height: number;
  reserveBottom?: number;
}): { left: number; top: number } =>
  placeNewCommentBox({ pinLeft: anchorX, pinTop: anchorY, stageWidth, stageHeight, width, height, reserveBottom });

export const interiorCommentPickingOf = ({
  selecting,
  canComment,
}: {
  selecting: boolean;
  canComment: boolean;
}): boolean => selecting && canComment;

export const canvasCommentPickAllowedOf = ({
  selecting,
  canComment,
  sceneDraft,
  interiorComposing,
}: {
  selecting: boolean;
  canComment: boolean;
  sceneDraft: boolean;
  interiorComposing: boolean;
}): boolean => selecting && canComment && !sceneDraft && !interiorComposing;

export const interiorSnapshotMissingOf = ({
  frameId,
  snapshotFrame,
  snapshot,
  sourceKey,
  snapshotSource,
}: {
  frameId: string | null;
  snapshotFrame: string | null;
  snapshot: unknown;
  sourceKey?: string | null;
  snapshotSource?: string | null;
}): boolean =>
  frameId !== null &&
  (snapshotFrame !== frameId ||
    snapshot === null ||
    (sourceKey !== undefined && sourceKey !== null && snapshotSource !== undefined && snapshotSource !== sourceKey));

export const canvasPickNoticeShownOf = ({
  selecting,
  sceneDraft,
  interiorComposing,
}: {
  selecting: boolean;
  sceneDraft: boolean;
  interiorComposing: boolean;
}): boolean => selecting && !sceneDraft && !interiorComposing;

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

export const interiorCommentAutoResolveOf = ({
  live,
  editable,
  canResolve,
}: {
  live: boolean;
  editable: boolean;
  canResolve: boolean;
}): boolean => live && editable && canResolve;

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
