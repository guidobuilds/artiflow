import { and, asc, eq, isNull } from "drizzle-orm";

import {
  artifacts,
  artifactShares,
  documentConversionMaps,
  documentDrafts,
  documentOperations,
  documentTabs,
  documentV2Requests,
} from "./db/artifact-schema.ts";
import type { AppDb, Database } from "./db/client.ts";
import { canonicalJsonValue, type DocV2State } from "@artiflow/domain/doc-v2";
import type {
  DocV2BatchSummary,
  DocV2CommitInput,
  DocV2CommitOutcome,
  DocV2ConversionMap,
  DocV2ConversionMapStore,
  DocV2PersistenceStore,
  DocV2RequestRecord,
  DocV2StoredDraft,
} from "../../domain/documents/doc-v2-persistence.ts";
import type {
  DocV2Anchor as DocV2AnchorType,
  DocV2AnchorMap as DocV2AnchorMapType,
} from "@artiflow/domain/doc-v2-operations";

type Queryable = Pick<AppDb, "select">;

type RequestRow = {
  requestKey: string;
  artifactId: string;
  requestDigest: string;
  authorId: string;
  authorKind: string;
  surface: string;
  sessionId: string;
  incarnation: string;
  transactionIds: unknown;
  result: unknown;
  createdAt: Date;
};

const requestRowOf = (row: RequestRow): DocV2RequestRecord => ({
  requestKey: row.requestKey,
  artifactId: row.artifactId,
  requestDigest: row.requestDigest,
  authorId: row.authorId,
  authorKind: row.authorKind as DocV2RequestRecord["authorKind"],
  surface: row.surface as DocV2RequestRecord["surface"],
  sessionId: row.sessionId,
  incarnation: row.incarnation,
  transactionIds: Array.isArray(row.transactionIds) ? (row.transactionIds as string[]) : [],
  result: row.result as DocV2BatchSummary,
  createdAt: row.createdAt,
});

const requestSelection = {
  requestKey: documentV2Requests.requestKey,
  artifactId: documentV2Requests.artifactId,
  requestDigest: documentV2Requests.requestDigest,
  authorId: documentV2Requests.authorId,
  authorKind: documentV2Requests.authorKind,
  surface: documentV2Requests.surface,
  sessionId: documentV2Requests.sessionId,
  incarnation: documentV2Requests.incarnation,
  transactionIds: documentV2Requests.transactionIds,
  result: documentV2Requests.result,
  createdAt: documentV2Requests.createdAt,
} as const;

const readRequestRow = async (executor: Queryable, requestKey: string): Promise<DocV2RequestRecord | null> => {
  const rows = await executor
    .select(requestSelection)
    .from(documentV2Requests)
    .where(eq(documentV2Requests.requestKey, requestKey))
    .limit(1);
  const row = rows[0];
  return row === undefined ? null : requestRowOf(row);
};

const readAccessOf = async (
  executor: Queryable,
  artifactId: string,
  authorId: string,
): Promise<{ exists: boolean; canWrite: boolean }> => {
  const rows = await executor
    .select({
      ownerId: artifacts.ownerId,
      role: artifactShares.role,
    })
    .from(artifacts)
    .leftJoin(
      artifactShares,
      and(eq(artifactShares.artifactId, artifacts.id), eq(artifactShares.sharedWithUserId, authorId)),
    )
    .where(and(eq(artifacts.id, artifactId), isNull(artifacts.deletedAt)))
    .limit(1);
  const row = rows[0];
  if (row === undefined) return { exists: false, canWrite: false };
  return { exists: true, canWrite: row.ownerId === authorId || row.role === "editor" };
};

const draftRowOf = (row: {
  tabId: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  anchors: unknown;
  anchorMap: unknown;
}): DocV2StoredDraft => ({
  tabId: row.tabId,
  seq: row.seq,
  formatVersion: row.formatVersion,
  state: row.state,
  anchors: Array.isArray(row.anchors) ? (row.anchors as DocV2AnchorType[]) : [],
  anchorMap:
    row.anchorMap !== null && typeof row.anchorMap === "object" && !Array.isArray(row.anchorMap)
      ? (row.anchorMap as DocV2AnchorMapType)
      : {},
});

const LOCKABLE_ORDER = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const CONVERSION_TAB_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const LEGACY_BLOCK_PATTERN = /^b_[0-9a-f]{8}$/;
const DOC_V2_NODE_PATTERN = /^n_[0-9a-f]{32}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

type ConversionMapValidation =
  | { ok: true }
  | {
      ok: false;
      pointer: string;
      detail: string;
      tabId?: string;
    };

const pointerOf = (base: string, ...parts: readonly (string | number)[]): string =>
  `${base}${parts.map((part) => `/${String(part).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("")}`;

const validateConversionMap = (map: unknown, artifactId: string): ConversionMapValidation => {
  if (!isRecord(map)) return { ok: false, pointer: "", detail: "map_object_required" };
  if (map.formatVersion !== 1) return { ok: false, pointer: "/formatVersion", detail: "format_version_must_be_1" };
  if (map.kind !== "doc-v2-conversion-map")
    return { ok: false, pointer: "/kind", detail: "kind_must_be_doc_v2_conversion_map" };
  if (map.schemaVersion !== 1) return { ok: false, pointer: "/schemaVersion", detail: "schema_version_must_be_1" };
  if (map.artifactId !== artifactId) return { ok: false, pointer: "/artifactId", detail: "artifact_id_mismatch" };
  const tabsRaw: unknown = map.tabs;
  if (!isRecord(tabsRaw)) return { ok: false, pointer: "/tabs", detail: "tabs_object_required" };
  const tabIds = Object.keys(tabsRaw);
  if (tabIds.length === 0) return { ok: false, pointer: "/tabs", detail: "tabs_required" };
  const seenNodes = new Set<string>();
  for (const tabId of tabIds) {
    const tabPointer = pointerOf("/tabs", tabId);
    if (!CONVERSION_TAB_PATTERN.test(tabId))
      return { ok: false, pointer: tabPointer, detail: "invalid_document_tabs_id", tabId };
    const tabRaw: unknown = tabsRaw[tabId];
    if (!isRecord(tabRaw)) return { ok: false, pointer: tabPointer, detail: "tab_record_required", tabId };
    const tab: Record<string, unknown> = tabRaw;
    if (tab.tabId !== undefined && tab.tabId !== tabId)
      return { ok: false, pointer: pointerOf(tabPointer, "tabId"), detail: "tab_id_mismatch", tabId };
    if (typeof tab.origin !== "string" || tab.origin.length === 0)
      return { ok: false, pointer: pointerOf(tabPointer, "origin"), detail: "origin_required", tabId };
    const sourceRaw: unknown = tab.source;
    if (!isRecord(sourceRaw))
      return { ok: false, pointer: pointerOf(tabPointer, "source"), detail: "source_object_required", tabId };
    const source: Record<string, unknown> = sourceRaw;
    if (source.encoding !== "base64")
      return {
        ok: false,
        pointer: pointerOf(tabPointer, "source", "encoding"),
        detail: "encoding_must_be_base64",
        tabId,
      };
    if (typeof source.bytesBase64 !== "string")
      return {
        ok: false,
        pointer: pointerOf(tabPointer, "source", "bytesBase64"),
        detail: "bytes_base64_required",
        tabId,
      };
    if (typeof source.sha256 !== "string" || !SHA256_PATTERN.test(source.sha256))
      return {
        ok: false,
        pointer: pointerOf(tabPointer, "source", "sha256"),
        detail: "sha256_hex_required",
        tabId,
      };
    if (typeof source.byteLength !== "number" || !Number.isSafeInteger(source.byteLength) || source.byteLength < 0)
      return {
        ok: false,
        pointer: pointerOf(tabPointer, "source", "byteLength"),
        detail: "byte_length_non_negative_integer_required",
        tabId,
      };
    const boundaryRaw: unknown = tab.boundary;
    if (!isRecord(boundaryRaw))
      return {
        ok: false,
        pointer: pointerOf(tabPointer, "boundary"),
        detail: "explicit_boundary_cut_required",
        tabId,
      };
    const boundary: Record<string, unknown> = boundaryRaw;
    if (
      !Object.hasOwn(boundary, "sourceSeq") ||
      typeof boundary.sourceSeq !== "number" ||
      !Number.isSafeInteger(boundary.sourceSeq) ||
      boundary.sourceSeq < 0
    )
      return {
        ok: false,
        pointer: pointerOf(tabPointer, "boundary", "sourceSeq"),
        detail: "explicit_source_seq_required",
        tabId,
      };
    if (
      !Object.hasOwn(boundary, "boundarySeq") ||
      typeof boundary.boundarySeq !== "number" ||
      !Number.isSafeInteger(boundary.boundarySeq) ||
      boundary.boundarySeq < 0
    )
      return {
        ok: false,
        pointer: pointerOf(tabPointer, "boundary", "boundarySeq"),
        detail: "explicit_boundary_seq_required",
        tabId,
      };
    const legacyRaw: unknown = tab.legacy;
    if (!isRecord(legacyRaw))
      return { ok: false, pointer: pointerOf(tabPointer, "legacy"), detail: "legacy_object_required", tabId };
    const legacy: Record<string, unknown> = legacyRaw;
    const bToNRaw: unknown = legacy.bToN;
    const nToBRaw: unknown = legacy.nToB;
    if (!isRecord(bToNRaw) || !isRecord(nToBRaw))
      return {
        ok: false,
        pointer: pointerOf(tabPointer, "legacy"),
        detail: "legacy_bijection_required",
        tabId,
      };
    const bToN: Record<string, unknown> = bToNRaw;
    const nToB: Record<string, unknown> = nToBRaw;
    const bKeys = Object.keys(bToN);
    if (bKeys.length !== Object.keys(nToB).length)
      return {
        ok: false,
        pointer: pointerOf(tabPointer, "legacy"),
        detail: "legacy_bijection_length_mismatch",
        tabId,
      };
    for (const legacyId of bKeys) {
      const entryPointer = pointerOf(tabPointer, "legacy", "bToN", legacyId);
      if (!LEGACY_BLOCK_PATTERN.test(legacyId))
        return { ok: false, pointer: entryPointer, detail: "invalid_legacy_block_id", tabId };
      const nodeId = bToN[legacyId];
      if (typeof nodeId !== "string" || !DOC_V2_NODE_PATTERN.test(nodeId))
        return { ok: false, pointer: entryPointer, detail: "invalid_node_id", tabId };
      if (nToB[nodeId] !== legacyId)
        return { ok: false, pointer: entryPointer, detail: "legacy_reverse_mismatch", tabId };
      if (seenNodes.has(nodeId))
        return { ok: false, pointer: entryPointer, detail: "node_id_duplicate_across_tabs", tabId };
      seenNodes.add(nodeId);
    }
    for (const nodeId of Object.keys(nToB)) {
      const entryPointer = pointerOf(tabPointer, "legacy", "nToB", nodeId);
      if (!DOC_V2_NODE_PATTERN.test(nodeId))
        return { ok: false, pointer: entryPointer, detail: "invalid_node_id", tabId };
      const legacyId = nToB[nodeId];
      if (typeof legacyId !== "string" || !LEGACY_BLOCK_PATTERN.test(legacyId))
        return { ok: false, pointer: entryPointer, detail: "invalid_legacy_block_id", tabId };
      if (bToN[legacyId] !== nodeId)
        return { ok: false, pointer: entryPointer, detail: "legacy_forward_mismatch", tabId };
    }
  }
  return { ok: true };
};

class CommitRollback extends Error {
  readonly outcome: DocV2CommitOutcome;

  constructor(outcome: DocV2CommitOutcome) {
    super("doc_v2_commit_rollback");
    this.outcome = outcome;
  }
}

const mapRequestOutcome = (existing: DocV2RequestRecord, input: DocV2CommitInput): DocV2CommitOutcome =>
  existing.artifactId === input.artifactId && existing.requestDigest === input.requestDigest
    ? { status: "replayed", record: existing }
    : { status: "payload_mismatch", record: existing };

const insertLogRows = async (tx: Pick<AppDb, "insert">, input: DocV2CommitInput): Promise<void> => {
  const ordered = [...input.logs].sort(
    (left, right) => LOCKABLE_ORDER(left.tabId, right.tabId) || left.seq - right.seq,
  );
  for (const entry of ordered) {
    await tx.insert(documentOperations).values({
      artifactId: input.artifactId,
      tabId: entry.tabId,
      seq: entry.seq,
      baseSeq: entry.baseSeq,
      authorKind: input.actor.authorKind,
      authorId: input.actor.authorId,
      ops: entry.payload,
      payloadDigest: entry.payloadDigest,
      result: "applied",
      idempotencyKey: entry.idempotencyKey,
      surface: input.actor.surface,
      transactionId: entry.transactionId,
      sessionId: input.actor.sessionId,
      incarnation: input.actor.incarnation,
      createdAt: input.now,
    });
  }
};

const updateDraftRows = async (tx: Pick<AppDb, "update">, input: DocV2CommitInput): Promise<void> => {
  const ordered = [...input.affectedTabs].sort((left, right) => LOCKABLE_ORDER(left.tabId, right.tabId));
  for (const tab of ordered) {
    const updated = await tx
      .update(documentDrafts)
      .set({
        seq: tab.seq,
        formatVersion: 2,
        state: tab.state as DocV2State,
        anchors: tab.anchors as DocV2AnchorType[],
        anchorMap: tab.anchorMap,
        updatedByUserId: input.actor.authorId,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(documentDrafts.artifactId, input.artifactId),
          eq(documentDrafts.tabId, tab.tabId),
          eq(documentDrafts.seq, tab.expectedSeq),
        ),
      )
      .returning({ tabId: documentDrafts.tabId });
    if (updated.length === 0) throw new CommitRollback({ status: "concurrent_edit", currentSeqs: {} });
  }
};

export function postgresDocV2Store(database: Database): DocV2PersistenceStore & DocV2ConversionMapStore {
  const db: AppDb = database.db;

  return {
    async readDocV2Access({ artifactId, authorId }) {
      return readAccessOf(db, artifactId, authorId);
    },
    async readDocV2Request(requestKey) {
      return readRequestRow(db, requestKey);
    },
    async readDocV2Drafts({ artifactId }) {
      const tabRows = await db
        .select({ tabId: documentTabs.tabId })
        .from(documentTabs)
        .where(eq(documentTabs.artifactId, artifactId))
        .orderBy(asc(documentTabs.tabId));
      const draftRows = await db
        .select({
          tabId: documentDrafts.tabId,
          seq: documentDrafts.seq,
          formatVersion: documentDrafts.formatVersion,
          state: documentDrafts.state,
          anchors: documentDrafts.anchors,
          anchorMap: documentDrafts.anchorMap,
        })
        .from(documentDrafts)
        .where(eq(documentDrafts.artifactId, artifactId))
        .orderBy(asc(documentDrafts.tabId));
      return {
        tabIds: tabRows.map((row) => row.tabId),
        drafts: draftRows.map(draftRowOf),
      };
    },
    async commitDocV2Batch(input) {
      try {
        return await db.transaction(async (tx) => {
          const artifactRows = await tx
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.id, input.artifactId), isNull(artifacts.deletedAt)))
            .for("update");
          if (artifactRows.length === 0) throw new CommitRollback({ status: "not_found" });
          const access = await readAccessOf(tx, input.artifactId, input.actor.authorId);
          if (!access.exists) throw new CommitRollback({ status: "not_found" });
          if (!access.canWrite) throw new CommitRollback({ status: "forbidden" });

          const tabRows = await tx
            .select({ tabId: documentTabs.tabId })
            .from(documentTabs)
            .where(eq(documentTabs.artifactId, input.artifactId));
          const draftTabRows = await tx
            .select({ tabId: documentDrafts.tabId })
            .from(documentDrafts)
            .where(eq(documentDrafts.artifactId, input.artifactId));
          const tabIds = [
            ...new Set([...tabRows.map((row) => row.tabId), ...draftTabRows.map((row) => row.tabId)]),
          ].sort(LOCKABLE_ORDER);

          const locked = new Map<string, DocV2StoredDraft>();
          for (const tabId of tabIds) {
            const rows = await tx
              .select({
                tabId: documentDrafts.tabId,
                seq: documentDrafts.seq,
                formatVersion: documentDrafts.formatVersion,
                state: documentDrafts.state,
                anchors: documentDrafts.anchors,
                anchorMap: documentDrafts.anchorMap,
              })
              .from(documentDrafts)
              .where(and(eq(documentDrafts.artifactId, input.artifactId), eq(documentDrafts.tabId, tabId)))
              .for("update");
            const row = rows[0];
            if (row !== undefined) locked.set(tabId, draftRowOf(row));
          }

          const existing = await readRequestRow(tx, input.requestKey);
          if (existing !== null) throw new CommitRollback(mapRequestOutcome(existing, input));

          const currentSeqs: Record<string, number> = {};
          let stale = false;
          for (const expected of input.expectedTabs) {
            const row = locked.get(expected.tabId);
            if (row === undefined) throw new CommitRollback({ status: "not_found" });
            currentSeqs[expected.tabId] = row.seq;
            if (row.seq !== expected.seq || row.formatVersion !== 2) stale = true;
          }
          if (stale) throw new CommitRollback({ status: "concurrent_edit", currentSeqs });

          await insertLogRows(tx, input);
          await updateDraftRows(tx, input);

          await tx.insert(documentV2Requests).values({
            requestKey: input.requestKey,
            artifactId: input.artifactId,
            requestDigest: input.requestDigest,
            authorId: input.actor.authorId,
            authorKind: input.actor.authorKind,
            surface: input.actor.surface,
            sessionId: input.actor.sessionId,
            incarnation: input.actor.incarnation,
            transactionIds: input.summary.transactionIds,
            result: input.summary,
            createdAt: input.now,
          });
          return { status: "committed" } as const;
        });
      } catch (caught) {
        if (caught instanceof CommitRollback) return caught.outcome;
        const existing = await readRequestRow(db, input.requestKey).catch(() => null);
        if (existing !== null) return mapRequestOutcome(existing, input);
        if (caught !== null && typeof caught === "object" && "code" in caught && caught.code === "23505")
          return { status: "failed" };
        return { status: "failed" };
      }
    },
    async writeConversionMap({ artifactId, map }) {
      const validation = validateConversionMap(map, artifactId);
      if (!validation.ok)
        return {
          saved: false,
          reason: "invalid_map" as const,
          pointer: validation.pointer,
          detail: validation.detail,
          ...(validation.tabId === undefined ? {} : { tabId: validation.tabId }),
        };
      try {
        return await db.transaction(async (tx) => {
          const artifactRows = await tx
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.id, artifactId), isNull(artifacts.deletedAt)))
            .for("update");
          if (artifactRows.length === 0) return { saved: false as const, reason: "artifact_not_found" as const };
          const tabRows = await tx
            .select({ tabId: documentTabs.tabId })
            .from(documentTabs)
            .where(eq(documentTabs.artifactId, artifactId));
          const liveTabs = new Set(tabRows.map((row) => row.tabId));
          for (const tabId of Object.keys(map.tabs)) {
            if (!liveTabs.has(tabId))
              return {
                saved: false as const,
                reason: "invalid_map" as const,
                pointer: pointerOf("/tabs", tabId),
                detail: "unknown_document_tab",
                tabId,
              };
          }
          const existing = await tx
            .select({ map: documentConversionMaps.map })
            .from(documentConversionMaps)
            .where(eq(documentConversionMaps.artifactId, artifactId))
            .for("update");
          const current = existing[0]?.map;
          if (current !== undefined) {
            if (canonicalJsonValue(current) !== canonicalJsonValue(map))
              return { saved: false as const, reason: "map_conflict" as const };
            return { saved: true as const };
          }
          const now = new Date();
          await tx.insert(documentConversionMaps).values({
            artifactId,
            formatVersion: 1,
            kind: "doc-v2-conversion-map",
            schemaVersion: 1,
            map,
            createdAt: now,
            updatedAt: now,
          });
          return { saved: true as const };
        });
      } catch {
        return { saved: false as const, reason: "map_conflict" as const };
      }
    },
    async readConversionMap({ artifactId }) {
      const rows = await db
        .select({ map: documentConversionMaps.map })
        .from(documentConversionMaps)
        .where(eq(documentConversionMaps.artifactId, artifactId))
        .limit(1);
      const map = rows[0]?.map;
      return map === undefined ? null : (map as DocV2ConversionMap);
    },
  };
}
