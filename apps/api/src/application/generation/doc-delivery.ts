import {
  DOC_FORMAT_VERSION,
  DOC_LIMITS,
  DOC_SCHEMA_VERSION,
  createDocSubtreeGuard,
  validateDocState,
  type DocState,
} from "@artiflow/domain/doc";
import {
  applyDocOperations,
  type DocDocumentOperation,
  type DocGuard,
  type DocTabOperation,
} from "@artiflow/domain/doc-operations";
import type { DocConversionLoss } from "@artiflow/domain/doc-markdown";
import { docApplyOf } from "../doc/apply.ts";
import { prepareDocTabOperations } from "../doc/prepare.ts";
import type { GenerationBatchView } from "@artiflow/contracts/generation";
import { type DocApplyOutcome, type DocRefusalBody } from "@artiflow/domain/doc-handlers";
import { type DocWriteTransport } from "../doc/port.ts";

import type { DocumentStore } from "../documents/service.ts";
import { clearEditAnnouncement, readActiveEditAnnouncement } from "./announcement.ts";
import {
  parseGenerationIntent,
  type GenerationCurrentIntent,
  type GenerationResult,
  type GenerationReservation,
  type GenerationSessionRecord,
  type GenerationSnapshot,
  type ShareableDoc,
} from "./model.ts";
import {
  docGenerationPayloadDigest,
  inFlightReservationIds,
  isDocGenerationSession,
  projectDocShareable,
  subtreeDigestOf,
} from "./doc.ts";
import { nextGenerationDelivery, reconcileGenerationSession, snapshotOf } from "./session-state.ts";
import type { EditAnnouncementStore, GenerationStore } from "./store.ts";

export type DocGenerationDeliveryDeps = {
  store: GenerationStore;
  documents: Pick<DocumentStore, "readDraft" | "readTabs" | "readArtifact">;
  transport: DocWriteTransport;
  announcements?: EditAnnouncementStore;
  now?: () => Date;
};

export type DocGenerationDeliveryInput = {
  artifactId: string;
  tabId?: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: readonly unknown[];
  generation?: {
    sessionId: string;
    nextIntent?: GenerationCurrentIntent | null;
    close?: boolean;
  };
  caller: { userId: string; scopes: readonly string[] };
};

type ParsedBlock = {
  sessionId: string;
  nextIntent: { present: boolean; value: GenerationCurrentIntent | null };
  close: boolean;
};

type DeliveryMeta = {
  completedReservationIds: readonly string[];
  withdrawnReservationIds: readonly string[];
  nextIntent: { present: boolean; value: GenerationCurrentIntent | null };
  close: boolean;
};

type V2DeliveryPlan = {
  kind: "doc";
  reservationIds: readonly string[];
  baseSeq: number;
  toolInputDigest: string;
  operations: readonly DocTabOperation[];
  losses: readonly DocConversionLoss[];
  documentOperations: readonly DocDocumentOperation[];
  delivery: DeliveryMeta;
};

type V2StoredContent = {
  baseSeq: number;
  seq: number;
  appliedOps: number;
  tabs: readonly { tabId: string; seq: number; digest: string }[];
  affectedTabIds: readonly string[];
  documentDigest: string;
  losses: readonly DocConversionLoss[];
};

type V2StoredResult = {
  content: V2StoredContent;
  plan: V2DeliveryPlan;
  delivery: DeliveryMeta;
  shareable: { formatVersion: 2; doc: DocState["doc"] };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const refusal = (body: DocRefusalBody): DocApplyOutcome => ({ ok: false, refusal: body });

const parseBlock = (raw: unknown): GenerationResult<ParsedBlock> => {
  if (!isRecord(raw)) return { ok: false, kind: "validation", reason: "generation_session_required" };
  if (typeof raw.sessionId !== "string" || raw.sessionId.length === 0)
    return { ok: false, kind: "validation", reason: "generation_session_required" };
  let nextIntent: ParsedBlock["nextIntent"] = { present: false, value: null };
  if (raw.nextIntent !== undefined) {
    const parsed = parseGenerationIntent(raw.nextIntent);
    if (!parsed.ok) return parsed;
    nextIntent = { present: true, value: parsed.value };
  }
  let close = false;
  if (raw.close !== undefined) {
    if (typeof raw.close !== "boolean") return { ok: false, kind: "validation", reason: "close_invalid" };
    close = raw.close;
  }
  if (close && nextIntent.present && nextIntent.value !== null)
    return { ok: false, kind: "validation", reason: "close_conflicts_with_intent" };
  return { ok: true, value: { sessionId: raw.sessionId, nextIntent, close } };
};

const failureFields = (failure: {
  currentSeq?: number;
  opIndex?: number;
  tabId?: string;
  pointer?: string;
  nodeId?: string;
  currentSourceSeq?: number;
  currentTargetSeq?: number;
  detail?: Record<string, unknown>;
  validation?: unknown;
}): Record<string, unknown> => ({
  ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
  ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
  ...(failure.tabId === undefined ? {} : { tabId: failure.tabId }),
  ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
  ...(failure.nodeId === undefined ? {} : { nodeId: failure.nodeId }),
  ...(failure.currentSourceSeq === undefined ? {} : { currentSourceSeq: failure.currentSourceSeq }),
  ...(failure.currentTargetSeq === undefined ? {} : { currentTargetSeq: failure.currentTargetSeq }),
  ...(failure.detail === undefined ? {} : { detail: failure.detail }),
  ...(failure.validation === undefined ? {} : { validation: failure.validation }),
});

const refusalFromTransportFailure = (
  failure: {
    kind: string;
    reason: string;
    currentSeq?: number;
    opIndex?: number;
    tabId?: string;
    pointer?: string;
    nodeId?: string;
    currentSourceSeq?: number;
    currentTargetSeq?: number;
    detail?: Record<string, unknown>;
    validation?: unknown;
  },
  artifactId: string,
  tabId: string,
  extra: Record<string, unknown> = {},
): DocRefusalBody => ({
  error: failure.kind === "operation_rejected" ? "invalid_operation" : failure.kind,
  message: failure.reason,
  artifactId,
  tabId,
  ...failureFields(failure),
  ...extra,
});

const readSessionForArtifact = async (
  deps: Pick<DocGenerationDeliveryDeps, "store">,
  input: { artifactId: string; tabId: string; ownerId: string },
): Promise<GenerationSessionRecord | null> => {
  if (deps.store.readSessionByArtifact !== undefined)
    return deps.store.readSessionByArtifact({ artifactId: input.artifactId, tabId: input.tabId });
  return deps.store.readSession({
    lookup: { artifactId: input.artifactId, tabId: input.tabId },
    ownerId: input.ownerId,
  });
};

const liveDraftState = async (
  deps: DocGenerationDeliveryDeps,
  artifactId: string,
  tabId: string,
): Promise<{ ok: true; seq: number; state: DocState } | { ok: false; refusal: DocRefusalBody }> => {
  const draft = await deps.documents.readDraft(artifactId, tabId);
  if (draft === null || draft === undefined)
    return { ok: false, refusal: { error: "not_found", message: "draft_not_found", artifactId, tabId } };
  if (draft.formatVersion !== 2)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: draft.formatVersion === 1 ? "version_mismatch" : "unsupported_document_version",
        artifactId,
        tabId,
      },
    };
  const validated = validateDocState(draft.state, { tabId });
  if (!validated.ok)
    return { ok: false, refusal: { error: "validation", message: validated.error.reason, artifactId, tabId } };
  return { ok: true, seq: draft.seq, state: validated.value };
};

const resolveTargetNodeId = (state: DocState, ref: unknown): string | null => {
  if (!isRecord(ref)) return null;
  if (typeof ref.nodeId === "string") return ref.nodeId;
  if (!Array.isArray(ref.path) || ref.path.length === 0) return null;
  if (ref.path.some((value) => !Number.isSafeInteger(value) || (value as number) < 0)) return null;
  let current: unknown = state.doc;
  for (const index of ref.path as number[]) {
    if (!isRecord(current) || !Array.isArray(current.content)) return null;
    current = current.content[index];
  }
  if (!isRecord(current) || !isRecord(current.attrs)) return null;
  return typeof current.attrs.nodeId === "string" ? current.attrs.nodeId : null;
};

const unavailableReasonText = (unavailable: readonly { reservationId: string; reason: string }[]): string => {
  if (unavailable.length === 1) return `reservation_${unavailable[0]?.reason}`;
  return "reservation_unavailable";
};

const reconcileDeliverySession = async (
  deps: Pick<DocGenerationDeliveryDeps, "store">,
  input: {
    artifactId: string;
    tabId: string;
    session: GenerationSessionRecord;
    draftState: DocState;
    now: Date;
  },
): Promise<{ ok: true; session: GenerationSessionRecord } | { ok: false; refusal: DocRefusalBody }> => {
  let session = input.session;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (session.status !== "active" || !isDocGenerationSession(session)) return { ok: true, session };
    const inFlight = await inFlightReservationIds(deps.store, session.id);
    const staleIds = session.reservations
      .filter((reservation) => {
        if (reservation.state !== "pending" || inFlight.has(reservation.id)) return false;
        const digest = subtreeDigestOf(input.draftState, reservation.id);
        return digest === null || (reservation.guard !== undefined && digest !== reservation.guard);
      })
      .map((reservation) => reservation.id);
    const revivedIds = session.reservations
      .filter((reservation) => {
        if (reservation.state !== "withdrawn" || reservation.guard === undefined) return false;
        if (reservation.withdrawnExplicitly === true) return false;
        if (inFlight.has(reservation.id)) return false;
        const digest = subtreeDigestOf(input.draftState, reservation.id);
        return digest !== null && digest === reservation.guard;
      })
      .map((reservation) => reservation.id);
    if (staleIds.length === 0 && revivedIds.length === 0) return { ok: true, session };
    let outcome: Awaited<ReturnType<GenerationStore["mutateSession"]>>;
    try {
      outcome = await deps.store.mutateSession({
        sessionId: session.id,
        ownerId: session.ownerId,
        expectedProgressSeq: session.progressSeq,
        mutate: (current) => reconcileGenerationSession(current, staleIds, input.now, revivedIds),
      });
    } catch {
      return {
        ok: false,
        refusal: {
          error: "conflict",
          message: "generation_session_persist_failed",
          artifactId: input.artifactId,
          tabId: input.tabId,
          retryable: true,
          generation: snapshotOf(session),
          remaining: usablePendingIds(session, input.draftState),
        },
      };
    }
    if (outcome.outcome === "refused") {
      if (outcome.failure.retryable === true && outcome.failure.reason === "progress_seq_mismatch") {
        const fresh = await deps.store.readSession({
          lookup: { sessionId: session.id },
          ownerId: session.ownerId,
        });
        if (fresh === null)
          return {
            ok: false,
            refusal: {
              error: "not_found",
              message: "generation_not_found",
              artifactId: input.artifactId,
              tabId: input.tabId,
            },
          };
        session = fresh;
        continue;
      }
      return {
        ok: false,
        refusal: {
          error: outcome.failure.kind === "operation_rejected" ? "invalid_operation" : outcome.failure.kind,
          message: outcome.failure.reason,
          artifactId: input.artifactId,
          tabId: input.tabId,
          generation: snapshotOf(session),
          remaining: usablePendingIds(session, input.draftState),
        },
      };
    }
    return { ok: true, session: outcome.session };
  }
  return {
    ok: false,
    refusal: {
      error: "conflict",
      message: "progress_seq_mismatch",
      artifactId: input.artifactId,
      tabId: input.tabId,
      retryable: true,
      generation: snapshotOf(session),
      remaining: usablePendingIds(session, input.draftState),
    },
  };
};

const usablePendingIds = (
  session: GenerationSessionRecord | readonly GenerationReservation[],
  state: DocState | null,
  excludeIds: readonly string[] = [],
): string[] => {
  const reservations: readonly GenerationReservation[] = Array.isArray(session)
    ? (session as readonly GenerationReservation[])
    : (session as GenerationSessionRecord).reservations;
  const excluded = new Set(excludeIds);
  const ids: string[] = [];
  for (const entry of reservations) {
    if (entry.state !== "pending" || excluded.has(entry.id)) continue;
    if (state !== null) {
      const digest = subtreeDigestOf(state, entry.id);
      if (digest === null || (entry.guard !== undefined && digest !== entry.guard)) continue;
    }
    ids.push(entry.id);
  }
  return ids;
};

const buildBatchGeneration = async (
  deps: DocGenerationDeliveryDeps,
  session: GenerationSessionRecord,
  contentSeq: number,
  completedReservationIds: readonly string[],
  remaining: readonly string[],
): Promise<GenerationBatchView> => {
  const snapshot = snapshotOf(session);
  let draftSeq = contentSeq;
  let publishedSeq = 0;
  const tabs = (await deps.documents.readTabs?.(session.artifactId)) ?? [];
  const tab = tabs.find((entry) => entry.tabId === session.tabId);
  if (tab !== undefined) publishedSeq = tab.publishedSeq;
  else publishedSeq = (await deps.documents.readArtifact?.(session.artifactId))?.publishedSeq ?? 0;
  const draft = await deps.documents.readDraft(session.artifactId, session.tabId);
  if (draft !== null && draft !== undefined) draftSeq = draft.seq;
  return {
    ...snapshot,
    draftSeq,
    publishedSeq,
    contentSeq,
    completedReservationIds: [...completedReservationIds],
    remaining: [...remaining],
  };
};

const planOfStored = (value: unknown): V2DeliveryPlan | null => {
  if (!isRecord(value) || !isRecord(value.plan)) return null;
  const plan = value.plan as Record<string, unknown>;
  if (plan.kind !== "doc") return null;
  if (!Array.isArray(plan.reservationIds) || !Array.isArray(plan.operations)) return null;
  if (!Array.isArray(plan.documentOperations)) return null;
  if (typeof plan.baseSeq !== "number" || typeof plan.toolInputDigest !== "string") return null;
  if (!isRecord(plan.delivery)) return null;
  return value.plan as V2DeliveryPlan;
};

const storedContentOf = (value: unknown): V2StoredResult | null => {
  if (!isRecord(value) || !isRecord(value.content) || !isRecord(value.plan)) return null;
  const plan = planOfStored(value);
  if (plan === null) return null;
  const content = value.content as Record<string, unknown>;
  if (typeof content.seq !== "number" || typeof content.baseSeq !== "number") return null;
  if (!isRecord(value.shareable) || !isRecord(value.delivery)) return null;
  const shareableRaw = value.shareable as Record<string, unknown>;
  if (!isRecord(shareableRaw.doc)) return null;
  return value as V2StoredResult;
};

const storedFailureRefusal = (
  failure: unknown,
  context: { artifactId: string; tabId: string; session: GenerationSessionRecord; remaining: readonly string[] },
): DocRefusalBody => {
  const record = isRecord(failure) ? failure : {};
  const base: DocRefusalBody = {
    error: typeof record.error === "string" ? record.error : "invalid_operation",
    message: typeof record.message === "string" ? record.message : "replayed_rejection",
    artifactId: context.artifactId,
    tabId: context.tabId,
    generation: snapshotOf(context.session),
    remaining: [...context.remaining],
    replayed: true,
  };
  for (const key of [
    "currentSeq",
    "opIndex",
    "tabId",
    "pointer",
    "nodeId",
    "reservationId",
    "unavailable",
    "retryable",
    "status",
  ] as const) {
    if (record[key] !== undefined) base[key] = record[key];
  }
  return base;
};

type PlanResult =
  | {
      ok: true;
      plan: Omit<V2DeliveryPlan, "toolInputDigest" | "documentOperations" | "losses" | "operations">;
      operations: DocTabOperation[];
      losses: DocConversionLoss[];
      completedReservationIds: string[];
      withdrawnReservationIds: string[];
      remaining: string[];
    }
  | { ok: false; refusal: DocRefusalBody };

const buildPlan = (input: {
  artifactId: string;
  tabId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: readonly unknown[];
  session: GenerationSessionRecord;
  draftState: DocState;
  block: ParsedBlock;
}): PlanResult => {
  const { artifactId, tabId, baseSeq, idempotencyKey, ops, session, draftState, block } = input;
  const augmentation = {
    artifactId,
    tabId,
  };
  if (!Array.isArray(ops) || ops.length === 0)
    return {
      ok: false,
      refusal: { error: "validation", message: "operations_required", ...augmentation },
    };
  const planById = new Map(session.reservations.map((entry) => [entry.id, entry] as const));
  const seen = new Set<string>();
  const unavailable: { reservationId: string; reason: string }[] = [];
  const completedReservationIds: string[] = [];
  const prepared: DocTabOperation[] = [];
  const losses: DocConversionLoss[] = [];
  let state = draftState;
  for (const [opIndex, raw] of ops.entries()) {
    if (!isRecord(raw) || typeof raw.op !== "string")
      return {
        ok: false,
        refusal: {
          error: "invalid_operation",
          message: "invalid_arguments",
          ...augmentation,
          opIndex,
          pointer: `/ops/${opIndex}`,
        },
      };
    if (raw.op !== "replace_markdown" && raw.op !== "replace_node")
      return {
        ok: false,
        refusal: {
          error: "invalid_operation",
          message: "generation_replace_node_required",
          ...augmentation,
          opIndex,
          pointer: `/ops/${opIndex}`,
        },
      };
    const targetId = resolveTargetNodeId(state, raw.node);
    if (targetId === null)
      return {
        ok: false,
        refusal: {
          error: "invalid_operation",
          message: "node_not_found",
          ...augmentation,
          opIndex,
          pointer: `/ops/${opIndex}/node`,
        },
      };
    if (seen.has(targetId))
      return {
        ok: false,
        refusal: {
          error: "invalid_operation",
          message: "duplicate_reservation",
          ...augmentation,
          opIndex,
          reservationId: targetId,
        },
      };
    seen.add(targetId);
    const planRow = planById.get(targetId);
    if (planRow === undefined) {
      unavailable.push({ reservationId: targetId, reason: "not_in_plan" });
      continue;
    }
    if (planRow.state === "completed") {
      unavailable.push({ reservationId: targetId, reason: "already_delivered" });
      continue;
    }
    if (planRow.state === "withdrawn") {
      unavailable.push({ reservationId: targetId, reason: "withdrawn" });
      continue;
    }
    const digest = subtreeDigestOf(state, targetId);
    if (digest === null || (planRow.guard !== undefined && digest !== planRow.guard)) {
      unavailable.push({ reservationId: targetId, reason: "withdrawn" });
      continue;
    }
    const preparedOp = prepareDocTabOperations(state, {
      artifactId,
      tabId,
      ops: [raw],
      requestKey: `${idempotencyKey}:op:${opIndex}`,
    });
    if (!preparedOp.ok) return { ok: false, refusal: { ...preparedOp.refusal, opIndex } };
    const replacement = preparedOp.value.operations.find((entry) => entry.op === "replace_node");
    if (planRow.type !== undefined && replacement !== undefined && replacement.op === "replace_node") {
      const replacementType = isRecord(replacement.replacement) ? replacement.replacement.type : undefined;
      if (replacementType !== planRow.type)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: "reservation_type_mismatch",
            ...augmentation,
            opIndex,
            reservationId: targetId,
            expected: planRow.type,
            actual: typeof replacementType === "string" ? replacementType : null,
          },
        };
    }
    const applied = applyDocOperations(state, preparedOp.value.operations, { tabId });
    if (!applied.ok)
      return {
        ok: false,
        refusal: {
          error: applied.error.code === "concurrent_edit" ? "concurrent_edit" : "invalid_operation",
          message: applied.error.reason,
          ...augmentation,
          ...failureFields({
            opIndex,
            tabId: applied.error.tabId ?? tabId,
            pointer: applied.error.pointer,
            nodeId: applied.error.nodeId,
            currentSeq: applied.error.currentSeq,
            detail: applied.error.detail,
            validation: applied.error.validation,
          }),
        },
      };
    state = applied.value.state;
    prepared.push(...preparedOp.value.operations);
    losses.push(...preparedOp.value.losses);
    completedReservationIds.push(targetId);
  }
  const remainingBeforeClose = usablePendingIds(session, state, completedReservationIds);
  if (unavailable.length > 0)
    return {
      ok: false,
      refusal: {
        error: "invalid_operation",
        message: unavailableReasonText(unavailable),
        ...augmentation,
        reservationId: unavailable[0]?.reservationId,
        unavailable,
        remaining: remainingBeforeClose,
        generation: snapshotOf(session),
      },
    };
  if (block.nextIntent.present && block.nextIntent.value !== null) {
    const targetId = block.nextIntent.value.reservationId;
    if (targetId !== undefined) {
      const planRow = planById.get(targetId);
      let reason: string | null = null;
      if (completedReservationIds.includes(targetId)) reason = "already_delivered";
      else if (planRow === undefined) reason = "not_in_plan";
      else if (planRow.state === "completed") reason = "already_delivered";
      else if (planRow.state === "withdrawn") reason = "withdrawn";
      else {
        const digest = subtreeDigestOf(state, targetId);
        if (digest === null || (planRow.guard !== undefined && digest !== planRow.guard)) reason = "withdrawn";
        else if (!remainingBeforeClose.includes(targetId)) reason = "withdrawn";
      }
      if (reason !== null)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: "reservation_unavailable",
            ...augmentation,
            reservationId: targetId,
            unavailable: [{ reservationId: targetId, reason }],
            remaining: remainingBeforeClose,
            generation: snapshotOf(session),
          },
        };
    }
  }
  const withdrawnReservationIds: string[] = [];
  if (block.close) {
    for (const reservation of session.reservations) {
      if (reservation.state !== "pending" || completedReservationIds.includes(reservation.id)) continue;
      withdrawnReservationIds.push(reservation.id);
      const digest = subtreeDigestOf(state, reservation.id);
      if (digest === null) continue;
      if (reservation.guard !== undefined && digest !== reservation.guard) continue;
      const guardResult = createDocSubtreeGuard(state, reservation.id);
      if (!guardResult.ok) continue;
      const guard: DocGuard = { kind: "id", guard: guardResult.value };
      const deleteOp: DocTabOperation = {
        op: "delete_node",
        node: { nodeId: reservation.id },
        guards: [guard],
      };
      const applied = applyDocOperations(state, [deleteOp], { tabId });
      if (!applied.ok) continue;
      state = applied.value.state;
      prepared.push(deleteOp);
    }
  }
  if (prepared.length > DOC_LIMITS.maxOpsPerBatch)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "limit_exceeded",
        ...augmentation,
        detail: { limit: "maxOpsPerBatch", max: DOC_LIMITS.maxOpsPerBatch },
      },
    };
  const remaining = block.close ? [] : usablePendingIds(session, state, completedReservationIds);
  return {
    ok: true,
    plan: {
      kind: "doc",
      reservationIds: completedReservationIds,
      baseSeq,
      delivery: {
        completedReservationIds,
        withdrawnReservationIds,
        nextIntent: block.nextIntent,
        close: block.close,
      },
    },
    operations: prepared,
    losses,
    completedReservationIds,
    withdrawnReservationIds,
    remaining,
  };
};

const projectStoredShareable = (
  session: GenerationSessionRecord,
  stored: { plan: V2DeliveryPlan; delivery: DeliveryMeta },
  state: DocState,
): { ok: true; shareable: { formatVersion: 2; doc: DocState["doc"] } } | { ok: false; refusal: DocRefusalBody } => {
  const completed = new Set(stored.delivery.completedReservationIds);
  const withdrawn = new Set(stored.delivery.withdrawnReservationIds);
  const projectedReservations = session.reservations.map((reservation) => ({
    id: reservation.id,
    state: completed.has(reservation.id)
      ? ("completed" as const)
      : withdrawn.has(reservation.id)
        ? ("withdrawn" as const)
        : reservation.state,
    ...(reservation.guard === undefined ? {} : { guard: reservation.guard }),
  }));
  for (const id of completed) {
    if (!projectedReservations.some((entry) => entry.id === id)) projectedReservations.push({ id, state: "completed" });
  }
  const projected = projectDocShareable({ state, reservations: projectedReservations });
  if (!projected.ok)
    return {
      ok: false,
      refusal: { error: "error", message: projected.reason },
    };
  return { ok: true, shareable: projected.value };
};

const successValue = async (
  deps: DocGenerationDeliveryDeps,
  input: DocGenerationDeliveryInput,
  stored: V2StoredResult,
  session: GenerationSessionRecord,
  replayed: boolean,
): Promise<DocApplyOutcome> => {
  const draft = await deps.documents.readDraft(input.artifactId, input.tabId ?? "main");
  const validated = draft?.formatVersion === 2 ? validateDocState(draft.state, { tabId: input.tabId ?? "main" }) : null;
  const liveState = validated?.ok ? validated.value : null;
  const remaining = usablePendingIds(session, liveState, stored.delivery.completedReservationIds);
  const generation = await buildBatchGeneration(
    deps,
    session,
    stored.content.seq,
    stored.delivery.completedReservationIds,
    remaining,
  );
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      tabId: input.tabId ?? "main",
      formatVersion: DOC_FORMAT_VERSION,
      schemaVersion: DOC_SCHEMA_VERSION,
      baseSeq: input.baseSeq,
      seq: stored.content.seq,
      requestKey: input.idempotencyKey,
      replayed,
      appliedOps: stored.content.appliedOps,
      tabs: stored.content.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
      affectedTabIds: [...stored.content.affectedTabIds],
      documentDigest: stored.content.documentDigest,
      losses: [...stored.content.losses],
      stored: true,
      generation,
    },
  };
};

const completeStored = async (
  deps: DocGenerationDeliveryDeps,
  input: DocGenerationDeliveryInput,
  opts: { session: GenerationSessionRecord; stored: V2StoredResult; replayed: boolean; now: Date },
): Promise<DocApplyOutcome> => {
  let outcome: Awaited<ReturnType<GenerationStore["mutateSession"]>>;
  try {
    outcome = await deps.store.mutateSession({
      sessionId: opts.session.id,
      ownerId: opts.session.ownerId,
      batch: { sessionId: opts.session.id, key: input.idempotencyKey, now: opts.now },
      mutate: (current) => {
        const storeDoc = opts.stored.shareable.doc;
        const shareable: ShareableDoc = {
          formatVersion: 2,
          doc: {
            type: "doc",
            attrs: { schemaVersion: 1 },
            content: storeDoc.content,
          },
        };
        return nextGenerationDelivery(
          current,
          {
            completedReservationIds: opts.stored.delivery.completedReservationIds,
            withdrawnReservationIds: opts.stored.delivery.withdrawnReservationIds,
            withdrawRemainingOnClose: opts.stored.delivery.close,
            nextIntent: opts.stored.delivery.nextIntent,
            close: opts.stored.delivery.close,
            shareable,
          },
          opts.now,
        );
      },
    });
  } catch {
    return refusal({
      error: "conflict",
      message: "generation_session_persist_failed",
      artifactId: input.artifactId,
      tabId: input.tabId ?? "main",
      retryable: true,
      generation: snapshotOf(opts.session),
      remaining: usablePendingIds(opts.session, null, opts.stored.delivery.completedReservationIds),
    });
  }
  if (outcome.outcome === "refused")
    return refusal({
      error: outcome.failure.kind === "operation_rejected" ? "invalid_operation" : outcome.failure.kind,
      message: outcome.failure.reason,
      artifactId: input.artifactId,
      tabId: input.tabId ?? "main",
      generation: snapshotOf(opts.session),
      remaining: usablePendingIds(opts.session, null, opts.stored.delivery.completedReservationIds),
    });
  return successValue(deps, input, opts.stored, outcome.session, opts.replayed);
};

const commitPlan = async (
  deps: DocGenerationDeliveryDeps,
  input: DocGenerationDeliveryInput,
  opts: { session: GenerationSessionRecord; plan: V2DeliveryPlan; replayed: boolean; now: Date },
): Promise<DocApplyOutcome> => {
  const tabId = input.tabId ?? "main";
  const written = await deps.transport.write({
    artifactId: input.artifactId,
    tabId,
    baseSeq: opts.plan.baseSeq,
    requestKey: input.idempotencyKey,
    toolInputDigest: opts.plan.toolInputDigest,
    appliedOps: opts.plan.operations.length,
    operations: [...opts.plan.documentOperations],
    caller: input.caller,
  });
  if (!written.ok) {
    const body = refusalFromTransportFailure(written, input.artifactId, tabId, {
      generation: snapshotOf(opts.session),
      remaining: usablePendingIds(opts.session, null, opts.plan.delivery.completedReservationIds),
    });
    if (written.kind === "operation_rejected") {
      await deps.store
        .recordBatch({
          sessionId: opts.session.id,
          key: input.idempotencyKey,
          status: "rejected",
          failure: body,
          now: opts.now,
        })
        .catch(() => false);
      return refusal(body);
    }
    await deps.store.releaseBatch({ sessionId: opts.session.id, key: input.idempotencyKey }).catch(() => undefined);
    return refusal(body);
  }
  const live = await liveDraftState(deps, input.artifactId, tabId);
  if (!live.ok) {
    await deps.store.releaseBatch({ sessionId: opts.session.id, key: input.idempotencyKey }).catch(() => undefined);
    return refusal(live.refusal);
  }
  const projected = projectStoredShareable(opts.session, { plan: opts.plan, delivery: opts.plan.delivery }, live.state);
  if (!projected.ok) {
    await deps.store.releaseBatch({ sessionId: opts.session.id, key: input.idempotencyKey }).catch(() => undefined);
    return refusal({
      ...projected.refusal,
      artifactId: input.artifactId,
      tabId,
      generation: snapshotOf(opts.session),
    });
  }
  const tabResult = written.value.tabs.find((entry) => entry.tabId === tabId) ?? written.value.tabs[0];
  const contentSeq = tabResult?.seq ?? live.seq;
  const stored: V2StoredResult = {
    content: {
      baseSeq: opts.plan.baseSeq,
      seq: contentSeq,
      appliedOps: opts.plan.operations.length,
      tabs: written.value.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
      affectedTabIds: [...written.value.affectedTabIds],
      documentDigest: written.value.documentDigest,
      losses: [...opts.plan.losses],
    },
    plan: opts.plan,
    delivery: opts.plan.delivery,
    shareable: projected.shareable,
  };
  let recorded = false;
  try {
    recorded = await deps.store.recordBatch({
      sessionId: opts.session.id,
      key: input.idempotencyKey,
      status: "content_applied",
      contentSeq,
      result: stored,
      now: opts.now,
    });
  } catch {
    recorded = false;
  }
  if (!recorded) {
    const fresh = await deps.store.readBatch({ sessionId: opts.session.id, key: input.idempotencyKey });
    if (fresh !== null && fresh.status !== "pending" && fresh.status !== "rejected") {
      const existingStored = storedContentOf(fresh.result);
      if (existingStored !== null) {
        if (fresh.status === "content_applied")
          return completeStored(deps, input, {
            session: opts.session,
            stored: existingStored,
            replayed: true,
            now: opts.now,
          });
        const sessionAfter =
          (await deps.store.readSessionByArtifact?.({ artifactId: input.artifactId, tabId })) ?? opts.session;
        return successValue(deps, input, existingStored, sessionAfter, true);
      }
    }
    return refusal({
      error: "conflict",
      message: "batch_recovery_in_progress",
      artifactId: input.artifactId,
      tabId,
      retryable: true,
      generation: snapshotOf(opts.session),
      remaining: usablePendingIds(opts.session, null, opts.plan.delivery.completedReservationIds),
    });
  }
  return completeStored(deps, input, { session: opts.session, stored, replayed: opts.replayed, now: opts.now });
};

const handleExisting = async (
  deps: DocGenerationDeliveryDeps,
  input: DocGenerationDeliveryInput,
  opts: {
    session: GenerationSessionRecord;
    existing: NonNullable<Awaited<ReturnType<GenerationStore["readBatch"]>>>;
    payloadDigest: string;
    now: Date;
  },
): Promise<DocApplyOutcome> => {
  const tabId = input.tabId ?? "main";
  const plan = planOfStored(opts.existing.result);
  const remaining = usablePendingIds(opts.session, null, plan?.reservationIds ?? []);
  if (opts.existing.payloadDigest !== opts.payloadDigest)
    return refusal({
      error: "invalid_operation",
      message: "request_payload_mismatch",
      artifactId: input.artifactId,
      tabId,
      generation: snapshotOf(opts.session),
      remaining,
    });
  if (opts.existing.status === "rejected")
    return refusal(
      storedFailureRefusal(opts.existing.failure, {
        artifactId: input.artifactId,
        tabId,
        session: opts.session,
        remaining,
      }),
    );
  if (plan === null)
    return refusal({
      error: "error",
      message: "batch_result_missing",
      artifactId: input.artifactId,
      tabId,
      generation: snapshotOf(opts.session),
      remaining,
    });
  if (opts.existing.status === "pending")
    return commitPlan(deps, input, { session: opts.session, plan, replayed: true, now: opts.now });
  const stored = storedContentOf(opts.existing.result);
  if (stored === null)
    return refusal({
      error: "error",
      message: "batch_result_missing",
      artifactId: input.artifactId,
      tabId,
      generation: snapshotOf(opts.session),
      remaining,
    });
  if (opts.existing.status === "content_applied")
    return completeStored(deps, input, { session: opts.session, stored, replayed: true, now: opts.now });
  const fresh =
    (await deps.store.readSessionByArtifact?.({ artifactId: input.artifactId, tabId })) ??
    (await deps.store.readSession({ lookup: { sessionId: opts.session.id }, ownerId: opts.session.ownerId })) ??
    opts.session;
  return successValue(deps, input, stored, fresh, true);
};

const clearAnnouncementQuietly = async (
  store: EditAnnouncementStore,
  input: { ownerId: string; artifactId: string; tabId: string; announcementId: string },
): Promise<void> => {
  try {
    await clearEditAnnouncement(store, input);
  } catch (error) {
    console.error(`[generation] announcement clear failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
};

export async function applyDocWithGeneration(
  deps: DocGenerationDeliveryDeps,
  input: DocGenerationDeliveryInput,
): Promise<DocApplyOutcome> {
  const tabId = input.tabId ?? "main";
  const now = deps.now?.() ?? new Date();
  const activeAnnouncement =
    deps.announcements === undefined
      ? null
      : await readActiveEditAnnouncement(deps.announcements, {
          ownerId: input.caller.userId,
          artifactId: input.artifactId,
          tabId,
          now,
        });
  const finish = async (outcome: DocApplyOutcome): Promise<DocApplyOutcome> => {
    if (!outcome.ok || outcome.value.replayed || activeAnnouncement === null || deps.announcements === undefined)
      return outcome;
    await clearAnnouncementQuietly(deps.announcements, {
      ownerId: input.caller.userId,
      artifactId: input.artifactId,
      tabId,
      announcementId: activeAnnouncement.announcementId,
    });
    return outcome;
  };
  let session = await readSessionForArtifact(deps, {
    artifactId: input.artifactId,
    tabId,
    ownerId: input.caller.userId,
  });
  if (session === null || !isDocGenerationSession(session)) {
    if (input.generation !== undefined) {
      if (session === null)
        return refusal({
          error: "not_found",
          message: "generation_not_found",
          artifactId: input.artifactId,
          tabId,
        });
      return refusal({
        error: "invalid_operation",
        message: "generation_kind_mismatch",
        artifactId: input.artifactId,
        tabId,
      });
    }
    return finish(
      await docApplyOf(
        { writeTransport: deps.transport },
        {
          ...input,
          tabId,
          ops: input.ops.map((op) => (isRecord(op) ? op : {})),
          caller: input.caller,
        },
      ),
    );
  }
  if (session.status !== "active" && input.generation === undefined)
    return finish(
      await docApplyOf(
        { writeTransport: deps.transport },
        {
          ...input,
          tabId,
          ops: input.ops.map((op) => (isRecord(op) ? op : {})),
          caller: input.caller,
        },
      ),
    );
  if (input.generation === undefined)
    return refusal({
      error: "generation_session_required",
      message: "generation_session_required",
      artifactId: input.artifactId,
      tabId,
      generation: snapshotOf(session),
    });
  const parsed = parseBlock(input.generation);
  if (!parsed.ok)
    return refusal({
      error: parsed.kind === "validation" ? "validation" : parsed.kind,
      message: parsed.reason,
      artifactId: input.artifactId,
      tabId,
      generation: snapshotOf(session),
    });
  const block = parsed.value;
  if (block.sessionId !== session.id)
    return refusal({
      error: "validation",
      message: "generation_session_id_mismatch",
      artifactId: input.artifactId,
      tabId,
      generation: snapshotOf(session),
    });
  const draft = await deps.transport.readForWrite({
    artifactId: input.artifactId,
    tabId,
    caller: input.caller,
  });
  if (!draft.ok)
    return refusal({
      ...refusalFromTransportFailure(draft, input.artifactId, tabId),
      generation: snapshotOf(session),
    });
  const payloadDigest = docGenerationPayloadDigest({
    scope: "generation-delivery-doc",
    artifactId: input.artifactId,
    tabId,
    sessionId: session.id,
    generation: {
      close: block.close,
      ...(block.nextIntent.present ? { nextIntent: block.nextIntent.value } : {}),
    },
    ops: input.ops,
  });
  const existing = await deps.store.readBatch({ sessionId: session.id, key: input.idempotencyKey });
  if (existing !== null) return finish(await handleExisting(deps, input, { session, existing, payloadDigest, now }));
  if (session.status !== "active")
    return refusal({
      error: "generation_not_active",
      message: "generation_not_active",
      artifactId: input.artifactId,
      tabId,
      status: session.status,
      generation: snapshotOf(session),
    });
  if (draft.value.seq !== input.baseSeq)
    return refusal({
      error: "concurrent_edit",
      message: "concurrent_edit",
      artifactId: input.artifactId,
      tabId,
      currentSeq: draft.value.seq,
      baseSeq: input.baseSeq,
      generation: snapshotOf(session),
      remaining: usablePendingIds(session, draft.value.state),
    });
  const reconciled = await reconcileDeliverySession(deps, {
    artifactId: input.artifactId,
    tabId,
    session,
    draftState: draft.value.state,
    now,
  });
  if (!reconciled.ok) return refusal(reconciled.refusal);
  session = reconciled.session;
  if (session.status !== "active")
    return refusal({
      error: "generation_not_active",
      message: "generation_not_active",
      artifactId: input.artifactId,
      tabId,
      status: session.status,
      generation: snapshotOf(session),
    });
  const planResult = buildPlan({
    artifactId: input.artifactId,
    tabId,
    baseSeq: input.baseSeq,
    idempotencyKey: input.idempotencyKey,
    ops: input.ops,
    session,
    draftState: draft.value.state,
    block,
  });
  if (!planResult.ok) return refusal(planResult.refusal);
  const toolInputDigest = docGenerationPayloadDigest({
    scope: "generation-delivery-doc-request",
    artifactId: input.artifactId,
    tabId,
    baseSeq: input.baseSeq,
    idempotencyKey: input.idempotencyKey,
    ops: input.ops,
    generation: input.generation,
  });
  const plan: V2DeliveryPlan = {
    ...planResult.plan,
    toolInputDigest,
    operations: planResult.operations,
    losses: planResult.losses,
    documentOperations: [
      {
        kind: "tab_batch",
        tabId,
        baseSeq: input.baseSeq,
        operations: planResult.operations,
      },
    ],
  };
  const claim = await deps.store.claimBatch({
    sessionId: session.id,
    artifactId: input.artifactId,
    tabId,
    kind: "doc",
    key: input.idempotencyKey,
    payloadDigest,
    result: { plan, delivery: plan.delivery },
    now,
  });
  if (claim.outcome === "existing")
    return finish(await handleExisting(deps, input, { session, existing: claim.record, payloadDigest, now }));
  return finish(await commitPlan(deps, input, { session, plan, replayed: false, now }));
}

export type { GenerationSnapshot };
