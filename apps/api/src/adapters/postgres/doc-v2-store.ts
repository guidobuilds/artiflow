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

const conversionMapValid = (map: unknown, artifactId: string): map is DocV2ConversionMap => {
  if (!isRecord(map)) return false;
  if (map.formatVersion !== 1 || map.kind !== "doc-v2-conversion-map" || map.schemaVersion !== 1) return false;
  if (map.artifactId !== artifactId) return false;
  const tabsRaw: unknown = map.tabs;
  if (!isRecord(tabsRaw)) return false;
  const tabIds = Object.keys(tabsRaw);
  if (tabIds.length === 0) return false;
  const seenNodes = new Set<string>();
  for (const tabId of tabIds) {
    if (!CONVERSION_TAB_PATTERN.test(tabId)) return false;
    const tabRaw: unknown = tabsRaw[tabId];
    if (!isRecord(tabRaw)) return false;
    const tab: Record<string, unknown> = tabRaw;
    if (typeof tab.origin !== "string" || tab.origin.length === 0) return false;
    const sourceRaw: unknown = tab.source;
    if (!isRecord(sourceRaw)) return false;
    const source: Record<string, unknown> = sourceRaw;
    if (
      source.encoding !== "base64" ||
      typeof source.bytesBase64 !== "string" ||
      typeof source.sha256 !== "string" ||
      !SHA256_PATTERN.test(source.sha256) ||
      typeof source.byteLength !== "number" ||
      !Number.isSafeInteger(source.byteLength) ||
      source.byteLength < 0
    )
      return false;
    const boundaryRaw: unknown = tab.boundary;
    if (!isRecord(boundaryRaw)) return false;
    const boundary: Record<string, unknown> = boundaryRaw;
    if (
      typeof boundary.sourceSeq !== "number" ||
      !Number.isSafeInteger(boundary.sourceSeq) ||
      boundary.sourceSeq < 0 ||
      typeof boundary.boundarySeq !== "number" ||
      !Number.isSafeInteger(boundary.boundarySeq) ||
      boundary.boundarySeq < 0
    )
      return false;
    const legacyRaw: unknown = tab.legacy;
    if (!isRecord(legacyRaw)) return false;
    const legacy: Record<string, unknown> = legacyRaw;
    const bToNRaw: unknown = legacy.bToN;
    const nToBRaw: unknown = legacy.nToB;
    if (!isRecord(bToNRaw) || !isRecord(nToBRaw)) return false;
    const bToN: Record<string, unknown> = bToNRaw;
    const nToB: Record<string, unknown> = nToBRaw;
    const bKeys = Object.keys(bToN);
    if (bKeys.length !== Object.keys(nToB).length) return false;
    for (const legacyId of bKeys) {
      if (!LEGACY_BLOCK_PATTERN.test(legacyId)) return false;
      const nodeId = bToN[legacyId];
      if (typeof nodeId !== "string" || !DOC_V2_NODE_PATTERN.test(nodeId)) return false;
      if (nToB[nodeId] !== legacyId) return false;
      if (seenNodes.has(nodeId)) return false;
      seenNodes.add(nodeId);
    }
    for (const nodeId of Object.keys(nToB)) {
      if (!DOC_V2_NODE_PATTERN.test(nodeId)) return false;
      const legacyId = nToB[nodeId];
      if (typeof legacyId !== "string" || !LEGACY_BLOCK_PATTERN.test(legacyId)) return false;
      if (bToN[legacyId] !== nodeId) return false;
    }
  }
  return true;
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
      if (!conversionMapValid(map, artifactId)) return { saved: false, reason: "invalid_map" };
      try {
        return await db.transaction(async (tx) => {
          const artifactRows = await tx
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.id, artifactId), isNull(artifacts.deletedAt)))
            .for("update");
          if (artifactRows.length === 0) return { saved: false, reason: "artifact_not_found" };
          const existing = await tx
            .select({ map: documentConversionMaps.map })
            .from(documentConversionMaps)
            .where(eq(documentConversionMaps.artifactId, artifactId))
            .for("update");
          const current = existing[0]?.map;
          if (current !== undefined) {
            if (canonicalJsonValue(current) !== canonicalJsonValue(map))
              return { saved: false, reason: "map_conflict" };
            return { saved: true };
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
          return { saved: true };
        });
      } catch {
        return { saved: false, reason: "map_conflict" };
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
