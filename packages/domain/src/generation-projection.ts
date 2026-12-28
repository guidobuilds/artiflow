import { applySceneOperations, type SceneOperation } from "./scene/scene-operations.ts";
import { frameHtmlOf, type SceneAnyDocument, type SceneAnyFrame } from "./scene/scene.ts";
import { sceneArtboardDigest } from "./scene/scene-artboard.ts";

export type GenerationBlockOrigin = "shared" | "generation";

export type ShareableFrame = {
  frameId: string;
  htmlDigest: string | null;
  origin: GenerationBlockOrigin;
};

export type DraftFrameRow = { frameId: string; htmlDigest: string | null };

export type ShareableScene = {
  scene: SceneAnyDocument;
  frames: readonly ShareableFrame[];
};

export type DraftSceneSide = { frames: readonly DraftFrameRow[] };

export type SceneProjectionInput = {
  base: ShareableScene;
  work: ShareableScene | null;
  draft: DraftSceneSide;
  batch: readonly SceneOperation[];
  allowNodeFrames?: boolean;
};

export type GenerationProjectionRefusalReason =
  | "empty_batch"
  | "unsupported_operation"
  | "missing_guard"
  | "stale_guard"
  | "unknown_frame"
  | "private_target"
  | "destination_changed"
  | "id_conflict"
  | "ambiguous_identity"
  | "work_mismatch"
  | "operation_failed";

export type GenerationProjectionDetail = {
  frameId?: string;
  currentHtmlDigest?: string;
  refusedReason?: string;
};

export type GenerationProjectionRefusal = {
  ok: false;
  reason: GenerationProjectionRefusalReason;
  opIndex: number;
  detail: GenerationProjectionDetail;
};

export type SceneProjectionOutcome = {
  ok: true;
  view: ShareableScene;
  applied: number;
  addedFrameIds: string[];
  removedFrameIds: string[];
};

export type SceneProjectionResult = SceneProjectionOutcome | GenerationProjectionRefusal;

const refusalOf = (
  reason: GenerationProjectionRefusalReason,
  opIndex: number,
  detail: GenerationProjectionDetail = {},
): GenerationProjectionRefusal => ({ ok: false, reason, opIndex, detail });

const firstDuplicate = (ids: readonly string[]): string | undefined => {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) return id;
    seen.add(id);
  }
  return undefined;
};

export function projectSceneGeneration(input: SceneProjectionInput): SceneProjectionResult {
  const batch = input.batch;
  if (batch.length === 0) return refusalOf("empty_batch", -1);
  const duplicateBase = firstDuplicate(input.base.frames.map((row) => row.frameId));
  if (duplicateBase !== undefined) return refusalOf("ambiguous_identity", -1, { frameId: duplicateBase });
  if (input.work !== null) {
    const duplicateWork = firstDuplicate(input.work.frames.map((row) => row.frameId));
    if (duplicateWork !== undefined) return refusalOf("ambiguous_identity", -1, { frameId: duplicateWork });
  }
  const duplicateDraft = firstDuplicate(input.draft.frames.map((row) => row.frameId));
  if (duplicateDraft !== undefined) return refusalOf("ambiguous_identity", -1, { frameId: duplicateDraft });

  const effective = input.work ?? input.base;
  const baseFrameIds = new Set(input.base.frames.map((row) => row.frameId));
  for (const row of effective.frames)
    if (baseFrameIds.has(row.frameId) !== (row.origin === "shared"))
      return refusalOf("work_mismatch", -1, { frameId: row.frameId });

  const sceneFrames = new Map(effective.scene.frames.map((frame) => [frame.id, frame]));
  if (sceneFrames.size !== effective.frames.length) return refusalOf("work_mismatch", -1);
  for (const row of effective.frames) {
    const frame = sceneFrames.get(row.frameId);
    if (frame === undefined) return refusalOf("work_mismatch", -1, { frameId: row.frameId });
    const html = frameHtmlOf(frame);
    if ((html === null ? null : sceneArtboardDigest(html)) !== row.htmlDigest)
      return refusalOf("work_mismatch", -1, { frameId: row.frameId });
  }

  const draftFrames = new Map(input.draft.frames.map((row) => [row.frameId, row]));
  const baseFrames = new Map(input.base.frames.map((row) => [row.frameId, row]));
  const frozen = new Map(effective.frames.map((row) => [row.frameId, row]));
  const evolving = new Map(frozen);

  for (const [index, operation] of batch.entries()) {
    if (operation.op === "add_frame") {
      const frame = operation.frame as SceneAnyFrame;
      if (evolving.has(frame.id) || draftFrames.has(frame.id))
        return refusalOf("id_conflict", index, { frameId: frame.id });
      const html = frameHtmlOf(frame);
      if (html === null) {
        if (input.allowNodeFrames !== true) return refusalOf("unsupported_operation", index, { frameId: frame.id });
        evolving.set(frame.id, { frameId: frame.id, htmlDigest: null, origin: "generation" });
        continue;
      }
      evolving.set(frame.id, {
        frameId: frame.id,
        htmlDigest: sceneArtboardDigest(html),
        origin: "generation",
      });
      continue;
    }
    if (operation.op === "update_frame" || operation.op === "remove_frame") {
      const frameId = operation.id;
      const row = evolving.get(frameId);
      if (row === undefined)
        return refusalOf(draftFrames.has(frameId) ? "private_target" : "unknown_frame", index, { frameId });
      if (row.origin !== "generation") return refusalOf("unsupported_operation", index, { frameId });
      if (operation.op === "remove_frame") evolving.delete(frameId);
      continue;
    }
    if (operation.op === "edit_artboard") {
      const frameId = operation.frameId;
      const row = evolving.get(frameId);
      if (row === undefined)
        return refusalOf(draftFrames.has(frameId) ? "private_target" : "unknown_frame", index, { frameId });
      if (row.htmlDigest === null) return refusalOf("unsupported_operation", index, { frameId });
      if (typeof operation.htmlDigest !== "string" || operation.htmlDigest.length === 0)
        return refusalOf("missing_guard", index, { frameId });
      const expected = frozen.get(frameId)?.htmlDigest ?? row.htmlDigest;
      if (operation.htmlDigest !== expected)
        return refusalOf("stale_guard", index, { frameId, currentHtmlDigest: expected });
      if (row.origin === "shared") {
        const baseRow = baseFrames.get(frameId);
        if (baseRow === undefined) return refusalOf("work_mismatch", index, { frameId });
        const draftRow = draftFrames.get(frameId);
        if (draftRow === undefined || draftRow.htmlDigest !== baseRow.htmlDigest)
          return refusalOf("destination_changed", index, { frameId });
      }
      continue;
    }
    return refusalOf("unsupported_operation", index);
  }

  const applied = applySceneOperations(effective.scene, batch);
  if (!applied.ok) return refusalOf("operation_failed", applied.opIndex, { refusedReason: applied.reason });
  if (applied.value.scene === effective.scene) return refusalOf("operation_failed", batch.length - 1);

  const viewScene = applied.value.scene;
  const viewOrigins = new Map(frozen);
  const frames: ShareableFrame[] = viewScene.frames.map((frame) => {
    const html = frameHtmlOf(frame);
    return {
      frameId: frame.id,
      htmlDigest: html === null ? null : sceneArtboardDigest(html),
      origin: viewOrigins.get(frame.id)?.origin ?? "generation",
    };
  });
  const viewIds = new Set(frames.map((row) => row.frameId));
  return {
    ok: true,
    view: { scene: viewScene, frames },
    applied: applied.value.applied,
    addedFrameIds: frames.filter((row) => !frozen.has(row.frameId)).map((row) => row.frameId),
    removedFrameIds: [...frozen.keys()].filter((frameId) => !viewIds.has(frameId)),
  };
}
