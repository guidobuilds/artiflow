import { createHash, randomUUID } from "node:crypto";

import {
  canonicalDocV2ConversionMap,
  convertGfmMarkdownToDocV2,
  sourceTextOfConversionTab,
  validateDocV2ConversionMap,
  type DocV2ConversionMap,
  type DocV2ConversionTabRecord,
} from "@artiflow/domain/doc-v2-markdown";
import { canonicalDocV2Bytes, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, validateAnchors, type DocV2Anchor } from "@artiflow/domain/doc-v2-operations";
import {
  docV2AnchorTargetOf,
  validateDocV2CommentAnchor,
  type DocV2CommentAnchor,
} from "@artiflow/domain/doc-v2-comments";
import { readVersionedDocument } from "@artiflow/domain/doc-readers";
import { documentBlocks } from "@artiflow/domain/document-operations";

import type { Database } from "../../adapters/postgres/db/client.ts";
import { newRevisionStorageKey, type ArtifactStore } from "../storage/artifact-store.ts";
import { emptyDocV2Provenance } from "./doc-v2-provenance.ts";

const DOCUMENT_TABS_TAB_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

type FailureKind = "not_found" | "validation" | "conflict" | "storage" | "concurrent_edit" | "error";

export type DocV2CutFailure = {
  ok: false;
  kind: FailureKind;
  reason: string;
  pointer?: string;
  detail?: string;
  tabId?: string;
  currentSeq?: number;
  step?: string;
};

export type DocV2CutTab = {
  tabId: string;
  sourceSeq: number;
  boundarySeq: number;
  sourceSha256: string;
  stateSha256: string;
  stateDigest: string;
  revisionId: string;
  revisionNumber: number;
  storageKey: string;
  sizeBytes: number;
};

export type DocV2CutValue = {
  artifactId: string;
  status: "cut" | "replayed";
  tabs: DocV2CutTab[];
  map: DocV2ConversionMap;
};

export type DocV2CutResult = { ok: true; value: DocV2CutValue } | DocV2CutFailure;

export type DocV2CutExpectedTab = { seq: number; formatVersion: number };

export type DocV2CutInput = {
  database: Database;
  artifactStore: ArtifactStore;
  artifactId: string;
  actor: { authorId: string; authorKind?: "person" | "agent" };
  now?: Date;
  expected?: Readonly<Record<string, DocV2CutExpectedTab>>;
  steps?: { beforeCommit?: () => void | Promise<void> };
};

export type DocV2RollbackValue = {
  artifactId: string;
  status: "rolled_back" | "replayed";
  tabs: Array<{
    tabId: string;
    sourceSeq: number;
    boundarySeq: number;
    restoreSeq: number;
    revisionId: string;
    revisionNumber: number;
    storageKey: string;
    sha256: string;
    sizeBytes: number;
  }>;
};

export type DocV2RollbackResult = { ok: true; value: DocV2RollbackValue } | DocV2CutFailure;

export type DocV2RollbackInput = {
  database: Database;
  artifactStore: ArtifactStore;
  artifactId: string;
  actor: { authorId: string; authorKind?: "person" | "agent" };
  now?: Date;
};

export type DocV2ConversionCutValidation =
  | { ok: true; map: DocV2ConversionMap }
  | { ok: false; reason: string; pointer: string; detail?: string; tabId?: string };

type MapExpectation = {
  tabId: string;
  sourceSeq: number;
  boundarySeq: number;
  sourceText?: string;
  state?: DocV2State;
  blockIds?: readonly string[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pointerOf = (base: string, part: string): string => `${base}/${part.replaceAll("~", "~0").replaceAll("/", "~1")}`;

const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const utf8 = new TextEncoder();

const failure = (
  kind: FailureKind,
  reason: string,
  extra: Omit<Partial<DocV2CutFailure>, "ok" | "kind" | "reason"> = {},
): DocV2CutFailure => ({
  ok: false,
  kind,
  reason,
  ...extra,
});

const nodeIdsOfState = (state: DocV2State): Set<string> => {
  const ids = new Set<string>();
  const visit = (node: unknown): void => {
    if (!isRecord(node)) return;
    if (isRecord(node.attrs) && typeof node.attrs.nodeId === "string") ids.add(node.attrs.nodeId);
    if (Array.isArray(node.content)) for (const child of node.content) visit(child);
  };
  visit(state.doc);
  return ids;
};

export function validateDocV2ConversionCutMap(
  map: unknown,
  artifactId: string,
  expectedTabs: readonly MapExpectation[],
): DocV2ConversionCutValidation {
  const validated = validateDocV2ConversionMap(map);
  if (!validated.ok)
    return {
      ok: false,
      reason: validated.error.reason,
      pointer: validated.error.pointer,
      ...(validated.error.tabId === undefined ? {} : { tabId: validated.error.tabId }),
      ...(validated.error.detail === undefined ? {} : { detail: JSON.stringify(validated.error.detail) }),
    };
  const value = validated.value;
  if (value.artifactId !== artifactId)
    return { ok: false, reason: "invalid_map", pointer: "/artifactId", detail: "artifact_id_mismatch" };
  const liveTabs = new Set(expectedTabs.map((tab) => tab.tabId));
  for (const tabId of Object.keys(value.tabs).sort()) {
    if (!liveTabs.has(tabId))
      return {
        ok: false,
        reason: "invalid_map",
        pointer: pointerOf("/tabs", tabId),
        detail: "unknown_document_tab",
        tabId,
      };
  }
  for (const expected of [...expectedTabs].sort((left, right) => left.tabId.localeCompare(right.tabId))) {
    const tabPointer = pointerOf("/tabs", expected.tabId);
    if (!DOCUMENT_TABS_TAB_ID_PATTERN.test(expected.tabId))
      return { ok: false, reason: "invalid_document_tabs_id", pointer: tabPointer, tabId: expected.tabId };
    const tab = value.tabs[expected.tabId];
    if (tab === undefined)
      return {
        ok: false,
        reason: "invalid_map",
        pointer: tabPointer,
        detail: "missing_converted_tab",
        tabId: expected.tabId,
      };
    const sourceSeq = tab.boundary.sourceSeq;
    const boundarySeq = tab.boundary.boundarySeq;
    if (sourceSeq === null || !Number.isSafeInteger(sourceSeq) || sourceSeq < 0)
      return {
        ok: false,
        reason: "premature_conversion_map",
        pointer: pointerOf(tabPointer, "boundary/sourceSeq"),
        detail: "explicit_source_seq_required",
        tabId: expected.tabId,
      };
    if (boundarySeq === null || !Number.isSafeInteger(boundarySeq) || boundarySeq < 0)
      return {
        ok: false,
        reason: "premature_conversion_map",
        pointer: pointerOf(tabPointer, "boundary/boundarySeq"),
        detail: "explicit_boundary_seq_required",
        tabId: expected.tabId,
      };
    if (sourceSeq !== expected.sourceSeq || boundarySeq !== expected.boundarySeq)
      return {
        ok: false,
        reason: "invalid_map",
        pointer: pointerOf(tabPointer, "boundary"),
        detail: "boundary_cut_mismatch",
        tabId: expected.tabId,
      };
    if (boundarySeq !== sourceSeq + 1)
      return {
        ok: false,
        reason: "invalid_map",
        pointer: pointerOf(tabPointer, "boundary"),
        detail: "boundary_must_follow_source_seq",
        tabId: expected.tabId,
      };
    if (expected.sourceText !== undefined) {
      const text = sourceTextOfConversionTab(value, expected.tabId);
      if (text === null || text !== expected.sourceText)
        return {
          ok: false,
          reason: "invalid_map",
          pointer: pointerOf(tabPointer, "source"),
          detail: "source_bytes_mismatch",
          tabId: expected.tabId,
        };
      const bytes = utf8.encode(expected.sourceText);
      if (tab.source.sha256 !== sha256Hex(bytes) || tab.source.byteLength !== bytes.length)
        return {
          ok: false,
          reason: "invalid_map",
          pointer: pointerOf(tabPointer, "source"),
          detail: "source_digest_mismatch",
          tabId: expected.tabId,
        };
    }
    if (expected.blockIds !== undefined) {
      const legacyIds = Object.keys(tab.legacy.bToN).sort();
      const wanted = [...expected.blockIds].sort();
      if (legacyIds.length !== wanted.length || legacyIds.some((id, index) => id !== wanted[index]))
        return {
          ok: false,
          reason: "invalid_map",
          pointer: pointerOf(tabPointer, "legacy/bToN"),
          detail: "legacy_blocks_mismatch",
          tabId: expected.tabId,
        };
    }
    if (expected.state !== undefined) {
      const nodeIds = nodeIdsOfState(expected.state);
      for (const [blockId, nodeId] of Object.entries(tab.legacy.bToN)) {
        if (!nodeIds.has(nodeId))
          return {
            ok: false,
            reason: "invalid_map",
            pointer: pointerOf(pointerOf(tabPointer, "legacy/bToN"), blockId),
            detail: "mapped_node_missing",
            tabId: expected.tabId,
          };
      }
    }
  }
  return { ok: true, map: value };
}

type DraftRow = {
  tabId: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  anchors: unknown;
  anchorMap: unknown;
  protectedNodes: unknown;
  provenance: unknown;
};

type TabRow = {
  tabId: string;
  name: string;
  position: number;
  publishedSeq: number;
  currentRevisionId: string | null;
};

type BlockRow = {
  tabId: string;
  blockId: string;
  kind: string;
  ordinal: number;
  line: number;
  endLine: number;
};

type CommentRow = { id: string; tabId: string | null; anchor: unknown; resolvedAt: Date | null };

const v1TextOfDraft = (draft: DraftRow): string | null => {
  if (draft.formatVersion !== 1) return null;
  const parsed = readVersionedDocument(draft.state, { tabId: draft.tabId, formatVersion: 1 });
  return parsed.ok && parsed.value.formatVersion === 1 ? parsed.value.text : null;
};

const blocksForTab = (
  text: string,
  rows: readonly BlockRow[],
  tabId: string,
): { ok: true; blocks: Array<{ id: string; kind: string; content: string }> } | DocV2CutFailure => {
  const parsed = documentBlocks(text);
  const byLine = new Map<number, BlockRow>();
  for (const row of rows) byLine.set(row.line, row);
  const blocks: Array<{ id: string; kind: string; content: string }> = [];
  for (const block of parsed) {
    const row = byLine.get(block.line);
    if (row === undefined || row.kind !== block.kind)
      return failure("validation", "blocks_missing", {
        tabId,
        pointer: `/blocks/${block.line}`,
        detail: `no indexed block for line ${block.line}`,
      });
    blocks.push({ id: row.blockId, kind: row.kind, content: block.content });
  }
  return { ok: true, blocks };
};

const commentTabOf = (row: CommentRow): string => (row.tabId === null ? "main" : row.tabId);

const convertCommentAnchor = (
  row: CommentRow,
  anchor: unknown,
  tabId: string,
  map: DocV2ConversionMap,
  state: DocV2State,
  textByTab: ReadonlyMap<string, string>,
  blockRowsByTab: ReadonlyMap<string, readonly BlockRow[]>,
): { ok: true; commentAnchor: DocV2CommentAnchor; docAnchor: DocV2Anchor } | DocV2CutFailure => {
  if (isRecord(anchor) && anchor.kind === "doc-v2") {
    const validated = validateDocV2CommentAnchor(state, { ...anchor, tabId });
    if (!validated.ok)
      return failure("validation", "anchor_unmappable", {
        tabId,
        pointer: `/comments/${row.id}`,
        detail: validated.reason,
      });
    const docAnchor: DocV2Anchor = {
      id: row.id,
      type: "comment",
      tabId,
      target: docV2AnchorTargetOf(validated.value),
      ...(row.resolvedAt === null ? {} : { resolved: true }),
    };
    return { ok: true, commentAnchor: validated.value, docAnchor };
  }
  if (!isRecord(anchor) || anchor.kind !== "block")
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: "unsupported_v1_anchor_kind",
    });
  const blockId = anchor.blockId;
  const offset = anchor.offset;
  const quotedText = anchor.quotedText;
  if (typeof blockId !== "string" || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: "invalid_block_anchor",
    });
  if (typeof quotedText !== "string" || quotedText.length === 0)
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: "invalid_block_anchor_quote",
    });
  const tabMap = map.tabs[tabId];
  const nodeId = tabMap?.legacy.bToN[blockId];
  if (nodeId === undefined || tabMap === undefined)
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: "legacy_block_not_mapped",
    });
  const text = textByTab.get(tabId);
  const rows = blockRowsByTab.get(tabId) ?? [];
  const blockRow = rows.find((candidate) => candidate.blockId === blockId);
  const lines = text === undefined ? [] : text.split("\n");
  const blockContent =
    blockRow === undefined
      ? null
      : lines.slice(Math.max(0, blockRow.line - 1), Math.max(blockRow.line, blockRow.endLine)).join("\n");
  if (blockContent === null || blockContent.slice(offset, offset + quotedText.length) !== quotedText)
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: "block_anchor_mismatch",
    });
  const node = findNodeById(state, nodeId);
  const nodeText = node === null ? "" : commentNodeText(node);
  let candidate: Record<string, unknown>;
  if (nodeText.slice(offset, offset + quotedText.length) === quotedText && offset < offset + quotedText.length) {
    candidate = {
      kind: "doc-v2",
      tabId,
      nodeId,
      targetKind: "text",
      start: offset,
      end: offset + quotedText.length,
      quotedText,
    };
    const asText = validateDocV2CommentAnchor(state, candidate);
    if (!asText.ok) {
      candidate = { kind: "doc-v2", tabId, nodeId, targetKind: "block", quotedText };
    } else {
      const docAnchor: DocV2Anchor = {
        id: row.id,
        type: "comment",
        tabId,
        target: docV2AnchorTargetOf(asText.value),
        ...(row.resolvedAt === null ? {} : { resolved: true }),
      };
      return { ok: true, commentAnchor: asText.value, docAnchor };
    }
  } else {
    candidate = { kind: "doc-v2", tabId, nodeId, targetKind: "block", quotedText };
  }
  const validated = validateDocV2CommentAnchor(state, candidate);
  if (!validated.ok)
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: validated.reason,
    });
  return {
    ok: true,
    commentAnchor: validated.value,
    docAnchor: {
      id: row.id,
      type: "comment",
      tabId,
      target: docV2AnchorTargetOf(validated.value),
      ...(row.resolvedAt === null ? {} : { resolved: true }),
    },
  };
};

type AnyDocNode = { type?: unknown; text?: unknown; attrs?: Record<string, unknown>; content?: unknown[] };

const findNodeById = (state: DocV2State, nodeId: string): AnyDocNode | null => {
  const visit = (node: unknown): AnyDocNode | null => {
    if (!isRecord(node)) return null;
    const attrs = node.attrs;
    if (isRecord(attrs) && attrs.nodeId === nodeId) return node as AnyDocNode;
    if (!Array.isArray(node.content)) return null;
    for (const child of node.content) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(state.doc);
};

const commentNodeText = (node: unknown): string => {
  if (!isRecord(node)) return "";
  if (typeof node.text === "string") return node.text;
  if (Array.isArray(node.content)) return node.content.map((child) => commentNodeText(child)).join("");
  return "";
};

const reverseCommentAnchor = (
  row: CommentRow,
  anchor: unknown,
  tabId: string,
  map: DocV2ConversionMap,
  blockRowsByTab: ReadonlyMap<string, readonly BlockRow[]>,
  textByTab: ReadonlyMap<string, string>,
): { ok: true; anchor: Record<string, unknown> } | DocV2CutFailure => {
  if (isRecord(anchor) && anchor.kind === "block") return { ok: true, anchor: anchor as Record<string, unknown> };
  if (!isRecord(anchor) || anchor.kind !== "doc-v2" || typeof anchor.nodeId !== "string")
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: "unsupported_v2_anchor_kind",
    });
  const tabMap = map.tabs[tabId];
  const blockId = tabMap?.legacy.nToB[anchor.nodeId];
  if (blockId === undefined)
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: "v2_node_not_mapped",
    });
  const quotedText = typeof anchor.quotedText === "string" ? anchor.quotedText : "";
  const rowBlock = (blockRowsByTab.get(tabId) ?? []).find((candidate) => candidate.blockId === blockId);
  const lines = (textByTab.get(tabId) ?? "").split("\n");
  const blockContent =
    rowBlock === undefined
      ? null
      : lines.slice(Math.max(0, rowBlock.line - 1), Math.max(rowBlock.line, rowBlock.endLine)).join("\n");
  if (blockContent === null || quotedText.length === 0)
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: "block_anchor_restore_failed",
    });
  const offset =
    Number.isSafeInteger(anchor.start) && typeof anchor.start === "number"
      ? anchor.start
      : blockContent.indexOf(quotedText);
  let resolvedOffset = offset;
  if (resolvedOffset < 0 || blockContent.slice(resolvedOffset, resolvedOffset + quotedText.length) !== quotedText) {
    resolvedOffset = blockContent.indexOf(quotedText);
  }
  if (resolvedOffset < 0 || blockContent.slice(resolvedOffset, resolvedOffset + quotedText.length) !== quotedText)
    return failure("validation", "anchor_unmappable", {
      tabId,
      pointer: `/comments/${row.id}`,
      detail: "quoted_text_not_found_in_block",
    });
  return { ok: true, anchor: { kind: "block", blockId, offset: resolvedOffset, quotedText } };
};

const parseDraftRows = (rows: readonly Record<string, unknown>[]): DraftRow[] =>
  rows.map((row) => ({
    tabId: String(row.tabId),
    seq: Number(row.seq),
    formatVersion: Number(row.formatVersion),
    state: row.state,
    anchors: row.anchors,
    anchorMap: row.anchorMap,
    protectedNodes: row.protectedNodes,
    provenance: row.provenance,
  }));

const parseTabRows = (rows: readonly Record<string, unknown>[]): TabRow[] =>
  rows.map((row) => ({
    tabId: String(row.tabId),
    name: String(row.name),
    position: Number(row.position),
    publishedSeq: Number(row.publishedSeq),
    currentRevisionId: row.currentRevisionId === null ? null : String(row.currentRevisionId),
  }));

const storedKeys = (keys: string[]): string[] => keys;

const cleanupStored = async (artifactStore: ArtifactStore, keys: readonly string[]): Promise<void> => {
  for (const key of storedKeys([...keys])) await artifactStore.deleteRevision(key).catch(() => undefined);
};

export async function cutDocV2V1Conversion(input: DocV2CutInput): Promise<DocV2CutResult> {
  if (!isRecord(input)) return failure("validation", "invalid_arguments");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return failure("validation", "artifact_id_required");
  if (!isRecord(input.actor) || typeof input.actor.authorId !== "string" || input.actor.authorId.length === 0)
    return failure("validation", "actor_required");
  if (typeof input.database?.pool?.connect !== "function") return failure("validation", "database_required");
  if (typeof input.artifactStore?.putRevisionAtKey !== "function")
    return failure("validation", "artifact_store_required");
  const now = input.now ?? new Date();
  const uploaded: string[] = [];
  const client = await input.database.pool.connect();
  let committed = false;
  let mapped: DocV2ConversionMap | null = null;
  let replayValue: DocV2CutValue | null = null;
  try {
    await client.query("begin");
    const artifactRows = await client.query<{
      id: string;
      kind: string;
      publishedSeq: number;
      currentRevisionId: string | null;
      observedSizeBytes: number | null;
    }>(
      `select "id", "kind", "publishedSeq", "currentRevisionId", "observedSizeBytes"
       from artifacts where "id" = $1 and "deletedAt" is null for update`,
      [input.artifactId],
    );
    const artifact = artifactRows.rows[0];
    if (artifact === undefined) {
      await client.query("rollback");
      return failure("not_found", "artifact_not_found");
    }
    if (artifact.kind !== "markdown") {
      await client.query("rollback");
      return failure("validation", "unsupported_artifact_kind", { detail: artifact.kind });
    }
    const tabRows = parseTabRows(
      (
        await client.query<Record<string, unknown>>(
          `select "tabId", "name", "position", "publishedSeq", "currentRevisionId"
           from "documentTabs" where "artifactId" = $1
           order by "position" asc, "tabId" asc for update`,
          [input.artifactId],
        )
      ).rows,
    );
    if (tabRows.length === 0) {
      await client.query("rollback");
      return failure("validation", "tabs_required");
    }
    const tabIds = tabRows.map((tab) => tab.tabId);
    const draftRows = parseDraftRows(
      (
        await client.query<Record<string, unknown>>(
          `select "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes", "provenance"
           from "documentDrafts" where "artifactId" = $1 and "tabId" = any($2::text[])
           order by "tabId" asc for update`,
          [input.artifactId, tabIds],
        )
      ).rows,
    );
    const draftByTab = new Map(draftRows.map((draft) => [draft.tabId, draft] as const));
    for (const tabId of tabIds) {
      if (!draftByTab.has(tabId)) {
        await client.query("rollback");
        return failure("not_found", "draft_not_found", { tabId });
      }
    }
    if (input.expected !== undefined) {
      for (const tab of tabRows) {
        const expected = input.expected[tab.tabId];
        const draft = draftByTab.get(tab.tabId);
        if (
          expected !== undefined &&
          draft !== undefined &&
          (draft.seq !== expected.seq || draft.formatVersion !== expected.formatVersion)
        ) {
          await client.query("rollback");
          return failure("concurrent_edit", "draft_changed_before_cut", {
            tabId: tab.tabId,
            currentSeq: draft.seq,
          });
        }
      }
    }
    const mapRows = await client.query<{ map: unknown }>(
      `select "map" from "documentConversionMaps" where "artifactId" = $1 for update`,
      [input.artifactId],
    );
    const existingMapRaw = mapRows.rows[0]?.map;
    if (existingMapRaw !== undefined) {
      const validatedExisting = validateDocV2ConversionMap(existingMapRaw);
      if (!validatedExisting.ok) {
        await client.query("rollback");
        return failure("conflict", "map_conflict", { detail: "existing_map_invalid" });
      }
      const existing = validatedExisting.value;
      const expectation: MapExpectation[] = [];
      for (const tab of tabRows) {
        const draft = draftByTab.get(tab.tabId);
        const tabMap = existing.tabs[tab.tabId];
        if (draft === undefined || tabMap === undefined || draft.formatVersion !== 2) {
          await client.query("rollback");
          return failure("conflict", "map_conflict", {
            detail: "conversion_map_exists_without_v2_cut",
            tabId: tab.tabId,
          });
        }
        const sourceSeq = tabMap.boundary.sourceSeq;
        const boundarySeq = tabMap.boundary.boundarySeq;
        if (sourceSeq === null || boundarySeq === null) {
          await client.query("rollback");
          return failure("conflict", "map_conflict", { detail: "existing_map_missing_boundary", tabId: tab.tabId });
        }
        expectation.push({
          tabId: tab.tabId,
          sourceSeq,
          boundarySeq,
          ...(typeof sourceTextOfConversionTab(existing, tab.tabId) === "string"
            ? { sourceText: sourceTextOfConversionTab(existing, tab.tabId) as string }
            : {}),
        });
      }
      const revalidated = validateDocV2ConversionCutMap(existing, input.artifactId, expectation);
      if (!revalidated.ok) {
        await client.query("rollback");
        return failure("conflict", "map_conflict", { detail: revalidated.reason, pointer: revalidated.pointer });
      }
      const tabsValue: DocV2CutTab[] = [];
      for (const tab of tabRows) {
        const draft = draftByTab.get(tab.tabId) as DraftRow;
        const tabMap = existing.tabs[tab.tabId] as DocV2ConversionTabRecord;
        const boundarySeq = tabMap.boundary.boundarySeq as number;
        if (draft.seq !== boundarySeq) {
          await client.query("rollback");
          return failure("conflict", "map_conflict", { detail: "draft_not_at_conversion_boundary", tabId: tab.tabId });
        }
        const parsed = readVersionedDocument(draft.state, { tabId: tab.tabId, formatVersion: 2 });
        if (!parsed.ok || parsed.value.formatVersion !== 2) {
          await client.query("rollback");
          return failure("conflict", "map_conflict", { detail: "v2_draft_state_invalid", tabId: tab.tabId });
        }
        const validatedState = validateDocV2State(parsed.value, { tabId: tab.tabId });
        if (!validatedState.ok) {
          await client.query("rollback");
          return failure("conflict", "map_conflict", { detail: validatedState.error.reason, tabId: tab.tabId });
        }
        const revRows = await client.query<{
          id: string;
          revision: number;
          storageKey: string;
          sizeBytes: number;
          sha256: string;
          formatVersion: number;
          seqTo: number;
        }>(
          `select "id", "revision", "storageKey", "sizeBytes", "sha256", "formatVersion", "seqTo"
           from "artifactRevisions"
           where "artifactId" = $1 and "tabId" = $2 and "formatVersion" = 2 and "seqTo" = $3
           order by "revision" desc limit 1`,
          [input.artifactId, tab.tabId, boundarySeq],
        );
        const rev = revRows.rows[0];
        if (rev === undefined) {
          await client.query("rollback");
          return failure("error", "boundary_revision_missing", { tabId: tab.tabId });
        }
        const bytes = canonicalDocV2Bytes(validatedState.value);
        tabsValue.push({
          tabId: tab.tabId,
          sourceSeq: tabMap.boundary.sourceSeq as number,
          boundarySeq,
          sourceSha256: tabMap.source.sha256,
          stateSha256: sha256Hex(bytes),
          stateDigest: sha256Hex(bytes),
          revisionId: rev.id,
          revisionNumber: rev.revision,
          storageKey: rev.storageKey,
          sizeBytes: rev.sizeBytes,
        });
      }
      replayValue = { artifactId: input.artifactId, status: "replayed", tabs: tabsValue, map: existing };
      await client.query("rollback");
      return { ok: true, value: replayValue };
    }
    for (const draft of draftRows) {
      if (draft.formatVersion !== 1) {
        await client.query("rollback");
        return failure("validation", "unsupported_draft_format", {
          tabId: draft.tabId,
          detail: String(draft.formatVersion),
        });
      }
    }
    const blockRowsRaw = (
      await client.query<BlockRow>(
        `select "tabId", "blockId", "kind", "ordinal", "line", "endLine"
         from "documentBlocks"
         where "artifactId" = $1 and "tabId" = any($2::text[]) and "deletedAt" is null
         order by "tabId" asc, "ordinal" asc`,
        [input.artifactId, tabIds],
      )
    ).rows;
    const blockRowsByTab = new Map<string, BlockRow[]>();
    for (const row of blockRowsRaw) {
      const list = blockRowsByTab.get(row.tabId) ?? [];
      list.push(row);
      blockRowsByTab.set(row.tabId, list);
    }
    const convertedByTab = new Map<
      string,
      {
        sourceSeq: number;
        boundarySeq: number;
        sourceText: string;
        blocks: BlockRow[];
        state: DocV2State;
        tabMap: DocV2ConversionTabRecord;
      }
    >();
    const textByTab = new Map<string, string>();
    for (const tab of tabRows) {
      const draft = draftByTab.get(tab.tabId) as DraftRow;
      const text = v1TextOfDraft(draft);
      if (text === null) {
        await client.query("rollback");
        return failure("validation", "invalid_v1_draft", { tabId: tab.tabId });
      }
      const blockRows = blockRowsByTab.get(tab.tabId) ?? [];
      const built = blocksForTab(text, blockRows, tab.tabId);
      if (!built.ok) {
        await client.query("rollback");
        return built;
      }
      const sourceSeq = draft.seq;
      const boundarySeq = sourceSeq + 1;
      const sourceBytes = utf8.encode(text);
      const converted = convertGfmMarkdownToDocV2(
        {
          artifactId: input.artifactId,
          tabId: tab.tabId,
          document: { formatVersion: 1, text },
          blocks: built.blocks,
          sourceBytes,
          sourceSeq,
          boundarySeq,
        },
        {},
      );
      if (!converted.ok) {
        await client.query("rollback");
        const inner = converted.error;
        return failure("validation", inner.reason, {
          ...(inner.tabId === undefined ? { tabId: tab.tabId } : { tabId: inner.tabId }),
          pointer: inner.pointer,
          ...(inner.detail === undefined ? {} : { detail: JSON.stringify(inner.detail) }),
        });
      }
      if (converted.value.boundary.sourceSeq !== sourceSeq || converted.value.boundary.boundarySeq !== boundarySeq) {
        await client.query("rollback");
        return failure("validation", "premature_conversion_map", {
          tabId: tab.tabId,
          pointer: `/tabs/${tab.tabId}/boundary`,
          detail: "explicit_boundary_seq_required",
        });
      }
      const validatedState = validateDocV2State(converted.value.state, { tabId: tab.tabId });
      if (!validatedState.ok) {
        await client.query("rollback");
        return failure("validation", "conversion_state_invalid", {
          tabId: tab.tabId,
          detail: validatedState.error.reason,
        });
      }
      const tabMap = converted.value.map.tabs[tab.tabId];
      if (tabMap === undefined) {
        await client.query("rollback");
        return failure("validation", "invalid_map", { tabId: tab.tabId });
      }
      convertedByTab.set(tab.tabId, {
        sourceSeq,
        boundarySeq,
        sourceText: text,
        blocks: blockRows,
        state: validatedState.value,
        tabMap,
      });
      textByTab.set(tab.tabId, text);
    }
    const tabsMap: Record<string, DocV2ConversionTabRecord> = {};
    for (const tabId of [...convertedByTab.keys()].sort())
      tabsMap[tabId] = (convertedByTab.get(tabId) as { tabMap: DocV2ConversionTabRecord }).tabMap;
    const combinedMap: DocV2ConversionMap = {
      formatVersion: 1,
      kind: "doc-v2-conversion-map",
      schemaVersion: 1,
      artifactId: input.artifactId,
      tabs: tabsMap,
    };
    const expected: MapExpectation[] = tabRows.map((tab) => {
      const converted = convertedByTab.get(tab.tabId) as {
        sourceSeq: number;
        boundarySeq: number;
        sourceText: string;
        blocks: BlockRow[];
        state: DocV2State;
      };
      return {
        tabId: tab.tabId,
        sourceSeq: converted.sourceSeq,
        boundarySeq: converted.boundarySeq,
        sourceText: converted.sourceText,
        state: converted.state,
        blockIds: converted.blocks.map((block) => block.blockId),
      };
    });
    const validatedMap = validateDocV2ConversionCutMap(combinedMap, input.artifactId, expected);
    if (!validatedMap.ok) {
      await client.query("rollback");
      return failure("validation", validatedMap.reason, {
        pointer: validatedMap.pointer,
        ...(validatedMap.detail === undefined ? {} : { detail: validatedMap.detail }),
        ...(validatedMap.tabId === undefined ? {} : { tabId: validatedMap.tabId }),
      });
    }
    mapped = validatedMap.map;
    const commentRows = (
      await client.query<{ id: string; tabId: string | null; anchor: unknown; resolvedAt: Date | null }>(
        `select "id", "tabId", "anchor", "resolvedAt"
         from "artifactComments"
         where "artifactId" = $1 and "parentId" is null and "anchor" is not null
         order by "id" asc`,
        [input.artifactId],
      )
    ).rows;
    const commentUpdates: Array<{ id: string; anchor: DocV2CommentAnchor; docAnchor: DocV2Anchor; tabId: string }> = [];
    for (const row of commentRows) {
      const tabId = commentTabOf(row);
      const converted = convertedByTab.get(tabId);
      if (converted === undefined)
        return failure("validation", "anchor_unmappable", {
          tabId,
          pointer: `/comments/${row.id}`,
          detail: "comment_tab_not_converted",
        });
      const convertedAnchor = convertCommentAnchor(
        row,
        row.anchor,
        tabId,
        mapped,
        converted.state,
        textByTab,
        blockRowsByTab,
      );
      if (!convertedAnchor.ok) {
        await client.query("rollback");
        return convertedAnchor;
      }
      commentUpdates.push({
        id: row.id,
        anchor: convertedAnchor.commentAnchor,
        docAnchor: convertedAnchor.docAnchor,
        tabId,
      });
    }
    const anchorsByTab = new Map<string, DocV2Anchor[]>();
    for (const update of commentUpdates) {
      const list = anchorsByTab.get(update.tabId) ?? [];
      list.push(update.docAnchor);
      anchorsByTab.set(update.tabId, list);
    }
    const anchorStateByTab = new Map<
      string,
      { anchors: DocV2Anchor[]; anchorMap: Record<string, string[]>; protectedNodes: string[] }
    >();
    for (const tab of tabRows) {
      const converted = convertedByTab.get(tab.tabId) as { state: DocV2State; tabMap: DocV2ConversionTabRecord };
      const anchors = anchorsByTab.get(tab.tabId) ?? [];
      let validatedAnchors: DocV2Anchor[];
      try {
        validatedAnchors = validateAnchors(anchors, converted.state, { tabId: tab.tabId });
      } catch (error) {
        await client.query("rollback");
        return failure("validation", "anchor_unmappable", {
          tabId: tab.tabId,
          detail: error instanceof Error ? error.message : "invalid_anchor",
        });
      }
      const protectedNodes: string[] = [];
      const draft = draftByTab.get(tab.tabId) as DraftRow;
      if (Array.isArray(draft.protectedNodes)) {
        for (const raw of draft.protectedNodes) {
          if (typeof raw !== "string") continue;
          const nodeId = converted.tabMap.legacy.bToN[raw];
          if (nodeId === undefined) {
            await client.query("rollback");
            return failure("validation", "protected_node_unmappable", { tabId: tab.tabId, detail: raw });
          }
          protectedNodes.push(nodeId);
        }
      }
      anchorStateByTab.set(tab.tabId, {
        anchors: validatedAnchors,
        anchorMap: buildAnchorMap(validatedAnchors) as Record<string, string[]>,
        protectedNodes: [...new Set(protectedNodes)].sort(),
      });
    }
    const preparedTabs: Array<{
      tab: TabRow;
      sourceSeq: number;
      boundarySeq: number;
      state: DocV2State;
      bytes: Uint8Array;
      sha256: string;
      storageKey: string;
      sizeBytes: number;
      revisionId: string;
      revisionNumber: number;
      anchors: DocV2Anchor[];
      anchorMap: Record<string, string[]>;
      protectedNodes: string[];
    }> = [];
    for (const tab of tabRows) {
      const converted = convertedByTab.get(tab.tabId) as { sourceSeq: number; boundarySeq: number; state: DocV2State };
      const bytes = canonicalDocV2Bytes(converted.state);
      const sha256 = sha256Hex(bytes);
      const storageKey = newRevisionStorageKey();
      const stored = await input.artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
      if (!stored.ok) {
        await client.query("rollback");
        await cleanupStored(input.artifactStore, uploaded);
        return failure("storage", stored.reason, { tabId: tab.tabId });
      }
      uploaded.push(storageKey);
      const maxRevRows = await client.query<{ max: number }>(
        `select coalesce(max("revision"), 0)::int as max from "artifactRevisions" where "artifactId" = $1 and "tabId" = $2`,
        [input.artifactId, tab.tabId],
      );
      const revisionNumber = Number(maxRevRows.rows[0]?.max ?? 0) + 1;
      const anchorState = anchorStateByTab.get(tab.tabId) as {
        anchors: DocV2Anchor[];
        anchorMap: Record<string, string[]>;
        protectedNodes: string[];
      };
      preparedTabs.push({
        tab,
        sourceSeq: converted.sourceSeq,
        boundarySeq: converted.boundarySeq,
        state: converted.state,
        bytes,
        sha256,
        storageKey,
        sizeBytes: stored.value.sizeBytes,
        revisionId: randomUUID(),
        revisionNumber,
        anchors: anchorState.anchors,
        anchorMap: anchorState.anchorMap,
        protectedNodes: anchorState.protectedNodes,
      });
    }
    await input.steps?.beforeCommit?.();
    await client.query(
      `insert into "documentConversionMaps"
        ("artifactId", "formatVersion", "kind", "schemaVersion", "map", "createdAt", "updatedAt")
       values ($1, 1, 'doc-v2-conversion-map', 1, $2::jsonb, $3, $3)`,
      [input.artifactId, JSON.stringify(mapped), now],
    );
    for (const prepared of preparedTabs) {
      const updated = await client.query(
        `update "documentDrafts"
         set "seq" = $4, "formatVersion" = 2, "state" = $5::jsonb, "anchors" = $6::jsonb, "anchorMap" = $7::jsonb,
             "protectedNodes" = $8::jsonb, "provenance" = $9::jsonb, "updatedByUserId" = $10, "updatedAt" = $11
         where "artifactId" = $1 and "tabId" = $2 and "seq" = $3 and "formatVersion" = 1
         returning "tabId"`,
        [
          input.artifactId,
          prepared.tab.tabId,
          prepared.sourceSeq,
          prepared.boundarySeq,
          JSON.stringify(prepared.state),
          JSON.stringify(prepared.anchors),
          JSON.stringify(prepared.anchorMap),
          JSON.stringify(prepared.protectedNodes),
          JSON.stringify(emptyDocV2Provenance()),
          input.actor.authorKind === "agent" ? null : input.actor.authorId,
          now,
        ],
      );
      if (updated.rowCount !== 1) throw new Error("draft_changed_during_cut");
      await client.query(
        `insert into "artifactRevisions"
          ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey", "blockIndex", "createdAt")
         values ($1, $2, $3, $4, 2, $5, $5, $6, $7, $8, null, $9)`,
        [
          prepared.revisionId,
          input.artifactId,
          prepared.tab.tabId,
          prepared.revisionNumber,
          prepared.boundarySeq,
          prepared.sizeBytes,
          prepared.sha256,
          prepared.storageKey,
          now,
        ],
      );
      await client.query(
        `update "documentTabs" set "publishedSeq" = $3, "currentRevisionId" = $4
         where "artifactId" = $1 and "tabId" = $2`,
        [input.artifactId, prepared.tab.tabId, prepared.boundarySeq, prepared.revisionId],
      );
      if (prepared.tab.tabId === "main") {
        await client.query(
          `update artifacts set "currentRevisionId" = $2, "publishedSeq" = $3, "observedSizeBytes" = $4, "updatedAt" = $5
           where "id" = $1`,
          [input.artifactId, prepared.revisionId, prepared.boundarySeq, prepared.sizeBytes, now],
        );
      }
    }
    for (const update of commentUpdates) {
      await client.query(`update "artifactComments" set "anchor" = $2::jsonb, "updatedAt" = $3 where "id" = $1`, [
        update.id,
        JSON.stringify(update.anchor),
        now,
      ]);
    }
    await client.query("commit");
    committed = true;
    const tabsValue = preparedTabs.map((prepared) => ({
      tabId: prepared.tab.tabId,
      sourceSeq: prepared.sourceSeq,
      boundarySeq: prepared.boundarySeq,
      sourceSha256: (mapped as DocV2ConversionMap).tabs[prepared.tab.tabId]?.source.sha256 ?? "",
      stateSha256: sha256Hex(canonicalDocV2Bytes(prepared.state)),
      stateDigest: sha256Hex(canonicalDocV2Bytes(prepared.state)),
      revisionId: prepared.revisionId,
      revisionNumber: prepared.revisionNumber,
      storageKey: prepared.storageKey,
      sizeBytes: prepared.sizeBytes,
    }));
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        status: "cut",
        tabs: tabsValue,
        map: mapped as DocV2ConversionMap,
      },
    };
  } catch (error) {
    if (!committed) {
      await client.query("rollback").catch(() => undefined);
      await cleanupStored(input.artifactStore, uploaded);
    }
    return failure("error", "conversion_cut_failed", {
      detail: error instanceof Error ? error.message : "unknown_error",
    });
  } finally {
    client.release();
  }
}

export function canonicalConversionMapDigest(map: DocV2ConversionMap): string {
  return sha256Hex(utf8.encode(canonicalDocV2ConversionMap(map)));
}

export async function rollbackDocV2V1Conversion(input: DocV2RollbackInput): Promise<DocV2RollbackResult> {
  if (!isRecord(input)) return failure("validation", "invalid_arguments");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return failure("validation", "artifact_id_required");
  if (!isRecord(input.actor) || typeof input.actor.authorId !== "string" || input.actor.authorId.length === 0)
    return failure("validation", "actor_required");
  if (typeof input.database?.pool?.connect !== "function") return failure("validation", "database_required");
  if (typeof input.artifactStore?.putRevisionAtKey !== "function")
    return failure("validation", "artifact_store_required");
  const now = input.now ?? new Date();
  const uploaded: string[] = [];
  const client = await input.database.pool.connect();
  let committed = false;
  try {
    await client.query("begin");
    const artifactRows = await client.query<{ id: string; kind: string }>(
      `select "id", "kind" from artifacts where "id" = $1 and "deletedAt" is null for update`,
      [input.artifactId],
    );
    if (artifactRows.rows[0] === undefined) {
      await client.query("rollback");
      return failure("not_found", "artifact_not_found");
    }
    const tabRows = parseTabRows(
      (
        await client.query<Record<string, unknown>>(
          `select "tabId", "name", "position", "publishedSeq", "currentRevisionId"
           from "documentTabs" where "artifactId" = $1
           order by "position" asc, "tabId" asc for update`,
          [input.artifactId],
        )
      ).rows,
    );
    if (tabRows.length === 0) {
      await client.query("rollback");
      return failure("validation", "tabs_required");
    }
    const tabIds = tabRows.map((tab) => tab.tabId);
    const draftRows = parseDraftRows(
      (
        await client.query<Record<string, unknown>>(
          `select "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes", "provenance"
           from "documentDrafts" where "artifactId" = $1 and "tabId" = any($2::text[])
           order by "tabId" asc for update`,
          [input.artifactId, tabIds],
        )
      ).rows,
    );
    const draftByTab = new Map(draftRows.map((draft) => [draft.tabId, draft] as const));
    for (const tabId of tabIds) {
      if (!draftByTab.has(tabId)) {
        await client.query("rollback");
        return failure("not_found", "draft_not_found", { tabId });
      }
    }
    const mapRows = await client.query<{ map: unknown }>(
      `select "map" from "documentConversionMaps" where "artifactId" = $1 for update`,
      [input.artifactId],
    );
    const mapRaw = mapRows.rows[0]?.map;
    if (mapRaw === undefined) {
      await client.query("rollback");
      return failure("not_found", "conversion_map_not_found");
    }
    const validatedMap = validateDocV2ConversionMap(mapRaw);
    if (!validatedMap.ok) {
      await client.query("rollback");
      return failure("validation", validatedMap.error.reason, { pointer: validatedMap.error.pointer });
    }
    const map = validatedMap.value;
    if (map.artifactId !== input.artifactId) {
      await client.query("rollback");
      return failure("validation", "invalid_map", { pointer: "/artifactId", detail: "artifact_id_mismatch" });
    }
    const expectations: MapExpectation[] = [];
    for (const tab of tabRows) {
      const tabMap = map.tabs[tab.tabId];
      if (tabMap === undefined) {
        await client.query("rollback");
        return failure("validation", "invalid_map", {
          pointer: `/tabs/${tab.tabId}`,
          detail: "missing_converted_tab",
          tabId: tab.tabId,
        });
      }
      if (tabMap.boundary.sourceSeq === null || tabMap.boundary.boundarySeq === null) {
        await client.query("rollback");
        return failure("validation", "premature_conversion_map", {
          tabId: tab.tabId,
          pointer: `/tabs/${tab.tabId}/boundary`,
        });
      }
      expectations.push({
        tabId: tab.tabId,
        sourceSeq: tabMap.boundary.sourceSeq,
        boundarySeq: tabMap.boundary.boundarySeq,
        ...(typeof sourceTextOfConversionTab(map, tab.tabId) === "string"
          ? { sourceText: sourceTextOfConversionTab(map, tab.tabId) as string }
          : {}),
      });
    }
    for (const tabId of Object.keys(map.tabs)) {
      if (!tabIds.includes(tabId)) {
        await client.query("rollback");
        return failure("validation", "invalid_map", {
          pointer: `/tabs/${tabId}`,
          detail: "unknown_document_tab",
          tabId,
        });
      }
    }
    const mapCheck = validateDocV2ConversionCutMap(map, input.artifactId, expectations);
    if (!mapCheck.ok) {
      await client.query("rollback");
      return failure("validation", mapCheck.reason, {
        pointer: mapCheck.pointer,
        ...(mapCheck.tabId === undefined ? {} : { tabId: mapCheck.tabId }),
      });
    }
    const blockRowsRaw = (
      await client.query<BlockRow>(
        `select "tabId", "blockId", "kind", "ordinal", "line", "endLine"
         from "documentBlocks"
         where "artifactId" = $1 and "tabId" = any($2::text[]) and "deletedAt" is null
         order by "tabId" asc, "ordinal" asc`,
        [input.artifactId, tabIds],
      )
    ).rows;
    const blockRowsByTab = new Map<string, BlockRow[]>();
    for (const row of blockRowsRaw) {
      const list = blockRowsByTab.get(row.tabId) ?? [];
      list.push(row);
      blockRowsByTab.set(row.tabId, list);
    }
    const textByTab = new Map<string, string>();
    for (const tab of tabRows) {
      const text = sourceTextOfConversionTab(map, tab.tabId);
      if (text === null) {
        await client.query("rollback");
        return failure("validation", "invalid_map", { pointer: `/tabs/${tab.tabId}/source`, tabId: tab.tabId });
      }
      textByTab.set(tab.tabId, text);
    }
    const allV1 = tabRows.every((tab) => draftByTab.get(tab.tabId)?.formatVersion === 1);
    if (allV1) {
      const tabsValue: DocV2RollbackValue["tabs"] = [];
      for (const tab of tabRows) {
        const tabMap = map.tabs[tab.tabId] as DocV2ConversionTabRecord;
        const boundary = tabMap.boundary.boundarySeq as number;
        const revRows = await client.query<{
          id: string;
          revision: number;
          storageKey: string;
          sizeBytes: number;
          sha256: string;
          seqTo: number;
          seqFrom: number;
        }>(
          `select "id", "revision", "storageKey", "sizeBytes", "sha256", "seqTo", "seqFrom"
           from "artifactRevisions"
           where "artifactId" = $1 and "tabId" = $2 and "formatVersion" = 1 and "seqTo" > $3
           order by "seqTo" desc, "revision" desc limit 1`,
          [input.artifactId, tab.tabId, boundary],
        );
        const rev = revRows.rows[0];
        if (rev === undefined) {
          await client.query("rollback");
          return failure("conflict", "not_converted", { tabId: tab.tabId });
        }
        tabsValue.push({
          tabId: tab.tabId,
          sourceSeq: tabMap.boundary.sourceSeq as number,
          boundarySeq: boundary,
          restoreSeq: rev.seqTo,
          revisionId: rev.id,
          revisionNumber: rev.revision,
          storageKey: rev.storageKey,
          sha256: rev.sha256,
          sizeBytes: rev.sizeBytes,
        });
      }
      await client.query("rollback");
      return {
        ok: true,
        value: { artifactId: input.artifactId, status: "replayed", tabs: tabsValue },
      };
    }
    for (const tab of tabRows) {
      const draft = draftByTab.get(tab.tabId) as DraftRow;
      const tabMap = map.tabs[tab.tabId] as DocV2ConversionTabRecord;
      const boundarySeq = tabMap.boundary.boundarySeq as number;
      if (draft.formatVersion !== 2) {
        await client.query("rollback");
        return failure("validation", "mixed_tab_formats", { tabId: tab.tabId, detail: String(draft.formatVersion) });
      }
      if (draft.seq !== boundarySeq) {
        await client.query("rollback");
        return failure("concurrent_edit", "pending_v2_changes", { tabId: tab.tabId, currentSeq: draft.seq });
      }
    }
    const commentRows = (
      await client.query<{ id: string; tabId: string | null; anchor: unknown; resolvedAt: Date | null }>(
        `select "id", "tabId", "anchor", "resolvedAt"
         from "artifactComments"
         where "artifactId" = $1 and "parentId" is null and "anchor" is not null
         order by "id" asc`,
        [input.artifactId],
      )
    ).rows;
    const commentUpdates: Array<{ id: string; anchor: Record<string, unknown> }> = [];
    for (const row of commentRows) {
      const tabId = commentTabOf(row);
      if (!tabIds.includes(tabId)) {
        await client.query("rollback");
        return failure("validation", "anchor_unmappable", {
          tabId,
          pointer: `/comments/${row.id}`,
          detail: "comment_tab_not_found",
        });
      }
      const converted = reverseCommentAnchor(row, row.anchor, tabId, map, blockRowsByTab, textByTab);
      if (!converted.ok) {
        await client.query("rollback");
        return converted;
      }
      commentUpdates.push({ id: row.id, anchor: converted.anchor });
    }
    const preparedTabs: Array<{
      tab: TabRow;
      sourceSeq: number;
      boundarySeq: number;
      restoreSeq: number;
      revisionId: string;
      revisionNumber: number;
      storageKey: string;
      sha256: string;
      sizeBytes: number;
      blockIndex: Record<string, { line: number; column: number; kind: string }>;
    }> = [];
    for (const tab of tabRows) {
      const tabMap = map.tabs[tab.tabId] as DocV2ConversionTabRecord;
      const boundarySeq = tabMap.boundary.boundarySeq as number;
      const restoreSeq = boundarySeq + 1;
      const text = textByTab.get(tab.tabId) as string;
      const bytes = utf8.encode(text);
      const sha256 = sha256Hex(bytes);
      const storageKey = newRevisionStorageKey();
      const stored = await input.artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
      if (!stored.ok) {
        await client.query("rollback");
        await cleanupStored(input.artifactStore, uploaded);
        return failure("storage", stored.reason, { tabId: tab.tabId });
      }
      uploaded.push(storageKey);
      const maxRevRows = await client.query<{ max: number }>(
        `select coalesce(max("revision"), 0)::int as max from "artifactRevisions" where "artifactId" = $1 and "tabId" = $2`,
        [input.artifactId, tab.tabId],
      );
      const revisionNumber = Number(maxRevRows.rows[0]?.max ?? 0) + 1;
      const blockIndex: Record<string, { line: number; column: number; kind: string }> = {};
      for (const row of blockRowsByTab.get(tab.tabId) ?? []) {
        blockIndex[row.blockId] = { line: row.line, column: 1, kind: row.kind };
      }
      preparedTabs.push({
        tab,
        sourceSeq: tabMap.boundary.sourceSeq as number,
        boundarySeq,
        restoreSeq,
        revisionId: randomUUID(),
        revisionNumber,
        storageKey,
        sha256,
        sizeBytes: stored.value.sizeBytes,
        blockIndex,
      });
    }
    for (const prepared of preparedTabs) {
      const text = textByTab.get(prepared.tab.tabId) as string;
      const restoredState = { formatVersion: 1, text };
      const updated = await client.query(
        `update "documentDrafts"
         set "seq" = $4, "formatVersion" = 1, "state" = $5::jsonb, "anchors" = '[]'::jsonb, "anchorMap" = '{}'::jsonb,
             "provenance" = '{}'::jsonb, "updatedByUserId" = $6, "updatedAt" = $7
         where "artifactId" = $1 and "tabId" = $2 and "seq" = $3 and "formatVersion" = 2
         returning "tabId"`,
        [
          input.artifactId,
          prepared.tab.tabId,
          prepared.boundarySeq,
          prepared.restoreSeq,
          JSON.stringify(restoredState),
          input.actor.authorKind === "agent" ? null : input.actor.authorId,
          now,
        ],
      );
      if (updated.rowCount !== 1) throw new Error("draft_changed_during_rollback");
      await client.query(
        `insert into "artifactRevisions"
          ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey", "blockIndex", "createdAt")
         values ($1, $2, $3, $4, 1, $5, $5, $6, $7, $8, $9::jsonb, $10)`,
        [
          prepared.revisionId,
          input.artifactId,
          prepared.tab.tabId,
          prepared.revisionNumber,
          prepared.restoreSeq,
          prepared.sizeBytes,
          prepared.sha256,
          prepared.storageKey,
          JSON.stringify(prepared.blockIndex),
          now,
        ],
      );
      await client.query(
        `update "documentTabs" set "publishedSeq" = $3, "currentRevisionId" = $4
         where "artifactId" = $1 and "tabId" = $2`,
        [input.artifactId, prepared.tab.tabId, prepared.restoreSeq, prepared.revisionId],
      );
      if (prepared.tab.tabId === "main") {
        await client.query(
          `update artifacts set "currentRevisionId" = $2, "publishedSeq" = $3, "observedSizeBytes" = $4, "updatedAt" = $5
           where "id" = $1`,
          [input.artifactId, prepared.revisionId, prepared.restoreSeq, prepared.sizeBytes, now],
        );
      }
    }
    for (const update of commentUpdates) {
      await client.query(`update "artifactComments" set "anchor" = $2::jsonb, "updatedAt" = $3 where "id" = $1`, [
        update.id,
        JSON.stringify(update.anchor),
        now,
      ]);
    }
    await client.query("commit");
    committed = true;
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        status: "rolled_back",
        tabs: preparedTabs.map((prepared) => ({
          tabId: prepared.tab.tabId,
          sourceSeq: prepared.sourceSeq,
          boundarySeq: prepared.boundarySeq,
          restoreSeq: prepared.restoreSeq,
          revisionId: prepared.revisionId,
          revisionNumber: prepared.revisionNumber,
          storageKey: prepared.storageKey,
          sha256: prepared.sha256,
          sizeBytes: prepared.sizeBytes,
        })),
      },
    };
  } catch (error) {
    if (!committed) {
      await client.query("rollback").catch(() => undefined);
      await cleanupStored(input.artifactStore, uploaded);
    }
    return failure("error", "conversion_rollback_failed", {
      detail: error instanceof Error ? error.message : "unknown_error",
    });
  } finally {
    client.release();
  }
}
