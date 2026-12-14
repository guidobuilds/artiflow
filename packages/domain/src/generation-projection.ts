import {
  applyDocumentOperations,
  documentBlocks,
  type DocumentOperation,
  type OperationRefusal,
} from "./document-operations.ts";
import { blockHash, reconcileBlocks, type IndexedBlockKind, type StableBlock } from "./document-blocks.ts";
import {
  blockAnchorsOf,
  insertBlocksEdit,
  lineOfOffset,
  removeBlockEdit,
  replaceBlockEdit,
  shiftAnchors,
  type BlockAnchor,
} from "./document-block-resolve.ts";
import { applySceneOperations, type SceneOperation } from "./scene-operations.ts";
import { frameHtmlOf, type SceneAnyDocument, type SceneAnyFrame } from "./scene.ts";
import { sceneArtboardDigest } from "./scene-artboard.ts";

export type GenerationBlockOrigin = "shared" | "generation";

export type ShareableBlock = {
  blockId: string;
  kind: IndexedBlockKind;
  ordinal: number;
  line: number;
  endLine: number;
  hash: string;
  rev?: number;
  origin: GenerationBlockOrigin;
};

export type DraftBlockRow = { blockId: string; hash: string; rev?: number };

export type ShareableDocument = {
  formatVersion: number;
  text: string;
  blocks: readonly ShareableBlock[];
};

export type DraftDocumentSide = { blocks: readonly DraftBlockRow[] };

export type DocumentProjectionInput = {
  base: ShareableDocument;
  work: ShareableDocument | null;
  draft: DraftDocumentSide;
  batch: readonly DocumentOperation[];
};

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
  | "unknown_block"
  | "unknown_frame"
  | "private_target"
  | "destination_changed"
  | "id_conflict"
  | "ambiguous_identity"
  | "work_mismatch"
  | "operation_failed";

export type GenerationProjectionDetail = {
  blockId?: string;
  frameId?: string;
  currentHash?: string;
  currentHtmlDigest?: string;
  refusedBy?: "document_operations";
  refusedReason?: string;
};

export type GenerationProjectionRefusal = {
  ok: false;
  reason: GenerationProjectionRefusalReason;
  opIndex: number;
  detail: GenerationProjectionDetail;
};

export type DocumentProjectionOutcome = {
  ok: true;
  view: ShareableDocument;
  applied: number;
  minted: string[];
  deleted: string[];
};

export type SceneProjectionOutcome = {
  ok: true;
  view: ShareableScene;
  applied: number;
  addedFrameIds: string[];
  removedFrameIds: string[];
};

export type DocumentProjectionResult = DocumentProjectionOutcome | GenerationProjectionRefusal;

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

type GuardedDocumentOperation =
  | Extract<DocumentOperation, { op: "replace_block" }>
  | Extract<DocumentOperation, { op: "insert_blocks" }>
  | Extract<DocumentOperation, { op: "delete_block" }>;

const splice = (text: string, edit: { at: number; remove: number; text: string }): string =>
  text.slice(0, edit.at) + edit.text + text.slice(edit.at + edit.remove);

type DocumentTables = {
  anchors: ReadonlyMap<string, ShareableBlock>;
  draftRows: ReadonlyMap<string, DraftBlockRow>;
  baseRows: ReadonlyMap<string, ShareableBlock>;
};

const humanSideRefusal = (
  blockId: string,
  origin: GenerationBlockOrigin,
  tables: DocumentTables,
  index: number,
): GenerationProjectionRefusal | null => {
  if (origin === "generation") return null;
  const baseRow = tables.baseRows.get(blockId);
  if (baseRow === undefined) return refusalOf("work_mismatch", index, { blockId });
  const draftRow = tables.draftRows.get(blockId);
  if (draftRow === undefined || draftRow.hash !== baseRow.hash)
    return refusalOf("destination_changed", index, { blockId });
  return null;
};

const targetRefusalOf = (blockId: string, tables: DocumentTables, index: number): GenerationProjectionRefusal =>
  refusalOf(tables.draftRows.has(blockId) ? "private_target" : "unknown_block", index, { blockId });

const guardRefusalOf = (
  blockId: string,
  anchor: BlockAnchor,
  ifHash: unknown,
  ifRev: unknown,
  index: number,
): GenerationProjectionRefusal | null => {
  if (ifHash === undefined) return refusalOf("missing_guard", index, { blockId });
  if (typeof ifHash !== "string" || ifHash.length === 0) return refusalOf("missing_guard", index, { blockId });
  if (ifHash !== anchor.hash) return refusalOf("stale_guard", index, { blockId, currentHash: anchor.hash });
  if (ifRev !== undefined && ifRev !== anchor.rev)
    return refusalOf("stale_guard", index, { blockId, currentHash: anchor.hash });
  return null;
};

const coherentStateOf = (
  shareable: ShareableDocument,
): { ok: true; text: string; blocks: StableBlock[] } | GenerationProjectionRefusal => {
  const scanned = documentBlocks(shareable.text);
  if (scanned.length !== shareable.blocks.length) return refusalOf("work_mismatch", -1);
  const blocks: StableBlock[] = [];
  for (const [index, row] of shareable.blocks.entries()) {
    const span = scanned[index];
    if (span === undefined || row.ordinal !== index || row.line !== span.line || row.endLine !== span.endLine)
      return refusalOf("work_mismatch", -1, { blockId: row.blockId });
    const hash = blockHash(span.content);
    if (row.hash !== hash) return refusalOf("work_mismatch", -1, { blockId: row.blockId });
    blocks.push({
      id: row.blockId,
      kind: row.kind,
      ordinal: index,
      line: span.line,
      endLine: span.endLine,
      hash,
      content: span.content,
    });
  }
  return { ok: true, text: shareable.text, blocks };
};

export function projectDocumentGeneration(input: DocumentProjectionInput): DocumentProjectionResult {
  const batch = input.batch;
  if (batch.length === 0) return refusalOf("empty_batch", -1);
  const duplicateIn = firstDuplicate(input.base.blocks.map((row) => row.blockId));
  if (duplicateIn !== undefined) return refusalOf("ambiguous_identity", -1, { blockId: duplicateIn });
  if (input.work !== null) {
    const duplicateWork = firstDuplicate(input.work.blocks.map((row) => row.blockId));
    if (duplicateWork !== undefined) return refusalOf("ambiguous_identity", -1, { blockId: duplicateWork });
  }
  const duplicateDraft = firstDuplicate(input.draft.blocks.map((row) => row.blockId));
  if (duplicateDraft !== undefined) return refusalOf("ambiguous_identity", -1, { blockId: duplicateDraft });

  const effective = input.work ?? input.base;
  const baseIds = new Set(input.base.blocks.map((row) => row.blockId));
  for (const row of effective.blocks)
    if (baseIds.has(row.blockId) !== (row.origin === "shared"))
      return refusalOf("work_mismatch", -1, { blockId: row.blockId });
  const coherent = coherentStateOf(effective);
  if (!coherent.ok) return coherent;

  const tables: DocumentTables = {
    anchors: new Map(effective.blocks.map((row) => [row.blockId, row])),
    draftRows: new Map(input.draft.blocks.map((row) => [row.blockId, row])),
    baseRows: new Map(input.base.blocks.map((row) => [row.blockId, row])),
  };
  const origins = new Map(effective.blocks.map((row) => [row.blockId, row.origin]));
  const revs = new Map(effective.blocks.map((row) => [row.blockId, row.rev]));

  const anchors = blockAnchorsOf(
    coherent.text,
    coherent.blocks.map((row) => ({
      blockId: row.id,
      line: row.line,
      endLine: row.endLine,
      hash: row.hash,
      rev: revs.get(row.id) ?? 0,
    })),
  );
  const keep = new Set<string>();
  const removed = new Set<string>();
  const resolvedOps: DocumentOperation[] = [];
  let current = coherent.text;

  const invalidAt = (index: number): GenerationProjectionRefusal => refusalOf("unsupported_operation", index);

  for (const [index, operation] of batch.entries()) {
    if (operation.op !== "replace_block" && operation.op !== "insert_blocks" && operation.op !== "delete_block")
      return invalidAt(index);
    const guarded = operation as GuardedDocumentOperation;
    if (guarded.op === "insert_blocks") {
      const hasBefore = guarded.beforeBlockId !== undefined;
      const hasAfter = guarded.afterBlockId !== undefined;
      if (hasBefore === hasAfter) return invalidAt(index);
      const neighborId = (hasBefore ? guarded.beforeBlockId : guarded.afterBlockId) as string;
      const anchor = anchors.get(neighborId);
      if (anchor === undefined) return targetRefusalOf(neighborId, tables, index);
      const row = tables.anchors.get(neighborId);
      if (row === undefined) return refusalOf("work_mismatch", index, { blockId: neighborId });
      const human = humanSideRefusal(neighborId, row.origin, tables, index);
      if (human !== null) return human;
      if (typeof guarded.markdown !== "string" || blockMarkdownOf(guarded.markdown).length === 0)
        return invalidAt(index);
      const edit = insertBlocksEdit(current, anchor, hasBefore ? "before" : "after", blockMarkdownOf(guarded.markdown));
      shiftAnchors(anchors, edit);
      current = splice(current, edit);
      resolvedOps.push({ ...operation, resolved: [edit] } as DocumentOperation);
      continue;
    }
    const anchor = anchors.get(guarded.blockId);
    if (anchor === undefined) return targetRefusalOf(guarded.blockId, tables, index);
    const row = tables.anchors.get(guarded.blockId);
    if (row === undefined) return refusalOf("work_mismatch", index, { blockId: guarded.blockId });
    const human = humanSideRefusal(guarded.blockId, row.origin, tables, index);
    if (human !== null) return human;
    const guard = guardRefusalOf(guarded.blockId, anchor, guarded.ifHash, guarded.ifRev, index);
    if (guard !== null) return guard;
    if (guarded.op === "replace_block") {
      if (typeof guarded.markdown !== "string" || blockMarkdownOf(guarded.markdown).length === 0)
        return invalidAt(index);
      const edit = replaceBlockEdit(current, anchor, blockMarkdownOf(guarded.markdown));
      shiftAnchors(anchors, edit);
      current = splice(current, edit);
      anchor.start = edit.at;
      anchor.end = edit.at + edit.text.length;
      keep.add(anchor.blockId);
      resolvedOps.push({ ...operation, resolved: [edit] } as DocumentOperation);
      continue;
    }
    const edit = removeBlockEdit(current, anchor);
    shiftAnchors(anchors, edit);
    current = splice(current, edit);
    anchors.delete(anchor.blockId);
    removed.add(anchor.blockId);
    resolvedOps.push({ ...operation, resolved: [edit] } as DocumentOperation);
  }

  const keepAtLine = new Map<string, number>();
  for (const blockId of keep) {
    const anchor = anchors.get(blockId);
    if (anchor === undefined) continue;
    keepAtLine.set(blockId, lineOfOffset(current, anchor.start));
  }
  const reconciled = reconcileBlocks(coherent.blocks, documentBlocks(current), { keepAtLine, removed });
  const applied = applyDocumentOperations(
    { formatVersion: effective.formatVersion, text: effective.text },
    resolvedOps,
  );
  if (!applied.ok)
    return refusalOf("operation_failed", applied.opIndex, {
      refusedBy: "document_operations",
      refusedReason: applied.reason,
    });
  if (applied.value.text !== current)
    return refusalOf("operation_failed", -1, { refusedBy: "document_operations", refusedReason: "sequence_mismatch" });

  return {
    ok: true,
    view: {
      formatVersion: effective.formatVersion,
      text: current,
      blocks: reconciled.blocks.map((row) => ({
        blockId: row.id,
        kind: row.kind,
        ordinal: row.ordinal,
        line: row.line,
        endLine: row.endLine,
        hash: row.hash,
        ...(revs.get(row.id) === undefined ? {} : { rev: revs.get(row.id) }),
        origin: origins.get(row.id) ?? "generation",
      })),
    },
    applied: applied.value.applied,
    minted: reconciled.minted,
    deleted: reconciled.deleted,
  };
}

const blockMarkdownOf = (markdown: string): string => markdown.replace(/^\n+/, "").replace(/\n+$/, "");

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

export type { OperationRefusal };
