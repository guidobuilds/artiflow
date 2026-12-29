import {
  canonicalScene,
  deliveryRefusal,
  frameArtboardModeOf,
  frameHtmlOf,
  frameNodesOf,
  frameSourceOf,
  htmlIsComplete,
  isDeliveryStatus,
  readArtboardSource,
  validateScene,
  type ArtboardMode,
  type ArtboardSource,
  type DeliveryStatus,
  type Scene,
  type SceneAnnotation,
  type SceneAnyDocument,
  type SceneAnyFrame,
  type SceneArtboardFrame,
  type SceneArtboardOverrides,
  type SceneDelivery,
  type SceneFrame,
  type SceneNode,
  type ScenePage,
  type SceneRefusalDetail,
  type SceneRefusalReason,
  type SceneValidationOptions,
  type SceneV2,
  SCENE_MAX_ARTBOARD_HTML_BYTES,
} from "./scene.ts";
import {
  designComponentsOf,
  designSystemRefusal,
  removeDesignComponentFromFrame,
  type DesignSystem,
} from "./design-system.ts";
import { editArtboardHtml } from "./artboard-frame-edit.ts";
import type { ArtboardOp } from "./artboard-edits.ts";
import { scenePageOfFrame, scenePages } from "./scene-pages.ts";
import {
  SCENE_MAX_FRAME_COMPONENTS,
  artboardOverridesRefusal,
  baseOverridesOf,
  setFrameOverrides,
} from "./scene-overrides.ts";

export type SceneOperationRefusalReason =
  | "empty_operations"
  | "unknown_operation"
  | "invalid_arguments"
  | "unknown_frame"
  | "unknown_node"
  | "unknown_page"
  | "page_not_empty"
  | "last_page"
  | "frame_locked"
  | "stale_artboard"
  | "invalid_artboard_operation"
  | "unknown_component"
  | "non_positive_size"
  | SceneRefusalReason;

export type SceneOperationDetail = SceneRefusalDetail & { path?: string };

export type SceneOperationRefusal = {
  ok: false;
  reason: SceneOperationRefusalReason;
  opIndex: number;
  detail: SceneOperationDetail;
};

export type SceneNodeBox = { id: string; frameId: string; x: number; y: number; w: number; h: number };
export type SceneViolation = { reason: SceneRefusalReason; path: string; detail: SceneRefusalDetail };

export type SceneOperationOutcome<Doc extends SceneAnyDocument = SceneAnyDocument> = {
  formatVersion: number;
  scene: Doc;
  applied: number;
  boxes: SceneNodeBox[];
  violations: SceneViolation[];
};

export type SceneOperationsResult<Doc extends SceneAnyDocument = SceneAnyDocument> =
  { ok: true; value: SceneOperationOutcome<Doc> } | SceneOperationRefusal;

export type SceneFramePatch = {
  name?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  html?: string | null;
  mode?: ArtboardMode | null;
  source?: ArtboardSource | null;
  page?: string | null;
  locked?: boolean;
  overrides?: SceneArtboardOverrides | null;
  delivery?: DeliveryStatus | null;
  isInteractive?: boolean;
} & { readonly [property: string]: unknown };

export type SceneOperationOptions = {
  readonly htmlDigest?: (html: string) => string;
  readonly htmlCompleteness?: boolean;
};

export type ScenePagePatch = { name?: string } & { readonly [property: string]: unknown };

export type SceneNodePatch = {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  type?: string;
  fill?: string;
  radius?: number;
  text?: string;
  assetId?: string;
  d?: string;
  stroke?: string;
  strokeWidth?: number;
  style?: { readonly [property: string]: unknown };
  page?: string | null;
  annotation?: SceneAnnotation | null;
} & { readonly [property: string]: unknown };

export type SceneOperation =
  | { op: "add_frame"; frame: SceneFrame | SceneArtboardFrame }
  | { op: "update_frame"; id: string; props: SceneFramePatch }
  | { op: "edit_artboard"; frameId: string; htmlDigest: string; ops: readonly ArtboardOp[] }
  | { op: "remove_frame"; id: string }
  | { op: "reorder_frame"; id: string; index: number }
  | { op: "add_node"; frameId: string; node: SceneNode }
  | { op: "update_node"; id: string; props: SceneNodePatch }
  | { op: "move_node"; id: string; x: number; y: number; w?: number; h?: number }
  | { op: "reorder_node"; id: string; index: number }
  | { op: "remove_node"; id: string }
  | { op: "add_canvas_node"; node: SceneNode }
  | { op: "update_canvas_node"; id: string; props: SceneNodePatch }
  | { op: "move_canvas_node"; id: string; x: number; y: number; w?: number; h?: number }
  | { op: "reorder_canvas_node"; id: string; index: number }
  | { op: "remove_canvas_node"; id: string }
  | { op: "add_page"; page: ScenePage }
  | { op: "update_page"; id: string; props: ScenePagePatch }
  | { op: "remove_page"; id: string }
  | { op: "reorder_page"; id: string; index: number }
  | { op: "set_system"; system: DesignSystem | null }
  | { op: "set_scene_delivery"; delivery: SceneDelivery | null }
  | { op: "apply_component"; frameId: string; componentId: string }
  | { op: "remove_component"; frameId: string; componentId: string }
  | { op: "replace_scene"; scene: Scene | SceneV2 };

const GEOMETRY_KEYS = ["x", "y", "w", "h"] as const;
type GeometryKey = (typeof GEOMETRY_KEYS)[number];

type GeometryIssue = { reason: "non_finite_number" | "non_positive_size"; property: GeometryKey };
type Step =
  { ok: true; touched: string[] } | { ok: false; reason: SceneOperationRefusalReason; detail: SceneOperationDetail };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const identifier = (value: unknown): string | undefined => (isId(value) ? value : undefined);

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => clone(entry)) as T;
  if (!isRecord(value)) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) copy[key] = clone(entry);
  return copy as T;
}

const validateAny = (input: unknown, options?: SceneValidationOptions) => validateScene(input, options);

const refusal = (reason: SceneOperationRefusalReason, opIndex: number, detail: SceneOperationDetail = {}) => ({
  ok: false as const,
  reason,
  opIndex,
  detail,
});

const stepRefusal = (reason: SceneOperationRefusalReason, detail: SceneOperationDetail = {}): Step => ({
  ok: false,
  reason,
  detail,
});

const inspectGeometry = (record: Record<string, unknown>): GeometryIssue | null => {
  for (const key of GEOMETRY_KEYS) {
    const value = record[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) return { reason: "non_finite_number", property: key };
    if ((key === "w" || key === "h") && value <= 0) return { reason: "non_positive_size", property: key };
  }
  return null;
};

const frameOf = (scene: SceneAnyDocument, id: unknown): SceneAnyFrame | undefined =>
  scene.frames.find((frame) => frame.id === id);

const nodeOf = (
  scene: SceneAnyDocument,
  id: unknown,
): { frame: SceneAnyFrame; position: number; node: SceneNode } | null => {
  for (const frame of scene.frames)
    for (const [position, node] of frameNodesOf(frame).entries()) if (node.id === id) return { frame, position, node };
  return null;
};

const nodesArrayOf = (frame: SceneAnyFrame): SceneNode[] | null => {
  const nodes = (frame as SceneFrame).nodes;
  return Array.isArray(nodes) ? nodes : null;
};

const nodeIdsOf = (frame: SceneAnyFrame): string[] =>
  frameNodesOf(frame).flatMap((node) => (isRecord(node) && isId(node.id) ? [node.id] : []));

const canvasNodesOf = (scene: SceneAnyDocument): SceneNode[] => (Array.isArray(scene.nodes) ? scene.nodes : []);

const canvasNodeOf = (scene: SceneAnyDocument, id: unknown): { position: number; node: SceneNode } | null => {
  const nodes = canvasNodesOf(scene);
  const position = nodes.findIndex((node) => node.id === id);
  return position < 0 ? null : { position, node: nodes[position] as SceneNode };
};

const canvasNodeIds = (scene: SceneAnyDocument): string[] =>
  canvasNodesOf(scene).flatMap((node) => (isRecord(node) && isId(node.id) ? [node.id] : []));

const canvasNodesById = (scene: SceneAnyDocument): Map<string, SceneNode> =>
  new Map(canvasNodesOf(scene).map((node) => [node.id, node]));

const pagesOf = (scene: SceneAnyDocument): ScenePage[] => (Array.isArray(scene.pages) ? scene.pages : []);

const pageOf = (scene: SceneAnyDocument, id: unknown): ScenePage | undefined =>
  pagesOf(scene).find((page) => page.id === id);

const pageHasContent = (scene: SceneAnyDocument, id: string): boolean =>
  scene.frames.some((frame) => frame.page === id) || canvasNodesOf(scene).some((node) => node.page === id);

const pageHoldsImplicitContent = (scene: SceneAnyDocument, id: string): boolean =>
  pagesOf(scene)[0]?.id === id &&
  (scene.frames.some((frame) => frame.page === undefined) ||
    canvasNodesOf(scene).some((node) => node.page === undefined));

const touchesGeometry = (record: Record<string, unknown>): boolean => GEOMETRY_KEYS.some((key) => key in record);

type SortedSceneValue =
  string | number | boolean | null | undefined | SortedSceneValue[] | { [key: string]: SortedSceneValue };

const sortedValue = (value: unknown): SortedSceneValue => {
  if (Array.isArray(value)) return value.map(sortedValue);
  if (isRecord(value)) {
    const sorted: { [key: string]: SortedSceneValue } = {};
    for (const key of Object.keys(value).sort()) sorted[key] = sortedValue(value[key]);
    return sorted;
  }
  if (value === null || value === undefined) return value;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  throw new TypeError("scene value is not representable");
};

type LockedFrame = { frame: SceneAnyFrame; pages: ScenePage[] | undefined };

const lockedFrameShape = (scene: Pick<Scene, "pages">, frame: SceneAnyFrame): Record<string, unknown> => ({
  id: frame.id,
  name: frame.name,
  x: frame.x,
  y: frame.y,
  w: frame.w,
  h: frame.h,
  source: frameSourceOf(frame),
  html: frameHtmlOf(frame),
  mode: frameArtboardModeOf(frame),
  page: scenePageOfFrame(scene, frame),
  nodes: frameNodesOf(frame),
  overrides: (frame as SceneArtboardFrame).overrides ?? null,
});

const frameContentBody = (scene: Pick<Scene, "pages">, frame: SceneAnyFrame): string => {
  const shape = lockedFrameShape(scene, frame);
  delete shape.page;
  return JSON.stringify(sortedValue(shape));
};

const pageSameOf = (before: LockedFrame, afterScene: Pick<Scene, "pages">, afterFrame: SceneAnyFrame): boolean => {
  if (before.frame.page === afterFrame.page) return true;
  const beforeScene = { pages: before.pages };
  const beforePage = scenePageOfFrame(beforeScene, before.frame);
  const afterPage = scenePageOfFrame(afterScene, afterFrame);
  if (beforePage === afterPage) return true;
  if (before.frame.page === undefined && afterFrame.page !== undefined) {
    const beforeFirst = scenePages(beforeScene)[0]?.id ?? null;
    const afterFirst = scenePages(afterScene)[0]?.id ?? null;
    if (beforeFirst === null && afterFrame.page === afterFirst) return true;
  }
  return false;
};

const lockedFrameViolation = (
  locked: readonly LockedFrame[],
  after: SceneAnyDocument,
): { frameId: string; frame: SceneAnyFrame } | null => {
  for (const entry of locked) {
    const current = after.frames.find((frame) => frame.id === entry.frame.id);
    if (current === undefined) return { frameId: entry.frame.id, frame: entry.frame };
    const beforeScene = { pages: entry.pages };
    if (
      !pageSameOf(entry, after, current) ||
      frameContentBody(beforeScene, entry.frame) !== frameContentBody(after, current)
    )
      return { frameId: entry.frame.id, frame: entry.frame };
  }
  return null;
};

const stableValue = (value: unknown): string => JSON.stringify(sortedValue(value));

const lockedFramePropsChange = (
  scene: Pick<Scene, "pages">,
  frame: SceneAnyFrame,
  props: Record<string, unknown>,
): boolean => {
  if (touchesGeometry(props)) return true;
  if ("name" in props && props.name !== frame.name) return true;
  if ("source" in props && stableValue(props.source ?? null) !== stableValue(frameSourceOf(frame))) return true;
  if ("html" in props && (props.html === null ? null : props.html) !== frameHtmlOf(frame)) return true;
  if ("mode" in props && (props.mode === null ? null : props.mode) !== frameArtboardModeOf(frame)) return true;
  if (
    "overrides" in props &&
    stableValue(props.overrides ?? null) !== stableValue((frame as SceneArtboardFrame).overrides ?? null)
  )
    return true;
  if ("page" in props) {
    const after = { ...frame } as Record<string, unknown>;
    const page = props.page;
    if (page === null) delete after.page;
    else after.page = page;
    if (after.page !== frame.page && scenePageOfFrame(scene, after as SceneAnyFrame) !== scenePageOfFrame(scene, frame))
      return true;
  }
  return false;
};

const frameOperationIndex = (
  operations: readonly SceneOperation[],
  frameId: string,
  nodeIds: ReadonlySet<string>,
): number => {
  const index = operations.findIndex((operation) => {
    if (operation.op === "replace_scene") return true;
    const record: Record<string, unknown> = isRecord(operation) ? operation : {};
    const frame = record.frame;
    if (record.op === "add_frame") return isRecord(frame) && frame.id === frameId;
    if (typeof record.id === "string" && (record.id === frameId || nodeIds.has(record.id))) return true;
    return record.frameId === frameId;
  });
  return index < 0 ? operations.length - 1 : index;
};

const inlinePropsRefusal = (_draft: SceneAnyDocument, props: Record<string, unknown>, id: string): Step | null => {
  if (!("html" in props) && !("mode" in props)) return null;
  if ("nodes" in props) return stepRefusal("artboard_html_conflict", { property: "nodes", id });
  if ("source" in props && props.source !== null)
    return stepRefusal("unsupported_artboard_source", { property: "source", id });
  if (props.html !== undefined && props.html !== null && typeof props.html !== "string")
    return stepRefusal("invalid_artboard_html", { property: "html", id });
  return null;
};

const htmlCompletenessRefusal = (frameId: unknown, html: unknown): Step | null => {
  if (typeof html !== "string" || html === "" || htmlIsComplete(html)) return null;
  return stepRefusal("invalid_artboard_html", { property: "html", id: identifier(frameId) });
};

function addFrame(draft: SceneAnyDocument, raw: Record<string, unknown>, options: SceneOperationOptions): Step {
  const frame = raw.frame;
  if (!isRecord(frame)) return stepRefusal("invalid_arguments", { property: "frame" });
  if (!isId(frame.id)) return stepRefusal("invalid_arguments", { property: "id" });
  const issue = inspectGeometry(frame);
  if (issue !== null) return stepRefusal(issue.reason, { property: issue.property, id: frame.id });
  const inline = inlinePropsRefusal(draft, frame, frame.id);
  if (inline !== null) return inline;
  if (frame.source !== undefined) {
    const source = readArtboardSource(frame.source);
    if (!source.ok) return stepRefusal("invalid_source", { ...source.detail, path: "frame.source" });
    if (Array.isArray(frame.nodes) && frame.nodes.length > 0)
      return stepRefusal("invalid_source", { property: "nodes", id: frame.id });
  }
  if (options.htmlCompleteness !== false) {
    const htmlIssue = htmlCompletenessRefusal(frame.id, frame.html);
    if (htmlIssue !== null) return htmlIssue;
  }
  const added = clone(frame) as SceneAnyFrame;
  (draft.frames as SceneAnyFrame[]).push(added);
  return { ok: true, touched: nodeIdsOf(added) };
}

function frameSourceRefusal(props: Record<string, unknown>, frame: SceneAnyFrame): SceneOperationDetail | null {
  if (!("source" in props)) return null;
  if (props.source === null) return null;
  const source = readArtboardSource(props.source);
  if (!source.ok) return { ...source.detail, path: "props.source" };
  if ((nodesArrayOf(frame)?.length ?? 0) > 0) return { property: "nodes", id: frame.id };
  return null;
}

function updateFrame(draft: SceneAnyDocument, raw: Record<string, unknown>, options: SceneOperationOptions): Step {
  const frame = frameOf(draft, raw.id);
  if (!frame) return stepRefusal("unknown_frame", { id: identifier(raw.id) });
  const previousHtml = frameHtmlOf(frame);
  const props = raw.props;
  if (!isRecord(props)) return stepRefusal("invalid_arguments", { property: "props", id: frame.id });
  for (const key of ["id", "nodes"])
    if (key in props) return stepRefusal("invalid_arguments", { property: key, id: frame.id });
  if (frame.locked === true && lockedFramePropsChange(draft, frame, props))
    return stepRefusal("frame_locked", { id: frame.id });
  const issue = inspectGeometry(props);
  if (issue !== null) return stepRefusal(issue.reason, { property: issue.property, id: frame.id });
  const inline = inlinePropsRefusal(draft, props, frame.id);
  if (inline !== null) return inline;
  const sourceIssue = frameSourceRefusal(props, frame);
  if (sourceIssue !== null) return stepRefusal("invalid_source", sourceIssue);
  if ("overrides" in props && props.overrides !== null) {
    const artboard = frameHtmlOf(frame) ?? (props.html === undefined || props.html === null ? null : props.html);
    if (artboard === null && frameSourceOf(frame) === null)
      return stepRefusal("invalid_override", { id: frame.id, property: "overrides" });
    const overrides =
      artboard !== null
        ? artboardOverridesRefusal(props.overrides, "props.overrides")
        : artboardOverridesRefusal(props.overrides, "props.overrides");
    if (overrides !== null) return stepRefusal(overrides.reason, { ...overrides.detail, path: overrides.path });
  }
  if ("delivery" in props && props.delivery !== null && !isDeliveryStatus(props.delivery))
    return stepRefusal("invalid_delivery", { property: "delivery", id: frame.id });
  if (options.htmlCompleteness !== false && typeof props.html === "string" && props.html !== previousHtml) {
    const htmlIssue = htmlCompletenessRefusal(frame.id, props.html);
    if (htmlIssue !== null) return htmlIssue;
  }
  const rest = clone(props) as Record<string, unknown>;
  delete rest.source;
  delete rest.page;
  delete rest.overrides;
  delete rest.delivery;
  Object.assign(frame, rest);
  if ("delivery" in props) {
    if (props.delivery === null) delete frame.delivery;
    else frame.delivery = props.delivery as DeliveryStatus;
  }
  if ("overrides" in props) {
    if (props.overrides === null) delete frame.overrides;
    else frame.overrides = props.overrides as SceneArtboardOverrides;
  }
  if ("page" in props) {
    if (props.page === null) delete frame.page;
    else frame.page = props.page as string;
  }
  const mutable = frame as Record<string, unknown>;
  if ("source" in props) {
    if (props.source === null) delete mutable.source;
    else mutable.source = readArtboardSource(props.source).ok ? props.source : undefined;
  }
  if ("html" in props) {
    if (props.html === null) {
      delete mutable.html;
      delete mutable.mode;
    } else mutable.html = props.html;
  }
  if ("mode" in props) {
    if (props.mode === null) delete mutable.mode;
    else mutable.mode = props.mode;
  }
  return { ok: true, touched: nodeIdsOf(frame) };
}

function editArtboard(draft: SceneAnyDocument, raw: Record<string, unknown>, options: SceneOperationOptions): Step {
  const frame = frameOf(draft, raw.frameId);
  if (!frame) return stepRefusal("unknown_frame", { id: identifier(raw.frameId) });
  const html = frameHtmlOf(frame);
  if (html === null)
    return frameSourceOf(frame) === null
      ? stepRefusal("artboard_html_conflict", { property: "nodes", id: frame.id })
      : stepRefusal("unsupported_artboard_source", { property: "html", id: frame.id });
  const edited = editArtboardHtml({
    html,
    expectedHtmlDigest: typeof raw.htmlDigest === "string" ? raw.htmlDigest : "",
    ops: raw.ops,
    maxBytes: SCENE_MAX_ARTBOARD_HTML_BYTES,
    ...(options.htmlDigest === undefined ? {} : { digest: options.htmlDigest }),
  });
  if (!edited.ok) {
    const refusal = edited.refusal;
    switch (refusal.error) {
      case "invalid_html_digest":
        return stepRefusal("invalid_html_digest", { property: "htmlDigest", id: frame.id });
      case "stale_artboard":
        return stepRefusal("stale_artboard", { id: frame.id, currentHtmlDigest: refusal.currentHtmlDigest });
      case "too_large":
        return stepRefusal("artboard_html_too_large", { property: "html", id: frame.id, limit: refusal.maxBytes });
      case "edit_rejected":
        return stepRefusal("invalid_artboard_operation", {
          id: frame.id,
          type: refusal.rejection.kind,
          artboard: {
            reason: refusal.rejection.reason,
            index: refusal.rejection.index,
            kind: refusal.rejection.kind,
            nodeId: refusal.rejection.nodeId,
          },
        });
    }
  }
  if (!edited.changed) return { ok: true, touched: [] };
  if (options.htmlCompleteness !== false && htmlIsComplete(html) && !htmlIsComplete(edited.html))
    return stepRefusal("invalid_artboard_html", { property: "html", id: frame.id });
  (frame as Record<string, unknown>).html = edited.html;
  return { ok: true, touched: nodeIdsOf(frame) };
}

function removeFrame(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const position = draft.frames.findIndex((frame) => frame.id === raw.id);
  if (position < 0) return stepRefusal("unknown_frame", { id: identifier(raw.id) });
  const frame = draft.frames[position] as SceneFrame;
  if (frame.locked === true) return stepRefusal("frame_locked", { id: frame.id });
  draft.frames.splice(position, 1);
  return { ok: true, touched: [] };
}

function reorderFrame(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const frames = draft.frames;
  const position = frames.findIndex((frame) => frame.id === raw.id);
  if (position < 0) return stepRefusal("unknown_frame", { id: identifier(raw.id) });
  const index = raw.index;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > frames.length - 1)
    return stepRefusal("invalid_arguments", { property: "index", id: frames[position]?.id });
  const [moved] = frames.splice(position, 1);
  if (moved === undefined) return stepRefusal("unknown_frame", { id: identifier(raw.id) });
  frames.splice(index, 0, moved);
  return { ok: true, touched: [] };
}

function addNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const frame = frameOf(draft, raw.frameId);
  if (!frame) return stepRefusal("unknown_frame", { frameId: identifier(raw.frameId) });
  if (frame.locked === true) return stepRefusal("frame_locked", { id: frame.id, frameId: frame.id });
  const node = raw.node;
  if (!isRecord(node)) return stepRefusal("invalid_arguments", { property: "node", frameId: frame.id });
  if (!isId(node.id)) return stepRefusal("invalid_arguments", { property: "id", frameId: frame.id });
  const issue = inspectGeometry(node);
  if (issue !== null) return stepRefusal(issue.reason, { property: issue.property, id: node.id, frameId: frame.id });
  const nodes = nodesArrayOf(frame);
  if (nodes === null) return stepRefusal("artboard_html_conflict", { property: "nodes", frameId: frame.id });
  nodes.push(clone(node) as SceneNode);
  return { ok: true, touched: [node.id] };
}

function updateNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const found = nodeOf(draft, raw.id);
  if (!found) return stepRefusal("unknown_node", { id: identifier(raw.id) });
  const props = raw.props;
  if (!isRecord(props)) return stepRefusal("invalid_arguments", { property: "props", id: found.node.id });
  if ("id" in props) return stepRefusal("invalid_arguments", { property: "id", id: found.node.id });
  if (found.frame.locked === true) return stepRefusal("frame_locked", { id: found.node.id, frameId: found.frame.id });
  const issue = inspectGeometry(props);
  if (issue !== null)
    return stepRefusal(issue.reason, { property: issue.property, id: found.node.id, frameId: found.frame.id });
  Object.assign(found.node, clone(props));
  return { ok: true, touched: [found.node.id] };
}

function moveNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const found = nodeOf(draft, raw.id);
  if (!found) return stepRefusal("unknown_node", { id: identifier(raw.id) });
  const detail = { id: found.node.id, frameId: found.frame.id };
  if (found.frame.locked === true) return stepRefusal("frame_locked", { id: found.node.id, frameId: found.frame.id });
  if (raw.x === undefined || raw.y === undefined)
    return stepRefusal("invalid_arguments", { property: raw.x === undefined ? "x" : "y", ...detail });
  const issue = inspectGeometry(raw);
  if (issue !== null) return stepRefusal(issue.reason, { property: issue.property, ...detail });
  found.node.x = raw.x as number;
  found.node.y = raw.y as number;
  if (raw.w !== undefined) found.node.w = raw.w as number;
  if (raw.h !== undefined) found.node.h = raw.h as number;
  return { ok: true, touched: [found.node.id] };
}

function reorderNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const found = nodeOf(draft, raw.id);
  if (!found) return stepRefusal("unknown_node", { id: identifier(raw.id) });
  if (found.frame.locked === true) return stepRefusal("frame_locked", { id: found.node.id, frameId: found.frame.id });
  const detail = { id: found.node.id, frameId: found.frame.id };
  const index = raw.index;
  const nodes = nodesArrayOf(found.frame);
  if (nodes === null) return stepRefusal("artboard_html_conflict", { property: "nodes", ...detail });
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > nodes.length - 1)
    return stepRefusal("invalid_arguments", { property: "index", ...detail });
  nodes.splice(found.position, 1);
  nodes.splice(index, 0, found.node);
  return { ok: true, touched: [] };
}

function removeNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const found = nodeOf(draft, raw.id);
  if (!found) return stepRefusal("unknown_node", { id: identifier(raw.id) });
  if (found.frame.locked === true) return stepRefusal("frame_locked", { id: found.node.id, frameId: found.frame.id });
  const nodes = nodesArrayOf(found.frame);
  if (nodes === null) return stepRefusal("artboard_html_conflict", { property: "nodes", id: found.node.id });
  nodes.splice(found.position, 1);
  return { ok: true, touched: [] };
}

function addCanvasNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const node = raw.node;
  if (!isRecord(node)) return stepRefusal("invalid_arguments", { property: "node" });
  if (!isId(node.id)) return stepRefusal("invalid_arguments", { property: "id" });
  const issue = inspectGeometry(node);
  if (issue !== null) return stepRefusal(issue.reason, { property: issue.property, id: node.id });
  if (!Array.isArray(draft.nodes)) draft.nodes = [];
  draft.nodes.push(clone(node) as SceneNode);
  return { ok: true, touched: [node.id] };
}

function updateCanvasNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const found = canvasNodeOf(draft, raw.id);
  if (!found) return stepRefusal("unknown_node", { id: identifier(raw.id) });
  const props = raw.props;
  if (!isRecord(props)) return stepRefusal("invalid_arguments", { property: "props", id: found.node.id });
  if ("id" in props) return stepRefusal("invalid_arguments", { property: "id", id: found.node.id });
  const issue = inspectGeometry(props);
  if (issue !== null) return stepRefusal(issue.reason, { property: issue.property, id: found.node.id });
  const rest = clone(props) as Record<string, unknown>;
  delete rest.page;
  delete rest.annotation;
  Object.assign(found.node, rest);
  if ("page" in props) {
    if (props.page === null) delete (found.node as { page?: string }).page;
    else (found.node as { page?: string }).page = props.page as string;
  }
  if ("annotation" in props) {
    const canvasNode = found.node as { annotation?: SceneAnnotation };
    if (props.annotation === null) delete canvasNode.annotation;
    else canvasNode.annotation = props.annotation as SceneAnnotation;
  }
  return { ok: true, touched: [found.node.id] };
}

function moveCanvasNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const found = canvasNodeOf(draft, raw.id);
  if (!found) return stepRefusal("unknown_node", { id: identifier(raw.id) });
  const detail = { id: found.node.id };
  if (raw.x === undefined || raw.y === undefined)
    return stepRefusal("invalid_arguments", { property: raw.x === undefined ? "x" : "y", ...detail });
  const issue = inspectGeometry(raw);
  if (issue !== null) return stepRefusal(issue.reason, { property: issue.property, ...detail });
  found.node.x = raw.x as number;
  found.node.y = raw.y as number;
  if (raw.w !== undefined) found.node.w = raw.w as number;
  if (raw.h !== undefined) found.node.h = raw.h as number;
  return { ok: true, touched: [found.node.id] };
}

function reorderCanvasNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const found = canvasNodeOf(draft, raw.id);
  if (!found) return stepRefusal("unknown_node", { id: identifier(raw.id) });
  const detail = { id: found.node.id };
  const index = raw.index;
  const nodes = canvasNodesOf(draft);
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > nodes.length - 1)
    return stepRefusal("invalid_arguments", { property: "index", ...detail });
  nodes.splice(found.position, 1);
  nodes.splice(index, 0, found.node);
  return { ok: true, touched: [] };
}

function removeCanvasNode(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const found = canvasNodeOf(draft, raw.id);
  if (!found) return stepRefusal("unknown_node", { id: identifier(raw.id) });
  canvasNodesOf(draft).splice(found.position, 1);
  return { ok: true, touched: [] };
}

function addPage(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const page = raw.page;
  if (!isRecord(page)) return stepRefusal("invalid_arguments", { property: "page" });
  if (!isId(page.id)) return stepRefusal("invalid_arguments", { property: "id" });
  if (!isId(page.name)) return stepRefusal("invalid_arguments", { property: "name" });
  if (!Array.isArray(draft.pages)) draft.pages = [];
  draft.pages.push(clone(page) as ScenePage);
  return { ok: true, touched: [] };
}

function updatePage(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const page = pageOf(draft, raw.id);
  if (!page) return stepRefusal("unknown_page", { id: identifier(raw.id) });
  const props = raw.props;
  if (!isRecord(props)) return stepRefusal("invalid_arguments", { property: "props", id: page.id });
  if ("id" in props) return stepRefusal("invalid_arguments", { property: "id", id: page.id });
  if ("name" in props && !isId(props.name)) return stepRefusal("invalid_arguments", { property: "name", id: page.id });
  Object.assign(page, clone(props));
  return { ok: true, touched: [] };
}

function removePage(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const position = pagesOf(draft).findIndex((page) => page.id === raw.id);
  if (position < 0) return stepRefusal("unknown_page", { id: identifier(raw.id) });
  const id = pagesOf(draft)[position]?.id as string;
  if (draft.formatVersion === 2 && pagesOf(draft).length <= 1) return stepRefusal("last_page", { id });
  if (pageHasContent(draft, id) || pageHoldsImplicitContent(draft, id)) return stepRefusal("page_not_empty", { id });
  draft.pages?.splice(position, 1);
  if (draft.pages !== undefined && draft.pages.length === 0) delete draft.pages;
  return { ok: true, touched: [] };
}

function reorderPage(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const pages = pagesOf(draft);
  const position = pages.findIndex((page) => page.id === raw.id);
  if (position < 0) return stepRefusal("unknown_page", { id: identifier(raw.id) });
  const index = raw.index;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > pages.length - 1)
    return stepRefusal("invalid_arguments", { property: "index", id: pages[position]?.id });
  const [moved] = pages.splice(position, 1);
  if (moved === undefined) return stepRefusal("unknown_page", { id: identifier(raw.id) });
  pages.splice(index, 0, moved);
  return { ok: true, touched: [] };
}

function adopt(draft: SceneAnyDocument, next: SceneAnyDocument): void {
  for (const key of Object.keys(draft)) Reflect.deleteProperty(draft, key);
  Object.assign(draft, next);
}

function setSystem(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  if (!("system" in raw)) return stepRefusal("invalid_arguments", { property: "system" });
  if (raw.system === null) {
    if (draft.system === undefined) return { ok: true, touched: [] };
    delete draft.system;
    return { ok: true, touched: [] };
  }
  const checked = designSystemRefusal(raw.system, "system");
  if (checked !== null) return stepRefusal(checked.reason, { ...checked.detail, path: checked.path });
  adopt(draft, { ...draft, system: clone(raw.system) as DesignSystem });
  return { ok: true, touched: [] };
}

function setSceneDelivery(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  if (!("delivery" in raw)) return stepRefusal("invalid_arguments", { property: "delivery" });
  if (raw.delivery === null) {
    if (draft.delivery === undefined) return { ok: true, touched: [] };
    delete draft.delivery;
    return { ok: true, touched: [] };
  }
  const marks = new Map<string, DeliveryStatus | undefined>(
    draft.frames.map((frame) => [frame.id, isDeliveryStatus(frame.delivery) ? frame.delivery : undefined]),
  );
  const checked = deliveryRefusal(raw.delivery, "delivery", marks);
  if (checked !== null) return stepRefusal(checked.reason, { ...checked.detail, path: checked.path });
  adopt(draft, { ...draft, delivery: clone(raw.delivery) as SceneDelivery });
  return { ok: true, touched: [] };
}

function applyComponent(draft: SceneAnyDocument, raw: Record<string, unknown>, options: SceneOperationOptions): Step {
  const frame = frameOf(draft, raw.frameId);
  if (!frame) return stepRefusal("unknown_frame", { frameId: identifier(raw.frameId) });
  const componentId = raw.componentId;
  if (typeof componentId !== "string" || componentId === "")
    return stepRefusal("invalid_arguments", { property: "componentId", frameId: frame.id });
  if (!designComponentsOf(draft.system).some((component) => component.id === componentId))
    return stepRefusal("unknown_component", { property: componentId, frameId: frame.id });
  const html = frameHtmlOf(frame);
  if (html !== null) {
    const inline = frame as SceneArtboardFrame;
    if ((inline.overrides?.componentIds ?? []).includes(componentId)) return { ok: true, touched: [] };
    if ((inline.overrides?.componentIds ?? []).length >= SCENE_MAX_FRAME_COMPONENTS)
      return stepRefusal("invalid_arguments", {
        property: "componentIds",
        limit: SCENE_MAX_FRAME_COMPONENTS,
        frameId: frame.id,
      });
    const digest = inline.overrides?.htmlDigest ?? options.htmlDigest?.(html);
    if (digest === undefined)
      return stepRefusal("invalid_arguments", { property: "htmlDigest", id: frame.id, frameId: frame.id });
    (frame as Record<string, unknown>).overrides = {
      ...(inline.overrides ?? { htmlDigest: digest, entries: [] }),
      htmlDigest: digest,
      componentIds: [...(inline.overrides?.componentIds ?? []), componentId],
    };
    return { ok: true, touched: [] };
  }
  if (frameSourceOf(frame) === null) return stepRefusal("invalid_source", { property: "source", id: frame.id });
  const base = options.htmlDigest === undefined ? null : baseOverridesOf(frame as SceneFrame, options.htmlDigest);
  if (base === null) return stepRefusal("invalid_source", { property: "source", id: frame.id });
  if ((base.componentIds ?? []).includes(componentId)) return { ok: true, touched: [] };
  if ((base.componentIds ?? []).length >= SCENE_MAX_FRAME_COMPONENTS)
    return stepRefusal("invalid_arguments", {
      property: "componentIds",
      limit: SCENE_MAX_FRAME_COMPONENTS,
      frameId: frame.id,
    });
  adopt(
    draft,
    setFrameOverrides(draft as Scene, frame.id, {
      ...base,
      componentIds: [...(base.componentIds ?? []), componentId],
    }) as SceneAnyDocument,
  );
  return { ok: true, touched: [] };
}

function removeComponent(draft: SceneAnyDocument, raw: Record<string, unknown>): Step {
  const frame = frameOf(draft, raw.frameId);
  if (!frame) return stepRefusal("unknown_frame", { frameId: identifier(raw.frameId) });
  const componentId = raw.componentId;
  if (typeof componentId !== "string" || componentId === "")
    return stepRefusal("invalid_arguments", { property: "componentId", frameId: frame.id });
  if (frameHtmlOf(frame) !== null) {
    const inline = frame as SceneArtboardFrame;
    const overrides = inline.overrides;
    if (overrides === undefined) return { ok: true, touched: [] };
    const componentIds = (overrides.componentIds ?? []).filter((id) => id !== componentId);
    if (componentIds.length === (overrides.componentIds ?? []).length) return { ok: true, touched: [] };
    const next: Record<string, unknown> = { htmlDigest: overrides.htmlDigest, entries: overrides.entries };
    if (overrides.variant !== undefined) next.variant = overrides.variant;
    if (componentIds.length > 0) next.componentIds = componentIds;
    const empty = componentIds.length === 0 && overrides.entries.length === 0 && overrides.variant === undefined;
    if (empty) delete (frame as Record<string, unknown>).overrides;
    else (frame as Record<string, unknown>).overrides = next;
    return { ok: true, touched: [] };
  }
  adopt(draft, removeDesignComponentFromFrame(draft as Scene, frame.id, componentId) as SceneAnyDocument);
  return { ok: true, touched: [] };
}

function replaceScene(draft: SceneAnyDocument, raw: Record<string, unknown>, options: SceneOperationOptions): Step {
  const scene = raw.scene;
  if (!isRecord(scene)) return stepRefusal("invalid_arguments", { property: "scene" });
  const checked = validateAny(scene, { htmlCompleteness: options.htmlCompleteness !== false });
  if (!checked.ok) return stepRefusal(checked.reason, { ...checked.detail, path: checked.path });
  for (const key of Object.keys(draft)) Reflect.deleteProperty(draft, key);
  Object.assign(draft, checked.value);
  return { ok: true, touched: draft.frames.flatMap(nodeIdsOf) };
}

function applyStep(draft: SceneAnyDocument, operation: unknown, options: SceneOperationOptions): Step {
  if (!isRecord(operation)) return stepRefusal("unknown_operation");
  const name = operation.op;
  if (typeof name !== "string") return stepRefusal("unknown_operation");
  switch (name) {
    case "add_frame":
      return addFrame(draft, operation, options);
    case "update_frame":
      return updateFrame(draft, operation, options);
    case "edit_artboard":
      return editArtboard(draft, operation, options);
    case "remove_frame":
      return removeFrame(draft, operation);
    case "reorder_frame":
      return reorderFrame(draft, operation);
    case "add_node":
      return addNode(draft, operation);
    case "update_node":
      return updateNode(draft, operation);
    case "move_node":
      return moveNode(draft, operation);
    case "reorder_node":
      return reorderNode(draft, operation);
    case "remove_node":
      return removeNode(draft, operation);
    case "add_canvas_node":
      return addCanvasNode(draft, operation);
    case "update_canvas_node":
      return updateCanvasNode(draft, operation);
    case "move_canvas_node":
      return moveCanvasNode(draft, operation);
    case "reorder_canvas_node":
      return reorderCanvasNode(draft, operation);
    case "remove_canvas_node":
      return removeCanvasNode(draft, operation);
    case "add_page":
      return addPage(draft, operation);
    case "update_page":
      return updatePage(draft, operation);
    case "remove_page":
      return removePage(draft, operation);
    case "reorder_page":
      return reorderPage(draft, operation);
    case "set_system":
      return setSystem(draft, operation);
    case "set_scene_delivery":
      return setSceneDelivery(draft, operation);
    case "apply_component":
      return applyComponent(draft, operation, options);
    case "remove_component":
      return removeComponent(draft, operation);
    case "replace_scene":
      return replaceScene(draft, operation, options);
    default:
      return stepRefusal("unknown_operation");
  }
}

function boxesOf(scene: SceneAnyDocument, touched: ReadonlySet<string>): SceneNodeBox[] {
  const boxes: SceneNodeBox[] = [];
  const seen = new Set<string>();
  for (const frame of scene.frames)
    for (const node of frameNodesOf(frame)) {
      if (!touched.has(node.id) || seen.has(node.id)) continue;
      seen.add(node.id);
      boxes.push({
        id: node.id,
        frameId: frame.id,
        x: frame.x + node.x,
        y: frame.y + node.y,
        w: node.w,
        h: node.h,
      });
    }
  return boxes;
}

const NODE_PROPERTIES = ["type", "fill", "radius", "text", "assetId", "d", "stroke", "strokeWidth", "style"] as const;
const sameValue = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

function framePatchOf(before: SceneAnyFrame, after: SceneAnyFrame): SceneFramePatch {
  const patch: Record<string, unknown> = {};
  if (before.name !== after.name) patch.name = after.name;
  if (before.x !== after.x) patch.x = after.x;
  if (before.y !== after.y) patch.y = after.y;
  if (before.w !== after.w) patch.w = after.w;
  if (before.h !== after.h) patch.h = after.h;
  if (!sameValue(before.source ?? null, after.source ?? null)) patch.source = after.source ?? null;
  if (!sameValue(before.overrides ?? null, after.overrides ?? null)) patch.overrides = after.overrides ?? null;
  if (before.page !== after.page) patch.page = after.page ?? null;
  if (frameHtmlOf(before) !== frameHtmlOf(after)) patch.html = frameHtmlOf(after);
  if (frameArtboardModeOf(before) !== frameArtboardModeOf(after)) patch.mode = frameArtboardModeOf(after);
  if (before.locked !== after.locked) patch.locked = after.locked;
  if ((before as { isInteractive?: boolean }).isInteractive !== (after as { isInteractive?: boolean }).isInteractive)
    patch.isInteractive = (after as { isInteractive?: boolean }).isInteractive;
  if (!sameValue(before.delivery ?? null, after.delivery ?? null)) patch.delivery = after.delivery ?? null;
  return patch as SceneFramePatch;
}

function framePatches(before: SceneAnyFrame, after: SceneAnyFrame): { patch: SceneFramePatch; shrink: boolean }[] {
  const full = framePatchOf(before, after);
  const shrinks = (full.w !== undefined && full.w < before.w) || (full.h !== undefined && full.h < before.h);
  if (!shrinks) return Object.keys(full).length === 0 ? [] : [{ patch: full, shrink: false }];
  const grows: Record<string, unknown> = {};
  const shrunk: Record<string, unknown> = {};
  if (full.name !== undefined) grows.name = full.name;
  if (full.x !== undefined) grows.x = full.x;
  if (full.y !== undefined) grows.y = full.y;
  if (full.source !== undefined) grows.source = full.source;
  if (full.html !== undefined) grows.html = full.html;
  if (full.mode !== undefined) grows.mode = full.mode;
  if (full.overrides !== undefined) grows.overrides = full.overrides;
  if (full.delivery !== undefined) grows.delivery = full.delivery;
  if (full.isInteractive !== undefined) grows.isInteractive = full.isInteractive;
  if (full.w !== undefined) (full.w > before.w ? grows : shrunk).w = full.w;
  if (full.h !== undefined) (full.h > before.h ? grows : shrunk).h = full.h;
  return [
    ...(Object.keys(grows).length === 0 ? [] : [{ patch: grows as SceneFramePatch, shrink: false }]),
    ...(Object.keys(shrunk).length === 0 ? [] : [{ patch: shrunk as SceneFramePatch, shrink: true }]),
  ];
}

function nodePatchOf(before: SceneNode, after: SceneNode, canvas = false): SceneNodePatch {
  const patch: Record<string, unknown> = {};
  if (canvas) {
    const previous = before as { page?: string; annotation?: SceneAnnotation };
    const seen = after as { page?: string; annotation?: SceneAnnotation };
    if (previous.page !== seen.page) patch.page = seen.page ?? null;
    if (!sameValue(previous.annotation ?? null, seen.annotation ?? null)) patch.annotation = seen.annotation ?? null;
  }
  if (before.x !== after.x) patch.x = after.x;
  if (before.y !== after.y) patch.y = after.y;
  if (before.w !== after.w) patch.w = after.w;
  if (before.h !== after.h) patch.h = after.h;
  const seen: Record<string, unknown> = Object.assign({}, after);
  const previous: Record<string, unknown> = Object.assign({}, before);
  for (const property of NODE_PROPERTIES)
    if (!sameValue(previous[property], seen[property]) && seen[property] !== undefined)
      patch[property] = seen[property];
  return patch as SceneNodePatch;
}

function nodeChangeOf(
  before: SceneNode,
  after: SceneNode,
  container: "frame" | "canvas" = "frame",
): SceneOperation | null {
  const patch = nodePatchOf(before, after, container === "canvas");
  const keys = Object.keys(patch);
  if (keys.length === 0) return null;
  if (!keys.every((key) => GEOMETRY_KEYS.includes(key as GeometryKey)))
    return container === "canvas"
      ? { op: "update_canvas_node", id: after.id, props: patch }
      : { op: "update_node", id: after.id, props: patch };
  const geometry = {
    id: after.id,
    x: after.x,
    y: after.y,
    ...(patch.w === undefined ? {} : { w: patch.w }),
    ...(patch.h === undefined ? {} : { h: patch.h }),
  };
  return container === "canvas" ? { op: "move_canvas_node", ...geometry } : { op: "move_node", ...geometry };
}

type PlacedNode = { frameId: string; node: SceneNode };

const placedNodes = (scene: SceneAnyDocument): Map<string, PlacedNode> => {
  const placed = new Map<string, PlacedNode>();
  for (const frame of scene.frames)
    for (const node of frameNodesOf(frame)) placed.set(node.id, { frameId: frame.id, node });
  return placed;
};

function frameOrderingOperations(before: SceneAnyDocument, after: SceneAnyDocument): SceneOperation[] {
  const ids = before.frames.map((frame) => frame.id);
  const operations: SceneOperation[] = [];
  for (const [index, id] of after.frames.map((frame) => frame.id).entries()) {
    if (ids[index] === id) continue;
    const from = ids.indexOf(id);
    if (from < 0) continue;
    ids.splice(from, 1);
    ids.splice(index, 0, id);
    operations.push({ op: "reorder_frame", id, index });
  }
  return operations;
}

function orderingOperations(before: SceneAnyDocument, after: SceneAnyDocument): SceneOperation[] {
  const frames = new Map(before.frames.map((frame) => [frame.id, frame]));
  const operations: SceneOperation[] = [];
  for (const frame of after.frames) {
    const source = frames.get(frame.id);
    if (!source) continue;
    const ids = nodeIdsOf(source);
    for (const [index, id] of nodeIdsOf(frame).entries()) {
      if (ids[index] === id) continue;
      const from = ids.indexOf(id);
      if (from < 0) continue;
      ids.splice(from, 1);
      ids.splice(index, 0, id);
      operations.push({ op: "reorder_node", id, index });
    }
  }
  return operations;
}

type PageOperations = {
  added: SceneOperation[];
  changed: SceneOperation[];
  ordered: SceneOperation[];
  removed: SceneOperation[];
};

function pageOperations(before: SceneAnyDocument, after: SceneAnyDocument): PageOperations {
  const beforePages = pagesOf(before);
  const afterPages = pagesOf(after);
  const beforeById = new Map(beforePages.map((page) => [page.id, page]));
  const afterById = new Map(afterPages.map((page) => [page.id, page]));
  const added: SceneOperation[] = afterPages
    .filter((page) => !beforeById.has(page.id))
    .map((page) => ({ op: "add_page", page }));
  const removed: SceneOperation[] = beforePages
    .filter((page) => !afterById.has(page.id))
    .map((page) => ({ op: "remove_page", id: page.id }));
  const changed: SceneOperation[] = afterPages.flatMap((page) => {
    const previous = beforeById.get(page.id);
    if (previous === undefined || previous.name === page.name) return [];
    return [{ op: "update_page", id: page.id, props: { name: page.name } }];
  });
  const ids = [
    ...beforePages.map((page) => page.id),
    ...afterPages.filter((page) => !beforeById.has(page.id)).map((page) => page.id),
  ];
  const ordered: SceneOperation[] = [];
  for (const [index, id] of afterPages.map((page) => page.id).entries()) {
    if (ids[index] === id) continue;
    const from = ids.indexOf(id);
    if (from < 0) continue;
    ids.splice(from, 1);
    ids.splice(index, 0, id);
    ordered.push({ op: "reorder_page", id, index });
  }
  return { added, changed, ordered, removed };
}

function canvasOrderingOperations(before: SceneAnyDocument, after: SceneAnyDocument): SceneOperation[] {
  const ids = canvasNodeIds(before);
  const operations: SceneOperation[] = [];
  for (const [index, id] of canvasNodeIds(after).entries()) {
    if (ids[index] === id) continue;
    const from = ids.indexOf(id);
    if (from < 0) continue;
    ids.splice(from, 1);
    ids.splice(index, 0, id);
    operations.push({ op: "reorder_canvas_node", id, index });
  }
  return operations;
}

export function diffSceneOperations(
  previous: SceneAnyDocument,
  next: SceneAnyDocument,
  options: SceneOperationOptions = {},
): SceneOperation[] {
  const whole: SceneOperation[] = [{ op: "replace_scene", scene: next }];
  if (canonicalScene(previous) === canonicalScene(next)) return [];
  const beforeFrames = new Map(previous.frames.map((frame) => [frame.id, frame]));
  const afterFrames = new Map(next.frames.map((frame) => [frame.id, frame]));
  const beforeNodes = placedNodes(previous);
  const afterNodes = placedNodes(next);
  const beforeCanvas = canvasNodesById(previous);
  const afterCanvas = canvasNodesById(next);
  const addedFrames: SceneOperation[] = [];
  const removedFrames: SceneOperation[] = [];
  const grownFrames: SceneOperation[] = [];
  const shrunkFrames: SceneOperation[] = [];
  const removedNodes: SceneOperation[] = [];
  const addedNodes: SceneOperation[] = [];
  const changedNodes: SceneOperation[] = [];
  const removedCanvasNodes: SceneOperation[] = [];
  const addedCanvasNodes: SceneOperation[] = [];
  const changedCanvasNodes: SceneOperation[] = [];
  for (const frame of previous.frames)
    if (!afterFrames.has(frame.id)) removedFrames.push({ op: "remove_frame", id: frame.id });
  for (const frame of next.frames) {
    const before = beforeFrames.get(frame.id);
    if (!before) {
      addedFrames.push({ op: "add_frame", frame });
      continue;
    }
    for (const entry of framePatches(before, frame)) {
      const operation: SceneOperation = { op: "update_frame", id: frame.id, props: entry.patch };
      (entry.shrink ? shrunkFrames : grownFrames).push(operation);
    }
  }
  for (const [id, placed] of beforeNodes) {
    const after = afterNodes.get(id);
    if (after && after.frameId === placed.frameId) {
      const change = nodeChangeOf(placed.node, after.node);
      if (change) changedNodes.push(change);
      continue;
    }
    if (afterFrames.has(placed.frameId)) removedNodes.push({ op: "remove_node", id });
  }
  for (const [id, placed] of afterNodes) {
    const before = beforeNodes.get(id);
    if (before && before.frameId === placed.frameId) continue;
    if (!beforeFrames.has(placed.frameId)) continue;
    addedNodes.push({ op: "add_node", frameId: placed.frameId, node: placed.node });
  }
  for (const [id, node] of beforeCanvas) {
    const after = afterCanvas.get(id);
    if (!after) {
      removedCanvasNodes.push({ op: "remove_canvas_node", id });
      continue;
    }
    const change = nodeChangeOf(node, after, "canvas");
    if (change) changedCanvasNodes.push(change);
  }
  for (const [id, node] of afterCanvas)
    if (!beforeCanvas.has(id)) addedCanvasNodes.push({ op: "add_canvas_node", node });
  const pages = pageOperations(previous, next);
  const base: SceneOperation[] = [
    ...pages.added,
    ...pages.changed,
    ...addedFrames,
    ...grownFrames,
    ...removedNodes,
    ...removedCanvasNodes,
    ...addedNodes,
    ...addedCanvasNodes,
    ...changedNodes,
    ...changedCanvasNodes,
    ...shrunkFrames,
    ...removedFrames,
  ];
  const interim = base.length === 0 ? null : applySceneOperations(previous, base, options);
  const ordering = (scene: SceneAnyDocument): SceneOperation[] => [
    ...frameOrderingOperations(scene, next),
    ...orderingOperations(scene, next),
    ...canvasOrderingOperations(scene, next),
    ...pageOperations(scene, next).ordered,
    ...pages.removed,
  ];
  const ordered = interim === null ? ordering(previous) : interim.ok ? ordering(interim.value.scene) : [];
  const operations: SceneOperation[] = [...base, ...ordered];
  if (operations.length === 0) return whole;
  const replay = applySceneOperations(previous, operations, options);
  if (!replay.ok) return whole;
  return canonicalScene(replay.value.scene) === canonicalScene(next) ? operations : whole;
}

export function applySceneOperations<Doc extends SceneAnyDocument>(
  scene: Doc,
  operations: readonly SceneOperation[],
  options: SceneOperationOptions = {},
): SceneOperationsResult<Doc> {
  if (!Array.isArray(operations) || operations.length === 0) return refusal("empty_operations", -1);
  const start = validateAny(scene);
  if (!start.ok) return refusal(start.reason, -1, { ...start.detail, path: start.path });
  const draft = start.value as Doc;
  const lockedBefore = draft.frames
    .filter((frame) => frame.locked === true)
    .map((frame) => ({
      frame: clone(frame) as SceneAnyFrame,
      pages: Array.isArray(draft.pages) ? (clone(draft.pages) as ScenePage[]) : undefined,
    }));
  const touched = new Set<string>();
  for (const [index, operation] of operations.entries()) {
    const step = applyStep(draft, operation, options);
    if (!step.ok) return refusal(step.reason, index, step.detail);
    for (const id of step.touched) touched.add(id);
    const checked = validateAny(draft);
    if (!checked.ok) return refusal(checked.reason, index, { ...checked.detail, path: checked.path });
  }
  const result = validateAny(draft);
  if (!result.ok) return refusal(result.reason, operations.length - 1, { ...result.detail, path: result.path });
  const locked = lockedFrameViolation(lockedBefore, result.value);
  if (locked !== null) {
    const after = result.value.frames.find((frame) => frame.id === locked.frameId);
    const nodeIds = new Set([
      ...frameNodesOf(locked.frame).map((node) => node.id),
      ...(after === undefined ? [] : frameNodesOf(after).map((node) => node.id)),
    ]);
    return refusal("frame_locked", frameOperationIndex(operations, locked.frameId, nodeIds), {
      id: locked.frameId,
    });
  }
  return {
    ok: true,
    value: {
      formatVersion: result.value.formatVersion,
      scene: result.value as Doc,
      applied: operations.length,
      boxes: boxesOf(result.value, touched),
      violations: [],
    },
  };
}
