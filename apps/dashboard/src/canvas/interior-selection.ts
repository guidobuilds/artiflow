import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import { interiorBridgeScript } from "@artiflow/domain/interior-bridge";
import {
  interiorInsertBridgeScript,
  interiorInsertKindIsValid,
  interiorInsertPositionIsValid,
  interiorInsertReplyIsValid,
  interiorStructureReplyIsValid,
  type InteriorInsertKind,
  type InteriorStructureOp,
  type InteriorInsertPosition,
} from "@artiflow/domain/interior-insert";
import type { InteriorMoveFailure, InteriorMoveRequest } from "@artiflow/domain/interior-move";
import {
  interiorPatchFailureOf,
  type InteriorPatchOp,
  type InteriorPatchRequest,
} from "@artiflow/domain/interior-edit";
import {
  INTERIOR_CHANNEL,
  INTERIOR_VERSION,
  interiorAncestorsOf,
  interiorPathOf,
  interiorReplyIsValid,
  type InteriorFailure,
  type InteriorHitTest,
  type InteriorNode,
  type InteriorSnapshot,
} from "@artiflow/domain/interior-protocol";
import type { InteriorTextFormat, InteriorTextOutcome, InteriorTextState } from "@artiflow/domain/interior-text";

export const INTERIOR_BRIDGE_TIMEOUT_MS = 4000;

export const INTERIOR_HOVER_INTERVAL_MS = 24;
export const INTERIOR_HANDLE_SCREEN_PX = 7;
export const INTERIOR_QUICK_BAR_GAP_SCREEN_PX = 8;
export const INTERIOR_QUICK_BAR_ROOM_SCREEN_PX = 44;
export const INTERIOR_TEXT_TOOLBAR_GAP_SCREEN_PX = 10;
export const INTERIOR_TEXT_TOOLBAR_ROOM_SCREEN_PX = 86;
export const INTERIOR_ELEMENT_PROPERTIES = "Element properties";
export const INTERIOR_PROPERTIES_STALE = "The artboard changed on its own; the fields were reloaded from it.";
export const INTERIOR_MOVE_REFUSED = "That element cannot move there.";
export const INTERIOR_MOVE_GUARDED = "Elements inside a form field or editable text stay where they are.";
export const INTERIOR_MOVE_TOO_DEEP = "That spot would nest the element deeper than the artboard allows.";
export const INTERIOR_MOVE_CYCLE = "An element cannot move inside itself.";
export const INTERIOR_MOVE_MISSING = "The artboard no longer has that element; the layers were reloaded.";

export type InteriorPoint = { readonly x: number; readonly y: number };

export type InteriorRect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type InteriorClientRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export type InteriorClientPoint = { readonly clientX: number; readonly clientY: number };

export type InteriorFrameSize = { readonly w: number; readonly h: number };

export type InteriorPlacement = { readonly x: number; readonly y: number };

export type InteriorView = { readonly frameId: string | null; readonly pageId: string | null };

export type InteriorRemovalOp = Extract<ArtboardOp, { kind: "remove" | "restore" }>;

export type InteriorSelection = {
  readonly frameId: string;
  readonly pageId: string | null;
  readonly hit: InteriorHitTest;
};

export type InteriorRequestKind = "hover" | "select" | "snapshot" | "patch" | "insert" | "edit" | "move";

export type InteriorCorner = "nw" | "ne" | "sw" | "se";

export type InteriorQuickActionIcon = "rect" | "frame" | "grid" | "sort" | "text" | "link" | "layers";

export type InteriorInsertAction = {
  readonly id: InteriorInsertKind;
  readonly label: string;
  readonly icon: InteriorQuickActionIcon;
};

export type InteriorOverlayHandle = { readonly corner: InteriorCorner; readonly rect: InteriorRect };

export type InteriorQuickBar = {
  readonly left: number;
  readonly top: number;
  readonly anchor: "above" | "below";
};

export type InteriorOverlay = {
  readonly outline: InteriorRect;
  readonly handles: readonly InteriorOverlayHandle[];
  readonly quickBar: InteriorQuickBar;
};

export type InteriorBridgeReply =
  | { readonly kind: "ready" }
  | { readonly kind: "escape" }
  | { readonly kind: "hit"; readonly requestId: string; readonly hit: InteriorHitTest | null }
  | { readonly kind: "snapshot"; readonly requestId: string; readonly snapshot: InteriorSnapshot }
  | {
      readonly kind: "patch";
      readonly requestId: string;
      readonly nodeId: string;
      readonly digest: string;
      readonly changed: boolean;
    }
  | {
      readonly kind: "structured";
      readonly requestId: string;
      readonly op: InteriorStructureOp;
      readonly nodeId: string;
    }
  | {
      readonly kind: "inserted";
      readonly requestId: string;
      readonly piece: InteriorInsertKind;
      readonly nodeId: string;
      readonly digest: string;
    }
  | {
      readonly kind: "move";
      readonly requestId: string;
      readonly nodeId: string;
      readonly parentId: string;
      readonly index: number;
      readonly digest: string;
      readonly changed: boolean;
    }
  | { readonly kind: "error"; readonly requestId: string; readonly reason: InteriorFailure }
  | {
      readonly kind: "text-state";
      readonly requestId: string;
      readonly state: InteriorTextState;
      readonly endedBy?: "escape" | "outside";
    }
  | { readonly kind: "text"; readonly requestId: string; readonly id: string; readonly text: string }
  | { readonly kind: "format"; readonly requestId: string; readonly outcome: InteriorTextOutcome };

export type InteriorReplyContext = { readonly nonce: string; readonly source: unknown; readonly frame: unknown };

export type InteriorTextOrigin =
  { readonly kind: "canvas" } | { readonly kind: "properties"; readonly element: HTMLElement | null };

export type InteriorTextEdit = {
  readonly frameId: string;
  readonly pageId: string | null;
  readonly hit: InteriorHitTest;
  readonly requestId: string;
  readonly state: InteriorTextState | null;
  readonly text: string;
  readonly notice: string | null;
  readonly origin?: InteriorTextOrigin;
};

export type InteriorTextToolbarGeometry = {
  readonly left: number;
  readonly top: number;
  readonly anchor: "above" | "below";
  readonly inverse: number;
};

export type InteriorBridgeChannel = {
  readonly sourceKey?: string | null;
  readonly nonce?: string;
  readonly loaded?: () => boolean;
  readonly hitTest: (requestId: string, point: InteriorPoint) => void;
  readonly snapshot: (requestId: string) => void;
  readonly patch: (requestId: string, request: InteriorPatchRequest) => void;
  readonly content: (
    requestId: string,
    request: { readonly nodeId: string; readonly digest: string; readonly html: string },
  ) => void;
  readonly insert: (requestId: string, request: InteriorInsertRequest) => void;
  readonly structure: (requestId: string, op: InteriorStructureOp, nodeId: string) => void;
  readonly move: (requestId: string, request: InteriorMoveRequest) => void;
  readonly editText: (
    requestId: string,
    command: { readonly on: boolean; readonly id: string; readonly x?: number; readonly y?: number },
  ) => void;
  readonly format: (requestId: string, format: InteriorTextFormat) => void;
  readonly focus: () => void;
};

export const INTERIOR_INSERT_ACTIONS: readonly InteriorInsertAction[] = [
  { id: "text", label: "Text", icon: "text" },
  { id: "stack", label: "Wrap in stack", icon: "sort" },
  { id: "grid", label: "Wrap in grid", icon: "grid" },
  { id: "rect", label: "Rectangle", icon: "rect" },
  { id: "link", label: "Link the selection", icon: "link" },
];

export type InteriorInsertRequest = {
  readonly kind: InteriorInsertKind;
  readonly anchorNodeId: string;
  readonly position: InteriorInsertPosition;
};

export const interiorInsertRequestOf = (raw: {
  readonly kind: unknown;
  readonly anchorNodeId: unknown;
  readonly position: unknown;
}): InteriorInsertRequest | null =>
  interiorInsertKindIsValid(raw.kind) &&
  interiorInsertPositionIsValid(raw.position) &&
  typeof raw.anchorNodeId === "string" &&
  interiorPathOf(raw.anchorNodeId) !== null
    ? { kind: raw.kind, anchorNodeId: raw.anchorNodeId, position: raw.position }
    : null;

export const interiorSnapshotNodeAt = (snapshot: InteriorSnapshot | null, id: string): InteriorNode | null => {
  if (snapshot === null) return null;
  const path = interiorPathOf(id);
  if (path === null) return null;
  let current: InteriorNode | null = snapshot.root;
  for (const index of path) {
    const child: InteriorNode | undefined = current?.children[index];
    if (child === undefined) return null;
    current = child;
  }
  return current;
};

export const interiorInsertedSelectionOf = ({
  snapshot,
  nodeId,
  view,
}: {
  readonly snapshot: InteriorSnapshot | null;
  readonly nodeId: string;
  readonly view: InteriorView;
}): InteriorSelection | null => {
  if (view.frameId === null) return null;
  const node = interiorSnapshotNodeAt(snapshot, nodeId);
  if (node === null) return null;
  return {
    frameId: view.frameId,
    pageId: view.pageId,
    hit: { id: node.id, ancestors: interiorAncestorsOf(node.id), tag: node.tag, box: node.box },
  };
};

export const interiorParentSelectionOf = (
  snapshot: InteriorSnapshot | null,
  selection: InteriorSelection,
): InteriorSelection | null => {
  const parentId = selection.hit.ancestors[selection.hit.ancestors.length - 1];
  if (parentId === undefined) return null;
  const parent = interiorSnapshotNodeAt(snapshot, parentId);
  if (parent === null) return null;
  const hit = { id: parent.id, ancestors: interiorAncestorsOf(parent.id), tag: parent.tag, box: parent.box };
  if (interiorHitSelectsArtboard(hit)) return null;
  return { frameId: selection.frameId, pageId: selection.pageId, hit };
};

export const interiorElementHasTextOf = (node: InteriorNode | null): boolean =>
  node !== null && node.text.trim() !== "" && node.children.length === 0;

export const interiorDocumentOf = (html: string, nonce: string): string =>
  html === "" ? "" : `${html}${interiorBridgeScript({ nonce })}${interiorInsertBridgeScript({ nonce })}`;

export const interiorPointOf = (
  rect: InteriorClientRect,
  point: InteriorClientPoint,
  size: InteriorFrameSize,
): InteriorPoint | null => {
  if (!(rect.width > 0) || !(rect.height > 0) || !(size.w > 0) || !(size.h > 0)) return null;
  const unit = rect.width / size.w;
  if (!(unit > 0) || !Number.isFinite(unit)) return null;
  const x = (point.clientX - rect.left) / unit;
  const y = (point.clientY - rect.top) / unit;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < 0 || y < 0 || x > size.w || y > size.h) return null;
  return { x, y };
};

export const interiorHoverDue = (lastAt: number | null, now: number): boolean =>
  lastAt === null || !Number.isFinite(lastAt) || now - lastAt >= INTERIOR_HOVER_INTERVAL_MS;

export const interiorRequestIdOf = (kind: InteriorRequestKind, seq: number): string =>
  `${kind}:${Math.max(0, Math.trunc(seq))}`;

export const interiorRequestKindOf = (requestId: string): InteriorRequestKind | null => {
  for (const kind of ["hover", "select", "snapshot", "patch", "move"] as const) {
    if (requestId.startsWith(`${kind}:`)) return kind;
  }
  if (requestId.startsWith("insert:")) return "insert";
  if (requestId.startsWith("hover:")) return "hover";
  if (requestId.startsWith("select:")) return "select";
  if (requestId.startsWith("edit:")) return "edit";
  return null;
};

export const interiorBridgeReplyOf = (raw: unknown, context: InteriorReplyContext): InteriorBridgeReply | null => {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.channel !== INTERIOR_CHANNEL || record.version !== INTERIOR_VERSION) return null;
  if (record.nonce !== context.nonce) return null;
  if (context.source !== context.frame) return null;
  if (record.type === "artboard:structure:result") {
    if (!interiorStructureReplyIsValid(record)) return null;
    return { kind: "structured", requestId: record.requestId, op: record.op, nodeId: record.nodeId };
  }
  if (record.type === "artboard:insert:result") {
    if (!interiorInsertReplyIsValid(record)) return null;
    return {
      kind: "inserted",
      requestId: record.requestId as string,
      piece: record.kind,
      nodeId: record.nodeId as string,
      digest: record.digest as string,
    };
  }
  if (!interiorReplyIsValid(record)) return null;
  const requestId = record.requestId as string;
  if (record.type === "artboard:ready") return { kind: "ready" };
  if (record.type === "artboard:escape") return { kind: "escape" };
  if (record.type === "artboard:snapshot:result") {
    return { kind: "snapshot", requestId, snapshot: record.snapshot as InteriorSnapshot };
  }
  if (record.type === "artboard:patch:result") {
    return {
      kind: "patch",
      requestId,
      nodeId: record.nodeId as string,
      digest: record.digest as string,
      changed: record.changed === true,
    };
  }
  if (record.type === "artboard:move:result") {
    return {
      kind: "move",
      requestId,
      nodeId: record.nodeId as string,
      parentId: record.parentId as string,
      index: record.index as number,
      digest: record.digest as string,
      changed: record.changed === true,
    };
  }
  if (record.type === "artboard:error") {
    return { kind: "error", requestId, reason: record.reason as InteriorFailure };
  }
  if (record.type === "artboard:edit-text:state") {
    const endedBy = record.endedBy === "escape" || record.endedBy === "outside" ? record.endedBy : null;
    return {
      kind: "text-state",
      requestId,
      state: record.state as InteriorTextState,
      ...(endedBy === null ? {} : { endedBy }),
    };
  }
  if (record.type === "artboard:set-text") {
    return { kind: "text", requestId, id: record.id as string, text: record.text as string };
  }
  if (record.type === "artboard:format:result") {
    return { kind: "format", requestId, outcome: record.outcome as InteriorTextOutcome };
  }
  if (record.type !== "artboard:hit-test:result") return null;
  const hit = record.hit;
  return { kind: "hit", requestId, hit: hit === null ? null : (hit as InteriorHitTest) };
};

export const interiorPatchRequestOf = (
  nodeId: string,
  digest: string,
  ops: readonly InteriorPatchOp[],
): InteriorPatchRequest | null =>
  interiorPatchFailureOf({ nodeId, digest, ops }) === null ? { nodeId, digest, ops } : null;

export const interiorEditingIn = (view: InteriorView, interaction: { readonly frameId: string } | null): boolean =>
  view.frameId !== null && (interaction === null || interaction.frameId !== view.frameId);

export const interiorTextEditHeldOn = (
  current: InteriorTextEdit | null,
  view: InteriorView,
): InteriorTextEdit | null =>
  current !== null && current.frameId === view.frameId && current.pageId === view.pageId ? current : null;

export const interiorTextSessionIdOf = (seq: number): string => `text:${Math.max(0, Math.trunc(seq))}`;

export const interiorTextToolbarOf = ({
  box,
  placement,
  scale,
}: {
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  placement: InteriorPlacement;
  scale: number;
}): InteriorTextToolbarGeometry => {
  const unit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const gap = INTERIOR_TEXT_TOOLBAR_GAP_SCREEN_PX / unit;
  const anchor = box.y * unit >= INTERIOR_TEXT_TOOLBAR_ROOM_SCREEN_PX ? "above" : "below";
  return {
    left: placement.x + box.x,
    top: anchor === "above" ? placement.y + box.y - gap : placement.y + box.y + box.height + gap,
    anchor,
    inverse: 1 / unit,
  };
};

export const interiorMoveRefusalOf = (failure: InteriorMoveFailure | InteriorFailure): string => {
  if (failure === "guarded") return INTERIOR_MOVE_GUARDED;
  if (failure === "too-deep") return INTERIOR_MOVE_TOO_DEEP;
  if (failure === "cycle" || failure === "same-node") return INTERIOR_MOVE_CYCLE;
  if (failure === "missing-node" || failure === "invalid-node" || failure === "invalid-parent")
    return INTERIOR_MOVE_MISSING;
  return INTERIOR_MOVE_REFUSED;
};

export const interiorMovedSelectionOf = (
  current: InteriorSelection | null,
  nodeId: string,
): InteriorSelection | null => (current === null ? null : { ...current, hit: { ...current.hit, id: nodeId } });

const interiorIdAfter = (id: string, op: InteriorRemovalOp): string | null => {
  const at = op.kind === "restore" ? `${op.parentId}/${op.index}` : op.nodeId;
  const parent = `${at.slice(0, at.lastIndexOf("/"))}/`;
  if (!id.startsWith(parent)) return id;
  const [child = "", ...rest] = id.slice(parent.length).split("/");
  const place = Number(at.slice(parent.length));
  const index = Number(child);
  if (op.kind === "remove" && index === place) return null;
  const next = op.kind === "restore" ? (index >= place ? index + 1 : index) : index > place ? index - 1 : index;
  return `${parent}${[next, ...rest].join("/")}`;
};

export const interiorFollowedSelectionOf = (
  current: InteriorSelection | null,
  frameId: string,
  op: InteriorRemovalOp,
): InteriorSelection | null => {
  if (current === null || current.frameId !== frameId) return current;
  const id = interiorIdAfter(current.hit.id, op);
  if (id === null) return null;
  return id === current.hit.id
    ? current
    : { ...current, hit: { ...current.hit, id, ancestors: interiorAncestorsOf(id) } };
};

export const interiorMeasuredSelectionOf = (
  current: InteriorSelection | null,
  frameId: string,
  snapshot: InteriorSnapshot | null,
): InteriorSelection | null => {
  if (current === null || current.frameId !== frameId) return current;
  const node = interiorSnapshotNodeAt(snapshot, current.hit.id);
  if (node === null || node.tag !== current.hit.tag) return current;
  const { box } = node;
  const held = current.hit.box;
  if (box.x === held.x && box.y === held.y && box.width === held.width && box.height === held.height) return current;
  return { ...current, hit: { ...current.hit, box } };
};

export const interiorSelectionHeldOn = (
  current: InteriorSelection | null,
  view: InteriorView,
): InteriorSelection | null =>
  current !== null && current.frameId === view.frameId && current.pageId === view.pageId ? current : null;

export const interiorHitSelectsArtboard = (hit: InteriorHitTest | null): boolean =>
  hit === null || hit.tag.toLowerCase() === "body" || hit.tag.toLowerCase() === "html";

export const interiorOverlayOf = ({
  box,
  placement,
  scale,
}: {
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  placement: InteriorPlacement;
  scale: number;
}): InteriorOverlay => {
  const unit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const outline = {
    x: placement.x + box.x,
    y: placement.y + box.y,
    width: box.width,
    height: box.height,
  };
  const handleSize = Math.max(1, INTERIOR_HANDLE_SCREEN_PX / unit);
  const handleAt = (x: number, y: number, corner: InteriorCorner): InteriorOverlayHandle => ({
    corner,
    rect: { x: x - handleSize / 2, y: y - handleSize / 2, width: handleSize, height: handleSize },
  });
  const gap = INTERIOR_QUICK_BAR_GAP_SCREEN_PX / unit;
  const anchor = box.y * unit >= INTERIOR_QUICK_BAR_ROOM_SCREEN_PX ? "above" : "below";
  return {
    outline,
    handles: [
      handleAt(outline.x, outline.y, "nw"),
      handleAt(outline.x + outline.width, outline.y, "ne"),
      handleAt(outline.x, outline.y + outline.height, "sw"),
      handleAt(outline.x + outline.width, outline.y + outline.height, "se"),
    ],
    quickBar: {
      left: outline.x,
      top: anchor === "above" ? outline.y - gap : outline.y + outline.height + gap,
      anchor,
    },
  };
};
