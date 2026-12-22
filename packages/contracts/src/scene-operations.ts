import { z } from "zod";

import { generationBlockSchema } from "./generation.ts";
import {
  ARTBOARD_MODES,
  ARTBOARD_OP_CONTENT_MAX_BYTES,
  ARTBOARD_OP_MAX_OPS,
  DELIVERY_STATUSES,
  DESIGN_MAX_COMPONENTS,
  DESIGN_MAX_COMPONENT_ENTRIES,
  DESIGN_MAX_NAME,
  DESIGN_MAX_TOKENS,
  DESIGN_TOKEN_KINDS,
  INTERIOR_EDIT_MAX_OPS,
  INTERIOR_INSERT_KINDS,
  INTERIOR_INSERT_POSITIONS,
  NODE_TYPES,
  SCENE_ANNOTATION_KINDS,
  SCENE_GUIDE_KINDS,
  SCENE_MAX_DELIVERY_NOTES,
  SCENE_MAX_FRAMES,
  SCENE_MAX_GUIDES,
  SCENE_MAX_NODES,
  SCENE_MAX_PAGES,
} from "./scene-vocabulary.ts";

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
