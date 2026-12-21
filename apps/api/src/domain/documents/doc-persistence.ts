import { createHash, randomUUID } from "node:crypto";

import {
  applyDocDocumentBatch,
  applyDocOperations,
  buildAnchorMap,
  idempotencyKeyOf,
  payloadDigestOf,
  type DocAnchor,
  type DocAnchorMap,
  type DocDocumentBatchInput,
  type DocDocumentOperation,
  type DocLogEntry,
  type DocOperationError,
  type DocTabOperation,
  type DocTabSnapshot,
} from "@artiflow/domain/doc-operations";
import { DOC_LIMITS, canonicalJsonValue, type DocLimits, type DocState } from "@artiflow/domain/doc";
import {
  authorizeDocAccess,
  authorizeDocOperations,
  authorizeDocProtectionChange,
  authorizeDocRead,
  authorizeDocReplay,
  docStateContainsNode,
  normalizeDocRole,
  type DocPermissionFailure,
  type DocPermissionResult,
} from "@artiflow/domain/doc-permissions";

import {
  emptyDocProvenance,
  normalizeDocProvenance,
  updateDocProvenance,
  type DocProvenance,
} from "./doc-provenance.ts";

import { DOCUMENT_AUTHOR_KINDS, DOCUMENT_SURFACES, DOCUMENT_VERSION_NAME_MAX_CHARS } from "./constants.ts";
import type {
  DocSuggestionRowLike,
  DocSuggestionStatus,
  DocSuggestionVerdict,
} from "@artiflow/domain/doc-suggestions";

export type DocumentAuthorKind = (typeof DOCUMENT_AUTHOR_KINDS)[number];
export type DocSurface = (typeof DOCUMENT_SURFACES)[number];

const REQUEST_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const CONTEXT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export type DocActor = {
  readonly authorId: string;
  readonly authorKind: DocumentAuthorKind;
  readonly surface: DocSurface;
  readonly sessionId: string;
  readonly incarnation: string;
  readonly scopes?: readonly string[];
};

export type DocStoredDraft = {
  tabId: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  anchors: DocAnchor[];
  anchorMap: DocAnchorMap;
  protectedNodes?: string[];
  provenance?: DocProvenance;
};

export type DocAccess = {
  exists: boolean;
  kind?: string;
  canWrite: boolean;
  canRead?: boolean;
  role?: string;
  active?: boolean;
};

export type DocLogSummary = {
  tabId: string;
  role: DocLogEntry["role"];
  baseSeq: number;
  seq: number;
  payloadDigest: string;
  stateDigest: string;
  idempotencyKey: string;
  transactionId: string;
};

export type DocTabSummary = {
  tabId: string;
  seq: number;
  digest: string;
  anchorMap: DocAnchorMap;
};

export type DocBatchSummary = {
  tabs: DocTabSummary[];
  affectedTabIds: string[];
  logs: DocLogSummary[];
  transactionIds: string[];
  documentDigest: string;
  toolInputDigest?: string;
  appliedOps?: number;
};

export type DocRequestRecord = {
  requestKey: string;
  artifactId: string;
  requestDigest: string;
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocSurface;
  sessionId: string;
  incarnation: string;
  transactionIds: string[];
  result: DocBatchSummary;
  createdAt: Date;
};

export type DocPersistValue = DocBatchSummary & {
  artifactId: string;
  requestKey: string;
  replayed: boolean;
};

export type DocPersistFailure = {
  ok: false;
  kind:
    | "validation"
    | "not_found"
    | "forbidden"
    | "wrong_kind"
    | "concurrent_edit"
    | "operation_rejected"
    | "error";
  reason: string;
  opIndex?: number;
  tabId?: string;
  pointer?: string;
  nodeId?: string;
  currentSeq?: number;
  currentSourceSeq?: number;
  currentTargetSeq?: number;
  formatVersion?: unknown;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
  detail?: Record<string, unknown>;
  validation?: DocOperationError["validation"];
};

export type DocPersistResult = { ok: true; value: DocPersistValue } | DocPersistFailure;

export type DocCommitTab = {
  tabId: string;
  expectedSeq: number;
  seq: number;
  state: DocState;
  anchors: DocAnchor[];
  anchorMap: DocAnchorMap;
  digest: string;
  protectedNodes?: string[];
  provenance?: DocProvenance;
};

export type DocVersionCommitEntry = {
  tabId: string;
  action: "edit" | "restore";
  restoredFromVersionId: string | null;
};

export type DocVersionCommit = {
  versionId: string;
  entries: readonly DocVersionCommitEntry[];
};

export type DocVersionRow = {
  versionId: string;
  artifactId: string;
  kind: "automatic" | "named";
  action: "edit" | "restore" | "named";
  name: string | null;
  tabId: string;
  seq: number;
  state: DocState;
  anchors: DocAnchor[];
  anchorMap: DocAnchorMap;
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocSurface;
  sessionId: string;
  incarnation: string;
  restoredFromVersionId: string | null;
  createdAt: Date;
  authorName?: string | null;
};

export type DocVersionSummaryRow = Omit<DocVersionRow, "state" | "anchors" | "anchorMap">;

export type DocProtectionEventRow = {
  id: string;
  artifactId: string;
  tabId: string;
  nodeId: string;
  action: "protect" | "unprotect";
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocSurface;
  sessionId: string;
  incarnation: string;
  createdAt: Date;
  authorName?: string | null;
};

export type DocPublishedRevisionRow = {
  id: string;
  artifactId: string;
  tabId: string;
  revision: number;
  formatVersion: number;
  seqFrom: number;
  seqTo: number;
  createdAt: Date;
};

export type DocPublishedRevisionDetail = DocPublishedRevisionRow & {
  storageKey: string;
  sha256: string;
  blockIndex?: unknown;
};

export type DocHistoryPruneInput = {
  artifactId: string;
  limit?: number;
};

export type DocHistoryPruneResult = {
  deletedVersionIds: string[];
  deletedRows: number;
  keptAutomaticVersionIds: string[];
};

export type DocNamedVersionCommitOutcome =
  | { status: "created"; rows: DocVersionRow[] }
  | { status: "not_found"; reason?: string }
  | { status: "forbidden"; reason?: string }
  | { status: "failed"; reason?: string };

export type DocSuggestionDecisionCommit = {
  requestKey: string;
  requestDigest: string;
  verdict: "accept";
  suggestionIds: readonly string[];
};

export type DocSuggestionDecisionResult = {
  verdict: DocSuggestionVerdict;
  suggestionIds: string[];
  summary: DocBatchSummary | null;
};

export type DocCommitInput = {
  artifactId: string;
  requestKey: string;
  requestDigest: string;
  actor: DocActor;
  now: Date;
  expectedTabs: readonly { tabId: string; seq: number; protectedNodes?: readonly string[] }[];
  affectedTabs: readonly DocCommitTab[];
  logs: readonly DocLogEntry[];
  summary: DocBatchSummary;
  version: DocVersionCommit;
  suggestionDecision?: DocSuggestionDecisionCommit;
};

export type DocCommitOutcome =
  | { status: "committed" }
  | { status: "replayed"; record: DocRequestRecord }
  | { status: "payload_mismatch"; record: DocRequestRecord }
  | { status: "concurrent_edit"; currentSeqs: Record<string, number> }
  | { status: "suggestion_conflict"; suggestionIds?: string[] }
  | { status: "suggestion_not_found"; suggestionIds?: string[] }
  | { status: "forbidden"; reason?: string }
  | { status: "not_found" }
  | { status: "failed" };

export type DocSuggestionRecord = DocSuggestionRowLike & { readonly authorName?: string | null };

export type DocSuggestionCreateStoreInput = {
  suggestion: DocSuggestionRecord;
  actor: DocActor;
  now: Date;
};

export type DocSuggestionCreateStoreOutcome =
  | { status: "created" }
  | { status: "concurrent_edit"; currentSeq?: number }
  | { status: "forbidden"; reason?: string }
  | { status: "not_found" }
  | { status: "failed" };

export type DocSuggestionDecisionRecord = {
  requestKey: string;
  artifactId: string;
  requestDigest: string;
  verdict: DocSuggestionVerdict;
  suggestionIds: string[];
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocSurface;
  sessionId: string;
  incarnation: string;
  result: DocSuggestionDecisionResult;
  createdAt: Date;
};

export type DocSuggestionDecisionStoreInput = {
  artifactId: string;
  requestKey: string;
  requestDigest: string;
  verdict: DocSuggestionVerdict;
  suggestionIds: readonly string[];
  actor: DocActor;
  now: Date;
};

export type DocSuggestionDecisionStoreOutcome =
  | { status: "committed" }
  | { status: "replayed"; record: DocSuggestionDecisionRecord }
  | { status: "payload_mismatch" }
  | { status: "conflict"; suggestionIds?: string[] }
  | { status: "forbidden"; reason?: string }
  | { status: "not_found"; reason?: string }
  | { status: "failed" };

export type DocProvenanceLogEntry = {
  artifactId: string;
  tabId: string;
  seq: number;
  baseSeq: number;
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocSurface;
  transactionId: string;
  sessionId: string;
  incarnation: string;
  payloadDigest: string;
  idempotencyKey: string;
  ops: unknown;
  result: string;
  createdAt: Date;
};

export type DocProtectionCommitInput = {
  artifactId: string;
  actor: DocActor;
  now: Date;
  tabId: string;
  add: readonly string[];
  remove: readonly string[];
  expectedSeq?: number;
};

export type DocProtectionCommitOutcome =
  | { status: "updated"; seq: number; protectedNodes: string[] }
  | { status: "forbidden"; reason?: string }
  | { status: "not_found" }
  | { status: "concurrent_edit"; currentSeq: number }
  | { status: "failed" };

export type DocPersistenceStore = {
  readDocSuggestion?(suggestionId: string): Promise<DocSuggestionRecord | null>;
  listDocSuggestions?(input: {
    artifactId: string;
    tabId?: string;
    status?: DocSuggestionStatus;
    limit?: number;
  }): Promise<DocSuggestionRecord[]>;
  createDocSuggestion?(input: DocSuggestionCreateStoreInput): Promise<DocSuggestionCreateStoreOutcome>;
  readDocSuggestionDecision?(requestKey: string): Promise<DocSuggestionDecisionRecord | null>;
  commitDocSuggestionDecision?(
    input: DocSuggestionDecisionStoreInput,
  ): Promise<DocSuggestionDecisionStoreOutcome>;
  readDocAccess(input: { artifactId: string; authorId: string }): Promise<DocAccess | null>;
  readDocRequest(requestKey: string): Promise<DocRequestRecord | null>;
  readDocDrafts(input: { artifactId: string }): Promise<{ tabIds: string[]; drafts: DocStoredDraft[] }>;
  commitDocBatch(input: DocCommitInput): Promise<DocCommitOutcome>;
  readDocLog?(input: { artifactId: string; tabId?: string }): Promise<DocProvenanceLogEntry[]>;
  updateDocProtection?(input: DocProtectionCommitInput): Promise<DocProtectionCommitOutcome>;
  listDocVersions?(input: { artifactId: string; limit?: number }): Promise<DocVersionSummaryRow[]>;
  getDocVersion?(input: { artifactId: string; versionId: string }): Promise<DocVersionRow[]>;
  createDocNamedVersion?(input: {
    artifactId: string;
    name: string;
    versionId: string;
    actor: DocActor;
    now: Date;
  }): Promise<DocNamedVersionCommitOutcome>;
  pruneDocHistory?(input: DocHistoryPruneInput): Promise<DocHistoryPruneResult>;
  listDocProtectionEvents?(input: { artifactId: string; limit?: number }): Promise<DocProtectionEventRow[]>;
  listDocPublishedRevisions?(input: { artifactId: string }): Promise<DocPublishedRevisionRow[]>;
  getDocPublishedRevision?(input: {
    artifactId: string;
    revisionId: string;
  }): Promise<DocPublishedRevisionDetail | null>;
};

export type DocPersistInput = {
  suggestionDecision?: DocSuggestionDecisionCommit;
  readonly store: DocPersistenceStore;
  readonly artifactId: string;
  readonly requestKey: string;
  readonly actor: DocActor;
  readonly operations: readonly DocDocumentOperation[];
  readonly now?: Date;
  readonly toolInputDigest?: string;
  readonly appliedOps?: number;
};

export type DocPersistOptions = {
  readonly serverLimits?: Partial<DocLimits>;
};

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fail = (
  kind: DocPersistFailure["kind"],
  reason: string,
  extra: Partial<Omit<DocPersistFailure, "ok" | "kind" | "reason">> = {},
): DocPersistFailure => ({ ok: false, kind, reason, ...extra });

const requestDigestOf = (input: {
  artifactId: string;
  actor: DocActor;
  operations: readonly DocDocumentOperation[];
}): string =>
  sha256Hex(
    canonicalJsonValue({
      artifactId: input.artifactId,
      actor: {
        authorId: input.actor.authorId,
        authorKind: input.actor.authorKind,
        surface: input.actor.surface,
        sessionId: input.actor.sessionId,
        incarnation: input.actor.incarnation,
      },
      operations: input.operations,
    }),
  );

const validateActor = (actor: unknown): DocPersistFailure | DocActor => {
  if (!isRecord(actor)) return fail("validation", "actor_required");
  const { authorId, authorKind, surface, sessionId, incarnation } = actor;
  if (typeof authorId !== "string" || authorId.length === 0 || authorId.length > 200)
    return fail("validation", "author_id_required");
  if (typeof authorKind !== "string" || !(DOCUMENT_AUTHOR_KINDS as readonly string[]).includes(authorKind))
    return fail("validation", "unknown_author_kind");
  if (typeof surface !== "string" || !(DOCUMENT_SURFACES as readonly string[]).includes(surface))
    return fail("validation", "unknown_surface");
  if (typeof sessionId !== "string" || !CONTEXT_PATTERN.test(sessionId))
    return fail("validation", "session_id_required");
  if (typeof incarnation !== "string" || !CONTEXT_PATTERN.test(incarnation))
    return fail("validation", "incarnation_required");
  const rawScopes = (actor as Record<string, unknown>).scopes;
  if (rawScopes !== undefined && (!Array.isArray(rawScopes) || rawScopes.some((scope) => typeof scope !== "string")))
    return fail("validation", "scopes_invalid");
  return {
    authorId,
    authorKind: authorKind as DocumentAuthorKind,
    surface: surface as DocSurface,
    sessionId,
    incarnation,
    ...(rawScopes === undefined ? {} : { scopes: rawScopes as string[] }),
  };
};

export const validateDocActor = validateActor;

const validateRequestKey = (value: unknown): string | DocPersistFailure => {
  if (typeof value !== "string" || !REQUEST_KEY_PATTERN.test(value)) return fail("validation", "request_key_invalid");
  return value;
};

const serverLimitsValid = (value: unknown): value is Partial<DocLimits> | undefined => {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const known = new Set(Object.keys(DOC_LIMITS));
  return Object.entries(value).every(
    ([key, limit]) => known.has(key) && Number.isSafeInteger(limit) && (limit as number) >= 1,
  );
};

const referencedTabsOf = (operations: unknown): Set<string> => {
  const tabs = new Set<string>();
  if (!Array.isArray(operations)) return tabs;
  for (const raw of operations) {
    if (!isRecord(raw)) continue;
    if (raw.kind === "tab_batch") {
      if (typeof raw.tabId === "string") tabs.add(raw.tabId);
      continue;
    }
    if (raw.kind === "move_between_tabs" || raw.kind === "copy_between_tabs") {
      for (const side of [raw.source, raw.target]) {
        if (isRecord(side) && typeof side.tabId === "string") tabs.add(side.tabId);
      }
    }
  }
  return tabs;
};

const sortedTabsOf = <T extends { tabId: string }>(tabs: readonly T[]): T[] =>
  [...tabs].sort((left, right) => (left.tabId < right.tabId ? -1 : left.tabId > right.tabId ? 1 : 0));

const mapOperationError = (error: DocOperationError): DocPersistFailure => {
  if (error.code === "concurrent_edit") {
    const detail = error.detail ?? {};
    const currentSourceSeq =
      error.currentSourceSeq ?? (typeof detail.currentSourceSeq === "number" ? detail.currentSourceSeq : undefined);
    const currentTargetSeq =
      error.currentTargetSeq ?? (typeof detail.currentTargetSeq === "number" ? detail.currentTargetSeq : undefined);
    return fail("concurrent_edit", "concurrent_edit", {
      opIndex: error.opIndex,
      ...(error.tabId === undefined ? {} : { tabId: error.tabId }),
      pointer: error.pointer,
      ...(error.currentSeq === undefined ? {} : { currentSeq: error.currentSeq }),
      ...(currentSourceSeq === undefined ? {} : { currentSourceSeq }),
      ...(currentTargetSeq === undefined ? {} : { currentTargetSeq }),
      detail: error.detail,
    });
  }
  if (error.reason === "unsupported_document_version")
    return fail("operation_rejected", "unsupported_document_version", {
      opIndex: error.opIndex,
      ...(error.tabId === undefined ? {} : { tabId: error.tabId }),
      pointer: error.pointer,
      detail: error.detail,
    });
  return fail("operation_rejected", error.reason, {
    opIndex: error.opIndex,
    ...(error.tabId === undefined ? {} : { tabId: error.tabId }),
    ...(error.nodeId === undefined ? {} : { nodeId: error.nodeId }),
    pointer: error.pointer,
    ...(error.detail === undefined ? {} : { detail: error.detail }),
    ...(error.validation === undefined ? {} : { validation: error.validation }),
  });
};

const validateLogs = (
  artifactId: string,
  logs: readonly DocLogEntry[],
  affected: readonly DocCommitTab[],
): DocPersistFailure | null => {
  const keys = new Set<string>();
  const affectedById = new Map(affected.map((tab) => [tab.tabId, tab] as const));
  const lastByTab = new Map<string, DocLogEntry>();
  const seqsByTab = new Map<string, Set<number>>();
  for (const entry of logs) {
    if (entry.artifactId !== artifactId) return fail("error", "doc_log_incoherent");
    if (entry.payload.opFormat !== "doc" || entry.payload.schemaVersion !== 1)
      return fail("error", "doc_log_incoherent");
    if (!Array.isArray(entry.payload.ops)) return fail("error", "doc_log_incoherent");
    if (keys.has(entry.idempotencyKey)) return fail("error", "doc_log_incoherent");
    keys.add(entry.idempotencyKey);
    if (entry.payloadDigest !== payloadDigestOf(entry.payload)) return fail("error", "doc_log_incoherent");
    if (
      entry.idempotencyKey !==
      idempotencyKeyOf({
        artifactId,
        tabId: entry.tabId,
        baseSeq: entry.baseSeq,
        payloadDigest: entry.payloadDigest,
      })
    )
      return fail("error", "doc_log_incoherent");
    const tab = affectedById.get(entry.tabId);
    if (tab === undefined) return fail("error", "doc_log_incoherent");
    if (entry.seq <= entry.baseSeq || entry.seq > tab.seq) return fail("error", "doc_log_incoherent");
    const tabSeqs = seqsByTab.get(entry.tabId) ?? new Set<number>();
    if (tabSeqs.has(entry.seq)) return fail("error", "doc_log_incoherent");
    tabSeqs.add(entry.seq);
    seqsByTab.set(entry.tabId, tabSeqs);
    const previous = lastByTab.get(entry.tabId);
    if (previous === undefined || entry.seq > previous.seq) lastByTab.set(entry.tabId, entry);
  }
  for (const tab of affected) {
    const last = lastByTab.get(tab.tabId);
    if (last === undefined || last.seq !== tab.seq || last.stateDigest !== tab.digest)
      return fail("error", "doc_log_incoherent");
  }
  return null;
};

const recordedValueOf = (record: DocRequestRecord, replayed: boolean): DocPersistValue => ({
  artifactId: record.artifactId,
  requestKey: record.requestKey,
  replayed,
  tabs: record.result.tabs,
  affectedTabIds: record.result.affectedTabIds,
  logs: record.result.logs,
  transactionIds: record.result.transactionIds,
  documentDigest: record.result.documentDigest,
  ...(record.result.toolInputDigest === undefined ? {} : { toolInputDigest: record.result.toolInputDigest }),
  ...(record.result.appliedOps === undefined ? {} : { appliedOps: record.result.appliedOps }),
});

const replayOrMismatch = (record: DocRequestRecord, artifactId: string, requestDigest: string): DocPersistResult =>
  record.artifactId === artifactId && record.requestDigest === requestDigest
    ? { ok: true, value: recordedValueOf(record, true) }
    : fail("operation_rejected", "request_payload_mismatch", {
        detail: { requestKey: record.requestKey },
      });

const currentSeqsFailure = (
  operations: readonly DocDocumentOperation[],
  currentSeqs: Record<string, number>,
): DocPersistFailure => {
  const first = Array.isArray(operations) ? operations[0] : undefined;
  if (isRecord(first) && (first.kind === "move_between_tabs" || first.kind === "copy_between_tabs")) {
    const source = isRecord(first.source) && typeof first.source.tabId === "string" ? first.source.tabId : undefined;
    const target = isRecord(first.target) && typeof first.target.tabId === "string" ? first.target.tabId : undefined;
    const currentSourceSeq = source === undefined ? undefined : currentSeqs[source];
    const currentTargetSeq = target === undefined ? undefined : currentSeqs[target];
    return fail("concurrent_edit", "concurrent_edit", {
      opIndex: 0,
      ...(source === undefined ? {} : { tabId: source }),
      ...(currentSourceSeq === undefined ? {} : { currentSourceSeq }),
      ...(currentTargetSeq === undefined ? {} : { currentTargetSeq }),
      pointer: "/operations/0/source/baseSeq",
      detail: {
        ...(source === undefined ? {} : { sourceTabId: source }),
        ...(target === undefined ? {} : { targetTabId: target }),
        ...(currentSourceSeq === undefined ? {} : { currentSourceSeq }),
        ...(currentTargetSeq === undefined ? {} : { currentTargetSeq }),
      },
    });
  }
  const tabId = isRecord(first) && typeof first.tabId === "string" ? first.tabId : undefined;
  const currentSeq = tabId === undefined ? undefined : currentSeqs[tabId];
  return fail("concurrent_edit", "concurrent_edit", {
    opIndex: 0,
    ...(tabId === undefined ? {} : { tabId }),
    ...(currentSeq === undefined ? {} : { currentSeq }),
    pointer: "/operations/0/baseSeq",
    detail: { ...(tabId === undefined ? {} : { tabId }), ...(currentSeq === undefined ? {} : { currentSeq }) },
  });
};

const CLIENT_AUTHORSHIP_FIELDS = [
  "author",
  "authorId",
  "authorKind",
  "surface",
  "sessionId",
  "incarnation",
  "clientAuthor",
] as const;

const clientAuthorshipFailure = (input: Record<string, unknown>): DocPersistFailure | null => {
  for (const field of CLIENT_AUTHORSHIP_FIELDS) {
    if (Object.hasOwn(input, field))
      return fail("validation", "client_authorship_not_allowed", { pointer: `/${field}` });
  }
  return null;
};

const roleOfAccess = (access: DocAccess): string =>
  access.role !== undefined ? access.role : access.canWrite ? "owner" : "none";

const mapPermissionFailure = (failure: DocPermissionFailure): DocPersistFailure => {
  if (failure.kind === "wrong_kind")
    return fail("wrong_kind", failure.reason, failure.detail === undefined ? {} : { detail: failure.detail });
  if (failure.reason === "block_protected")
    return fail("operation_rejected", "block_protected", {
      ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
      ...(failure.tabId === undefined ? {} : { tabId: failure.tabId }),
      ...(failure.nodeId === undefined ? {} : { nodeId: failure.nodeId }),
      ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
      ...(failure.detail === undefined ? {} : { detail: failure.detail }),
    });
  if (failure.kind === "validation") return fail("validation", failure.reason, { detail: failure.detail });
  if (failure.kind === "operation_rejected")
    return fail("operation_rejected", failure.reason, {
      ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
      ...(failure.tabId === undefined ? {} : { tabId: failure.tabId }),
      ...(failure.nodeId === undefined ? {} : { nodeId: failure.nodeId }),
      ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
      ...(failure.detail === undefined ? {} : { detail: failure.detail }),
    });
  return fail("forbidden", failure.reason, failure.detail === undefined ? {} : { detail: failure.detail });
};

const authorizePersistenceAccess = (
  actor: DocActor,
  access: DocAccess,
  mode: "read" | "write" | "replay",
  scopes?: readonly string[],
): DocPermissionResult => {
  const role = roleOfAccess(access);
  const normalized = normalizeDocRole(role);
  if (!access.exists) return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
  if (access.kind !== undefined && access.kind !== "doc")
    return { ok: false, kind: "wrong_kind", reason: "artifact_kind_not_supported" };
  if (access.active === false) return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
  if (normalized === null) return { ok: false, kind: "validation", reason: "unknown_role" };
  if (mode === "read") {
    if (access.canRead === false) return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
    return authorizeDocRead({
      actor,
      role,
      ...(scopes === undefined ? {} : { scopes }),
    });
  }
  if (mode === "replay")
    return authorizeDocReplay({
      actor,
      role,
      ...(scopes === undefined ? {} : { scopes }),
    });
  if (!access.canWrite) return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
  return authorizeDocAccess({
    actor,
    role,
    mode: "write",
    ...(scopes === undefined ? {} : { scopes }),
  });
};

export const validateDocRequestKey = validateRequestKey;
export const mapDocPermissionFailure = mapPermissionFailure;
export const authorizeDocPersistenceAccess = authorizePersistenceAccess;

const protectedNodesOf = (draft: DocStoredDraft): string[] =>
  Array.isArray(draft.protectedNodes) ? draft.protectedNodes.filter((nodeId) => typeof nodeId === "string").sort() : [];

const protectedNodesForResult = (allProtected: readonly string[], state: DocState): string[] =>
  allProtected.filter((nodeId) => docStateContainsNode(state, nodeId)).sort();

export async function persistDocDocumentBatch(
  input: DocPersistInput,
  options: DocPersistOptions = {},
): Promise<DocPersistResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if ("limits" in input) return fail("validation", "client_limits_not_allowed");
  const clientAuthorship = clientAuthorshipFailure(input);
  if (clientAuthorship !== null) return clientAuthorship;
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return fail("validation", "artifact_id_required");
  const requestKey = validateRequestKey(input.requestKey);
  if (typeof requestKey !== "string") return requestKey;
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (!Array.isArray(input.operations) || input.operations.length === 0)
    return fail("validation", "operations_required");
  if (!isRecord(input.store)) return fail("validation", "store_required");
  if (input.toolInputDigest !== undefined && typeof input.toolInputDigest !== "string")
    return fail("validation", "tool_input_digest_invalid");
  if (input.appliedOps !== undefined && (!Number.isSafeInteger(input.appliedOps) || input.appliedOps < 0))
    return fail("validation", "applied_ops_invalid");
  const store = input.store;
  const artifactId = input.artifactId;
  const requestDigest = requestDigestOf({ artifactId, actor, operations: input.operations });

  const access = await store.readDocAccess({ artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const accessDecision = authorizePersistenceAccess(actor, access, "write", actor.scopes);
  if (!accessDecision.ok) return mapPermissionFailure(accessDecision);

  const existing = await store.readDocRequest(requestKey);
  if (existing !== null) return replayOrMismatch(existing, artifactId, requestDigest);

  const context = await store.readDocDrafts({ artifactId });
  const draftById = new Map(context.drafts.map((draft) => [draft.tabId, draft] as const));
  const knownTabs = new Set([...context.tabIds, ...context.drafts.map((draft) => draft.tabId)]);
  const referenced = referencedTabsOf(input.operations);
  for (const tabId of referenced) {
    if (!knownTabs.has(tabId)) continue;
    const draft = draftById.get(tabId);
    if (draft === undefined) return fail("not_found", "draft_not_found", { tabId });
    if (draft.formatVersion !== 2) {
      if (draft.formatVersion === 1)
        return fail("operation_rejected", "version_mismatch", {
          tabId,
          expectedFormatVersion: 2,
          actualFormatVersion: 1,
        });
      return fail("operation_rejected", "unsupported_document_version", {
        tabId,
        formatVersion: draft.formatVersion,
      });
    }
  }

  const snapshots: DocTabSnapshot[] = [];
  const expectedTabs: { tabId: string; seq: number; protectedNodes: string[] }[] = [];
  const allProtected = new Set<string>();
  for (const draft of sortedTabsOf(context.drafts)) {
    if (draft.formatVersion !== 2) continue;
    if (draft.seq < 0 || !Number.isSafeInteger(draft.seq))
      return fail("error", "draft_state_invalid", { tabId: draft.tabId });
    const expectedMap = buildAnchorMap(draft.anchors);
    if (canonicalJsonValue(expectedMap) !== canonicalJsonValue(draft.anchorMap))
      return fail("error", "draft_state_invalid", { tabId: draft.tabId });
    const protectedNodes = protectedNodesOf(draft);
    for (const nodeId of protectedNodes) allProtected.add(nodeId);
    snapshots.push({
      tabId: draft.tabId,
      state: draft.state as DocState,
      seq: draft.seq,
      anchors: draft.anchors,
    });
    expectedTabs.push({ tabId: draft.tabId, seq: draft.seq, protectedNodes });
  }
  if (snapshots.length === 0) return fail("not_found", "draft_not_found");

  const permissions = authorizeDocOperations({
    actor,
    role: roleOfAccess(access),
    tabs: snapshots.map((snapshot) => ({
      tabId: snapshot.tabId,
      state: snapshot.state,
      protectedNodes: protectedNodesOf(
        context.drafts.find((draft) => draft.tabId === snapshot.tabId) as DocStoredDraft,
      ),
    })),
    operations: input.operations,
    ...(actor.scopes === undefined ? {} : { scopes: actor.scopes }),
  });
  if (!permissions.ok) return mapPermissionFailure(permissions);

  if (!serverLimitsValid(options.serverLimits)) return fail("error", "doc_limits_invalid");
  const batchInput: DocDocumentBatchInput = {
    artifactId,
    tabs: snapshots,
    operations: input.operations,
    ...(options.serverLimits === undefined ? {} : { limits: options.serverLimits }),
  };
  let reduced;
  try {
    reduced = applyDocDocumentBatch(batchInput);
  } catch (caught) {
    return fail("error", caught instanceof RangeError ? "doc_limits_invalid" : "doc_batch_failed");
  }
  if (!reduced.ok) return mapOperationError(reduced.error);

  const snapshotSeqById = new Map(expectedTabs.map((tab) => [tab.tabId, tab.seq] as const));
  const operationsByTab = new Map<string, DocTabOperation[]>();
  for (const entry of reduced.value.logs) {
    const list = operationsByTab.get(entry.tabId) ?? [];
    list.push(...entry.payload.ops);
    operationsByTab.set(entry.tabId, list);
  }
  const affectedTabs: DocCommitTab[] = sortedTabsOf(
    reduced.value.tabs.filter((tab) => reduced.value.affectedTabIds.includes(tab.tabId)),
  ).map((tab) => {
    const previous = draftById.get(tab.tabId);
    const previousState = previous?.state as DocState | undefined;
    const operations = operationsByTab.get(tab.tabId) ?? [];
    const provenance =
      previous === undefined || previousState === undefined
        ? emptyDocProvenance()
        : updateDocProvenance({
            provenance: normalizeDocProvenance(previous.provenance),
            state: previousState,
            tabId: tab.tabId,
            operations,
          });
    return {
      tabId: tab.tabId,
      expectedSeq: snapshotSeqById.get(tab.tabId) ?? -1,
      seq: tab.seq,
      state: tab.state,
      anchors: tab.anchors,
      anchorMap: tab.anchorMap,
      digest: tab.digest,
      protectedNodes: protectedNodesForResult([...allProtected], tab.state),
      provenance,
    };
  });
  const logFailure = validateLogs(artifactId, reduced.value.logs, affectedTabs);
  if (logFailure !== null) return logFailure;

  const summary: DocBatchSummary = {
    tabs: sortedTabsOf(reduced.value.tabs).map((tab) => ({
      tabId: tab.tabId,
      seq: tab.seq,
      digest: tab.digest,
      anchorMap: tab.anchorMap,
    })),
    affectedTabIds: [...reduced.value.affectedTabIds].sort(),
    logs: reduced.value.logs.map((entry) => ({
      tabId: entry.tabId,
      role: entry.role,
      baseSeq: entry.baseSeq,
      seq: entry.seq,
      payloadDigest: entry.payloadDigest,
      stateDigest: entry.stateDigest,
      idempotencyKey: entry.idempotencyKey,
      transactionId: entry.transactionId,
    })),
    transactionIds: reduced.value.transactionIds,
    documentDigest: reduced.value.documentDigest,
    ...(input.toolInputDigest === undefined ? {} : { toolInputDigest: input.toolInputDigest }),
    ...(input.appliedOps === undefined ? {} : { appliedOps: input.appliedOps }),
  };

  const restoreByTab = new Map<string, string | null>();
  for (const operation of input.operations) {
    if (operation.kind !== "tab_batch") continue;
    for (const inner of operation.operations) {
      if (inner.op === "restore_state") {
        restoreByTab.set(operation.tabId, inner.restoredFromVersionId ?? null);
        break;
      }
    }
  }
  const affectedSet = new Set(reduced.value.affectedTabIds);
  const version: DocVersionCommit = {
    versionId: randomUUID(),
    entries: [...affectedSet]
      .sort()
      .map((tabId) =>
        restoreByTab.has(tabId)
          ? { tabId, action: "restore" as const, restoredFromVersionId: restoreByTab.get(tabId) ?? null }
          : { tabId, action: "edit" as const, restoredFromVersionId: null },
      ),
  };
  const outcome = await store.commitDocBatch({
    artifactId,
    requestKey,
    requestDigest,
    actor,
    now: input.now ?? new Date(),
    expectedTabs,
    affectedTabs,
    logs: reduced.value.logs,
    summary,
    version,
    ...(input.suggestionDecision === undefined ? {} : { suggestionDecision: input.suggestionDecision }),
  });
  if (outcome.status === "committed")
    return {
      ok: true,
      value: { artifactId, requestKey, replayed: false, ...summary },
    };
  if (outcome.status === "replayed") return replayOrMismatch(outcome.record, artifactId, requestDigest);
  if (outcome.status === "payload_mismatch")
    return fail("operation_rejected", "request_payload_mismatch", { detail: { requestKey } });
  if (outcome.status === "concurrent_edit") return currentSeqsFailure(input.operations, outcome.currentSeqs);
  if (outcome.status === "suggestion_conflict")
    return fail("operation_rejected", "suggestion_is_not_open", {
      detail: { suggestionIds: outcome.suggestionIds ?? [] },
    });
  if (outcome.status === "suggestion_not_found")
    return fail("not_found", "suggestion_not_found", {
      detail: { suggestionIds: outcome.suggestionIds ?? [] },
    });
  if (outcome.status === "forbidden") {
    if (outcome.reason === "scopes_invalid") return fail("validation", "scopes_invalid");
    if (outcome.reason === "insufficient_scope") return fail("forbidden", "insufficient_scope");
    return fail("forbidden", "artifact_forbidden");
  }
  if (outcome.status === "not_found") return fail("not_found", "artifact_not_found");
  return fail("error", "doc_commit_failed");
}

export type DocAuthorizedReadInput = {
  readonly store: DocPersistenceStore;
  readonly artifactId: string;
  readonly actor: DocActor;
  readonly scopes?: readonly string[];
};

export type DocAuthorizedReadValue = {
  artifactId: string;
  drafts: DocStoredDraft[];
  protectedNodesByTab: Record<string, string[]>;
};

export type DocAuthorizedReadResult = { ok: true; value: DocAuthorizedReadValue } | DocPersistFailure;

export async function readDocDocumentAuthorized(input: DocAuthorizedReadInput): Promise<DocAuthorizedReadResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return fail("validation", "artifact_id_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (!isRecord(input.store)) return fail("validation", "store_required");
  const access = await input.store.readDocAccess({ artifactId: input.artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const decision = authorizePersistenceAccess(actor, access, "read", input.scopes ?? actor.scopes);
  if (!decision.ok) return mapPermissionFailure(decision);
  const context = await input.store.readDocDrafts({ artifactId: input.artifactId });
  const protectedNodesByTab: Record<string, string[]> = {};
  const drafts = sortedTabsOf(context.drafts).map((draft) => {
    const protectedNodes = protectedNodesOf(draft);
    protectedNodesByTab[draft.tabId] = protectedNodes;
    return { ...draft, protectedNodes };
  });
  return { ok: true, value: { artifactId: input.artifactId, drafts, protectedNodesByTab } };
}

export type DocLogReadInput = {
  readonly store: DocPersistenceStore;
  readonly artifactId: string;
  readonly actor: DocActor;
  readonly scopes?: readonly string[];
  readonly tabId?: string;
};

export type DocLogReadResult =
  { ok: true; value: { artifactId: string; entries: DocProvenanceLogEntry[] } } | DocPersistFailure;

export async function readDocLogAuthorized(input: DocLogReadInput): Promise<DocLogReadResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return fail("validation", "artifact_id_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (!isRecord(input.store)) return fail("validation", "store_required");
  if (typeof input.store.readDocLog !== "function") return fail("error", "doc_log_unavailable");
  const access = await input.store.readDocAccess({ artifactId: input.artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const decision = authorizePersistenceAccess(actor, access, "read", input.scopes ?? actor.scopes);
  if (!decision.ok) return mapPermissionFailure(decision);
  const entries = await input.store.readDocLog({
    artifactId: input.artifactId,
    ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
  });
  return { ok: true, value: { artifactId: input.artifactId, entries } };
}

export type DocAuthorizedRequestInput = {
  readonly store: DocPersistenceStore;
  readonly requestKey: string;
  readonly actor: DocActor;
  readonly scopes?: readonly string[];
  readonly mode?: "read" | "write";
};

export type DocAuthorizedRequestResult =
  { ok: true; value: { record: DocRequestRecord; replayed: true } } | DocPersistFailure;

export async function readDocRequestAuthorized(
  input: DocAuthorizedRequestInput,
): Promise<DocAuthorizedRequestResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  const requestKey = validateRequestKey(input.requestKey);
  if (typeof requestKey !== "string") return requestKey;
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (!isRecord(input.store)) return fail("validation", "store_required");
  const record = await input.store.readDocRequest(requestKey);
  if (record === null) return fail("not_found", "request_not_found");
  if (record.authorId !== actor.authorId || record.surface !== actor.surface)
    return fail("forbidden", "request_actor_mismatch");
  const access = await input.store.readDocAccess({ artifactId: record.artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const decision = authorizePersistenceAccess(
    actor,
    access,
    input.mode === "write" ? "replay" : "read",
    input.scopes ?? actor.scopes,
  );
  if (!decision.ok) return mapPermissionFailure(decision);
  return { ok: true, value: { record, replayed: true } };
}

export type DocProtectionInput = {
  readonly store: DocPersistenceStore;
  readonly artifactId: string;
  readonly actor: DocActor;
  readonly tabId: string;
  readonly add?: readonly string[];
  readonly remove?: readonly string[];
  readonly expectedSeq?: number;
  readonly scopes?: readonly string[];
  readonly now?: Date;
};

export type DocProtectionResult =
  | { ok: true; value: { artifactId: string; tabId: string; seq: number; protectedNodes: string[] } }
  | DocPersistFailure;

export async function updateDocProtectedNodes(input: DocProtectionInput): Promise<DocProtectionResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return fail("validation", "artifact_id_required");
  if (typeof input.tabId !== "string" || input.tabId.length === 0) return fail("validation", "tab_id_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  const add = Array.isArray(input.add) ? input.add : [];
  const remove = Array.isArray(input.remove) ? input.remove : [];
  if (add.length === 0 && remove.length === 0) return fail("validation", "protection_change_required");
  for (const [label, list] of [
    ["add", add],
    ["remove", remove],
  ] as const) {
    if (list.some((nodeId) => typeof nodeId !== "string" || !/^n_[0-9a-f]{32}$/.test(nodeId)))
      return fail("validation", "invalid_node_id", { pointer: `/${label}` });
  }
  if (!isRecord(input.store)) return fail("validation", "store_required");
  if (typeof input.store.updateDocProtection !== "function") return fail("error", "doc_protection_unavailable");
  const access = await input.store.readDocAccess({ artifactId: input.artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const decision = authorizeDocProtectionChange({
    actor,
    role: roleOfAccess(access),
    ...((input.scopes ?? actor.scopes) === undefined
      ? {}
      : { scopes: (input.scopes ?? actor.scopes) as readonly string[] }),
  });
  if (!decision.ok) return mapPermissionFailure(decision);
  if (access.active === false) return fail("forbidden", "artifact_forbidden");
  const context = await input.store.readDocDrafts({ artifactId: input.artifactId });
  const draft = context.drafts.find((candidate) => candidate.tabId === input.tabId);
  if (draft === undefined) return fail("not_found", "draft_not_found", { tabId: input.tabId });
  if (draft.formatVersion !== 2)
    return fail("operation_rejected", "version_mismatch", {
      tabId: input.tabId,
      expectedFormatVersion: 2,
      actualFormatVersion: draft.formatVersion,
    });
  for (const nodeId of add) {
    if (!docStateContainsNode(draft.state as DocState, nodeId))
      return fail("operation_rejected", "node_not_found", {
        tabId: input.tabId,
        nodeId,
        pointer: `/add`,
      });
  }
  const outcome = await input.store.updateDocProtection({
    artifactId: input.artifactId,
    actor,
    now: input.now ?? new Date(),
    tabId: input.tabId,
    add,
    remove,
    ...(input.expectedSeq === undefined ? {} : { expectedSeq: input.expectedSeq }),
  });
  if (outcome.status === "updated")
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        tabId: input.tabId,
        seq: outcome.seq,
        protectedNodes: outcome.protectedNodes,
      },
    };
  if (outcome.status === "forbidden") {
    if (outcome.reason === "scopes_invalid") return fail("validation", "scopes_invalid", { tabId: input.tabId });
    return fail("forbidden", outcome.reason ?? "artifact_forbidden", { tabId: input.tabId });
  }
  if (outcome.status === "not_found") return fail("not_found", "draft_not_found", { tabId: input.tabId });
  if (outcome.status === "concurrent_edit")
    return fail("concurrent_edit", "concurrent_edit", { tabId: input.tabId, currentSeq: outcome.currentSeq });
  return fail("error", "doc_protection_failed");
}

export type DocNamedVersionInput = {
  readonly store: DocPersistenceStore;
  readonly artifactId: string;
  readonly actor: DocActor;
  readonly name: string;
  readonly scopes?: readonly string[];
  readonly now?: Date;
};

export type DocNamedVersionValue = {
  artifactId: string;
  versionId: string;
  name: string;
  createdAt: Date;
  tabs: { tabId: string; seq: number }[];
};

export type DocNamedVersionResult = { ok: true; value: DocNamedVersionValue } | DocPersistFailure;

export async function createDocNamedVersion(input: DocNamedVersionInput): Promise<DocNamedVersionResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return fail("validation", "artifact_id_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (typeof input.name !== "string") return fail("validation", "version_name_required");
  const name = input.name.trim();
  if (name.length === 0 || name.length > DOCUMENT_VERSION_NAME_MAX_CHARS)
    return fail("validation", "version_name_invalid");
  if (!isRecord(input.store)) return fail("validation", "store_required");
  if (typeof input.store.createDocNamedVersion !== "function") return fail("error", "doc_version_unavailable");
  const access = await input.store.readDocAccess({ artifactId: input.artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const decision = authorizePersistenceAccess(actor, access, "write", input.scopes ?? actor.scopes);
  if (!decision.ok) return mapPermissionFailure(decision);
  if (access.active === false) return fail("forbidden", "artifact_forbidden");
  const now = input.now ?? new Date();
  const versionId = randomUUID();
  const outcome = await input.store.createDocNamedVersion({
    artifactId: input.artifactId,
    name,
    versionId,
    actor,
    now,
  });
  if (outcome.status === "created") {
    const tabs = outcome.rows
      .map((row) => ({ tabId: row.tabId, seq: row.seq }))
      .sort((left, right) => (left.tabId < right.tabId ? -1 : left.tabId > right.tabId ? 1 : 0));
    return {
      ok: true,
      value: { artifactId: input.artifactId, versionId, name, createdAt: now, tabs },
    };
  }
  if (outcome.status === "not_found")
    return fail("not_found", outcome.reason ?? "draft_not_found", { detail: { reason: outcome.reason } });
  if (outcome.status === "forbidden")
    return fail("forbidden", outcome.reason === "insufficient_scope" ? "insufficient_scope" : "artifact_forbidden");
  return fail("error", "doc_version_failed");
}

export const createDocOperationApplier = (options: DocPersistOptions = {}) => {
  return (input: {
    state: DocState;
    ops: readonly unknown[];
    seq: number;
    tabId?: string;
  }): { ok: true; state: DocState } | { ok: false; reason: string; opIndex?: number } => {
    if (!serverLimitsValid(options.serverLimits)) return { ok: false, reason: "doc_limits_invalid" };
    try {
      const replayed = applyDocOperations(input.state, input.ops as readonly DocTabOperation[], {
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        ...(options.serverLimits === undefined ? {} : { limits: options.serverLimits }),
      });
      if (!replayed.ok) return { ok: false, reason: replayed.error.reason, opIndex: replayed.error.opIndex };
      return { ok: true, state: replayed.value.state };
    } catch (caught) {
      return {
        ok: false,
        reason: caught instanceof RangeError ? "doc_limits_invalid" : "doc_replay_failed",
      };
    }
  };
};

export const docOperationApplier = createDocOperationApplier();
