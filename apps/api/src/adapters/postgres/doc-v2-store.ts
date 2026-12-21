import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";

import {
  artifacts,
  artifactRevisions,
  artifactShares,
  documentConversionMaps,
  documentDrafts,
  documentOperations,
  documentTabs,
  documentV2ProtectionEvents,
  documentV2Requests,
  documentV2Versions,
} from "./db/artifact-schema.ts";
import type { AppDb, AppTx, Database } from "./db/client.ts";
import { canonicalJsonValue, type DocV2State } from "@artiflow/domain/doc-v2";
import {
  authorizeDocV2Access,
  authorizeDocV2ProtectionChange,
  normalizeDocV2Role,
} from "@artiflow/domain/doc-v2-permissions";
import type {
  DocV2BatchSummary,
  DocV2CommitInput,
  DocV2CommitOutcome,
  DocV2ConversionMap,
  DocV2ConversionMapStore,
  DocV2HistoryPruneInput,
  DocV2HistoryPruneResult,
  DocV2NamedVersionCommitOutcome,
  DocV2PersistenceStore,
  DocV2ProvenanceLogEntry,
  DocV2ProtectionEventRow,
  DocV2PublishedRevisionDetail,
  DocV2PublishedRevisionRow,
  DocV2RequestRecord,
  DocV2StoredDraft,
  DocV2VersionRow,
  DocV2VersionSummaryRow,
} from "../../domain/documents/doc-v2-persistence.ts";
import { normalizeDocV2Provenance } from "../../domain/documents/doc-v2-provenance.ts";
import { anchoredComments, setCommentAnchor } from "./comments-repo.ts";
import { retargetDocV2CommentAnchor } from "../../domain/comments/doc-v2-comment-support.ts";
import { user } from "./db/schema.ts";
import {
  DOCUMENT_V2_AUTOMATIC_VERSION_LIMIT_DEFAULT,
  DOCUMENT_V2_AUTOMATIC_VERSION_LIMIT_MAX,
  DOCUMENT_V2_AUTOMATIC_VERSION_LIMIT_MIN,
} from "../../domain/documents/constants.ts";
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
): Promise<{ exists: boolean; canWrite: boolean; canRead: boolean; role: string; active: boolean }> => {
  const rows = await executor
    .select({
      ownerId: artifacts.ownerId,
      role: artifactShares.role,
      status: user.status,
      banned: user.banned,
    })
    .from(artifacts)
    .leftJoin(
      artifactShares,
      and(eq(artifactShares.artifactId, artifacts.id), eq(artifactShares.sharedWithUserId, authorId)),
    )
    .leftJoin(user, eq(user.id, authorId))
    .where(and(eq(artifacts.id, artifactId), isNull(artifacts.deletedAt)))
    .limit(1);
  const row = rows[0];
  if (row === undefined) return { exists: false, canWrite: false, canRead: false, role: "none", active: false };
  const active = row.status === "active" && row.banned !== true;
  const role = row.ownerId === authorId ? "owner" : row.role !== null && row.role !== undefined ? row.role : "none";
  return {
    exists: true,
    role,
    active,
    canRead: active && role !== "none",
    canWrite: active && (role === "owner" || role === "editor"),
  };
};

const draftRowOf = (row: {
  tabId: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  anchors: unknown;
  anchorMap: unknown;
  protectedNodes?: unknown;
  provenance?: unknown;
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
  protectedNodes: Array.isArray(row.protectedNodes)
    ? row.protectedNodes.filter((value): value is string => typeof value === "string").sort()
    : [],
  provenance: normalizeDocV2Provenance(row.provenance),
});

const LOCKABLE_ORDER = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const syncCommentAnchorsForTabs = async (
  tx: AppTx,
  artifactId: string,
  tabs: readonly DocV2CommitInput["affectedTabs"][number][],
): Promise<void> => {
  const rows = await anchoredComments(tx, artifactId);
  if (rows.length === 0) return;
  const storedById = new Map(rows.map((row) => [row.id, row.anchor] as const));
  for (const tab of tabs) {
    for (const anchor of tab.anchors) {
      const stored = storedById.get(anchor.id);
      if (stored === undefined) continue;
      const next = retargetDocV2CommentAnchor(stored, anchor);
      if (next === null) continue;
      if (canonicalJsonValue(stored) === canonicalJsonValue(next)) continue;
      await setCommentAnchor(tx, anchor.id, next);
      storedById.set(anchor.id, next);
    }
  }
};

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
        ...(tab.protectedNodes === undefined ? {} : { protectedNodes: tab.protectedNodes }),
        ...(tab.provenance === undefined ? {} : { provenance: tab.provenance }),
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

const versionRowOf = (row: {
  versionId: string;
  artifactId: string;
  kind: string;
  action: string;
  name: string | null;
  tabId: string;
  seq: number;
  state: unknown;
  anchors: unknown;
  anchorMap: unknown;
  authorId: string;
  authorKind: string;
  surface: string;
  sessionId: string;
  incarnation: string;
  restoredFromVersionId: string | null;
  createdAt: Date;
  authorName?: string | null;
}): DocV2VersionRow => ({
  versionId: row.versionId,
  artifactId: row.artifactId,
  kind: row.kind as DocV2VersionRow["kind"],
  action: row.action as DocV2VersionRow["action"],
  name: row.name,
  tabId: row.tabId,
  seq: row.seq,
  state: row.state as DocV2State,
  anchors: Array.isArray(row.anchors) ? (row.anchors as DocV2AnchorType[]) : [],
  anchorMap:
    row.anchorMap !== null && typeof row.anchorMap === "object" && !Array.isArray(row.anchorMap)
      ? (row.anchorMap as DocV2AnchorMapType)
      : {},
  authorId: row.authorId,
  authorKind: row.authorKind as DocV2VersionRow["authorKind"],
  surface: row.surface as DocV2VersionRow["surface"],
  sessionId: row.sessionId,
  incarnation: row.incarnation,
  restoredFromVersionId: row.restoredFromVersionId,
  createdAt: row.createdAt,
  authorName: row.authorName ?? null,
});

const automaticLimitOf = (value: number | undefined): number => {
  const resolved = value ?? DOCUMENT_V2_AUTOMATIC_VERSION_LIMIT_DEFAULT;
  if (
    !Number.isSafeInteger(resolved) ||
    resolved < DOCUMENT_V2_AUTOMATIC_VERSION_LIMIT_MIN ||
    resolved > DOCUMENT_V2_AUTOMATIC_VERSION_LIMIT_MAX
  )
    throw new RangeError("automatic_version_limit_invalid");
  return resolved;
};

const compareVersionIdsDesc = (left: string, right: string): number => (left === right ? 0 : left < right ? 1 : -1);

const pruneAutomaticVersions = async (
  tx: Pick<AppTx, "select" | "delete">,
  artifactId: string,
  limit: number,
): Promise<DocV2HistoryPruneResult> => {
  const rows = await tx
    .select({
      versionId: documentV2Versions.versionId,
      kind: documentV2Versions.kind,
      createdAt: documentV2Versions.createdAt,
      restoredFromVersionId: documentV2Versions.restoredFromVersionId,
    })
    .from(documentV2Versions)
    .where(eq(documentV2Versions.artifactId, artifactId));
  const groups = new Map<string, { kind: "automatic" | "named"; createdAt: Date; references: Set<string> }>();
  for (const row of rows) {
    const existing = groups.get(row.versionId);
    if (existing === undefined) {
      groups.set(row.versionId, {
        kind: row.kind === "named" ? "named" : "automatic",
        createdAt: row.createdAt,
        references: new Set(row.restoredFromVersionId === null ? [] : [row.restoredFromVersionId]),
      });
      continue;
    }
    if (row.kind === "named") existing.kind = "named";
    if (row.createdAt.getTime() > existing.createdAt.getTime()) existing.createdAt = row.createdAt;
    if (row.restoredFromVersionId !== null) existing.references.add(row.restoredFromVersionId);
  }
  const automatic = [...groups.entries()]
    .filter(([, group]) => group.kind === "automatic")
    .map(([versionId, group]) => ({ versionId, createdAt: group.createdAt }))
    .sort(
      (left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() || compareVersionIdsDesc(left.versionId, right.versionId),
    );
  const automaticIds = new Set(automatic.map((entry) => entry.versionId));
  const keep = new Set<string>();
  for (const [versionId, group] of groups) {
    if (group.kind === "named") keep.add(versionId);
  }
  for (const entry of automatic.slice(0, limit)) keep.add(entry.versionId);
  let changed = true;
  while (changed) {
    changed = false;
    for (const versionId of Array.from(keep)) {
      for (const reference of groups.get(versionId)?.references ?? []) {
        if (!automaticIds.has(reference) || keep.has(reference)) continue;
        keep.add(reference);
        changed = true;
      }
    }
  }
  const pruneIds = automatic.filter((entry) => !keep.has(entry.versionId)).map((entry) => entry.versionId);
  let deletedRows = 0;
  if (pruneIds.length > 0) {
    const deleted = await tx
      .delete(documentV2Versions)
      .where(and(eq(documentV2Versions.artifactId, artifactId), inArray(documentV2Versions.versionId, pruneIds)))
      .returning({ versionId: documentV2Versions.versionId, tabId: documentV2Versions.tabId });
    deletedRows = deleted.length;
  }
  return {
    deletedVersionIds: [...pruneIds].sort(),
    deletedRows,
    keptAutomaticVersionIds: automatic.filter((entry) => keep.has(entry.versionId)).map((entry) => entry.versionId),
  };
};

const insertVersionRows = async (tx: Pick<AppDb, "insert">, input: DocV2CommitInput): Promise<void> => {
  const entries = new Map(input.version.entries.map((entry) => [entry.tabId, entry] as const));
  for (const tab of [...input.affectedTabs].sort((left, right) => LOCKABLE_ORDER(left.tabId, right.tabId))) {
    const entry = entries.get(tab.tabId);
    await tx.insert(documentV2Versions).values({
      versionId: input.version.versionId,
      artifactId: input.artifactId,
      kind: "automatic",
      action: entry?.action ?? "edit",
      name: null,
      tabId: tab.tabId,
      seq: tab.seq,
      state: tab.state as DocV2State,
      anchors: tab.anchors as DocV2AnchorType[],
      anchorMap: tab.anchorMap,
      authorId: input.actor.authorId,
      authorKind: input.actor.authorKind,
      surface: input.actor.surface,
      sessionId: input.actor.sessionId,
      incarnation: input.actor.incarnation,
      restoredFromVersionId: entry?.restoredFromVersionId ?? null,
      createdAt: input.now,
    });
  }
};

export type PostgresDocV2StoreOptions = {
  automaticVersionLimit?: number;
};

export function postgresDocV2Store(
  database: Database,
  options: PostgresDocV2StoreOptions = {},
): DocV2PersistenceStore & DocV2ConversionMapStore {
  const db: AppDb = database.db;
  const automaticVersionLimit = automaticLimitOf(options.automaticVersionLimit);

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
          protectedNodes: documentDrafts.protectedNodes,
          provenance: documentDrafts.provenance,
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
          const role = normalizeDocV2Role(access.role);
          if (!access.canWrite || !access.active || role === null)
            throw new CommitRollback({ status: "forbidden", reason: "artifact_forbidden" });
          const permission = authorizeDocV2Access({
            actor: input.actor,
            role,
            mode: "write",
            ...(input.actor.scopes === undefined ? {} : { scopes: input.actor.scopes }),
          });
          if (!permission.ok)
            throw new CommitRollback({
              status: "forbidden",
              reason:
                permission.reason === "insufficient_scope"
                  ? "insufficient_scope"
                  : permission.reason === "scopes_invalid"
                    ? "scopes_invalid"
                    : "artifact_forbidden",
            });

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
                protectedNodes: documentDrafts.protectedNodes,
                provenance: documentDrafts.provenance,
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
            if (expected.protectedNodes !== undefined) {
              const currentProtected = [...(row.protectedNodes ?? [])].sort();
              const expectedProtected = [...expected.protectedNodes].sort();
              if (canonicalJsonValue(currentProtected) !== canonicalJsonValue(expectedProtected)) stale = true;
            }
          }
          if (stale) throw new CommitRollback({ status: "concurrent_edit", currentSeqs });

          await insertLogRows(tx, input);
          await updateDraftRows(tx, input);
          await syncCommentAnchorsForTabs(tx, input.artifactId, input.affectedTabs);
          await insertVersionRows(tx, input);
          await pruneAutomaticVersions(tx, input.artifactId, automaticVersionLimit);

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
    async readDocV2Log({ artifactId, tabId }): Promise<DocV2ProvenanceLogEntry[]> {
      const rows = await db
        .select({
          artifactId: documentOperations.artifactId,
          tabId: documentOperations.tabId,
          seq: documentOperations.seq,
          baseSeq: documentOperations.baseSeq,
          authorId: documentOperations.authorId,
          authorKind: documentOperations.authorKind,
          surface: documentOperations.surface,
          transactionId: documentOperations.transactionId,
          sessionId: documentOperations.sessionId,
          incarnation: documentOperations.incarnation,
          payloadDigest: documentOperations.payloadDigest,
          idempotencyKey: documentOperations.idempotencyKey,
          ops: documentOperations.ops,
          result: documentOperations.result,
          createdAt: documentOperations.createdAt,
        })
        .from(documentOperations)
        .where(eq(documentOperations.artifactId, artifactId))
        .orderBy(asc(documentOperations.tabId), asc(documentOperations.seq));
      return rows
        .filter((row) => tabId === undefined || row.tabId === tabId)
        .filter((row) => isRecord(row.ops) && row.ops.opFormat === "doc-v2")
        .filter(
          (row) =>
            row.surface !== null &&
            row.transactionId !== null &&
            row.sessionId !== null &&
            row.incarnation !== null &&
            row.payloadDigest !== null,
        )
        .map((row) => ({
          artifactId: row.artifactId,
          tabId: row.tabId,
          seq: row.seq,
          baseSeq: row.baseSeq,
          authorId: row.authorId,
          authorKind: row.authorKind as DocV2ProvenanceLogEntry["authorKind"],
          surface: row.surface as DocV2ProvenanceLogEntry["surface"],
          transactionId: row.transactionId as string,
          sessionId: row.sessionId as string,
          incarnation: row.incarnation as string,
          payloadDigest: row.payloadDigest as string,
          idempotencyKey: row.idempotencyKey,
          ops: row.ops,
          result: row.result,
          createdAt: row.createdAt,
        }));
    },
    async updateDocV2Protection(input) {
      try {
        return await db.transaction(async (tx) => {
          const artifactRows = await tx
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.id, input.artifactId), isNull(artifacts.deletedAt)))
            .for("update");
          if (artifactRows.length === 0) return { status: "not_found" as const };
          const access = await readAccessOf(tx, input.artifactId, input.actor.authorId);
          if (!access.exists) return { status: "not_found" as const };
          const role = normalizeDocV2Role(access.role);
          if (!access.canWrite || !access.active || role === null)
            return { status: "forbidden" as const, reason: "artifact_forbidden" };
          const permission = authorizeDocV2ProtectionChange({
            actor: input.actor,
            role,
            ...(input.actor.scopes === undefined ? {} : { scopes: input.actor.scopes }),
          });
          if (!permission.ok) return { status: "forbidden" as const, reason: permission.reason };
          const rows = await tx
            .select({
              seq: documentDrafts.seq,
              formatVersion: documentDrafts.formatVersion,
              protectedNodes: documentDrafts.protectedNodes,
            })
            .from(documentDrafts)
            .where(and(eq(documentDrafts.artifactId, input.artifactId), eq(documentDrafts.tabId, input.tabId)))
            .for("update");
          const row = rows[0];
          if (row === undefined) return { status: "not_found" as const };
          if (row.formatVersion !== 2) return { status: "failed" as const };
          if (input.expectedSeq !== undefined && row.seq !== input.expectedSeq)
            return { status: "concurrent_edit" as const, currentSeq: row.seq };
          const protectedSet = new Set(
            Array.isArray(row.protectedNodes)
              ? row.protectedNodes.filter((value): value is string => typeof value === "string")
              : [],
          );
          const added = [...new Set(input.add)].filter((nodeId) => !protectedSet.has(nodeId));
          const removed = [...new Set(input.remove)].filter((nodeId) => protectedSet.has(nodeId));
          for (const nodeId of added) protectedSet.add(nodeId);
          for (const nodeId of removed) protectedSet.delete(nodeId);
          const protectedNodes = [...protectedSet].sort();
          await tx
            .update(documentDrafts)
            .set({ protectedNodes })
            .where(and(eq(documentDrafts.artifactId, input.artifactId), eq(documentDrafts.tabId, input.tabId)));
          for (const [action, nodeIds] of [
            ["protect", added],
            ["unprotect", removed],
          ] as const) {
            for (const nodeId of nodeIds) {
              await tx.insert(documentV2ProtectionEvents).values({
                artifactId: input.artifactId,
                tabId: input.tabId,
                nodeId,
                action,
                authorId: input.actor.authorId,
                authorKind: input.actor.authorKind,
                surface: input.actor.surface,
                sessionId: input.actor.sessionId,
                incarnation: input.actor.incarnation,
                createdAt: input.now,
              });
            }
          }
          return { status: "updated" as const, seq: row.seq, protectedNodes };
        });
      } catch {
        return { status: "failed" as const };
      }
    },
    async pruneDocV2History({ artifactId, limit }: DocV2HistoryPruneInput): Promise<DocV2HistoryPruneResult> {
      const effectiveLimit = automaticLimitOf(limit ?? automaticVersionLimit);
      return db.transaction(async (tx) => {
        const artifactRows = await tx
          .select({ id: artifacts.id })
          .from(artifacts)
          .where(and(eq(artifacts.id, artifactId), isNull(artifacts.deletedAt)))
          .for("update");
        if (artifactRows.length === 0) return { deletedVersionIds: [], deletedRows: 0, keptAutomaticVersionIds: [] };
        return pruneAutomaticVersions(tx, artifactId, effectiveLimit);
      });
    },
    async listDocV2Versions({ artifactId, limit = 200 }): Promise<DocV2VersionSummaryRow[]> {
      const rows = await db
        .select({
          versionId: documentV2Versions.versionId,
          artifactId: documentV2Versions.artifactId,
          kind: documentV2Versions.kind,
          action: documentV2Versions.action,
          name: documentV2Versions.name,
          tabId: documentV2Versions.tabId,
          seq: documentV2Versions.seq,
          authorId: documentV2Versions.authorId,
          authorKind: documentV2Versions.authorKind,
          surface: documentV2Versions.surface,
          sessionId: documentV2Versions.sessionId,
          incarnation: documentV2Versions.incarnation,
          restoredFromVersionId: documentV2Versions.restoredFromVersionId,
          createdAt: documentV2Versions.createdAt,
          authorName: user.name,
        })
        .from(documentV2Versions)
        .leftJoin(user, eq(user.id, documentV2Versions.authorId))
        .where(eq(documentV2Versions.artifactId, artifactId))
        .orderBy(desc(documentV2Versions.createdAt))
        .limit(limit);
      return rows.map((row): DocV2VersionSummaryRow => ({
        ...row,
        kind: row.kind as DocV2VersionSummaryRow["kind"],
        action: row.action as DocV2VersionSummaryRow["action"],
        authorKind: row.authorKind as DocV2VersionSummaryRow["authorKind"],
        surface: row.surface as DocV2VersionSummaryRow["surface"],
        authorName: row.authorName ?? null,
      }));
    },
    async getDocV2Version({ artifactId, versionId }): Promise<DocV2VersionRow[]> {
      const rows = await db
        .select({
          versionId: documentV2Versions.versionId,
          artifactId: documentV2Versions.artifactId,
          kind: documentV2Versions.kind,
          action: documentV2Versions.action,
          name: documentV2Versions.name,
          tabId: documentV2Versions.tabId,
          seq: documentV2Versions.seq,
          state: documentV2Versions.state,
          anchors: documentV2Versions.anchors,
          anchorMap: documentV2Versions.anchorMap,
          authorId: documentV2Versions.authorId,
          authorKind: documentV2Versions.authorKind,
          surface: documentV2Versions.surface,
          sessionId: documentV2Versions.sessionId,
          incarnation: documentV2Versions.incarnation,
          restoredFromVersionId: documentV2Versions.restoredFromVersionId,
          createdAt: documentV2Versions.createdAt,
          authorName: user.name,
        })
        .from(documentV2Versions)
        .leftJoin(user, eq(user.id, documentV2Versions.authorId))
        .where(and(eq(documentV2Versions.artifactId, artifactId), eq(documentV2Versions.versionId, versionId)))
        .orderBy(asc(documentV2Versions.tabId));
      return rows.map(versionRowOf);
    },
    async createDocV2NamedVersion(input): Promise<DocV2NamedVersionCommitOutcome> {
      try {
        return await db.transaction(async (tx) => {
          const artifactRows = await tx
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.id, input.artifactId), isNull(artifacts.deletedAt)))
            .for("update");
          if (artifactRows.length === 0) return { status: "not_found" as const, reason: "artifact_not_found" };
          const access = await readAccessOf(tx, input.artifactId, input.actor.authorId);
          if (!access.exists) return { status: "not_found" as const, reason: "artifact_not_found" };
          const role = normalizeDocV2Role(access.role);
          if (!access.canWrite || !access.active || role === null)
            return { status: "forbidden" as const, reason: "artifact_forbidden" };
          const permission = authorizeDocV2Access({
            actor: input.actor,
            role,
            mode: "write",
            ...(input.actor.scopes === undefined ? {} : { scopes: input.actor.scopes }),
          });
          if (!permission.ok)
            return {
              status: "forbidden" as const,
              reason:
                permission.reason === "insufficient_scope"
                  ? "insufficient_scope"
                  : permission.reason === "scopes_invalid"
                    ? "scopes_invalid"
                    : "artifact_forbidden",
            };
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
            .where(eq(documentDrafts.artifactId, input.artifactId))
            .orderBy(asc(documentDrafts.tabId))
            .for("update");
          const v2 = rows.filter((row) => row.formatVersion === 2);
          if (v2.length === 0) return { status: "not_found" as const, reason: "draft_not_found" };
          const created: DocV2VersionRow[] = [];
          for (const row of v2) {
            const entry: DocV2VersionRow = {
              versionId: input.versionId,
              artifactId: input.artifactId,
              kind: "named",
              action: "named",
              name: input.name,
              tabId: row.tabId,
              seq: row.seq,
              state: row.state as DocV2State,
              anchors: Array.isArray(row.anchors) ? (row.anchors as DocV2AnchorType[]) : [],
              anchorMap:
                row.anchorMap !== null && typeof row.anchorMap === "object" && !Array.isArray(row.anchorMap)
                  ? (row.anchorMap as DocV2AnchorMapType)
                  : {},
              authorId: input.actor.authorId,
              authorKind: input.actor.authorKind,
              surface: input.actor.surface,
              sessionId: input.actor.sessionId,
              incarnation: input.actor.incarnation,
              restoredFromVersionId: null,
              createdAt: input.now,
              authorName: null,
            };
            await tx.insert(documentV2Versions).values({
              versionId: entry.versionId,
              artifactId: entry.artifactId,
              kind: entry.kind,
              action: entry.action,
              name: entry.name,
              tabId: entry.tabId,
              seq: entry.seq,
              state: entry.state as DocV2State,
              anchors: entry.anchors,
              anchorMap: entry.anchorMap,
              authorId: entry.authorId,
              authorKind: entry.authorKind,
              surface: entry.surface,
              sessionId: entry.sessionId,
              incarnation: entry.incarnation,
              restoredFromVersionId: null,
              createdAt: entry.createdAt,
            });
            created.push(entry);
          }
          await pruneAutomaticVersions(tx, input.artifactId, automaticVersionLimit);
          return { status: "created" as const, rows: created };
        });
      } catch {
        return { status: "failed" as const };
      }
    },
    async listDocV2ProtectionEvents({ artifactId, limit = 200 }): Promise<DocV2ProtectionEventRow[]> {
      const rows = await db
        .select({
          id: documentV2ProtectionEvents.id,
          artifactId: documentV2ProtectionEvents.artifactId,
          tabId: documentV2ProtectionEvents.tabId,
          nodeId: documentV2ProtectionEvents.nodeId,
          action: documentV2ProtectionEvents.action,
          authorId: documentV2ProtectionEvents.authorId,
          authorKind: documentV2ProtectionEvents.authorKind,
          surface: documentV2ProtectionEvents.surface,
          sessionId: documentV2ProtectionEvents.sessionId,
          incarnation: documentV2ProtectionEvents.incarnation,
          createdAt: documentV2ProtectionEvents.createdAt,
          authorName: user.name,
        })
        .from(documentV2ProtectionEvents)
        .leftJoin(user, eq(user.id, documentV2ProtectionEvents.authorId))
        .where(eq(documentV2ProtectionEvents.artifactId, artifactId))
        .orderBy(desc(documentV2ProtectionEvents.createdAt))
        .limit(limit);
      return rows.map((row) => ({
        ...row,
        action: row.action as DocV2ProtectionEventRow["action"],
        authorKind: row.authorKind as DocV2ProtectionEventRow["authorKind"],
        surface: row.surface as DocV2ProtectionEventRow["surface"],
        authorName: row.authorName ?? null,
      }));
    },
    async listDocV2PublishedRevisions({ artifactId }): Promise<DocV2PublishedRevisionRow[]> {
      return db
        .select({
          id: artifactRevisions.id,
          artifactId: artifactRevisions.artifactId,
          tabId: artifactRevisions.tabId,
          revision: artifactRevisions.revision,
          formatVersion: artifactRevisions.formatVersion,
          seqFrom: artifactRevisions.seqFrom,
          seqTo: artifactRevisions.seqTo,
          createdAt: artifactRevisions.createdAt,
        })
        .from(artifactRevisions)
        .where(eq(artifactRevisions.artifactId, artifactId))
        .orderBy(desc(artifactRevisions.createdAt), desc(artifactRevisions.revision))
        .limit(200);
    },
    async getDocV2PublishedRevision({ artifactId, revisionId }): Promise<DocV2PublishedRevisionDetail | null> {
      const rows = await db
        .select({
          id: artifactRevisions.id,
          artifactId: artifactRevisions.artifactId,
          tabId: artifactRevisions.tabId,
          revision: artifactRevisions.revision,
          formatVersion: artifactRevisions.formatVersion,
          seqFrom: artifactRevisions.seqFrom,
          seqTo: artifactRevisions.seqTo,
          createdAt: artifactRevisions.createdAt,
          storageKey: artifactRevisions.storageKey,
          sha256: artifactRevisions.sha256,
          blockIndex: artifactRevisions.blockIndex,
        })
        .from(artifactRevisions)
        .where(and(eq(artifactRevisions.artifactId, artifactId), eq(artifactRevisions.id, revisionId)))
        .limit(1);
      return rows[0] ?? null;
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
