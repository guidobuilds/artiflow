import { createHash } from "node:crypto";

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

import { DOCUMENT_AUTHOR_KINDS, DOCUMENT_V2_SURFACES } from "./constants.ts";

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
};

export type DocV2StoredDraft = {
  tabId: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  anchors: DocV2Anchor[];
  anchorMap: DocV2AnchorMap;
};

export type DocV2Access = { exists: boolean; canWrite: boolean };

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
};

export type DocV2CommitInput = {
  artifactId: string;
  requestKey: string;
  requestDigest: string;
  actor: DocV2Actor;
  now: Date;
  expectedTabs: readonly { tabId: string; seq: number }[];
  affectedTabs: readonly DocV2CommitTab[];
  logs: readonly DocV2LogEntry[];
  summary: DocV2BatchSummary;
};

export type DocV2CommitOutcome =
  | { status: "committed" }
  | { status: "replayed"; record: DocV2RequestRecord }
  | { status: "payload_mismatch"; record: DocV2RequestRecord }
  | { status: "concurrent_edit"; currentSeqs: Record<string, number> }
  | { status: "forbidden" }
  | { status: "not_found" }
  | { status: "failed" };

export type DocV2PersistenceStore = {
  readDocV2Access(input: { artifactId: string; authorId: string }): Promise<DocV2Access | null>;
  readDocV2Request(requestKey: string): Promise<DocV2RequestRecord | null>;
  readDocV2Drafts(input: { artifactId: string }): Promise<{ tabIds: string[]; drafts: DocV2StoredDraft[] }>;
  commitDocV2Batch(input: DocV2CommitInput): Promise<DocV2CommitOutcome>;
};

export type DocV2PersistInput = {
  readonly store: DocV2PersistenceStore;
  readonly artifactId: string;
  readonly requestKey: string;
  readonly actor: DocV2Actor;
  readonly operations: readonly DocV2DocumentOperation[];
  readonly now?: Date;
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
  return {
    authorId,
    authorKind: authorKind as DocumentAuthorKind,
    surface: surface as DocV2Surface,
    sessionId,
    incarnation,
  };
};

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

export async function persistDocV2DocumentBatch(
  input: DocV2PersistInput,
  options: DocV2PersistOptions = {},
): Promise<DocV2PersistResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if ("limits" in input) return fail("validation", "client_limits_not_allowed");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return fail("validation", "artifact_id_required");
  const requestKey = validateRequestKey(input.requestKey);
  if (typeof requestKey !== "string") return requestKey;
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (!Array.isArray(input.operations) || input.operations.length === 0)
    return fail("validation", "operations_required");
  if (!isRecord(input.store)) return fail("validation", "store_required");
  const store = input.store;
  const artifactId = input.artifactId;
  const requestDigest = requestDigestOf({ artifactId, actor, operations: input.operations });

  const access = await store.readDocV2Access({ artifactId, authorId: actor.authorId });
  if (access === null || !access.exists) return fail("not_found", "artifact_not_found");
  if (!access.canWrite) return fail("forbidden", "artifact_forbidden");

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
  const expectedTabs: { tabId: string; seq: number }[] = [];
  for (const draft of sortedTabsOf(context.drafts)) {
    if (draft.formatVersion !== 2) continue;
    if (draft.seq < 0 || !Number.isSafeInteger(draft.seq))
      return fail("error", "draft_state_invalid", { tabId: draft.tabId });
    const expectedMap = buildAnchorMap(draft.anchors);
    if (canonicalJsonValue(expectedMap) !== canonicalJsonValue(draft.anchorMap))
      return fail("error", "draft_state_invalid", { tabId: draft.tabId });
    snapshots.push({
      tabId: draft.tabId,
      state: draft.state as DocV2State,
      seq: draft.seq,
      anchors: draft.anchors,
    });
    expectedTabs.push({ tabId: draft.tabId, seq: draft.seq });
  }
  if (snapshots.length === 0) return fail("not_found", "draft_not_found");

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
  const affectedTabs: DocV2CommitTab[] = sortedTabsOf(
    reduced.value.tabs.filter((tab) => reduced.value.affectedTabIds.includes(tab.tabId)),
  ).map((tab) => ({
    tabId: tab.tabId,
    expectedSeq: snapshotSeqById.get(tab.tabId) ?? -1,
    seq: tab.seq,
    state: tab.state,
    anchors: tab.anchors,
    anchorMap: tab.anchorMap,
    digest: tab.digest,
  }));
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
  if (outcome.status === "forbidden") return fail("forbidden", "artifact_forbidden");
  if (outcome.status === "not_found") return fail("not_found", "artifact_not_found");
  return fail("error", "doc_v2_commit_failed");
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
