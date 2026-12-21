import { SCENE_FORMAT_VERSION, type SceneV2 } from "@artiflow/domain/scene";
import { projectSceneGeneration, type ShareableScene } from "@artiflow/domain/generation-projection";

import {
  CANVAS_INITIAL_PAGE_ID,
  CANVAS_INITIAL_PAGE_NAME,
  generationFailure,
  generationOk,
  isShareableDoc,
  type GenerationKind,
  type GenerationResult,
  type GenerationShareable,
  type ShareableDoc,
} from "./model.ts";

export const initialCanvasScene = (): SceneV2 => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [{ id: CANVAS_INITIAL_PAGE_ID, name: CANVAS_INITIAL_PAGE_NAME }],
  frames: [],
});

export const isShareableScene = (shareable: GenerationShareable): shareable is ShareableScene =>
  "scene" in shareable && Array.isArray(shareable.frames);

export function buildInitialShareableScene(scene: SceneV2): ShareableScene {
  const frames: ShareableScene["frames"] = [];
  return { scene, frames };
}

const validateShareableOfKind = (
  kind: GenerationKind,
  shareable: GenerationShareable,
): GenerationResult<GenerationShareable> => {
  const matches = kind === "doc" ? isShareableDoc(shareable) : isShareableScene(shareable);
  return matches ? generationOk(shareable) : generationFailure("validation", "shareable_kind_mismatch");
};

const removeDocNode = (node: unknown, reservationId: string): boolean => {
  if (typeof node !== "object" || node === null) return false;
  const record = node as Record<string, unknown>;
  const attrs =
    typeof record.attrs === "object" && record.attrs !== null ? (record.attrs as Record<string, unknown>) : null;
  if (attrs?.nodeId === reservationId) return true;
  if (!Array.isArray(record.content)) return false;
  return record.content.some((child) => removeDocNode(child, reservationId));
};

export function withdrawShareableReservation(
  kind: GenerationKind,
  shareable: GenerationShareable,
  reservationId: string,
): GenerationResult<{ shareable: GenerationShareable; changed: boolean }> {
  if (kind === "doc" && isShareableDoc(shareable)) {
    const doc = JSON.parse(JSON.stringify(shareable.doc)) as ShareableDoc["doc"];
    const removed = removeDocNode(doc, reservationId);
    return generationOk({
      shareable: { formatVersion: 2, doc },
      changed: removed,
    });
  }
  const validated = validateShareableOfKind(kind, shareable);
  if (!validated.ok) return validated;
  return generationOk({ shareable, changed: false });
}

export function withdrawShareableReservations(
  kind: GenerationKind,
  shareable: GenerationShareable,
  reservationIds: readonly string[],
): GenerationResult<{ shareable: GenerationShareable; changed: boolean }> {
  let current = shareable;
  let changed = false;
  for (const reservationId of reservationIds) {
    const next = withdrawShareableReservation(kind, current, reservationId);
    if (!next.ok) return next;
    current = next.value.shareable;
    changed = changed || next.value.changed;
  }
  return generationOk({ shareable: current, changed });
}

export type ShareablePlaceholderInput = {
  id: string;
  label: string;
  hash: string;
  rev?: number;
};

export function appendShareablePlaceholders(
  kind: GenerationKind,
  shareable: GenerationShareable,
  _placeholders: readonly ShareablePlaceholderInput[],
): GenerationResult<{ shareable: GenerationShareable; changed: boolean }> {
  const validated = validateShareableOfKind(kind, shareable);
  if (!validated.ok) return validated;
  return generationOk({ shareable, changed: false });
}

export type GenerationProjectionBatchInput = {
  kind: GenerationKind;
  shareable: GenerationShareable;
  shareableSeq: number;
  work?: GenerationShareable | null;
  draft: { frames: readonly { frameId: string; htmlDigest: string | null }[] };
  batch: readonly import("@artiflow/domain/scene-operations").SceneOperation[];
  allowNodeFrames?: boolean;
};

export type GenerationProjectionValue = {
  shareable: GenerationShareable;
  shareableSeq: number;
  minted: readonly string[];
  deleted: readonly string[];
  addedFrameIds: readonly string[];
  removedFrameIds: readonly string[];
};

export function projectGenerationShareable(
  input: GenerationProjectionBatchInput,
): GenerationResult<GenerationProjectionValue> {
  if (input.kind !== "canvas") return generationFailure("validation", "shareable_kind_mismatch");
  const validated = validateShareableOfKind(input.kind, input.shareable);
  if (!validated.ok) return validated;
  if (input.work !== undefined && input.work !== null) {
    const workValidated = validateShareableOfKind(input.kind, input.work);
    if (!workValidated.ok) return workValidated;
  }
  if (!Number.isSafeInteger(input.shareableSeq) || input.shareableSeq < 0)
    return generationFailure("validation", "shareable_sequence_out_of_range");
  const scene = input.shareable as ShareableScene;
  const base: ShareableScene = {
    scene: scene.scene,
    frames: scene.frames.map((row) => ({ ...row, origin: "shared" as const })),
  };
  const work = input.work ?? null;
  const workScene =
    work === null
      ? null
      : {
          scene: (work as ShareableScene).scene,
          frames: (work as ShareableScene).frames.map((row) => ({ ...row, origin: "shared" as const })),
        };
  const outcome = projectSceneGeneration({
    base,
    work: workScene,
    draft: input.draft as import("@artiflow/domain/generation-projection").DraftSceneSide,
    batch: input.batch,
    ...(input.allowNodeFrames === true ? { allowNodeFrames: true } : {}),
  });
  if (!outcome.ok)
    return generationFailure("operation_rejected", `projection_${outcome.reason}`, {
      opIndex: outcome.opIndex,
      projection: outcome,
    });
  return generationOk({
    shareable: { scene: outcome.view.scene, frames: outcome.view.frames },
    shareableSeq: input.shareableSeq + 1,
    minted: [],
    deleted: [],
    addedFrameIds: outcome.addedFrameIds,
    removedFrameIds: outcome.removedFrameIds,
  });
}
