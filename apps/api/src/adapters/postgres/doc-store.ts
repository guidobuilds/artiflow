import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";

import {
  artifacts,
  artifactRevisions,
  artifactShares,
  documentDrafts,
  documentOperations,
  documentTabs,
  documentProtectionEvents,
  documentRequests,
  documentReviewSuggestionRequests,
  documentReviewSuggestions,
  documentVersions,
} from "./db/artifact-schema.ts";
import type { AppDb, AppTx, Database } from "./db/client.ts";
import { canonicalJsonValue, validateDocState, type DocState } from "@artiflow/domain/doc";
import {
  authorizeDocAccess,
  authorizeDocProtectionChange,
  authorizeDocSuggestionCreate,
  authorizeDocSuggestionDecision,
  normalizeDocRole,
} from "@artiflow/domain/doc-permissions";
import type {
  DocBatchSummary,
  DocCommitInput,
  DocCommitOutcome,
  DocHistoryPruneInput,
  DocHistoryPruneResult,
  DocNamedVersionCommitOutcome,
  DocPersistenceStore,
  DocProvenanceLogEntry,
  DocProtectionEventRow,
  DocPublishedRevisionDetail,
  DocPublishedRevisionRow,
  DocRequestRecord,
  DocStoredDraft,
  DocSuggestionCreateStoreInput,
  DocSuggestionCreateStoreOutcome,
  DocSuggestionDecisionRecord,
  DocSuggestionDecisionResult,
  DocSuggestionDecisionStoreInput,
  DocSuggestionDecisionStoreOutcome,
  DocSuggestionRecord,
  DocVersionRow,
  DocVersionSummaryRow,
} from "../../application/documents/doc-persistence.ts";
import { normalizeDocProvenance } from "../../application/documents/doc-provenance.ts";
import { anchoredComments, setCommentAnchor } from "./comments-repo.ts";
import { retargetDocCommentAnchor } from "../../application/comments/doc-comment-support.ts";
import { user } from "./db/schema.ts";
import {
  DOCUMENT_AUTOMATIC_VERSION_LIMIT_DEFAULT,
  DOCUMENT_AUTOMATIC_VERSION_LIMIT_MAX,
  DOCUMENT_AUTOMATIC_VERSION_LIMIT_MIN,
} from "../../application/documents/constants.ts";
import {
  buildAnchorMap,
  validateAnchors,
  type DocAnchor as DocAnchorType,
  type DocAnchorMap as DocAnchorMapType,
  type DocTabOperation,
} from "@artiflow/domain/doc-operations";
import type {
  DocSuggestionCategory,
  DocSuggestionPreview,
  DocSuggestionStatus,
  DocSuggestionVerdict,
} from "@artiflow/domain/doc-suggestions";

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

const requestRowOf = (row: RequestRow): DocRequestRecord => ({
  requestKey: row.requestKey,
  artifactId: row.artifactId,
  requestDigest: row.requestDigest,
  authorId: row.authorId,
  authorKind: row.authorKind as DocRequestRecord["authorKind"],
  surface: row.surface as DocRequestRecord["surface"],
  sessionId: row.sessionId,
  incarnation: row.incarnation,
  transactionIds: Array.isArray(row.transactionIds) ? (row.transactionIds as string[]) : [],
  result: row.result as DocBatchSummary,
  createdAt: row.createdAt,
});

const requestSelection = {
  requestKey: documentRequests.requestKey,
  artifactId: documentRequests.artifactId,
  requestDigest: documentRequests.requestDigest,
  authorId: documentRequests.authorId,
  authorKind: documentRequests.authorKind,
  surface: documentRequests.surface,
  sessionId: documentRequests.sessionId,
  incarnation: documentRequests.incarnation,
  transactionIds: documentRequests.transactionIds,
  result: documentRequests.result,
  createdAt: documentRequests.createdAt,
} as const;

const readRequestRow = async (executor: Queryable, requestKey: string): Promise<DocRequestRecord | null> => {
  const rows = await executor
    .select(requestSelection)
    .from(documentRequests)
    .where(eq(documentRequests.requestKey, requestKey))
    .limit(1);
  const row = rows[0];
  return row === undefined ? null : requestRowOf(row);
};

const readAccessOf = async (
  executor: Queryable,
  artifactId: string,
  authorId: string,
): Promise<{
  exists: boolean;
  canWrite: boolean;
  canRead: boolean;
  role: string;
  active: boolean;
  kind?: string;
}> => {
  const rows = await executor
    .select({
      ownerId: artifacts.ownerId,
      kind: artifacts.kind,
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
    kind: row.kind,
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
}): DocStoredDraft => ({
  tabId: row.tabId,
  seq: row.seq,
  formatVersion: row.formatVersion,
  state: row.state,
  anchors: Array.isArray(row.anchors) ? (row.anchors as DocAnchorType[]) : [],
  anchorMap:
    row.anchorMap !== null && typeof row.anchorMap === "object" && !Array.isArray(row.anchorMap)
      ? (row.anchorMap as DocAnchorMapType)
      : {},
  protectedNodes: Array.isArray(row.protectedNodes)
    ? row.protectedNodes.filter((value): value is string => typeof value === "string").sort()
    : [],
  provenance: normalizeDocProvenance(row.provenance),
});

const LOCKABLE_ORDER = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const syncCommentAnchorsForTabs = async (
  tx: AppTx,
  artifactId: string,
  tabs: readonly DocCommitInput["affectedTabs"][number][],
): Promise<void> => {
  const rows = await anchoredComments(tx, artifactId);
  if (rows.length === 0) return;
  const storedById = new Map(rows.map((row) => [row.id, row.anchor] as const));
  for (const tab of tabs) {
    for (const anchor of tab.anchors) {
      const stored = storedById.get(anchor.id);
      if (stored === undefined) continue;
      const next = retargetDocCommentAnchor(stored, anchor);
      if (next === null) continue;
      if (canonicalJsonValue(stored) === canonicalJsonValue(next)) continue;
      await setCommentAnchor(tx, anchor.id, next);
      storedById.set(anchor.id, next);
    }
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type SuggestionDbRow = typeof documentReviewSuggestions.$inferSelect;
type SuggestionDecisionDbRow = typeof documentReviewSuggestionRequests.$inferSelect;

type SuggestionDecisionRowInput = {
  requestKey: string;
  artifactId: string;
  requestDigest: string;
  verdict: DocSuggestionVerdict;
  suggestionIds: readonly string[];
  actor: DocCommitInput["actor"];
  result: DocSuggestionDecisionResult;
  now: Date;
};

const suggestionPreviewsOf = (value: unknown): DocSuggestionPreview[] => {
  if (!Array.isArray(value)) return [];
  const previews: DocSuggestionPreview[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const nodeId = typeof entry.nodeId === "string" ? entry.nodeId : "";
    if (nodeId === "") continue;
    previews.push({
      nodeId,
      exists: entry.exists === true,
      kind: typeof entry.kind === "string" ? entry.kind : null,
      text: typeof entry.text === "string" ? entry.text : null,
      guard: typeof entry.guard === "string" ? entry.guard : null,
    });
  }
  return previews;
};

const suggestionStringsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const suggestionRowOf = (row: SuggestionDbRow, authorName: string | null): DocSuggestionRecord => ({
  id: row.id,
  artifactId: row.artifactId,
  tabId: row.tabId,
  status: row.status as DocSuggestionStatus,
  authorId: row.authorId,
  authorKind: row.authorKind as DocSuggestionRecord["authorKind"],
  surface: row.surface as DocSuggestionRecord["surface"],
  sessionId: row.sessionId,
  incarnation: row.incarnation,
  baseSeq: row.baseSeq,
  baseDigest: row.baseDigest,
  category: row.category as DocSuggestionCategory,
  intervention: row.intervention,
  members: suggestionStringsOf(row.members),
  operations: Array.isArray(row.operations) ? (row.operations as DocTabOperation[]) : [],
  original: suggestionPreviewsOf(row.original),
  proposed: suggestionPreviewsOf(row.proposed),
  sectionNodeId: row.sectionNodeId,
  anchorNodeId: row.anchorNodeId,
  asOf: row.asOf,
  createdAt: row.createdAt,
  decidedAt: row.decidedAt,
  decidedBy: row.decidedBy,
  decidedKind: row.decidedKind as DocSuggestionRecord["decidedKind"],
  decidedSurface: row.decidedSurface as DocSuggestionRecord["decidedSurface"],
  decidedSessionId: row.decidedSessionId,
  decidedIncarnation: row.decidedIncarnation,
  authorName,
});

const suggestionDecisionResultOf = (
  value: unknown,
  fallbackVerdict: DocSuggestionVerdict,
  fallbackIds: readonly string[],
): DocSuggestionDecisionResult => {
  if (!isRecord(value)) return { verdict: fallbackVerdict, suggestionIds: [...fallbackIds], summary: null };
  const verdict =
    value.verdict === "accept" || value.verdict === "reject" || value.verdict === "withdraw"
      ? value.verdict
      : fallbackVerdict;
  return {
    verdict,
    suggestionIds: suggestionStringsOf(value.suggestionIds),
    summary: isRecord(value.summary) ? (JSON.parse(JSON.stringify(value.summary)) as DocBatchSummary) : null,
  };
};

const suggestionDecisionRowOf = (row: SuggestionDecisionDbRow): DocSuggestionDecisionRecord => ({
  requestKey: row.requestKey,
  artifactId: row.artifactId,
  requestDigest: row.requestDigest,
  verdict: row.verdict as DocSuggestionVerdict,
  suggestionIds: suggestionStringsOf(row.suggestionIds),
  authorId: row.authorId,
  authorKind: row.authorKind as DocSuggestionDecisionRecord["authorKind"],
  surface: row.surface as DocSuggestionDecisionRecord["surface"],
  sessionId: row.sessionId,
  incarnation: row.incarnation,
  result: suggestionDecisionResultOf(
    row.result,
    row.verdict as DocSuggestionVerdict,
    suggestionStringsOf(row.suggestionIds),
  ),
  createdAt: row.createdAt,
});

const readSuggestionDecisionRow = async (
  executor: Queryable,
  requestKey: string,
): Promise<DocSuggestionDecisionRecord | null> => {
  const rows = await executor
    .select()
    .from(documentReviewSuggestionRequests)
    .where(eq(documentReviewSuggestionRequests.requestKey, requestKey))
    .limit(1);
  const row = rows[0];
  return row === undefined ? null : suggestionDecisionRowOf(row);
};

const insertSuggestionDecisionRow = async (
  tx: Pick<AppDb, "insert">,
  input: SuggestionDecisionRowInput,
): Promise<void> => {
  await tx.insert(documentReviewSuggestionRequests).values({
    requestKey: input.requestKey,
    artifactId: input.artifactId,
    requestDigest: input.requestDigest,
    verdict: input.verdict,
    suggestionIds: [...input.suggestionIds],
    authorId: input.actor.authorId,
    authorKind: input.actor.authorKind,
    surface: input.actor.surface,
    sessionId: input.actor.sessionId,
    incarnation: input.actor.incarnation,
    result: input.result as Record<string, unknown>,
    createdAt: input.now,
  });
};

const removeSuggestionAnchors = async (
  tx: Pick<AppDb, "select" | "update">,
  artifactId: string,
  suggestionIds: readonly string[],
): Promise<void> => {
  if (suggestionIds.length === 0) return;
  const ids = new Set(suggestionIds);
  const rows = await tx
    .select({ tabId: documentDrafts.tabId, anchors: documentDrafts.anchors })
    .from(documentDrafts)
    .where(eq(documentDrafts.artifactId, artifactId))
    .for("update");
  for (const row of rows) {
    const anchors = Array.isArray(row.anchors) ? (row.anchors as DocAnchorType[]) : [];
    if (!anchors.some((anchor) => ids.has(anchor.id))) continue;
    const next = anchors.filter((anchor) => !ids.has(anchor.id));
    await tx
      .update(documentDrafts)
      .set({ anchors: next, anchorMap: buildAnchorMap(next) })
      .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, row.tabId)));
  }
};

const decideSuggestionRows = async (
  tx: Pick<AppDb, "select" | "update">,
  input: {
    artifactId: string;
    suggestionIds: readonly string[];
    verdict: DocSuggestionVerdict;
    actor: DocCommitInput["actor"];
    now: Date;
  },
): Promise<{ ok: true } | { ok: false; reason: "suggestion_not_found" | "suggestion_conflict"; ids: string[] }> => {
  const ids = [...new Set(input.suggestionIds)].sort();
  if (ids.length === 0) return { ok: false, reason: "suggestion_not_found", ids: [] };
  const rows = await tx
    .select()
    .from(documentReviewSuggestions)
    .where(and(eq(documentReviewSuggestions.artifactId, input.artifactId), inArray(documentReviewSuggestions.id, ids)))
    .orderBy(asc(documentReviewSuggestions.id))
    .for("update");
  const found = new Set(rows.map((row) => row.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) return { ok: false, reason: "suggestion_not_found", ids: missing };
  const notOpen = rows.filter((row) => row.status !== "open").map((row) => row.id);
  if (notOpen.length > 0) return { ok: false, reason: "suggestion_conflict", ids: notOpen };
  const status = input.verdict === "accept" ? "accepted" : input.verdict === "reject" ? "rejected" : "withdrawn";
  for (const row of rows) {
    const updated = await tx
      .update(documentReviewSuggestions)
      .set({
        status,
        decidedAt: input.now,
        decidedBy: input.actor.authorId,
        decidedKind: input.actor.authorKind,
        decidedSurface: input.actor.surface,
        decidedSessionId: input.actor.sessionId,
        decidedIncarnation: input.actor.incarnation,
      })
      .where(and(eq(documentReviewSuggestions.id, row.id), eq(documentReviewSuggestions.status, "open")))
      .returning({ id: documentReviewSuggestions.id });
    if (updated.length === 0) return { ok: false, reason: "suggestion_conflict", ids: [row.id] };
  }
  return { ok: true };
};

const lockSuggestionRows = async (
  tx: Pick<AppDb, "select">,
  artifactId: string,
  suggestionIds: readonly string[],
): Promise<PredictableSuggestionRows | null> => {
  const ids = [...new Set(suggestionIds)].sort();
  if (ids.length === 0) return null;
  const rows = await tx
    .select()
    .from(documentReviewSuggestions)
    .where(and(eq(documentReviewSuggestions.artifactId, artifactId), inArray(documentReviewSuggestions.id, ids)))
    .orderBy(asc(documentReviewSuggestions.id))
    .for("update");
  const found = new Set(rows.map((row) => row.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) return { missing, notOpen: [] };
  const notOpen = rows.filter((row) => row.status !== "open").map((row) => row.id);
  return { missing, notOpen };
};

type PredictableSuggestionRows = { missing: string[]; notOpen: string[] };

class CommitRollback extends Error {
  readonly outcome: DocCommitOutcome;

  constructor(outcome: DocCommitOutcome) {
    super("doc_commit_rollback");
    this.outcome = outcome;
  }
}

const mapRequestOutcome = (existing: DocRequestRecord, input: DocCommitInput): DocCommitOutcome =>
  existing.artifactId === input.artifactId && existing.requestDigest === input.requestDigest
    ? { status: "replayed", record: existing }
    : { status: "payload_mismatch", record: existing };

const insertLogRows = async (tx: Pick<AppDb, "insert">, input: DocCommitInput): Promise<void> => {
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

const updateDraftRows = async (tx: Pick<AppDb, "update">, input: DocCommitInput): Promise<void> => {
  const ordered = [...input.affectedTabs].sort((left, right) => LOCKABLE_ORDER(left.tabId, right.tabId));
  for (const tab of ordered) {
    const updated = await tx
      .update(documentDrafts)
      .set({
        seq: tab.seq,
        formatVersion: 2,
        state: tab.state as DocState,
        anchors: tab.anchors as DocAnchorType[],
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
}): DocVersionRow => ({
  versionId: row.versionId,
  artifactId: row.artifactId,
  kind: row.kind as DocVersionRow["kind"],
  action: row.action as DocVersionRow["action"],
  name: row.name,
  tabId: row.tabId,
  seq: row.seq,
  state: row.state as DocState,
  anchors: Array.isArray(row.anchors) ? (row.anchors as DocAnchorType[]) : [],
  anchorMap:
    row.anchorMap !== null && typeof row.anchorMap === "object" && !Array.isArray(row.anchorMap)
      ? (row.anchorMap as DocAnchorMapType)
      : {},
  authorId: row.authorId,
  authorKind: row.authorKind as DocVersionRow["authorKind"],
  surface: row.surface as DocVersionRow["surface"],
  sessionId: row.sessionId,
  incarnation: row.incarnation,
  restoredFromVersionId: row.restoredFromVersionId,
  createdAt: row.createdAt,
  authorName: row.authorName ?? null,
});

const automaticLimitOf = (value: number | undefined): number => {
  const resolved = value ?? DOCUMENT_AUTOMATIC_VERSION_LIMIT_DEFAULT;
  if (
    !Number.isSafeInteger(resolved) ||
    resolved < DOCUMENT_AUTOMATIC_VERSION_LIMIT_MIN ||
    resolved > DOCUMENT_AUTOMATIC_VERSION_LIMIT_MAX
  )
    throw new RangeError("automatic_version_limit_invalid");
  return resolved;
};

const compareVersionIdsDesc = (left: string, right: string): number => (left === right ? 0 : left < right ? 1 : -1);

const pruneAutomaticVersions = async (
  tx: Pick<AppTx, "select" | "delete">,
  artifactId: string,
  limit: number,
): Promise<DocHistoryPruneResult> => {
  const rows = await tx
    .select({
      versionId: documentVersions.versionId,
      kind: documentVersions.kind,
      createdAt: documentVersions.createdAt,
      restoredFromVersionId: documentVersions.restoredFromVersionId,
    })
    .from(documentVersions)
    .where(eq(documentVersions.artifactId, artifactId));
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
      .delete(documentVersions)
      .where(and(eq(documentVersions.artifactId, artifactId), inArray(documentVersions.versionId, pruneIds)))
      .returning({ versionId: documentVersions.versionId, tabId: documentVersions.tabId });
    deletedRows = deleted.length;
  }
  return {
    deletedVersionIds: [...pruneIds].sort(),
    deletedRows,
    keptAutomaticVersionIds: automatic.filter((entry) => keep.has(entry.versionId)).map((entry) => entry.versionId),
  };
};

const insertVersionRows = async (tx: Pick<AppDb, "insert">, input: DocCommitInput): Promise<void> => {
  const entries = new Map(input.version.entries.map((entry) => [entry.tabId, entry] as const));
  for (const tab of [...input.affectedTabs].sort((left, right) => LOCKABLE_ORDER(left.tabId, right.tabId))) {
    const entry = entries.get(tab.tabId);
    await tx.insert(documentVersions).values({
      versionId: input.version.versionId,
      artifactId: input.artifactId,
      kind: "automatic",
      action: entry?.action ?? "edit",
      name: null,
      tabId: tab.tabId,
      seq: tab.seq,
      state: tab.state as DocState,
      anchors: tab.anchors as DocAnchorType[],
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

export type PostgresDocStoreOptions = {
  automaticVersionLimit?: number;
};

export function postgresDocStore(database: Database, options: PostgresDocStoreOptions = {}): DocPersistenceStore {
  const db: AppDb = database.db;
  const automaticVersionLimit = automaticLimitOf(options.automaticVersionLimit);

  return {
    async readDocAccess({ artifactId, authorId }) {
      return readAccessOf(db, artifactId, authorId);
    },
    async readDocRequest(requestKey) {
      return readRequestRow(db, requestKey);
    },
    async readDocDrafts({ artifactId }) {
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
    async commitDocBatch(input) {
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
          const role = normalizeDocRole(access.role);
          if (!access.canWrite || !access.active || role === null)
            throw new CommitRollback({ status: "forbidden", reason: "artifact_forbidden" });
          const permission = authorizeDocAccess({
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

          if (input.suggestionDecision !== undefined) {
            const locked = await lockSuggestionRows(tx, input.artifactId, input.suggestionDecision.suggestionIds);
            if (locked !== null) {
              if (locked.missing.length > 0)
                throw new CommitRollback({ status: "suggestion_not_found", suggestionIds: locked.missing });
              if (locked.notOpen.length > 0)
                throw new CommitRollback({ status: "suggestion_conflict", suggestionIds: locked.notOpen });
            }
          }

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

          const locked = new Map<string, DocStoredDraft>();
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
          if (input.suggestionDecision !== undefined) {
            const decision = input.suggestionDecision;
            const decided = await decideSuggestionRows(tx, {
              artifactId: input.artifactId,
              suggestionIds: decision.suggestionIds,
              verdict: "accept",
              actor: input.actor,
              now: input.now,
            });
            if (!decided.ok) throw new CommitRollback({ status: decided.reason, suggestionIds: decided.ids });
            await removeSuggestionAnchors(tx, input.artifactId, decision.suggestionIds);
            await insertSuggestionDecisionRow(tx, {
              requestKey: decision.requestKey,
              artifactId: input.artifactId,
              requestDigest: decision.requestDigest,
              verdict: "accept",
              suggestionIds: decision.suggestionIds,
              actor: input.actor,
              result: { verdict: "accept", suggestionIds: [...decision.suggestionIds], summary: input.summary },
              now: input.now,
            });
          }

          await tx.insert(documentRequests).values({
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
    async readDocLog({ artifactId, tabId }): Promise<DocProvenanceLogEntry[]> {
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
        .filter((row) => isRecord(row.ops) && row.ops.opFormat === "doc")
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
          authorKind: row.authorKind as DocProvenanceLogEntry["authorKind"],
          surface: row.surface as DocProvenanceLogEntry["surface"],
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
    async updateDocProtection(input) {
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
          const role = normalizeDocRole(access.role);
          if (!access.canWrite || !access.active || role === null)
            return { status: "forbidden" as const, reason: "artifact_forbidden" };
          const permission = authorizeDocProtectionChange({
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
              await tx.insert(documentProtectionEvents).values({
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
    async pruneDocHistory({ artifactId, limit }: DocHistoryPruneInput): Promise<DocHistoryPruneResult> {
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
    async listDocVersions({ artifactId, limit = 200 }): Promise<DocVersionSummaryRow[]> {
      const rows = await db
        .select({
          versionId: documentVersions.versionId,
          artifactId: documentVersions.artifactId,
          kind: documentVersions.kind,
          action: documentVersions.action,
          name: documentVersions.name,
          tabId: documentVersions.tabId,
          seq: documentVersions.seq,
          authorId: documentVersions.authorId,
          authorKind: documentVersions.authorKind,
          surface: documentVersions.surface,
          sessionId: documentVersions.sessionId,
          incarnation: documentVersions.incarnation,
          restoredFromVersionId: documentVersions.restoredFromVersionId,
          createdAt: documentVersions.createdAt,
          authorName: user.name,
        })
        .from(documentVersions)
        .leftJoin(user, eq(user.id, documentVersions.authorId))
        .where(eq(documentVersions.artifactId, artifactId))
        .orderBy(desc(documentVersions.createdAt))
        .limit(limit);
      return rows.map((row): DocVersionSummaryRow => ({
        ...row,
        kind: row.kind as DocVersionSummaryRow["kind"],
        action: row.action as DocVersionSummaryRow["action"],
        authorKind: row.authorKind as DocVersionSummaryRow["authorKind"],
        surface: row.surface as DocVersionSummaryRow["surface"],
        authorName: row.authorName ?? null,
      }));
    },
    async getDocVersion({ artifactId, versionId }): Promise<DocVersionRow[]> {
      const rows = await db
        .select({
          versionId: documentVersions.versionId,
          artifactId: documentVersions.artifactId,
          kind: documentVersions.kind,
          action: documentVersions.action,
          name: documentVersions.name,
          tabId: documentVersions.tabId,
          seq: documentVersions.seq,
          state: documentVersions.state,
          anchors: documentVersions.anchors,
          anchorMap: documentVersions.anchorMap,
          authorId: documentVersions.authorId,
          authorKind: documentVersions.authorKind,
          surface: documentVersions.surface,
          sessionId: documentVersions.sessionId,
          incarnation: documentVersions.incarnation,
          restoredFromVersionId: documentVersions.restoredFromVersionId,
          createdAt: documentVersions.createdAt,
          authorName: user.name,
        })
        .from(documentVersions)
        .leftJoin(user, eq(user.id, documentVersions.authorId))
        .where(and(eq(documentVersions.artifactId, artifactId), eq(documentVersions.versionId, versionId)))
        .orderBy(asc(documentVersions.tabId));
      return rows.map(versionRowOf);
    },
    async createDocNamedVersion(input): Promise<DocNamedVersionCommitOutcome> {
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
          const role = normalizeDocRole(access.role);
          if (!access.canWrite || !access.active || role === null)
            return { status: "forbidden" as const, reason: "artifact_forbidden" };
          const permission = authorizeDocAccess({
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
          const created: DocVersionRow[] = [];
          for (const row of v2) {
            const entry: DocVersionRow = {
              versionId: input.versionId,
              artifactId: input.artifactId,
              kind: "named",
              action: "named",
              name: input.name,
              tabId: row.tabId,
              seq: row.seq,
              state: row.state as DocState,
              anchors: Array.isArray(row.anchors) ? (row.anchors as DocAnchorType[]) : [],
              anchorMap:
                row.anchorMap !== null && typeof row.anchorMap === "object" && !Array.isArray(row.anchorMap)
                  ? (row.anchorMap as DocAnchorMapType)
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
            await tx.insert(documentVersions).values({
              versionId: entry.versionId,
              artifactId: entry.artifactId,
              kind: entry.kind,
              action: entry.action,
              name: entry.name,
              tabId: entry.tabId,
              seq: entry.seq,
              state: entry.state as DocState,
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
    async listDocProtectionEvents({ artifactId, limit = 200 }): Promise<DocProtectionEventRow[]> {
      const rows = await db
        .select({
          id: documentProtectionEvents.id,
          artifactId: documentProtectionEvents.artifactId,
          tabId: documentProtectionEvents.tabId,
          nodeId: documentProtectionEvents.nodeId,
          action: documentProtectionEvents.action,
          authorId: documentProtectionEvents.authorId,
          authorKind: documentProtectionEvents.authorKind,
          surface: documentProtectionEvents.surface,
          sessionId: documentProtectionEvents.sessionId,
          incarnation: documentProtectionEvents.incarnation,
          createdAt: documentProtectionEvents.createdAt,
          authorName: user.name,
        })
        .from(documentProtectionEvents)
        .leftJoin(user, eq(user.id, documentProtectionEvents.authorId))
        .where(eq(documentProtectionEvents.artifactId, artifactId))
        .orderBy(desc(documentProtectionEvents.createdAt))
        .limit(limit);
      return rows.map((row) => ({
        ...row,
        action: row.action as DocProtectionEventRow["action"],
        authorKind: row.authorKind as DocProtectionEventRow["authorKind"],
        surface: row.surface as DocProtectionEventRow["surface"],
        authorName: row.authorName ?? null,
      }));
    },
    async listDocPublishedRevisions({ artifactId }): Promise<DocPublishedRevisionRow[]> {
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
    async getDocPublishedRevision({ artifactId, revisionId }): Promise<DocPublishedRevisionDetail | null> {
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
    async readDocSuggestion(suggestionId) {
      const rows = await db
        .select({ row: documentReviewSuggestions, authorName: user.name })
        .from(documentReviewSuggestions)
        .leftJoin(user, eq(user.id, documentReviewSuggestions.authorId))
        .where(eq(documentReviewSuggestions.id, suggestionId))
        .limit(1);
      const found = rows[0];
      return found === undefined ? null : suggestionRowOf(found.row, found.authorName ?? null);
    },
    async listDocSuggestions({ artifactId, tabId, status, limit = 200 }) {
      const conditions = [eq(documentReviewSuggestions.artifactId, artifactId)];
      if (tabId !== undefined) conditions.push(eq(documentReviewSuggestions.tabId, tabId));
      if (status !== undefined) conditions.push(eq(documentReviewSuggestions.status, status));
      const rows = await db
        .select({ row: documentReviewSuggestions, authorName: user.name })
        .from(documentReviewSuggestions)
        .leftJoin(user, eq(user.id, documentReviewSuggestions.authorId))
        .where(and(...conditions))
        .orderBy(asc(documentReviewSuggestions.createdAt), asc(documentReviewSuggestions.id))
        .limit(limit);
      return rows.map((entry) => suggestionRowOf(entry.row, entry.authorName ?? null));
    },
    async createDocSuggestion(input: DocSuggestionCreateStoreInput): Promise<DocSuggestionCreateStoreOutcome> {
      const suggestion = input.suggestion;
      try {
        return await db.transaction(async (tx) => {
          const artifactRows = await tx
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.id, suggestion.artifactId), isNull(artifacts.deletedAt)))
            .for("update");
          if (artifactRows.length === 0) return { status: "not_found" as const };
          const access = await readAccessOf(tx, suggestion.artifactId, input.actor.authorId);
          if (!access.exists) return { status: "not_found" as const };
          if (!access.active) return { status: "forbidden" as const, reason: "artifact_forbidden" };
          const permission = authorizeDocSuggestionCreate({
            actor: input.actor,
            role: access.role,
            ...(input.actor.scopes === undefined ? {} : { scopes: input.actor.scopes }),
          });
          if (!permission.ok)
            return {
              status: "forbidden" as const,
              reason: permission.reason === "insufficient_scope" ? "insufficient_scope" : "artifact_forbidden",
            };
          const draftRows = await tx
            .select({
              tabId: documentDrafts.tabId,
              seq: documentDrafts.seq,
              formatVersion: documentDrafts.formatVersion,
              state: documentDrafts.state,
              anchors: documentDrafts.anchors,
              anchorMap: documentDrafts.anchorMap,
            })
            .from(documentDrafts)
            .where(
              and(eq(documentDrafts.artifactId, suggestion.artifactId), eq(documentDrafts.tabId, suggestion.tabId)),
            )
            .for("update");
          const draft = draftRows[0];
          if (draft === undefined) return { status: "not_found" as const };
          if (draft.formatVersion !== 2) return { status: "failed" as const };
          if (draft.seq !== suggestion.baseSeq) return { status: "concurrent_edit" as const, currentSeq: draft.seq };
          const validatedState = validateDocState(draft.state, { tabId: suggestion.tabId });
          if (!validatedState.ok) return { status: "failed" as const };
          await tx.insert(documentReviewSuggestions).values({
            id: suggestion.id,
            artifactId: suggestion.artifactId,
            tabId: suggestion.tabId,
            status: "open",
            authorId: suggestion.authorId,
            authorKind: suggestion.authorKind,
            surface: suggestion.surface,
            sessionId: suggestion.sessionId,
            incarnation: suggestion.incarnation,
            baseSeq: suggestion.baseSeq,
            baseDigest: suggestion.baseDigest,
            category: suggestion.category,
            intervention: suggestion.intervention,
            members: [...suggestion.members],
            operations: [...suggestion.operations],
            original: [...suggestion.original],
            proposed: [...suggestion.proposed],
            sectionNodeId: suggestion.sectionNodeId,
            anchorNodeId: suggestion.anchorNodeId,
            asOf: suggestion.asOf,
            createdAt: input.now,
          });
          if (suggestion.anchorNodeId !== null) {
            const currentAnchors = Array.isArray(draft.anchors) ? (draft.anchors as DocAnchorType[]) : [];
            if (!currentAnchors.some((anchor) => anchor.id === suggestion.id)) {
              const nextAnchors = [
                ...currentAnchors,
                {
                  id: suggestion.id,
                  type: "suggestion" as const,
                  tabId: suggestion.tabId,
                  target: { kind: "node" as const, nodeId: suggestion.anchorNodeId },
                },
              ];
              let validatedAnchors: DocAnchorType[];
              try {
                validatedAnchors = validateAnchors(nextAnchors, validatedState.value, { tabId: suggestion.tabId });
              } catch {
                return { status: "failed" as const };
              }
              await tx
                .update(documentDrafts)
                .set({ anchors: validatedAnchors, anchorMap: buildAnchorMap(validatedAnchors) })
                .where(
                  and(eq(documentDrafts.artifactId, suggestion.artifactId), eq(documentDrafts.tabId, suggestion.tabId)),
                );
            }
          }
          return { status: "created" as const };
        });
      } catch {
        return { status: "failed" as const };
      }
    },
    async readDocSuggestionDecision(requestKey) {
      return readSuggestionDecisionRow(db, requestKey);
    },
    async commitDocSuggestionDecision(
      input: DocSuggestionDecisionStoreInput,
    ): Promise<DocSuggestionDecisionStoreOutcome> {
      try {
        return await db.transaction(async (tx) => {
          const existing = await readSuggestionDecisionRow(tx, input.requestKey);
          if (existing !== null) {
            if (existing.artifactId !== input.artifactId || existing.requestDigest !== input.requestDigest)
              return { status: "payload_mismatch" as const };
            if (
              existing.authorId !== input.actor.authorId ||
              existing.surface !== input.actor.surface ||
              existing.authorKind !== input.actor.authorKind
            )
              return { status: "forbidden" as const, reason: "request_actor_mismatch" };
            return { status: "replayed" as const, record: existing };
          }
          const artifactRows = await tx
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.id, input.artifactId), isNull(artifacts.deletedAt)))
            .for("update");
          if (artifactRows.length === 0) return { status: "not_found" as const, reason: "artifact_not_found" };
          const access = await readAccessOf(tx, input.artifactId, input.actor.authorId);
          if (!access.exists) return { status: "not_found" as const, reason: "artifact_not_found" };
          if (!access.active) return { status: "forbidden" as const, reason: "artifact_forbidden" };
          const permission = authorizeDocSuggestionDecision({
            actor: input.actor,
            role: access.role,
            verdict: input.verdict,
            ...(input.actor.scopes === undefined ? {} : { scopes: input.actor.scopes }),
          });
          if (!permission.ok)
            return {
              status: "forbidden" as const,
              reason: permission.reason === "insufficient_scope" ? "insufficient_scope" : "artifact_forbidden",
            };
          if (input.verdict === "accept") return { status: "failed" as const };
          const decided = await decideSuggestionRows(tx, {
            artifactId: input.artifactId,
            suggestionIds: input.suggestionIds,
            verdict: input.verdict,
            actor: input.actor,
            now: input.now,
          });
          if (!decided.ok)
            return decided.reason === "suggestion_not_found"
              ? { status: "not_found" as const, reason: "suggestion_not_found" }
              : { status: "conflict" as const, suggestionIds: decided.ids };
          await removeSuggestionAnchors(tx, input.artifactId, input.suggestionIds);
          await insertSuggestionDecisionRow(tx, {
            requestKey: input.requestKey,
            artifactId: input.artifactId,
            requestDigest: input.requestDigest,
            verdict: input.verdict,
            suggestionIds: input.suggestionIds,
            actor: input.actor,
            result: { verdict: input.verdict, suggestionIds: [...input.suggestionIds], summary: null },
            now: input.now,
          });
          return { status: "committed" as const };
        });
      } catch {
        return { status: "failed" as const };
      }
    },
  };
}
