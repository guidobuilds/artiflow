import { z } from "zod";

import {
  DESIGN_MAX_COMPONENTS,
  DESIGN_MAX_COMPONENT_ENTRIES,
  DESIGN_MAX_NAME,
  DESIGN_MAX_TOKENS,
  componentUsageOf,
  designSystemCss,
  designTokensOf,
  type DesignComponent,
  type DesignToken,
} from "@artiflow/domain/design-system";
import { DESIGN_TOKEN_KINDS } from "@artiflow/domain/design-values";
import { rendersScene } from "@artiflow/domain/kinds";
import {
  ARTBOARD_MODES,
  DELIVERY_STATUSES,
  NODE_TYPES,
  SCENE_ANNOTATION_KINDS,
  SCENE_GUIDE_KINDS,
  SCENE_MAX_DELIVERY_NOTES,
  SCENE_MAX_FRAMES,
  SCENE_MAX_GUIDES,
  SCENE_MAX_NODES,
  SCENE_MAX_PAGES,
  frameNodesOf,
  frameSourceOf,
  readScene,
  sceneOutline,
  sceneSubtree,
  type ArtboardSource,
  type ArtboardMode,
  type DeliveryStatus,
  type Scene,
  type SceneGuides,
  type SceneNode,
  type SceneOutlineEntry,
  type ScenePage,
  type SceneV2,
} from "@artiflow/domain/scene";
import { sceneArtboardOf } from "@artiflow/domain/scene-artboard";
import { artboardTreeOf, type ArtboardTreeValue } from "@artiflow/domain/artboard-tree";
import { ARTBOARD_OP_CONTENT_MAX_BYTES, ARTBOARD_OP_MAX_OPS } from "@artiflow/domain/artboard-edits";
import { INTERIOR_EDIT_MAX_OPS } from "@artiflow/domain/interior-edit";
import { INTERIOR_INSERT_KINDS, INTERIOR_INSERT_POSITIONS } from "@artiflow/domain/interior-insert";
import {
  deliverySummary,
  deliverySummaryText,
  frameDeliveryOf,
  includedDeliveryFrames,
  type SceneDeliveryTally,
} from "@artiflow/domain/scene-delivery";
import type { SceneNodeBox, SceneOperation, SceneViolation } from "@artiflow/domain/scene-operations";
import type {
  McpBackend,
  McpDocumentAuthorKind,
  McpArtboardState,
  McpFrameHtmlChange,
  McpGenerationBatch,
  McpGenerationBlock,
  McpNotice,
  McpPublishState,
} from "./ports.ts";
import { versionStateOf, type VersionState } from "./constants.ts";
import { generationBlockSchema } from "./generation-tools.ts";

export const MAX_SCENE_READ_NODES = 200;
export const MAX_SCENE_READ_BYTES = 65_536;
export const MAX_SCENE_APPLY_OPS = 50;

const sceneId = z.string().min(1).max(200);
const sceneNode = z.looseObject({
  id: sceneId,
  type: z.enum(NODE_TYPES),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
const scenePage = z.looseObject({
  id: sceneId,
  name: z.string().min(1).max(200),
});
const sceneDeliveryStatus = z.enum(DELIVERY_STATUSES);
const sceneDeliveryInput = z.looseObject({
  startFrameId: sceneId.optional(),
  notes: z.string().max(SCENE_MAX_DELIVERY_NOTES).optional(),
});
const sceneGuides = z.looseObject({
  kind: z.enum(SCENE_GUIDE_KINDS),
  count: z.number().int().min(1).max(SCENE_MAX_GUIDES),
  gutter: z.number().min(0).optional(),
  margin: z.number().min(0).optional(),
  color: z.string().min(1).optional(),
});
const sceneAnnotation = z.looseObject({
  kind: z.enum(SCENE_ANNOTATION_KINDS),
  targets: z.array(sceneId).optional(),
});
const sceneFrame = z.looseObject({
  id: sceneId,
  name: z.string().min(1).max(200),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  nodes: z.array(sceneNode).max(SCENE_MAX_NODES).optional(),
  html: z.string().optional(),
  mode: z.enum(ARTBOARD_MODES).optional(),
  page: sceneId.optional(),
  locked: z.boolean().optional(),
  delivery: sceneDeliveryStatus.optional(),
  isInteractive: z.boolean().optional(),
});
const sceneDocument = z.looseObject({
  formatVersion: z.number().int().min(1),
  frames: z.array(sceneFrame).max(SCENE_MAX_FRAMES),
  pages: z.array(scenePage).max(SCENE_MAX_PAGES).optional(),
  guides: sceneGuides.optional(),
  delivery: sceneDeliveryInput.optional(),
});
const sceneFramePatch = z.looseObject({
  name: z.string().min(1).max(200).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().optional(),
  h: z.number().optional(),
  html: z.string().nullable().optional(),
  mode: z.enum(ARTBOARD_MODES).nullable().optional(),
  page: sceneId.nullable().optional(),
  locked: z.boolean().optional(),
  delivery: sceneDeliveryStatus.nullable().optional(),
  isInteractive: z.boolean().optional(),
});
const sceneNodePatch = z.looseObject({
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().optional(),
  h: z.number().optional(),
  type: z.string().min(1).optional(),
  fill: z.string().min(1).optional(),
  radius: z.number().min(0).optional(),
  text: z.string().optional(),
  assetId: z.string().min(1).optional(),
  d: z.string().min(1).optional(),
  stroke: z.string().optional(),
  strokeWidth: z.number().optional(),
  style: z.record(z.string(), z.unknown()).optional(),
  page: sceneId.nullable().optional(),
  annotation: sceneAnnotation.nullable().optional(),
});

const scenePagePatch = z.looseObject({ name: z.string().min(1).max(200).optional() });
const designId = z.string().min(1).max(40);
const designStyleValue = z.union([z.string().max(200), z.number(), z.looseObject({ token: designId })]);
const designToken = z.looseObject({
  id: designId,
  kind: z.enum(DESIGN_TOKEN_KINDS),
  name: z.string().min(1).max(DESIGN_MAX_NAME),
  value: z.union([z.string().max(200), z.number()]),
});
const designComponentEntry = z.looseObject({
  selector: z.string().max(512),
  textHint: z.string().max(120),
  text: z.string().max(400).optional(),
  style: z
    .looseObject({
      color: designStyleValue.optional(),
      fontSize: designStyleValue.optional(),
      align: z.enum(["left", "center", "right"]).optional(),
      spacing: designStyleValue.optional(),
    })
    .optional(),
});
const designComponent = z.looseObject({
  id: designId,
  name: z.string().min(1).max(DESIGN_MAX_NAME),
  entries: z.array(designComponentEntry).max(DESIGN_MAX_COMPONENT_ENTRIES),
});
const designSystemInput = z.looseObject({
  tokens: z.array(designToken).max(DESIGN_MAX_TOKENS),
  components: z.array(designComponent).max(DESIGN_MAX_COMPONENTS),
});

const artboardPatchOp = z.looseObject({
  kind: z.enum(["inline-style", "text"]),
  name: z.string().min(1).max(64).optional(),
  value: z.string().max(512).nullable().optional(),
});

const artboardOp = z.discriminatedUnion("kind", [
  z.looseObject({
    kind: z.literal("patch"),
    nodeId: sceneId,
    ops: z.array(artboardPatchOp).min(1).max(INTERIOR_EDIT_MAX_OPS),
  }),
  z.looseObject({ kind: z.literal("content"), nodeId: sceneId, html: z.string().max(ARTBOARD_OP_CONTENT_MAX_BYTES) }),
  z.looseObject({ kind: z.literal("tag"), nodeId: sceneId, tag: z.string().min(1).max(32) }),
  z.looseObject({
    kind: z.literal("insert"),
    anchorId: sceneId,
    position: z.enum(INTERIOR_INSERT_POSITIONS),
    piece: z.enum(INTERIOR_INSERT_KINDS),
  }),
  z.looseObject({ kind: z.literal("duplicate"), nodeId: sceneId }),
  z.looseObject({ kind: z.literal("remove"), nodeId: sceneId }),
  z.looseObject({ kind: z.literal("move"), nodeId: sceneId, parentId: sceneId, index: z.number().int().min(0) }),
]);

export const sceneOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_frame"), frame: sceneFrame }),
  z.object({ op: z.literal("update_frame"), id: sceneId, props: sceneFramePatch }),
  z.object({
    op: z.literal("edit_artboard"),
    frameId: sceneId,
    htmlDigest: z.string().regex(/^[0-9a-f]{64}$/),
    ops: z.array(artboardOp).min(1).max(ARTBOARD_OP_MAX_OPS),
  }),
  z.object({ op: z.literal("remove_frame"), id: sceneId }),
  z.object({ op: z.literal("reorder_frame"), id: sceneId, index: z.number().int().min(0) }),
  z.object({ op: z.literal("add_node"), frameId: sceneId, node: sceneNode }),
  z.object({ op: z.literal("update_node"), id: sceneId, props: sceneNodePatch }),
  z.object({
    op: z.literal("move_node"),
    id: sceneId,
    x: z.number(),
    y: z.number(),
    w: z.number().optional(),
    h: z.number().optional(),
  }),
  z.object({ op: z.literal("reorder_node"), id: sceneId, index: z.number().int().min(0) }),
  z.object({ op: z.literal("remove_node"), id: sceneId }),
  z.object({ op: z.literal("add_canvas_node"), node: sceneNode }),
  z.object({ op: z.literal("update_canvas_node"), id: sceneId, props: sceneNodePatch }),
  z.object({
    op: z.literal("move_canvas_node"),
    id: sceneId,
    x: z.number(),
    y: z.number(),
    w: z.number().optional(),
    h: z.number().optional(),
  }),
  z.object({ op: z.literal("reorder_canvas_node"), id: sceneId, index: z.number().int().min(0) }),
  z.object({ op: z.literal("remove_canvas_node"), id: sceneId }),
  z.object({ op: z.literal("add_page"), page: scenePage }),
  z.object({ op: z.literal("update_page"), id: sceneId, props: scenePagePatch }),
  z.object({ op: z.literal("remove_page"), id: sceneId }),
  z.object({ op: z.literal("reorder_page"), id: sceneId, index: z.number().int().min(0) }),
  z.object({ op: z.literal("set_system"), system: designSystemInput.nullable() }),
  z.object({ op: z.literal("set_scene_delivery"), delivery: sceneDeliveryInput.nullable() }),
  z.object({ op: z.literal("apply_component"), frameId: sceneId, componentId: sceneId }),
  z.object({ op: z.literal("remove_component"), frameId: sceneId, componentId: sceneId }),
  z.object({ op: z.literal("replace_scene"), scene: sceneDocument }),
]);

const sceneArtifactId = z.string().min(1).max(100);

export const sceneOutlineInput = z.object({ artifactId: sceneArtifactId });

export const sceneReadInput = z.object({
  artifactId: sceneArtifactId,
  frameId: z.string().min(1).max(200).optional(),
  nodeIds: z.array(z.string().min(1).max(200)).min(1).max(MAX_SCENE_READ_NODES).optional(),
  includeHtml: z.boolean().optional(),
  includeElements: z.boolean().optional(),
  elementId: z.string().min(1).max(200).optional(),
});

export const sceneSystemInput = z.object({ artifactId: sceneArtifactId });

export const sceneApplyInput = z.object({
  artifactId: sceneArtifactId,
  baseSeq: z.number().int().min(0),
  idempotencyKey: z.string().min(1).max(100),
  ops: z.array(sceneOp).min(1).max(MAX_SCENE_APPLY_OPS),
  generation: generationBlockSchema.optional(),
});

export type SceneJsonObject = {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
};

const objectFragmentOf = (schema: z.ZodType): SceneJsonObject => {
  const generated = z.toJSONSchema(schema, { io: "input" }) as {
    properties?: Record<string, unknown>;
    required?: string[];
  };
  return { type: "object", properties: generated.properties ?? {}, required: generated.required ?? [] };
};

export const sceneOutlineInputSchema = objectFragmentOf(sceneOutlineInput);
export const sceneSystemInputSchema = objectFragmentOf(sceneSystemInput);
export const sceneReadInputSchema = objectFragmentOf(sceneReadInput);
export const sceneApplyInputSchema = objectFragmentOf(sceneApplyInput);

export type SceneRefusalBody = { error: string; message: string } & Record<string, unknown>;

export type SceneOutcome<T> = { ok: true; value: T } | { ok: false; refusal: SceneRefusalBody };

export type SceneToolPorts = Pick<McpBackend, "selectReadRevision" | "documentDraft" | "sceneApply" | "artboardStates">;

export type LoadedScene = {
  revisionId: string;
  kind: string;
  seq: number;
  publishedSeq: number;
  scene: Scene | SceneV2;
};

type SceneFailure = {
  kind: string;
  reason: string;
  artifactKind?: string;
  currentSeq?: number;
  opIndex?: number;
  currentHtmlDigest?: string;
  artboard?: { reason: string; index: number; kind: string; nodeId: string | null };
  reservationId?: string;
  unavailable?: readonly { reservationId: string; reason: string }[];
  remaining?: readonly string[];
  generation?: unknown;
  replayed?: boolean;
  retryable?: boolean;
  currentProgressSeq?: number;
  status?: string;
  projection?: unknown;
};

const failureRefusal = (failure: SceneFailure, artifactId?: string): SceneRefusalBody => {
  const detail: Record<string, unknown> = artifactId === undefined ? {} : { artifactId };
  if (failure.artifactKind !== undefined) detail.kind = failure.artifactKind;
  if (failure.currentSeq !== undefined) detail.currentSeq = failure.currentSeq;
  if (failure.opIndex !== undefined) detail.opIndex = failure.opIndex;
  if (failure.currentHtmlDigest !== undefined) detail.currentHtmlDigest = failure.currentHtmlDigest;
  if (failure.artboard !== undefined) detail.artboard = failure.artboard;
  if (failure.reservationId !== undefined) detail.reservationId = failure.reservationId;
  if (failure.unavailable !== undefined) detail.unavailable = failure.unavailable;
  if (failure.remaining !== undefined) detail.remaining = failure.remaining;
  if (failure.generation !== undefined) detail.generation = failure.generation;
  if (failure.replayed !== undefined) detail.replayed = failure.replayed;
  if (failure.retryable !== undefined) detail.retryable = failure.retryable;
  if (failure.currentProgressSeq !== undefined) detail.currentProgressSeq = failure.currentProgressSeq;
  if (failure.status !== undefined) detail.status = failure.status;
  if (failure.projection !== undefined) detail.projection = failure.projection;
  return {
    error: failure.kind === "operation_rejected" ? "invalid_operation" : failure.kind,
    message: failure.reason,
    ...detail,
  };
};

const sceneFailureRefusal = (failure: SceneFailure, artifactId: string): SceneRefusalBody =>
  failure.kind === "error"
    ? {
        error: "invalid_scene",
        message: failure.reason === "snapshot_is_not_valid_scene" ? "malformed_scene" : failure.reason,
        artifactId,
      }
    : failureRefusal(failure, artifactId);

export async function loadScene(
  ports: SceneToolPorts,
  ownerId: string,
  artifactId: string,
): Promise<SceneOutcome<LoadedScene>> {
  const row = await ports.selectReadRevision(undefined, ownerId, artifactId);
  if (!row) return { ok: false, refusal: { error: "not_found", message: "artifact_not_visible_to_owner", artifactId } };
  if (row.deletedAt) return { ok: false, refusal: { error: "gone", message: "artifact_deleted", artifactId } };
  if (!rendersScene(row.kind))
    return {
      ok: false,
      refusal: { error: "wrong_kind", message: "artifact_is_not_a_canvas", artifactId, kind: row.kind },
    };
  if (!row.id) return { ok: false, refusal: { error: "not_found", message: "revision_not_found", artifactId } };
  const draft = await ports.documentDraft(ownerId, artifactId);
  if (!draft.ok) return { ok: false, refusal: sceneFailureRefusal(draft, artifactId) };
  const parsed = readScene(draft.value.text);
  if (!parsed.ok)
    return {
      ok: false,
      refusal: { error: "invalid_scene", message: parsed.reason, artifactId, path: parsed.path },
    };
  return {
    ok: true,
    value: {
      revisionId: row.id,
      kind: row.kind,
      seq: draft.value.seq,
      publishedSeq: draft.value.publishedSeq ?? draft.value.seq,
      scene: parsed.value,
    },
  };
}

export async function sceneCurrentOf(
  ports: SceneToolPorts,
  ownerId: string,
  artifactId: string,
): Promise<Scene | SceneV2 | null> {
  const loaded = await loadScene(ports, ownerId, artifactId);
  return loaded.ok ? loaded.value.scene : null;
}

export const sceneNodeCapRefusal = (
  artifactId: string,
  requestedNodes: number,
  frameId?: string,
): SceneRefusalBody => ({
  error: "too_large",
  message: "read_window_exceeds_the_node_cap",
  artifactId,
  ...(frameId === undefined ? {} : { frameId }),
  maxNodes: MAX_SCENE_READ_NODES,
  requestedNodes,
});

export type ScenePageOutlineEntry = {
  id: string;
  name: string;
  frameCount: number;
  noteCount: number;
};

export type SceneOutlineFrame = SceneOutlineEntry & { delivery?: DeliveryStatus; htmlBytes?: number };

export type SceneDeliveryOutline = {
  startFrameId: string | null;
  notes: string | null;
  tally: SceneDeliveryTally;
  summary: string;
};

export type SceneOutlineValue = {
  artifactId: string;
  revisionId: string;
  seq: number;
  versionState: VersionState;
  formatVersion: number;
  frameCount: number;
  looseNodeCount: number;
  frames: SceneOutlineFrame[];
  pageCount: number;
  pages: ScenePageOutlineEntry[];
  guides: SceneGuides | null;
  delivery?: SceneDeliveryOutline;
};

export type SceneOutlineRequest = { artifactId: string; ownerId: string };

export async function sceneOutlineOf(
  ports: SceneToolPorts,
  input: SceneOutlineRequest,
): Promise<SceneOutcome<SceneOutlineValue>> {
  const loaded = await loadScene(ports, input.ownerId, input.artifactId);
  if (!loaded.ok) return loaded;
  const { revisionId, seq, publishedSeq, scene } = loaded.value;
  const frames = sceneOutline(scene);
  const summary = deliverySummary(scene);
  const handoff = includedDeliveryFrames(scene).length > 0 || scene.delivery !== undefined;
  const deliveryOf = new Map(scene.frames.map((frame) => [frame.id, frameDeliveryOf(frame)]));
  const pages: ScenePage[] = Array.isArray(scene.pages) ? scene.pages : [];
  const notes = Array.isArray(scene.nodes) ? scene.nodes : [];
  const home = pages[0]?.id;
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      revisionId,
      seq,
      versionState: versionStateOf({ content: "draft", draftSeq: seq, publishedSeq, revisionId }),
      formatVersion: scene.formatVersion,
      frameCount: frames.length,
      looseNodeCount: notes.length,
      frames: frames.map((frame) => {
        const mark = deliveryOf.get(frame.id);
        const artboard = sceneArtboardOf(scene, frame.id);
        const htmlBytes = artboard === null ? undefined : new TextEncoder().encode(artboard.html).length;
        return {
          ...frame,
          ...(mark === undefined || mark === null ? {} : { delivery: mark }),
          ...(htmlBytes === undefined ? {} : { htmlBytes }),
        };
      }),
      pageCount: pages.length,
      pages: pages.map((page) => ({
        id: page.id,
        name: page.name,
        frameCount: scene.frames.filter((frame) => (frame.page ?? home) === page.id).length,
        noteCount: notes.filter((note) => (note.page ?? home) === page.id).length,
      })),
      guides: scene.guides ?? null,
      ...(handoff
        ? {
            delivery: {
              startFrameId: summary.startFrameId,
              notes: summary.notes,
              tally: summary.tally,
              summary: deliverySummaryText(summary),
            },
          }
        : {}),
    },
  };
}

export type SceneFrameRead = {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  bbox: SceneOutlineEntry["bbox"];
  nodeCount: number;
  nodes: SceneNode[];
  source?: ArtboardSource;
  sourceState?: McpArtboardState;
  mode?: ArtboardMode;
  html?: string;
  htmlSha256?: string;
  htmlBytes?: number;
  page?: string;
  locked?: boolean;
  delivery?: DeliveryStatus;
  elements?: ArtboardTreeValue;
};

export type SceneReadValue =
  | {
      artifactId: string;
      revisionId: string;
      seq: number;
      versionState: VersionState;
      canvas: { nodeCount: number; nodes: SceneNode[] };
    }
  | {
      artifactId: string;
      revisionId: string;
      seq: number;
      versionState: VersionState;
      frame: SceneFrameRead;
    };

export type SceneReadRequest = {
  artifactId: string;
  ownerId: string;
  frameId?: string;
  nodeIds?: string[];
  includeHtml?: boolean;
  includeElements?: boolean;
  elementId?: string;
};

export async function sceneReadOf(
  ports: SceneToolPorts,
  input: SceneReadRequest,
): Promise<SceneOutcome<SceneReadValue>> {
  const loaded = await loadScene(ports, input.ownerId, input.artifactId);
  if (!loaded.ok) return loaded;
  const artifactId = input.artifactId;
  const { revisionId, seq, publishedSeq, scene } = loaded.value;
  const versionState = versionStateOf({ content: "draft", draftSeq: seq, publishedSeq, revisionId });
  const wanted = input.nodeIds === undefined ? undefined : new Set(input.nodeIds);
  if (input.frameId === undefined) {
    if (input.includeElements === true || input.elementId !== undefined)
      return {
        ok: false,
        refusal: { error: "invalid_request", message: "element_read_needs_a_frame", artifactId },
      };
    const loose = Array.isArray(scene.nodes) ? scene.nodes : [];
    for (const id of wanted ?? [])
      if (!loose.some((node) => node.id === id))
        return { ok: false, refusal: { error: "unknown_node", message: "node_not_in_scene", artifactId, nodeId: id } };
    const canvasNodes = loose.filter((node) => wanted === undefined || wanted.has(node.id));
    if (canvasNodes.length > MAX_SCENE_READ_NODES)
      return { ok: false, refusal: sceneNodeCapRefusal(artifactId, canvasNodes.length) };
    const canvas = { nodeCount: canvasNodes.length, nodes: canvasNodes };
    const canvasBytes = new TextEncoder().encode(JSON.stringify(canvas)).length;
    if (canvasBytes > MAX_SCENE_READ_BYTES)
      return {
        ok: false,
        refusal: {
          error: "too_large",
          message: "read_window_exceeds_the_byte_cap",
          artifactId,
          maxBytes: MAX_SCENE_READ_BYTES,
          observedBytes: canvasBytes,
        },
      };
    return { ok: true, value: { artifactId, revisionId, seq, versionState, canvas } };
  }
  const frame = sceneSubtree(scene, input.frameId);
  const entry = sceneOutline(scene).find((candidate) => candidate.id === input.frameId);
  if (!frame || !entry)
    return {
      ok: false,
      refusal: { error: "unknown_frame", message: "frame_not_in_scene", artifactId, frameId: input.frameId },
    };
  const frameNodes = frameNodesOf(frame);
  for (const id of wanted ?? [])
    if (!frameNodes.some((node) => node.id === id))
      return {
        ok: false,
        refusal: {
          error: "unknown_node",
          message: "node_not_in_frame",
          artifactId,
          frameId: input.frameId,
          nodeId: id,
        },
      };
  const nodes = frameNodes.filter((node) => wanted === undefined || wanted.has(node.id));
  if (nodes.length > MAX_SCENE_READ_NODES)
    return { ok: false, refusal: sceneNodeCapRefusal(artifactId, nodes.length, input.frameId) };
  const artboard = sceneArtboardOf(scene, frame.id);
  const source = frameSourceOf(frame);
  const artboardState =
    source === null
      ? undefined
      : (
          await ports.artboardStates(input.ownerId, [{ artifactId: source.artifactId, revisionId: source.revisionId }])
        )[0];
  const htmlBytes = artboard === null ? null : new TextEncoder().encode(artboard.html).length;
  const withHtml =
    artboard !== null &&
    input.includeHtml !== false &&
    (input.includeHtml === true || (htmlBytes ?? 0) <= MAX_SCENE_READ_BYTES);
  const wantsElements = input.includeElements === true || input.elementId !== undefined;
  if (wantsElements && artboard === null)
    return {
      ok: false,
      refusal: {
        error: "not_an_artboard",
        message: source === null ? "frame_has_no_inline_html" : "frame_html_travels_in_a_revision",
        artifactId,
        frameId: frame.id,
      },
    };
  const tree =
    artboard === null || !wantsElements
      ? null
      : artboardTreeOf(artboard.html, input.elementId === undefined ? {} : { rootId: input.elementId });
  if (tree !== null && !tree.ok)
    return {
      ok: false,
      refusal: {
        error: tree.refusal,
        message: tree.refusal === "invalid_element_id" ? "element_id_is_not_a_path" : "element_not_in_artboard",
        artifactId,
        frameId: frame.id,
        elementId: input.elementId,
      },
    };
  const projected = {
    id: frame.id,
    name: frame.name,
    x: frame.x,
    y: frame.y,
    w: frame.w,
    h: frame.h,
    bbox: entry.bbox,
    nodeCount: nodes.length,
    nodes,
    ...(source === null ? {} : { source }),
    ...(artboardState === undefined ? {} : { sourceState: artboardState }),
    ...(artboard === null ? {} : { mode: artboard.mode, htmlSha256: artboard.sha256, htmlBytes: htmlBytes ?? 0 }),
    ...(frame.page === undefined ? {} : { page: frame.page }),
    ...(frame.locked === undefined ? {} : { locked: frame.locked }),
    ...(frame.delivery === undefined ? {} : { delivery: frame.delivery }),
    ...(tree === null || !tree.ok ? {} : { elements: tree.tree }),
  };
  const observedBytes = new TextEncoder().encode(JSON.stringify(projected)).length;
  if (observedBytes > MAX_SCENE_READ_BYTES)
    return {
      ok: false,
      refusal: {
        error: "too_large",
        message: "read_window_exceeds_the_byte_cap",
        artifactId,
        frameId: input.frameId,
        maxBytes: MAX_SCENE_READ_BYTES,
        observedBytes,
      },
    };
  return {
    ok: true,
    value: {
      artifactId,
      revisionId,
      seq,
      versionState,
      frame: withHtml && artboard !== null ? { ...projected, html: artboard.html } : projected,
    },
  };
}

export type SceneSystemComponent = {
  id: string;
  name: string;
  entries: DesignComponent["entries"];
  usedBy: { frameId: string; frameName: string }[];
};

export type SceneSystemValue = {
  artifactId: string;
  revisionId: string;
  seq: number;
  formatVersion: number;
  tokens: DesignToken[];
  css: string;
  components: SceneSystemComponent[];
  dangling: { frameId: string; frameName: string; componentId: string }[];
};

export type SceneSystemRequest = { artifactId: string; ownerId: string };

export async function sceneSystemOf(
  ports: SceneToolPorts,
  input: SceneSystemRequest,
): Promise<SceneOutcome<SceneSystemValue>> {
  const loaded = await loadScene(ports, input.ownerId, input.artifactId);
  if (!loaded.ok) return loaded;
  const scene = loaded.value.scene;
  const report = componentUsageOf(scene);
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      revisionId: loaded.value.revisionId,
      seq: loaded.value.seq,
      formatVersion: scene.formatVersion,
      tokens: designTokensOf(scene.system),
      css: designSystemCss(scene.system),
      components: report.components,
      dangling: report.dangling,
    },
  };
}

export type SceneActor = { ownerId: string; authorKind: McpDocumentAuthorKind; authorId: string };

export type SceneApplyValue = {
  artifactId: string;
  baseSeq: number;
  seq: number;
  applied: number;
  replayed: boolean;
  published: boolean;
  revisionId: string | null;
  publishedSeq: number;
  publish: McpPublishState;
  publishFailure: string | null;
  boxes: SceneNodeBox[];
  violations: SceneViolation[];
  frames?: McpFrameHtmlChange[];
  notices?: readonly McpNotice[];
  stored?: boolean;
  generation?: McpGenerationBatch;
};

export type SceneApplyCommand = {
  artifactId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: SceneOperation[];
  generation?: McpGenerationBlock;
};

export async function sceneApplyOf(
  ports: SceneToolPorts,
  actor: SceneActor,
  input: SceneApplyCommand,
): Promise<SceneOutcome<SceneApplyValue>> {
  const applied = await ports.sceneApply({
    artifactId: input.artifactId,
    ownerId: actor.ownerId,
    authorKind: actor.authorKind,
    authorId: actor.authorId,
    baseSeq: input.baseSeq,
    idempotencyKey: input.idempotencyKey,
    ops: input.ops,
    ...(input.generation === undefined ? {} : { generation: input.generation }),
  });
  if (!applied.ok) return { ok: false, refusal: failureRefusal(applied, input.artifactId) };
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      baseSeq: input.baseSeq,
      seq: applied.value.seq,
      applied: applied.value.applied,
      replayed: applied.value.replayed,
      published: applied.value.published,
      revisionId: applied.value.revisionId,
      publishedSeq: applied.value.publishedSeq,
      publish: applied.value.publish,
      publishFailure: applied.value.publishFailure,
      boxes: applied.value.boxes,
      violations: applied.value.violations,
      ...(applied.value.frames === undefined || applied.value.frames.length === 0
        ? {}
        : { frames: applied.value.frames }),
      ...(applied.value.notices === undefined || applied.value.notices.length === 0
        ? {}
        : { notices: applied.value.notices }),
      ...(applied.value.stored === undefined ? {} : { stored: applied.value.stored }),
      ...(applied.value.generation === undefined ? {} : { generation: applied.value.generation }),
    },
  };
}
