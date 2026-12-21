import { createHash, randomUUID } from "node:crypto";

import {
  applyDocV2DocumentBatch,
  applyDocV2Operations,
  buildAnchorMap,
  idempotencyKeyOf,
  payloadDigestOf,
  type DocV2Anchor,
  type DocV2AnchorMap,
  type DocV2DocumentBatchInput,
  type DocV2DocumentOperation,
  type DocV2LogEntry,
  type DocV2OperationError,
  type DocV2TabOperation,
  type DocV2TabSnapshot,
} from "@artiflow/domain/doc-v2-operations";
import { DOC_V2_LIMITS, canonicalJsonValue, type DocV2Limits, type DocV2State } from "@artiflow/domain/doc-v2";
import {
  authorizeDocV2Access,
  authorizeDocV2Operations,
  authorizeDocV2ProtectionChange,
  authorizeDocV2Read,
  authorizeDocV2Replay,
  docV2StateContainsNode,
  normalizeDocV2Role,
  type DocV2PermissionFailure,
  type DocV2PermissionResult,
} from "@artiflow/domain/doc-v2-permissions";

import {
  emptyDocV2Provenance,
  normalizeDocV2Provenance,
  updateDocV2Provenance,
  type DocV2Provenance,
} from "./doc-v2-provenance.ts";

import { DOCUMENT_AUTHOR_KINDS, DOCUMENT_V2_SURFACES, DOCUMENT_V2_VERSION_NAME_MAX_CHARS } from "./constants.ts";
import type {
  DocV2SuggestionRowLike,
  DocV2SuggestionStatus,
  DocV2SuggestionVerdict,
} from "@artiflow/domain/doc-v2-suggestions";

export type DocumentAuthorKind = (typeof DOCUMENT_AUTHOR_KINDS)[number];
export type DocV2Surface = (typeof DOCUMENT_V2_SURFACES)[number];

const REQUEST_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const CONTEXT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export type DocV2Actor = {
  readonly authorId: string;
  readonly authorKind: DocumentAuthorKind;
  readonly surface: DocV2Surface;
  readonly sessionId: string;
  readonly incarnation: string;
  readonly scopes?: readonly string[];
};

export type DocV2StoredDraft = {
  tabId: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  anchors: DocV2Anchor[];
  anchorMap: DocV2AnchorMap;
  protectedNodes?: string[];
  provenance?: DocV2Provenance;
};

export type DocV2Access = {
  exists: boolean;
  canWrite: boolean;
  canRead?: boolean;
  role?: string;
  active?: boolean;
};

export type DocV2LogSummary = {
  tabId: string;
  role: DocV2LogEntry["role"];
  baseSeq: number;
  seq: number;
  payloadDigest: string;
  stateDigest: string;
  idempotencyKey: string;
  transactionId: string;
};

export type DocV2TabSummary = {
  tabId: string;
  seq: number;
  digest: string;
  anchorMap: DocV2AnchorMap;
};

export type DocV2BatchSummary = {
  tabs: DocV2TabSummary[];
  affectedTabIds: string[];
  logs: DocV2LogSummary[];
  transactionIds: string[];
  documentDigest: string;
  toolInputDigest?: string;
  appliedOps?: number;
};

export type DocV2RequestRecord = {
  requestKey: string;
  artifactId: string;
  requestDigest: string;
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocV2Surface;
  sessionId: string;
  incarnation: string;
  transactionIds: string[];
  result: DocV2BatchSummary;
  createdAt: Date;
};

export type DocV2PersistValue = DocV2BatchSummary & {
  artifactId: string;
  requestKey: string;
  replayed: boolean;
};

export type DocV2PersistFailure = {
  ok: false;
  kind: "validation" | "not_found" | "forbidden" | "concurrent_edit" | "operation_rejected" | "error";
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
  validation?: DocV2OperationError["validation"];
};

export type DocV2PersistResult = { ok: true; value: DocV2PersistValue } | DocV2PersistFailure;

export type DocV2CommitTab = {
  tabId: string;
  expectedSeq: number;
  seq: number;
  state: DocV2State;
  anchors: DocV2Anchor[];
  anchorMap: DocV2AnchorMap;
  digest: string;
  protectedNodes?: string[];
  provenance?: DocV2Provenance;
};

export type DocV2VersionCommitEntry = {
  tabId: string;
  action: "edit" | "restore";
  restoredFromVersionId: string | null;
};

export type DocV2VersionCommit = {
  versionId: string;
  entries: readonly DocV2VersionCommitEntry[];
};

export type DocV2VersionRow = {
  versionId: string;
  artifactId: string;
  kind: "automatic" | "named";
  action: "edit" | "restore" | "named";
  name: string | null;
  tabId: string;
  seq: number;
  state: DocV2State;
  anchors: DocV2Anchor[];
  anchorMap: DocV2AnchorMap;
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocV2Surface;
  sessionId: string;
  incarnation: string;
  restoredFromVersionId: string | null;
  createdAt: Date;
  authorName?: string | null;
};

export type DocV2VersionSummaryRow = Omit<DocV2VersionRow, "state" | "anchors" | "anchorMap">;

export type DocV2ProtectionEventRow = {
  id: string;
  artifactId: string;
  tabId: string;
  nodeId: string;
  action: "protect" | "unprotect";
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocV2Surface;
  sessionId: string;
  incarnation: string;
  createdAt: Date;
  authorName?: string | null;
};

export type DocV2PublishedRevisionRow = {
  id: string;
  artifactId: string;
  tabId: string;
  revision: number;
  formatVersion: number;
  seqFrom: number;
  seqTo: number;
  createdAt: Date;
};

export type DocV2PublishedRevisionDetail = DocV2PublishedRevisionRow & {
  storageKey: string;
  sha256: string;
  blockIndex?: unknown;
};

export type DocV2HistoryPruneInput = {
  artifactId: string;
  limit?: number;
};

export type DocV2HistoryPruneResult = {
  deletedVersionIds: string[];
  deletedRows: number;
  keptAutomaticVersionIds: string[];
};

export type DocV2NamedVersionCommitOutcome =
  | { status: "created"; rows: DocV2VersionRow[] }
  | { status: "not_found"; reason?: string }
  | { status: "forbidden"; reason?: string }
  | { status: "failed"; reason?: string };

export type DocV2SuggestionDecisionCommit = {
  requestKey: string;
  requestDigest: string;
  verdict: "accept";
  suggestionIds: readonly string[];
};

export type DocV2SuggestionDecisionResult = {
  verdict: DocV2SuggestionVerdict;
  suggestionIds: string[];
  summary: DocV2BatchSummary | null;
};

export type DocV2CommitInput = {
  artifactId: string;
  requestKey: string;
  requestDigest: string;
  actor: DocV2Actor;
  now: Date;
  expectedTabs: readonly { tabId: string; seq: number; protectedNodes?: readonly string[] }[];
  affectedTabs: readonly DocV2CommitTab[];
  logs: readonly DocV2LogEntry[];
  summary: DocV2BatchSummary;
  version: DocV2VersionCommit;
  suggestionDecision?: DocV2SuggestionDecisionCommit;
};

export type DocV2CommitOutcome =
  | { status: "committed" }
  | { status: "replayed"; record: DocV2RequestRecord }
  | { status: "payload_mismatch"; record: DocV2RequestRecord }
  | { status: "concurrent_edit"; currentSeqs: Record<string, number> }
  | { status: "suggestion_conflict"; suggestionIds?: string[] }
  | { status: "suggestion_not_found"; suggestionIds?: string[] }
  | { status: "forbidden"; reason?: string }
  | { status: "not_found" }
  | { status: "failed" };

export type DocV2SuggestionRecord = DocV2SuggestionRowLike & { readonly authorName?: string | null };

export type DocV2SuggestionCreateStoreInput = {
  suggestion: DocV2SuggestionRecord;
  actor: DocV2Actor;
  now: Date;
};

export type DocV2SuggestionCreateStoreOutcome =
  | { status: "created" }
  | { status: "concurrent_edit"; currentSeq?: number }
  | { status: "forbidden"; reason?: string }
  | { status: "not_found" }
  | { status: "failed" };

export type DocV2SuggestionDecisionRecord = {
  requestKey: string;
  artifactId: string;
  requestDigest: string;
  verdict: DocV2SuggestionVerdict;
  suggestionIds: string[];
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocV2Surface;
  sessionId: string;
  incarnation: string;
  result: DocV2SuggestionDecisionResult;
  createdAt: Date;
};

export type DocV2SuggestionDecisionStoreInput = {
  artifactId: string;
  requestKey: string;
  requestDigest: string;
  verdict: DocV2SuggestionVerdict;
  suggestionIds: readonly string[];
  actor: DocV2Actor;
  now: Date;
};

export type DocV2SuggestionDecisionStoreOutcome =
  | { status: "committed" }
  | { status: "replayed"; record: DocV2SuggestionDecisionRecord }
  | { status: "payload_mismatch" }
  | { status: "conflict"; suggestionIds?: string[] }
  | { status: "forbidden"; reason?: string }
  | { status: "not_found"; reason?: string }
  | { status: "failed" };

export type DocV2ProvenanceLogEntry = {
  artifactId: string;
  tabId: string;
  seq: number;
  baseSeq: number;
  authorId: string;
  authorKind: DocumentAuthorKind;
  surface: DocV2Surface;
  transactionId: string;
  sessionId: string;
  incarnation: string;
  payloadDigest: string;
  idempotencyKey: string;
  ops: unknown;
  result: string;
  createdAt: Date;
};

export type DocV2ProtectionCommitInput = {
  artifactId: string;
  actor: DocV2Actor;
  now: Date;
  tabId: string;
  add: readonly string[];
  remove: readonly string[];
  expectedSeq?: number;
};

export type DocV2ProtectionCommitOutcome =
  | { status: "updated"; seq: number; protectedNodes: string[] }
  | { status: "forbidden"; reason?: string }
  | { status: "not_found" }
  | { status: "concurrent_edit"; currentSeq: number }
  | { status: "failed" };

export type DocV2PersistenceStore = {
  readDocV2Suggestion?(suggestionId: string): Promise<DocV2SuggestionRecord | null>;
  listDocV2Suggestions?(input: {
    artifactId: string;
    tabId?: string;
    status?: DocV2SuggestionStatus;
    limit?: number;
  }): Promise<DocV2SuggestionRecord[]>;
  createDocV2Suggestion?(input: DocV2SuggestionCreateStoreInput): Promise<DocV2SuggestionCreateStoreOutcome>;
  readDocV2SuggestionDecision?(requestKey: string): Promise<DocV2SuggestionDecisionRecord | null>;
  commitDocV2SuggestionDecision?(
    input: DocV2SuggestionDecisionStoreInput,
  ): Promise<DocV2SuggestionDecisionStoreOutcome>;
  readDocV2Access(input: { artifactId: string; authorId: string }): Promise<DocV2Access | null>;
  readDocV2Request(requestKey: string): Promise<DocV2RequestRecord | null>;
  readDocV2Drafts(input: { artifactId: string }): Promise<{ tabIds: string[]; drafts: DocV2StoredDraft[] }>;
  commitDocV2Batch(input: DocV2CommitInput): Promise<DocV2CommitOutcome>;
  readDocV2Log?(input: { artifactId: string; tabId?: string }): Promise<DocV2ProvenanceLogEntry[]>;
  updateDocV2Protection?(input: DocV2ProtectionCommitInput): Promise<DocV2ProtectionCommitOutcome>;
  readConversionMap?(input: { artifactId: string }): Promise<DocV2ConversionMap | null>;
  listDocV2Versions?(input: { artifactId: string; limit?: number }): Promise<DocV2VersionSummaryRow[]>;
  getDocV2Version?(input: { artifactId: string; versionId: string }): Promise<DocV2VersionRow[]>;
  createDocV2NamedVersion?(input: {
    artifactId: string;
    name: string;
    versionId: string;
    actor: DocV2Actor;
    now: Date;
  }): Promise<DocV2NamedVersionCommitOutcome>;
  pruneDocV2History?(input: DocV2HistoryPruneInput): Promise<DocV2HistoryPruneResult>;
  listDocV2ProtectionEvents?(input: { artifactId: string; limit?: number }): Promise<DocV2ProtectionEventRow[]>;
  listDocV2PublishedRevisions?(input: { artifactId: string }): Promise<DocV2PublishedRevisionRow[]>;
  getDocV2PublishedRevision?(input: {
    artifactId: string;
    revisionId: string;
  }): Promise<DocV2PublishedRevisionDetail | null>;
};

export type DocV2PersistInput = {
  suggestionDecision?: DocV2SuggestionDecisionCommit;
  readonly store: DocV2PersistenceStore;
  readonly artifactId: string;
  readonly requestKey: string;
  readonly actor: DocV2Actor;
  readonly operations: readonly DocV2DocumentOperation[];
  readonly now?: Date;
  readonly toolInputDigest?: string;
  readonly appliedOps?: number;
};

export type DocV2PersistOptions = {
  readonly serverLimits?: Partial<DocV2Limits>;
};

export type DocV2ConversionMap = {
  formatVersion: 1;
  kind: "doc-v2-conversion-map";
  schemaVersion: 1;
  artifactId: string;
  tabs: Record<string, unknown>;
};

export type DocV2ConversionMapWriteResult =
  | { saved: true }
  | {
      saved: false;
      reason: "invalid_map" | "map_conflict" | "artifact_not_found";
      pointer?: string;
      detail?: string;
      tabId?: string;
    };

export type DocV2ConversionMapStore = {
  writeConversionMap(input: { artifactId: string; map: DocV2ConversionMap }): Promise<DocV2ConversionMapWriteResult>;
  readConversionMap(input: { artifactId: string }): Promise<DocV2ConversionMap | null>;
};

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fail = (
  kind: DocV2PersistFailure["kind"],
  reason: string,
  extra: Partial<Omit<DocV2PersistFailure, "ok" | "kind" | "reason">> = {},
): DocV2PersistFailure => ({ ok: false, kind, reason, ...extra });

const requestDigestOf = (input: {
  artifactId: string;
  actor: DocV2Actor;
  operations: readonly DocV2DocumentOperation[];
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

const validateActor = (actor: unknown): DocV2PersistFailure | DocV2Actor => {
  if (!isRecord(actor)) return fail("validation", "actor_required");
  const { authorId, authorKind, surface, sessionId, incarnation } = actor;
  if (typeof authorId !== "string" || authorId.length === 0 || authorId.length > 200)
    return fail("validation", "author_id_required");
  if (typeof authorKind !== "string" || !(DOCUMENT_AUTHOR_KINDS as readonly string[]).includes(authorKind))
    return fail("validation", "unknown_author_kind");
  if (typeof surface !== "string" || !(DOCUMENT_V2_SURFACES as readonly string[]).includes(surface))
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
    surface: surface as DocV2Surface,
    sessionId,
    incarnation,
    ...(rawScopes === undefined ? {} : { scopes: rawScopes as string[] }),
  };
};

export const validateDocV2Actor = validateActor;

const validateRequestKey = (value: unknown): string | DocV2PersistFailure => {
  if (typeof value !== "string" || !REQUEST_KEY_PATTERN.test(value)) return fail("validation", "request_key_invalid");
  return value;
};

const serverLimitsValid = (value: unknown): value is Partial<DocV2Limits> | undefined => {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const known = new Set(Object.keys(DOC_V2_LIMITS));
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

const mapOperationError = (error: DocV2OperationError): DocV2PersistFailure => {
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
  logs: readonly DocV2LogEntry[],
  affected: readonly DocV2CommitTab[],
): DocV2PersistFailure | null => {
  const keys = new Set<string>();
  const affectedById = new Map(affected.map((tab) => [tab.tabId, tab] as const));
  const lastByTab = new Map<string, DocV2LogEntry>();
  const seqsByTab = new Map<string, Set<number>>();
  for (const entry of logs) {
    if (entry.artifactId !== artifactId) return fail("error", "doc_v2_log_incoherent");
    if (entry.payload.opFormat !== "doc-v2" || entry.payload.schemaVersion !== 1)
      return fail("error", "doc_v2_log_incoherent");
    if (!Array.isArray(entry.payload.ops)) return fail("error", "doc_v2_log_incoherent");
    if (keys.has(entry.idempotencyKey)) return fail("error", "doc_v2_log_incoherent");
    keys.add(entry.idempotencyKey);
    if (entry.payloadDigest !== payloadDigestOf(entry.payload)) return fail("error", "doc_v2_log_incoherent");
    if (
      entry.idempotencyKey !==
      idempotencyKeyOf({
        artifactId,
        tabId: entry.tabId,
        baseSeq: entry.baseSeq,
        payloadDigest: entry.payloadDigest,
      })
    )
      return fail("error", "doc_v2_log_incoherent");
    const tab = affectedById.get(entry.tabId);
    if (tab === undefined) return fail("error", "doc_v2_log_incoherent");
    if (entry.seq <= entry.baseSeq || entry.seq > tab.seq) return fail("error", "doc_v2_log_incoherent");
    const tabSeqs = seqsByTab.get(entry.tabId) ?? new Set<number>();
    if (tabSeqs.has(entry.seq)) return fail("error", "doc_v2_log_incoherent");
    tabSeqs.add(entry.seq);
    seqsByTab.set(entry.tabId, tabSeqs);
    const previous = lastByTab.get(entry.tabId);
    if (previous === undefined || entry.seq > previous.seq) lastByTab.set(entry.tabId, entry);
  }
  for (const tab of affected) {
    const last = lastByTab.get(tab.tabId);
    if (last === undefined || last.seq !== tab.seq || last.stateDigest !== tab.digest)
      return fail("error", "doc_v2_log_incoherent");
  }
  return null;
};

const recordedValueOf = (record: DocV2RequestRecord, replayed: boolean): DocV2PersistValue => ({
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

const replayOrMismatch = (record: DocV2RequestRecord, artifactId: string, requestDigest: string): DocV2PersistResult =>
  record.artifactId === artifactId && record.requestDigest === requestDigest
    ? { ok: true, value: recordedValueOf(record, true) }
    : fail("operation_rejected", "request_payload_mismatch", {
        detail: { requestKey: record.requestKey },
      });

const currentSeqsFailure = (
  operations: readonly DocV2DocumentOperation[],
  currentSeqs: Record<string, number>,
): DocV2PersistFailure => {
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

const clientAuthorshipFailure = (input: Record<string, unknown>): DocV2PersistFailure | null => {
  for (const field of CLIENT_AUTHORSHIP_FIELDS) {
    if (Object.hasOwn(input, field))
      return fail("validation", "client_authorship_not_allowed", { pointer: `/${field}` });
  }
  return null;
};

const roleOfAccess = (access: DocV2Access): string =>
  access.role !== undefined ? access.role : access.canWrite ? "owner" : "none";

const mapPermissionFailure = (failure: DocV2PermissionFailure): DocV2PersistFailure => {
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
  actor: DocV2Actor,
  access: DocV2Access,
  mode: "read" | "write" | "replay",
  scopes?: readonly string[],
): DocV2PermissionResult => {
  const role = roleOfAccess(access);
  const normalized = normalizeDocV2Role(role);
  if (!access.exists) return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
  if (access.active === false) return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
  if (normalized === null) return { ok: false, kind: "validation", reason: "unknown_role" };
  if (mode === "read") {
    if (access.canRead === false) return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
    return authorizeDocV2Read({
      actor,
      role,
      ...(scopes === undefined ? {} : { scopes }),
    });
  }
  if (mode === "replay")
    return authorizeDocV2Replay({
      actor,
      role,
      ...(scopes === undefined ? {} : { scopes }),
    });
  if (!access.canWrite) return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
  return authorizeDocV2Access({
    actor,
    role,
    mode: "write",
    ...(scopes === undefined ? {} : { scopes }),
  });
};

export const validateDocV2RequestKey = validateRequestKey;
export const mapDocV2PermissionFailure = mapPermissionFailure;
export const authorizeDocV2PersistenceAccess = authorizePersistenceAccess;

const protectedNodesOf = (draft: DocV2StoredDraft): string[] =>
  Array.isArray(draft.protectedNodes) ? draft.protectedNodes.filter((nodeId) => typeof nodeId === "string").sort() : [];

const protectedNodesForResult = (allProtected: readonly string[], state: DocV2State): string[] =>
  allProtected.filter((nodeId) => docV2StateContainsNode(state, nodeId)).sort();

export async function persistDocV2DocumentBatch(
  input: DocV2PersistInput,
  options: DocV2PersistOptions = {},
): Promise<DocV2PersistResult> {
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

  const access = await store.readDocV2Access({ artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const accessDecision = authorizePersistenceAccess(actor, access, "write", actor.scopes);
  if (!accessDecision.ok) return mapPermissionFailure(accessDecision);

  const existing = await store.readDocV2Request(requestKey);
  if (existing !== null) return replayOrMismatch(existing, artifactId, requestDigest);

  const context = await store.readDocV2Drafts({ artifactId });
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

  const snapshots: DocV2TabSnapshot[] = [];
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
      state: draft.state as DocV2State,
      seq: draft.seq,
      anchors: draft.anchors,
    });
    expectedTabs.push({ tabId: draft.tabId, seq: draft.seq, protectedNodes });
  }
  if (snapshots.length === 0) return fail("not_found", "draft_not_found");

  if (input.suggestionDecision === undefined) {
    const permissions = authorizeDocV2Operations({
      actor,
      role: roleOfAccess(access),
      tabs: snapshots.map((snapshot) => ({
        tabId: snapshot.tabId,
        state: snapshot.state,
        protectedNodes: protectedNodesOf(
          context.drafts.find((draft) => draft.tabId === snapshot.tabId) as DocV2StoredDraft,
        ),
      })),
      operations: input.operations,
      ...(actor.scopes === undefined ? {} : { scopes: actor.scopes }),
    });
    if (!permissions.ok) return mapPermissionFailure(permissions);
  }

  if (!serverLimitsValid(options.serverLimits)) return fail("error", "doc_v2_limits_invalid");
  const batchInput: DocV2DocumentBatchInput = {
    artifactId,
    tabs: snapshots,
    operations: input.operations,
    ...(options.serverLimits === undefined ? {} : { limits: options.serverLimits }),
  };
  let reduced;
  try {
    reduced = applyDocV2DocumentBatch(batchInput);
  } catch (caught) {
    return fail("error", caught instanceof RangeError ? "doc_v2_limits_invalid" : "doc_v2_batch_failed");
  }
  if (!reduced.ok) return mapOperationError(reduced.error);

  const snapshotSeqById = new Map(expectedTabs.map((tab) => [tab.tabId, tab.seq] as const));
  const operationsByTab = new Map<string, DocV2TabOperation[]>();
  for (const entry of reduced.value.logs) {
    const list = operationsByTab.get(entry.tabId) ?? [];
    list.push(...entry.payload.ops);
    operationsByTab.set(entry.tabId, list);
  }
  const affectedTabs: DocV2CommitTab[] = sortedTabsOf(
    reduced.value.tabs.filter((tab) => reduced.value.affectedTabIds.includes(tab.tabId)),
  ).map((tab) => {
    const previous = draftById.get(tab.tabId);
    const previousState = previous?.state as DocV2State | undefined;
    const operations = operationsByTab.get(tab.tabId) ?? [];
    const provenance =
      previous === undefined || previousState === undefined
        ? emptyDocV2Provenance()
        : updateDocV2Provenance({
            provenance: normalizeDocV2Provenance(previous.provenance),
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

  const summary: DocV2BatchSummary = {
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
  const version: DocV2VersionCommit = {
    versionId: randomUUID(),
    entries: [...affectedSet]
      .sort()
      .map((tabId) =>
        restoreByTab.has(tabId)
          ? { tabId, action: "restore" as const, restoredFromVersionId: restoreByTab.get(tabId) ?? null }
          : { tabId, action: "edit" as const, restoredFromVersionId: null },
      ),
  };
  const outcome = await store.commitDocV2Batch({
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
  return fail("error", "doc_v2_commit_failed");
}

export type DocV2AuthorizedReadInput = {
  readonly store: DocV2PersistenceStore;
  readonly artifactId: string;
  readonly actor: DocV2Actor;
  readonly scopes?: readonly string[];
};

export type DocV2AuthorizedReadValue = {
  artifactId: string;
  drafts: DocV2StoredDraft[];
  protectedNodesByTab: Record<string, string[]>;
};

export type DocV2AuthorizedReadResult = { ok: true; value: DocV2AuthorizedReadValue } | DocV2PersistFailure;

export async function readDocV2DocumentAuthorized(input: DocV2AuthorizedReadInput): Promise<DocV2AuthorizedReadResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return fail("validation", "artifact_id_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (!isRecord(input.store)) return fail("validation", "store_required");
  const access = await input.store.readDocV2Access({ artifactId: input.artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const decision = authorizePersistenceAccess(actor, access, "read", input.scopes ?? actor.scopes);
  if (!decision.ok) return mapPermissionFailure(decision);
  const context = await input.store.readDocV2Drafts({ artifactId: input.artifactId });
  const protectedNodesByTab: Record<string, string[]> = {};
  const drafts = sortedTabsOf(context.drafts).map((draft) => {
    const protectedNodes = protectedNodesOf(draft);
    protectedNodesByTab[draft.tabId] = protectedNodes;
    return { ...draft, protectedNodes };
  });
  return { ok: true, value: { artifactId: input.artifactId, drafts, protectedNodesByTab } };
}

export type DocV2LogReadInput = {
  readonly store: DocV2PersistenceStore;
  readonly artifactId: string;
  readonly actor: DocV2Actor;
  readonly scopes?: readonly string[];
  readonly tabId?: string;
};

export type DocV2LogReadResult =
  { ok: true; value: { artifactId: string; entries: DocV2ProvenanceLogEntry[] } } | DocV2PersistFailure;

export async function readDocV2LogAuthorized(input: DocV2LogReadInput): Promise<DocV2LogReadResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return fail("validation", "artifact_id_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (!isRecord(input.store)) return fail("validation", "store_required");
  if (typeof input.store.readDocV2Log !== "function") return fail("error", "doc_v2_log_unavailable");
  const access = await input.store.readDocV2Access({ artifactId: input.artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const decision = authorizePersistenceAccess(actor, access, "read", input.scopes ?? actor.scopes);
  if (!decision.ok) return mapPermissionFailure(decision);
  const entries = await input.store.readDocV2Log({
    artifactId: input.artifactId,
    ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
  });
  return { ok: true, value: { artifactId: input.artifactId, entries } };
}

export type DocV2AuthorizedRequestInput = {
  readonly store: DocV2PersistenceStore;
  readonly requestKey: string;
  readonly actor: DocV2Actor;
  readonly scopes?: readonly string[];
  readonly mode?: "read" | "write";
};

export type DocV2AuthorizedRequestResult =
  { ok: true; value: { record: DocV2RequestRecord; replayed: true } } | DocV2PersistFailure;

export async function readDocV2RequestAuthorized(
  input: DocV2AuthorizedRequestInput,
): Promise<DocV2AuthorizedRequestResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  const requestKey = validateRequestKey(input.requestKey);
  if (typeof requestKey !== "string") return requestKey;
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (!isRecord(input.store)) return fail("validation", "store_required");
  const record = await input.store.readDocV2Request(requestKey);
  if (record === null) return fail("not_found", "request_not_found");
  if (record.authorId !== actor.authorId || record.surface !== actor.surface)
    return fail("forbidden", "request_actor_mismatch");
  const access = await input.store.readDocV2Access({ artifactId: record.artifactId, authorId: actor.authorId });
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

export type DocV2ProtectionInput = {
  readonly store: DocV2PersistenceStore;
  readonly artifactId: string;
  readonly actor: DocV2Actor;
  readonly tabId: string;
  readonly add?: readonly string[];
  readonly remove?: readonly string[];
  readonly expectedSeq?: number;
  readonly scopes?: readonly string[];
  readonly now?: Date;
};

export type DocV2ProtectionResult =
  | { ok: true; value: { artifactId: string; tabId: string; seq: number; protectedNodes: string[] } }
  | DocV2PersistFailure;

export async function updateDocV2ProtectedNodes(input: DocV2ProtectionInput): Promise<DocV2ProtectionResult> {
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
  if (typeof input.store.updateDocV2Protection !== "function") return fail("error", "doc_v2_protection_unavailable");
  const access = await input.store.readDocV2Access({ artifactId: input.artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const decision = authorizeDocV2ProtectionChange({
    actor,
    role: roleOfAccess(access),
    ...((input.scopes ?? actor.scopes) === undefined
      ? {}
      : { scopes: (input.scopes ?? actor.scopes) as readonly string[] }),
  });
  if (!decision.ok) return mapPermissionFailure(decision);
  if (access.active === false) return fail("forbidden", "artifact_forbidden");
  const context = await input.store.readDocV2Drafts({ artifactId: input.artifactId });
  const draft = context.drafts.find((candidate) => candidate.tabId === input.tabId);
  if (draft === undefined) return fail("not_found", "draft_not_found", { tabId: input.tabId });
  if (draft.formatVersion !== 2)
    return fail("operation_rejected", "version_mismatch", {
      tabId: input.tabId,
      expectedFormatVersion: 2,
      actualFormatVersion: draft.formatVersion,
    });
  for (const nodeId of add) {
    if (!docV2StateContainsNode(draft.state as DocV2State, nodeId))
      return fail("operation_rejected", "node_not_found", {
        tabId: input.tabId,
        nodeId,
        pointer: `/add`,
      });
  }
  const outcome = await input.store.updateDocV2Protection({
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
  return fail("error", "doc_v2_protection_failed");
}

export type DocV2NamedVersionInput = {
  readonly store: DocV2PersistenceStore;
  readonly artifactId: string;
  readonly actor: DocV2Actor;
  readonly name: string;
  readonly scopes?: readonly string[];
  readonly now?: Date;
};

export type DocV2NamedVersionValue = {
  artifactId: string;
  versionId: string;
  name: string;
  createdAt: Date;
  tabs: { tabId: string; seq: number }[];
};

export type DocV2NamedVersionResult = { ok: true; value: DocV2NamedVersionValue } | DocV2PersistFailure;

export async function createDocV2NamedVersion(input: DocV2NamedVersionInput): Promise<DocV2NamedVersionResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return fail("validation", "artifact_id_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (typeof input.name !== "string") return fail("validation", "version_name_required");
  const name = input.name.trim();
  if (name.length === 0 || name.length > DOCUMENT_V2_VERSION_NAME_MAX_CHARS)
    return fail("validation", "version_name_invalid");
  if (!isRecord(input.store)) return fail("validation", "store_required");
  if (typeof input.store.createDocV2NamedVersion !== "function") return fail("error", "doc_v2_version_unavailable");
  const access = await input.store.readDocV2Access({ artifactId: input.artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  const decision = authorizePersistenceAccess(actor, access, "write", input.scopes ?? actor.scopes);
  if (!decision.ok) return mapPermissionFailure(decision);
  if (access.active === false) return fail("forbidden", "artifact_forbidden");
  const now = input.now ?? new Date();
  const versionId = randomUUID();
  const outcome = await input.store.createDocV2NamedVersion({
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
  return fail("error", "doc_v2_version_failed");
}

export const createDocV2OperationApplier = (options: DocV2PersistOptions = {}) => {
  return (input: {
    state: DocV2State;
    ops: readonly unknown[];
    seq: number;
    tabId?: string;
  }): { ok: true; state: DocV2State } | { ok: false; reason: string; opIndex?: number } => {
    if (!serverLimitsValid(options.serverLimits)) return { ok: false, reason: "doc_v2_limits_invalid" };
    try {
      const replayed = applyDocV2Operations(input.state, input.ops as readonly DocV2TabOperation[], {
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        ...(options.serverLimits === undefined ? {} : { limits: options.serverLimits }),
      });
      if (!replayed.ok) return { ok: false, reason: replayed.error.reason, opIndex: replayed.error.opIndex };
      return { ok: true, state: replayed.value.state };
    } catch (caught) {
      return {
        ok: false,
        reason: caught instanceof RangeError ? "doc_v2_limits_invalid" : "doc_v2_replay_failed",
      };
    }
  };
};

export const docV2OperationApplier = createDocV2OperationApplier();
