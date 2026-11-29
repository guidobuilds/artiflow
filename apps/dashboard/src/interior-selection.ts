import { interiorBridgeScript } from "@artiflow/domain/interior-bridge";
import {
  interiorPatchFailureOf,
  type InteriorPatchOp,
  type InteriorPatchRequest,
} from "@artiflow/domain/interior-edit";
import {
  INTERIOR_CHANNEL,
  INTERIOR_VERSION,
  interiorReplyIsValid,
  type InteriorFailure,
  type InteriorHitTest,
  type InteriorSnapshot,
} from "@artiflow/domain/interior-protocol";

export const INTERIOR_HOVER_INTERVAL_MS = 24;
export const INTERIOR_HANDLE_SCREEN_PX = 7;
export const INTERIOR_QUICK_BAR_GAP_SCREEN_PX = 8;
export const INTERIOR_QUICK_BAR_ROOM_SCREEN_PX = 44;
export const INTERIOR_COMING_SOON = "Element internals — coming soon";
export const INTERIOR_ELEMENT_PROPERTIES = "Element properties";
export const INTERIOR_PROPERTIES_STALE = "The artboard changed on its own; the fields were reloaded from it.";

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

export type InteriorSelection = {
  readonly frameId: string;
  readonly pageId: string | null;
  readonly hit: InteriorHitTest;
};

export type InteriorRequestKind = "hover" | "select" | "snapshot" | "patch";

export type InteriorCorner = "nw" | "ne" | "sw" | "se";

export type InteriorQuickAction = "fill" | "border" | "radius" | "spacing" | "lock" | "comment" | "properties";

export type InteriorQuickActionIcon = "rect" | "frame" | "grid" | "sort" | "lock" | "chat" | "layers";

export type InteriorQuickActionSpec = {
  readonly id: InteriorQuickAction;
  readonly label: string;
  readonly icon: InteriorQuickActionIcon;
};

export type InteriorPanelTarget = {
  readonly action: InteriorQuickAction;
  readonly label: string;
  readonly section: "frame" | "element";
  readonly comingSoon: boolean;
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
  | { readonly kind: "hit"; readonly requestId: string; readonly hit: InteriorHitTest | null }
  | { readonly kind: "snapshot"; readonly requestId: string; readonly snapshot: InteriorSnapshot }
  | {
      readonly kind: "patch";
      readonly requestId: string;
      readonly nodeId: string;
      readonly digest: string;
      readonly changed: boolean;
    }
  | { readonly kind: "error"; readonly requestId: string; readonly reason: InteriorFailure };

export type InteriorReplyContext = { readonly nonce: string; readonly source: unknown; readonly frame: unknown };

export type InteriorBridgeChannel = {
  readonly hitTest: (requestId: string, point: InteriorPoint) => void;
  readonly snapshot: (requestId: string) => void;
  readonly patch: (requestId: string, request: InteriorPatchRequest) => void;
};

export const INTERIOR_QUICK_ACTIONS: readonly InteriorQuickActionSpec[] = [
  { id: "fill", label: "Fill", icon: "rect" },
  { id: "border", label: "Border", icon: "frame" },
  { id: "radius", label: "Radius", icon: "grid" },
  { id: "spacing", label: "Spacing", icon: "sort" },
  { id: "lock", label: "Lock", icon: "lock" },
  { id: "comment", label: "Comment", icon: "chat" },
  { id: "properties", label: "Properties", icon: "layers" },
];

export const interiorDocumentOf = (html: string, nonce: string): string =>
  html === "" ? "" : `${html}${interiorBridgeScript({ nonce })}`;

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
  for (const kind of ["hover", "select", "snapshot", "patch"] as const) {
    if (requestId.startsWith(`${kind}:`)) return kind;
  }
  return null;
};

export const interiorBridgeReplyOf = (raw: unknown, context: InteriorReplyContext): InteriorBridgeReply | null => {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.channel !== INTERIOR_CHANNEL || record.version !== INTERIOR_VERSION) return null;
  if (record.nonce !== context.nonce) return null;
  if (context.source !== context.frame) return null;
  if (!interiorReplyIsValid(record)) return null;
  const requestId = record.requestId as string;
  if (record.type === "artboard:ready") return { kind: "ready" };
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
  if (record.type === "artboard:error") {
    return { kind: "error", requestId, reason: record.reason as InteriorFailure };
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

export const interiorSelectionHeldOn = (
  current: InteriorSelection | null,
  view: InteriorView,
): InteriorSelection | null =>
  current !== null && current.frameId === view.frameId && current.pageId === view.pageId ? current : null;

export const interiorPanelTargetOf = (action: InteriorQuickAction | null): InteriorPanelTarget | null => {
  if (action === null) return null;
  const spec = INTERIOR_QUICK_ACTIONS.find((entry) => entry.id === action);
  if (spec === undefined) return null;
  if (action === "properties") {
    return { action, label: INTERIOR_ELEMENT_PROPERTIES, section: "element", comingSoon: false };
  }
  return { action, label: spec.label, section: "element", comingSoon: true };
};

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
