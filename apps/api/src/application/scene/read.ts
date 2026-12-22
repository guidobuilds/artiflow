import { MAX_SCENE_READ_BYTES, MAX_SCENE_READ_NODES } from "@artiflow/contracts/scene-operations";
import { artboardTreeOf } from "@artiflow/domain/artboard-tree";
import { componentUsageOf, designSystemCss, designTokensOf } from "@artiflow/domain/design-system";
import { rendersScene } from "@artiflow/domain/kinds";
import {
  frameNodesOf,
  frameSourceOf,
  readScene,
  sceneOutline,
  sceneSubtree,
  type ScenePage,
} from "@artiflow/domain/scene";
import { sceneArtboardOf } from "@artiflow/domain/scene-artboard";
import {
  deliverySummary,
  deliverySummaryText,
  frameDeliveryOf,
  includedDeliveryFrames,
} from "@artiflow/domain/scene-delivery";
import type {
  LoadedScene,
  SceneOutcome,
  SceneOutlineRequest,
  SceneOutlineValue,
  SceneReadRequest,
  SceneReadValue,
  SceneRefusalBody,
  SceneSystemRequest,
  SceneSystemValue,
} from "@artiflow/domain/scene-handlers";
import { versionStateOf } from "@artiflow/domain/version-state";

import type { SceneReadPorts } from "./port.ts";
import { sceneFailureRefusal } from "./refusals.ts";

export async function loadScene(
  ports: SceneReadPorts,
  ownerId: string,
  artifactId: string,
): Promise<SceneOutcome<LoadedScene>> {
  const row = await ports.selectReadRevision(ownerId, artifactId);
  if (!row) return { ok: false, refusal: { error: "not_found", message: "artifact_not_visible_to_owner", artifactId } };
  if (row.deletedAt) return { ok: false, refusal: { error: "gone", message: "artifact_deleted", artifactId } };
  if (!rendersScene(row.kind))
    return {
      ok: false,
      refusal: { error: "wrong_kind", message: "artifact_is_not_a_canvas", artifactId, kind: row.kind },
    };
  if (!row.id) return { ok: false, refusal: { error: "not_found", message: "revision_not_found", artifactId } };
  const draft = await ports.readDraft(ownerId, artifactId);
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

export async function sceneOutlineOf(
  ports: SceneReadPorts,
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

export async function sceneReadOf(
  ports: SceneReadPorts,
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

export async function sceneSystemOf(
  ports: SceneReadPorts,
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
