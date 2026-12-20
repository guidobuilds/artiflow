import { PENDING_KIND, PENDING_MARKER, blockHash, type IndexedBlockKind } from "@artiflow/domain/document-blocks";
import { documentBlocks, type DocumentOperation } from "@artiflow/domain/document-operations";
import {
  projectDocumentGeneration,
  projectSceneGeneration,
  type DraftDocumentSide,
  type DraftSceneSide,
  type ShareableBlock,
  type ShareableDocument,
  type ShareableFrame,
  type ShareableScene,
} from "@artiflow/domain/generation-projection";
import { SCENE_FORMAT_VERSION, type SceneV2 } from "@artiflow/domain/scene";
import type { SceneOperation } from "@artiflow/domain/scene-operations";

import type { BlockRecord } from "../documents/service.ts";
import {
  CANVAS_INITIAL_PAGE_ID,
  CANVAS_INITIAL_PAGE_NAME,
  generationFailure,
  generationOk,
  isShareableDocV2,
  type GenerationKind,
  type GenerationResult,
  type GenerationShareable,
  type ShareableDocV2,
} from "./model.ts";

export const initialCanvasScene = (): SceneV2 => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [{ id: CANVAS_INITIAL_PAGE_ID, name: CANVAS_INITIAL_PAGE_NAME }],
  frames: [],
});

export const isShareableDocument = (shareable: GenerationShareable): shareable is ShareableDocument =>
  "text" in shareable && Array.isArray(shareable.blocks);

export const isShareableScene = (shareable: GenerationShareable): shareable is ShareableScene =>
  "scene" in shareable && Array.isArray(shareable.frames);

export function buildInitialShareableDocument(input: {
  formatVersion: number;
  text: string;
  rows: readonly BlockRecord[];
}): ShareableDocument {
  const blocks: ShareableBlock[] = input.rows.map((row) => ({
    blockId: row.blockId,
    kind: row.kind as IndexedBlockKind,
    ordinal: row.ordinal,
    line: row.line,
    endLine: row.endLine,
    hash: row.hash,
    rev: row.rev,
    origin: "shared",
  }));
  return { formatVersion: input.formatVersion, text: input.text, blocks };
}

export function buildInitialShareableScene(scene: SceneV2): ShareableScene {
  const frames: ShareableFrame[] = [];
  return { scene, frames };
}

const validateShareableOfKind = (
  kind: GenerationKind,
  shareable: GenerationShareable,
): GenerationResult<GenerationShareable> => {
  const matches = kind === "markdown" ? isShareableDocument(shareable) : isShareableScene(shareable);
  return matches ? generationOk(shareable) : generationFailure("validation", "shareable_kind_mismatch");
};

const removeDocV2Node = (node: unknown, reservationId: string): boolean => {
  if (typeof node !== "object" || node === null) return false;
  const record = node as Record<string, unknown>;
  const attrs =
    typeof record.attrs === "object" && record.attrs !== null ? (record.attrs as Record<string, unknown>) : null;
  if (attrs?.nodeId === reservationId) return true;
  if (!Array.isArray(record.content)) return false;
  return record.content.some((child) => removeDocV2Node(child, reservationId));
};

const baseDocumentOf = (shareable: ShareableDocument): ShareableDocument => ({
  formatVersion: shareable.formatVersion,
  text: shareable.text,
  blocks: shareable.blocks.map((row) => ({ ...row, origin: "shared" })),
});

const baseSceneOf = (shareable: ShareableScene): ShareableScene => ({
  scene: shareable.scene,
  frames: shareable.frames.map((row) => ({ ...row, origin: "shared" })),
});

export const shareableBaseOf = (kind: GenerationKind, shareable: GenerationShareable): GenerationShareable =>
  kind === "markdown"
    ? isShareableDocV2(shareable)
      ? shareable
      : baseDocumentOf(shareable as ShareableDocument)
    : baseSceneOf(shareable as ShareableScene);

export function withdrawShareableReservation(
  kind: GenerationKind,
  shareable: GenerationShareable,
  reservationId: string,
): GenerationResult<{ shareable: GenerationShareable; changed: boolean }> {
  if (kind === "markdown" && isShareableDocV2(shareable)) {
    const doc = JSON.parse(JSON.stringify(shareable.doc)) as ShareableDocV2["doc"];
    const removed = removeDocV2Node(doc, reservationId);
    return generationOk({
      shareable: { formatVersion: 2, doc },
      changed: removed,
    });
  }
  const validated = validateShareableOfKind(kind, shareable);
  if (!validated.ok) return validated;
  if (kind === "canvas") return generationOk({ shareable, changed: false });
  const base = baseDocumentOf(shareable as ShareableDocument);
  const row = base.blocks.find((entry) => entry.blockId === reservationId);
  if (row === undefined) return generationOk({ shareable, changed: false });
  if (row.kind !== "pending")
    return generationFailure("operation_rejected", "shareable_reservation_not_pending", {
      reservationId,
    });
  const draft: DraftDocumentSide = {
    blocks: base.blocks.map((entry) => ({
      blockId: entry.blockId,
      hash: entry.hash,
      ...(entry.rev === undefined ? {} : { rev: entry.rev }),
    })),
  };
  const batch: DocumentOperation[] = [{ op: "delete_block", blockId: reservationId, ifHash: row.hash }];
  const outcome = projectDocumentGeneration({ base, work: null, draft, batch });
  if (!outcome.ok)
    return generationFailure("operation_rejected", `projection_${outcome.reason}`, {
      reservationId,
      opIndex: outcome.opIndex,
      projection: outcome,
    });
  return generationOk({ shareable: outcome.view, changed: true });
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
  placeholders: readonly ShareablePlaceholderInput[],
): GenerationResult<{ shareable: GenerationShareable; changed: boolean }> {
  if (kind === "markdown" && isShareableDocV2(shareable)) return generationOk({ shareable, changed: false });
  const validated = validateShareableOfKind(kind, shareable);
  if (!validated.ok) return validated;
  if (kind === "canvas") return generationOk({ shareable, changed: false });
  if (placeholders.length === 0) return generationOk({ shareable, changed: false });
  const base = baseDocumentOf(shareable as ShareableDocument);
  const scanBefore = documentBlocks(base.text);
  if (scanBefore.length !== base.blocks.length) return generationFailure("error", "shareable_inconsistent");
  for (const [index, span] of scanBefore.entries()) {
    const row = base.blocks[index];
    if (
      row === undefined ||
      row.ordinal !== index ||
      row.line !== span.line ||
      row.endLine !== span.endLine ||
      row.hash !== blockHash(span.content)
    )
      return generationFailure("error", "shareable_inconsistent");
  }
  const knownIds = new Set(base.blocks.map((row) => row.blockId));
  for (const placeholder of placeholders) {
    if (knownIds.has(placeholder.id))
      return generationFailure("validation", "shareable_placeholder_conflict", {
        reservationId: placeholder.id,
      });
    knownIds.add(placeholder.id);
  }
  const appendedMarkdown = placeholders.map((placeholder) => `${PENDING_MARKER} ${placeholder.label}`).join("\n\n");
  const separator =
    base.text.length === 0 ? "" : base.text.endsWith("\n\n") ? "" : base.text.endsWith("\n") ? "\n" : "\n\n";
  const nextText = base.text.length === 0 ? `${appendedMarkdown}\n` : `${base.text}${separator}${appendedMarkdown}\n`;
  const scanAfter = documentBlocks(nextText);
  if (scanAfter.length !== base.blocks.length + placeholders.length)
    return generationFailure("error", "shareable_inconsistent");
  const appendedBlocks: ShareableBlock[] = [];
  for (const [index, placeholder] of placeholders.entries()) {
    const span = scanAfter[base.blocks.length + index];
    if (span === undefined || blockHash(span.content) !== placeholder.hash)
      return generationFailure("error", "shareable_placeholder_mismatch", {
        reservationId: placeholder.id,
      });
    appendedBlocks.push({
      blockId: placeholder.id,
      kind: PENDING_KIND as IndexedBlockKind,
      ordinal: base.blocks.length + index,
      line: span.line,
      endLine: span.endLine,
      hash: placeholder.hash,
      ...(placeholder.rev === undefined ? {} : { rev: placeholder.rev }),
      origin: "shared",
    });
  }
  return generationOk({
    shareable: {
      formatVersion: base.formatVersion,
      text: nextText,
      blocks: [...base.blocks.map((row) => ({ ...row })), ...appendedBlocks],
    },
    changed: true,
  });
}

export type GenerationProjectionBatchInput = {
  kind: GenerationKind;
  shareable: GenerationShareable;
  shareableSeq: number;
  work?: GenerationShareable | null;
  draft: DraftDocumentSide | DraftSceneSide;
  batch: readonly unknown[];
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
  const validated = validateShareableOfKind(input.kind, input.shareable);
  if (!validated.ok) return validated;
  if (input.work !== undefined && input.work !== null) {
    const workValidated = validateShareableOfKind(input.kind, input.work);
    if (!workValidated.ok) return workValidated;
  }
  if (!Number.isSafeInteger(input.shareableSeq) || input.shareableSeq < 0)
    return generationFailure("validation", "shareable_sequence_out_of_range");
  const base = shareableBaseOf(input.kind, input.shareable);
  if (input.kind === "markdown") {
    const outcome = projectDocumentGeneration({
      base: base as ShareableDocument,
      work: (input.work ?? null) as ShareableDocument | null,
      draft: input.draft as DraftDocumentSide,
      batch: input.batch as readonly DocumentOperation[],
    });
    if (!outcome.ok)
      return generationFailure("operation_rejected", `projection_${outcome.reason}`, {
        opIndex: outcome.opIndex,
        projection: outcome,
      });
    return generationOk({
      shareable: outcome.view,
      shareableSeq: input.shareableSeq + 1,
      minted: outcome.minted,
      deleted: outcome.deleted,
      addedFrameIds: [],
      removedFrameIds: [],
    });
  }
  const outcome = projectSceneGeneration({
    base: base as ShareableScene,
    work: (input.work ?? null) as ShareableScene | null,
    draft: input.draft as DraftSceneSide,
    batch: input.batch as readonly SceneOperation[],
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
