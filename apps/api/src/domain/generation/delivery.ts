import type { DocumentOperation } from "@artiflow/domain/document-operations";
import { resolveReservations, type ReservationRequest } from "@artiflow/domain/document-blocks";
import { frameHtmlOf, type SceneAnyDocument } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import type { SceneNodeBox, SceneOperation, SceneViolation } from "@artiflow/domain/scene-operations";

import {
  MAIN_TAB_ID,
  applyOperations,
  ensureBlocks,
  openDraft,
  operationDigest,
  type AppliedOperations,
  type BlockRecord,
  type ChangedBlock,
  type DocumentAuthorKind,
  type DocumentFailure,
  type DocumentNotice,
  type DocumentResult,
  type DocumentStore,
  type FrameHtmlChange,
} from "../documents/service.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";
import {
  CANVAS_INITIAL_PAGE_ID,
  generationFailure,
  generationOk,
  parseGenerationIntent,
  type GenerationCurrentIntent,
  type GenerationFailure,
  type GenerationKind,
  type GenerationResult,
  type GenerationSessionRecord,
  type GenerationShareable,
  type GenerationSnapshot,
  type GenerationUnavailable,
  type GenerationUnavailableReason,
} from "./model.ts";
import { generationSessionView, type GenerationSessionView } from "./service.ts";
import { nextGenerationDelivery } from "./session-state.ts";
import { projectGenerationShareable } from "./shareable.ts";
import type { GenerationBatchRecord, GenerationStore } from "./store.ts";

export type GenerationDeliveryBlock = {
  sessionId: string;
  nextIntent?: GenerationCurrentIntent | null;
  close?: boolean;
};

export type GenerationDeliveryFailure = {
  ok: false;
  kind: string;
  reason: string;
  artifactKind?: string;
  currentSeq?: number;
  opIndex?: number;
  blockId?: string;
  currentHash?: string;
  currentRev?: number;
  reservationId?: string;
  unavailable?: readonly GenerationUnavailable[];
  remaining?: readonly string[];
  generation?: GenerationSnapshot;
  replayed?: boolean;
  retryable?: boolean;
  currentProgressSeq?: number;
  status?: string;
  projection?: unknown;
};

export type GenerationDeliveryGeneration = GenerationSessionView & {
  contentSeq: number;
  completedReservationIds: readonly string[];
  remaining: readonly string[];
};

export type GenerationDeliveryValue = {
  kind: GenerationKind;
  artifactId: string;
  tabId: string;
  baseSeq: number;
  seq: number;
  applied: number;
  replayed: boolean;
  published: false;
  revisionId: null;
  publishedSeq: number;
  publish: "pending";
  publishFailure: null;
  blocks?: readonly ChangedBlock[];
  deletedBlocks?: readonly string[];
  notices?: readonly DocumentNotice[];
  frames?: readonly FrameHtmlChange[];
  boxes?: readonly SceneNodeBox[];
  violations?: readonly SceneViolation[];
  stored: true;
  generation: GenerationDeliveryGeneration;
};

export type GenerationDeliveryResult =
  { mode: "historical" } | { ok: true; value: GenerationDeliveryValue } | GenerationDeliveryFailure;

export type GenerationDeliveryPorts = {
  store: GenerationStore;
  documents: DocumentStore;
  artifactStore: ArtifactStore;
  now?: () => Date;
};

type ParsedDeliveryBlock = {
  sessionId: string;
  nextIntent: { present: boolean; value: GenerationCurrentIntent | null };
  close: boolean;
};

type StoredContent = {
  seq: number;
  applied: number;
  blocks?: readonly ChangedBlock[];
  deletedBlocks?: readonly string[];
  notices?: readonly DocumentNotice[];
  frames?: readonly FrameHtmlChange[];
  boxes?: readonly SceneNodeBox[];
  violations?: readonly SceneViolation[];
};

type DeliveryDraftSide =
  | { blocks: readonly { blockId: string; hash: string; rev: number }[] }
  | { frames: readonly { frameId: string; htmlDigest: string | null }[] };

type DeliveryProjectionPlan = {
  kind: GenerationKind;
  reservationIds: readonly string[];
  ops: readonly DocumentOperation[] | readonly SceneOperation[];
  draft: DeliveryDraftSide;
  realMintedIds?: readonly string[];
};

type StoredResult = {
  content: StoredContent;
  delivery: {
    completedReservationIds: readonly string[];
    nextIntent: { present: boolean; value: GenerationCurrentIntent | null };
    close: boolean;
  };
  plan: DeliveryProjectionPlan;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const deliveryFailure = (
  kind: string,
  reason: string,
  extra: Partial<GenerationDeliveryFailure> = {},
): GenerationDeliveryFailure => ({ ok: false, kind, reason, ...extra });

const parseDeliveryBlock = (raw: unknown): GenerationResult<ParsedDeliveryBlock> => {
  if (!isRecord(raw)) return generationFailure("generation_session_required", "generation_session_required");
  if (typeof raw.sessionId !== "string" || raw.sessionId.length === 0)
    return generationFailure("generation_session_required", "generation_session_required");
  let nextIntent: ParsedDeliveryBlock["nextIntent"] = { present: false, value: null };
  if (raw.nextIntent !== undefined) {
    const parsed = parseGenerationIntent(raw.nextIntent);
    if (!parsed.ok) return parsed;
    nextIntent = { present: true, value: parsed.value };
  }
  let close = false;
  if (raw.close !== undefined) {
    if (typeof raw.close !== "boolean") return generationFailure("validation", "close_invalid");
    close = raw.close;
  }
  if (close && nextIntent.present && nextIntent.value !== null)
    return generationFailure("validation", "close_conflicts_with_intent");
  return generationOk({ sessionId: raw.sessionId, nextIntent, close });
};

const batchDigestOf = (input: {
  kind: GenerationKind;
  artifactId: string;
  tabId: string;
  sessionId: string;
  block: ParsedDeliveryBlock;
  ops: readonly unknown[];
}): string =>
  operationDigest({
    scope: "generation-delivery",
    kind: input.kind,
    artifactId: input.artifactId,
    tabId: input.tabId,
    sessionId: input.sessionId,
    generation: {
      close: input.block.close,
      ...(input.block.nextIntent.present ? { nextIntent: input.block.nextIntent.value } : {}),
    },
    ops: input.ops,
  });

const failureFromGenerationFailure = (
  failure: GenerationFailure,
  session?: GenerationSessionRecord,
  remaining?: readonly string[],
): GenerationDeliveryFailure => {
  const mapped: GenerationDeliveryFailure = {
    ok: false,
    kind: failure.kind,
    reason: failure.reason,
    ...(failure.retryable === undefined ? {} : { retryable: failure.retryable }),
    ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
    ...(failure.currentProgressSeq === undefined ? {} : { currentProgressSeq: failure.currentProgressSeq }),
    ...(failure.reservationId === undefined ? {} : { reservationId: failure.reservationId }),
    ...(failure.unavailable === undefined ? {} : { unavailable: failure.unavailable }),
    ...(failure.status === undefined ? {} : { status: failure.status }),
    ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
    ...(failure.projection === undefined ? {} : { projection: failure.projection }),
    ...(session === undefined ? {} : { generation: snapshotOfSession(session) }),
    ...(remaining === undefined ? {} : { remaining }),
  };
  if (failure.kind === "request_payload_mismatch")
    return { ...mapped, kind: "operation_rejected", reason: "request_payload_mismatch" };
  if (
    mapped.reason === "projection_operation_failed" &&
    failure.projection !== undefined &&
    isRecord(failure.projection) &&
    isRecord(failure.projection.detail) &&
    typeof failure.projection.detail.refusedReason === "string"
  )
    return { ...mapped, reason: failure.projection.detail.refusedReason };
  return mapped;
};

const snapshotOfSession = (session: GenerationSessionRecord): GenerationSnapshot => ({
  sessionId: session.id,
  artifactId: session.artifactId,
  tabId: session.tabId,
  kind: session.kind,
  title: session.title,
  status: session.status,
  activity: session.activity,
  currentIntent:
    session.currentIntent === null
      ? null
      : {
          label: session.currentIntent.label,
          ...(session.currentIntent.reservationId === undefined
            ? {}
            : { reservationId: session.currentIntent.reservationId }),
        },
  progressSeq: session.progressSeq,
  shareableSeq: session.shareableSeq,
  reservations: session.reservations.map((reservation) => ({
    id: reservation.id,
    label: reservation.label,
    state: reservation.state,
    ...(reservation.placement === undefined ? {} : { placement: { ...reservation.placement } }),
  })),
  createdAt: session.createdAt.toISOString(),
  updatedAt: session.updatedAt.toISOString(),
  lastActivityAt: session.lastActivityAt.toISOString(),
  closedAt: session.closedAt === null ? null : session.closedAt.toISOString(),
});

const unavailableReason = (unavailable: readonly GenerationUnavailable[]): string => {
  if (unavailable.length === 1) return `reservation_${unavailable[0]?.reason}`;
  return "reservation_unavailable";
};

const liveRowsOf = async (
  ports: GenerationDeliveryPorts,
  artifactId: string,
  tabId: string,
): Promise<GenerationResult<readonly BlockRecord[]>> => {
  const ensured = await ensureBlocks({ store: ports.documents, artifactId, tabId });
  if (!ensured.ok) return documentFailureToGenerationFailure(ensured);
  return generationOk(
    ensured.value.filter((row) => row.deletedAt === null).sort((left, right) => left.ordinal - right.ordinal),
  );
};

const generationKindOfDocumentFailure = (failure: DocumentFailure): GenerationFailure["kind"] => {
  if (failure.kind === "concurrent_edit") return "conflict";
  if (failure.kind === "validation") return "validation";
  if (failure.kind === "not_found") return "not_found";
  if (failure.kind === "operation_rejected") return "operation_rejected";
  return "error";
};

const documentFailureToGenerationFailure = (failure: DocumentFailure): GenerationFailure =>
  generationFailure(generationKindOfDocumentFailure(failure), failure.reason, {
    ...(failure.kind === "concurrent_edit" ? { retryable: true } : {}),
    ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
    ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
    ...(failure.blockId === undefined ? {} : { reservationId: failure.blockId }),
  });

const documentFailureToDelivery = (
  failure: DocumentFailure,
  session: GenerationSessionRecord,
  remaining: readonly string[],
): GenerationDeliveryFailure =>
  deliveryFailure(failure.kind === "concurrent_edit" ? "conflict" : failure.kind, failure.reason, {
    ...(failure.kind === "concurrent_edit" ? { retryable: true } : {}),
    ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
    ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
    ...(failure.blockId === undefined ? {} : { reservationId: failure.blockId }),
    ...(failure.currentHash === undefined ? {} : { currentHash: failure.currentHash }),
    ...(failure.currentRev === undefined ? {} : { currentRev: failure.currentRev }),
    generation: snapshotOfSession(session),
    remaining,
  });

const usablePendingIds = (session: GenerationSessionRecord, livePendingIds?: ReadonlySet<string>): string[] =>
  session.reservations
    .filter((reservation) => {
      if (reservation.state !== "pending") return false;
      if (session.kind === "markdown" && livePendingIds !== undefined) return livePendingIds.has(reservation.id);
      return true;
    })
    .map((reservation) => reservation.id);

const usableRemaining = async (ports: GenerationDeliveryPorts, session: GenerationSessionRecord): Promise<string[]> => {
  if (session.kind === "canvas" || !session.reservations.some((reservation) => reservation.state === "pending"))
    return usablePendingIds(session);
  const ledger = await liveRowsOf(ports, session.artifactId, session.tabId);
  if (!ledger.ok) return usablePendingIds(session);
  const livePending = new Set(ledger.value.filter((row) => row.kind === "pending").map((row) => row.blockId));
  return usablePendingIds(session, livePending);
};

const currentDraftSeq = async (ports: GenerationDeliveryPorts, artifactId: string, tabId: string): Promise<number> => {
  const draft = await ports.documents.readDraft(artifactId, tabId);
  if (draft !== null) return draft.seq;
  const artifact = await ports.documents.readArtifact(artifactId);
  return artifact?.publishedSeq ?? 0;
};

const readPlan = (value: unknown): DeliveryProjectionPlan | null => {
  if (!isRecord(value)) return null;
  const plan = value as Record<string, unknown>;
  if (plan.kind !== "markdown" && plan.kind !== "canvas") return null;
  if (!Array.isArray(plan.reservationIds) || !Array.isArray(plan.ops) || !isRecord(plan.draft)) return null;
  if (plan.kind === "markdown" && !Array.isArray((plan.draft as Record<string, unknown>).blocks)) return null;
  if (plan.kind === "canvas" && !Array.isArray((plan.draft as Record<string, unknown>).frames)) return null;
  if (plan.realMintedIds !== undefined && !Array.isArray(plan.realMintedIds)) return null;
  return value as DeliveryProjectionPlan;
};

const readDelivery = (value: unknown): StoredResult["delivery"] | null => {
  if (!isRecord(value)) return null;
  const delivery = value as Record<string, unknown>;
  if (!Array.isArray(delivery.completedReservationIds)) return null;
  if (!isRecord(delivery.nextIntent) || typeof delivery.nextIntent.present !== "boolean") return null;
  if (typeof delivery.close !== "boolean") return null;
  return value as StoredResult["delivery"];
};

const readStoredResult = (value: unknown): StoredResult | null => {
  if (!isRecord(value) || !isRecord(value.content)) return null;
  const content = value.content as Record<string, unknown>;
  const plan = readPlan(value.plan);
  const delivery = readDelivery(value.delivery);
  if (plan === null || delivery === null) return null;
  if (typeof content.seq !== "number" || typeof content.applied !== "number") return null;
  return value as StoredResult;
};

const readPendingContext = (
  value: unknown,
): { plan: DeliveryProjectionPlan; delivery: StoredResult["delivery"] } | null => {
  if (!isRecord(value)) return null;
  const plan = readPlan(value.plan);
  const delivery = readDelivery(value.delivery);
  if (plan === null || delivery === null) return null;
  return { plan, delivery };
};

const projectStoredShareable = (
  current: GenerationSessionRecord,
  stored: StoredResult,
): { ok: true; shareable: GenerationShareable } | { ok: false; failure: GenerationFailure } => {
  const plan = stored.plan;
  if (plan.kind === "markdown") {
    if (!("blocks" in plan.draft)) return { ok: false, failure: generationFailure("error", "batch_plan_invalid") };
    const projection = projectGenerationShareable({
      kind: "markdown",
      shareable: current.shareable,
      shareableSeq: current.shareableSeq,
      draft: { blocks: plan.draft.blocks },
      batch: plan.ops as readonly DocumentOperation[],
    });
    if (!projection.ok) return { ok: false, failure: projection };
    const mapped = remapMintedBlockIds(projection.value.shareable, projection.value.minted, plan.realMintedIds ?? []);
    if (mapped === null) return { ok: false, failure: generationFailure("error", "projection_id_parity_failed") };
    return { ok: true, shareable: mapped };
  }
  if (!("frames" in plan.draft)) return { ok: false, failure: generationFailure("error", "batch_plan_invalid") };
  const projection = projectGenerationShareable({
    kind: "canvas",
    shareable: current.shareable,
    shareableSeq: current.shareableSeq,
    draft: { frames: plan.draft.frames },
    batch: plan.ops as readonly SceneOperation[],
    allowNodeFrames: true,
  });
  if (!projection.ok) return { ok: false, failure: projection };
  return { ok: true, shareable: projection.value.shareable };
};

const remapMintedBlockIds = (
  shareable: GenerationShareable,
  minted: readonly string[],
  realIds: readonly string[],
): GenerationShareable | null => {
  if (!("blocks" in shareable)) return null;
  if (minted.length !== realIds.length) return null;
  const remap = new Map(minted.map((id, index) => [id, realIds[index] as string]));
  const blocks = shareable.blocks.map((row) => {
    const mapped = remap.get(row.blockId);
    return mapped === undefined ? row : { ...row, blockId: mapped };
  });
  return { ...shareable, blocks };
};

const releasePendingBatch = async (store: GenerationStore, sessionId: string, key: string): Promise<void> => {
  try {
    await store.releaseBatch({ sessionId, key });
  } catch (error) {
    console.error(`[generation] batch release failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
};

const recordRejectedBatch = async (
  store: GenerationStore,
  sessionId: string,
  key: string,
  failure: GenerationDeliveryFailure,
  now: Date,
): Promise<void> => {
  try {
    await store.recordBatch({ sessionId, key, status: "rejected", failure, now });
  } catch (error) {
    console.error(`[generation] rejection record failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
};

const recordContentApplied = (
  store: GenerationStore,
  sessionId: string,
  key: string,
  contentSeq: number,
  result: StoredResult,
  now: Date,
): Promise<boolean> =>
  store.recordBatch({
    sessionId,
    key,
    status: "content_applied",
    contentSeq,
    result,
    now,
  });

const internalBatchKey = (sessionId: string, key: string): string => `generation-batch:${sessionId}:${key}`;

const buildStoredFailure = (value: unknown): GenerationDeliveryFailure => {
  if (!isRecord(value) || typeof value.kind !== "string" || typeof value.reason !== "string")
    return deliveryFailure("operation_rejected", "replayed_rejection");
  const failure: GenerationDeliveryFailure = { ok: false, kind: value.kind, reason: value.reason };
  if (typeof value.retryable === "boolean") failure.retryable = value.retryable;
  if (typeof value.currentSeq === "number") failure.currentSeq = value.currentSeq;
  if (typeof value.currentProgressSeq === "number") failure.currentProgressSeq = value.currentProgressSeq;
  if (typeof value.opIndex === "number") failure.opIndex = value.opIndex;
  if (typeof value.blockId === "string") failure.blockId = value.blockId;
  if (typeof value.currentHash === "string") failure.currentHash = value.currentHash;
  if (typeof value.currentRev === "number") failure.currentRev = value.currentRev;
  if (typeof value.reservationId === "string") failure.reservationId = value.reservationId;
  if (typeof value.status === "string") failure.status = value.status;
  if (Array.isArray(value.unavailable)) {
    failure.unavailable = value.unavailable.filter(isRecord).map((row) => ({
      reservationId: typeof row.reservationId === "string" ? row.reservationId : "",
      reason: (typeof row.reason === "string" ? row.reason : "withdrawn") as GenerationUnavailableReason,
    }));
  }
  if (Array.isArray(value.remaining))
    failure.remaining = value.remaining.filter((entry): entry is string => typeof entry === "string");
  return failure;
};

const successValueOf = async (input: {
  ports: GenerationDeliveryPorts;
  kind: GenerationKind;
  artifactId: string;
  tabId: string;
  baseSeq: number;
  session: GenerationSessionRecord;
  stored: StoredResult;
  contentSeq: number;
  replayed: boolean;
}): Promise<GenerationDeliveryResult> => {
  const view = await generationSessionView(input.ports.documents, snapshotOfSession(input.session));
  const remaining = await usableRemaining(input.ports, input.session);
  const generation: GenerationDeliveryGeneration = {
    ...view,
    contentSeq: input.contentSeq,
    completedReservationIds: input.stored.delivery.completedReservationIds,
    remaining,
  };
  const base = {
    kind: input.kind,
    artifactId: input.artifactId,
    tabId: input.tabId,
    baseSeq: input.baseSeq,
    seq: input.stored.content.seq,
    applied: input.stored.content.applied,
    replayed: input.replayed,
    published: false as const,
    revisionId: null,
    publishedSeq: view.publishedSeq,
    publish: "pending" as const,
    publishFailure: null,
    stored: true as const,
    generation,
  };
  if (input.kind === "markdown")
    return generationOk({
      ...base,
      blocks: input.stored.content.blocks ?? [],
      deletedBlocks: input.stored.content.deletedBlocks ?? [],
      notices: input.stored.content.notices ?? [],
    });
  const frames = input.stored.content.frames ?? [];
  return generationOk({
    ...base,
    boxes: input.stored.content.boxes ?? [],
    violations: input.stored.content.violations ?? [],
    ...(frames.length === 0 ? {} : { frames }),
  });
};

const completeStoredDelivery = async (input: {
  ports: GenerationDeliveryPorts;
  input: {
    artifactId: string;
    tabId: string;
    ownerId: string;
    baseSeq: number;
    idempotencyKey: string;
  };
  kind: GenerationKind;
  session: GenerationSessionRecord;
  stored: StoredResult;
  contentSeq: number;
  replayed: boolean;
  now: Date;
}): Promise<GenerationDeliveryResult> => {
  try {
    const outcome = await input.ports.store.mutateSession({
      sessionId: input.session.id,
      ownerId: input.input.ownerId,
      batch: { sessionId: input.session.id, key: input.input.idempotencyKey, now: input.now },
      mutate: (current) => {
        const projected = projectStoredShareable(current, input.stored);
        if (!projected.ok) return { kind: "refusal", failure: projected.failure };
        return nextGenerationDelivery(
          current,
          {
            completedReservationIds: input.stored.delivery.completedReservationIds,
            nextIntent: input.stored.delivery.nextIntent,
            close: input.stored.delivery.close,
            shareable: projected.shareable,
          },
          input.now,
        );
      },
    });
    if (outcome.outcome === "refused")
      return failureFromGenerationFailure(
        outcome.failure,
        input.session,
        await usableRemaining(input.ports, input.session),
      );
    return successValueOf({
      ports: input.ports,
      kind: input.kind,
      artifactId: input.input.artifactId,
      tabId: input.input.tabId,
      baseSeq: input.input.baseSeq,
      session: outcome.session,
      stored: input.stored,
      contentSeq: input.contentSeq,
      replayed: input.replayed,
    });
  } catch {
    return deliveryFailure("error", "generation_session_persist_failed", {
      retryable: true,
      generation: snapshotOfSession(input.session),
      remaining: await usableRemaining(input.ports, input.session),
    });
  }
};

const recoveryFailure = (
  reason: string,
  session: GenerationSessionRecord,
  remaining: readonly string[],
): GenerationDeliveryFailure =>
  deliveryFailure("conflict", reason, {
    retryable: false,
    generation: snapshotOfSession(session),
    remaining,
  });

const recordedOperationFor = async (input: {
  ports: GenerationDeliveryPorts;
  session: GenerationSessionRecord;
  artifactId: string;
  tabId: string;
  idempotencyKey: string;
  payloadDigest: string;
}): Promise<{ ok: true; seq: number; opCount: number } | { ok: false; reason: string }> => {
  const readOperation = input.ports.documents.readOperation;
  if (readOperation === undefined) return { ok: false, reason: "batch_pending_unconfirmed" };
  const recorded = await readOperation.call(
    input.ports.documents,
    input.artifactId,
    internalBatchKey(input.session.id, input.idempotencyKey),
  );
  if (recorded === null) return { ok: false, reason: "batch_pending_unconfirmed" };
  if (recorded.result !== "applied") return { ok: false, reason: "batch_recovery_unresolved" };
  if ((recorded.tabId ?? MAIN_TAB_ID) !== input.tabId) return { ok: false, reason: "batch_recovery_unresolved" };
  if (recorded.payloadDigest !== input.payloadDigest) return { ok: false, reason: "batch_recovery_unresolved" };
  if (!Array.isArray(recorded.ops)) return { ok: false, reason: "batch_recovery_unresolved" };
  return { ok: true, seq: recorded.seq, opCount: recorded.ops.length };
};

const persistRecoveredBatch = async (input: {
  ports: GenerationDeliveryPorts;
  session: GenerationSessionRecord;
  idempotencyKey: string;
  payloadDigest: string;
  sessionTabId: string;
  stored: StoredResult;
  contentSeq: number;
  now: Date;
  kind: "markdown" | "canvas";
}): Promise<GenerationDeliveryResult | null> => {
  let recorded = false;
  try {
    recorded = await recordContentApplied(
      input.ports.store,
      input.session.id,
      input.idempotencyKey,
      input.contentSeq,
      input.stored,
      input.now,
    );
  } catch {
    return deliveryFailure("error", "batch_persistence_failed", {
      retryable: true,
      generation: snapshotOfSession(input.session),
      remaining:
        input.kind === "markdown" ? await usableRemaining(input.ports, input.session) : usablePendingIds(input.session),
    });
  }
  if (!recorded)
    return deliveryFailure("conflict", "batch_recovery_in_progress", {
      retryable: true,
      generation: snapshotOfSession(input.session),
      remaining:
        input.kind === "markdown" ? await usableRemaining(input.ports, input.session) : usablePendingIds(input.session),
    });
  return null;
};

const recoverPendingMarkdown = async (params: {
  ports: GenerationDeliveryPorts;
  input: {
    artifactId: string;
    tabId: string;
    ownerId: string;
    baseSeq: number;
    idempotencyKey: string;
  };
  session: GenerationSessionRecord;
  existing: GenerationBatchRecord;
  payloadDigest: string;
  now: Date;
}): Promise<GenerationDeliveryResult> => {
  const { ports, input, session, existing, payloadDigest, now } = params;
  const remaining = await usableRemaining(ports, session);
  const context = readPendingContext(existing.result);
  if (context === null || context.plan.kind !== "markdown")
    return recoveryFailure("batch_recovery_unresolved", session, remaining);
  if (context.plan.reservationIds.length !== context.delivery.completedReservationIds.length)
    return recoveryFailure("batch_recovery_unresolved", session, remaining);
  const recorded = await recordedOperationFor({
    ports,
    session,
    artifactId: input.artifactId,
    tabId: input.tabId,
    idempotencyKey: input.idempotencyKey,
    payloadDigest,
  });
  if (!recorded.ok) return recoveryFailure(recorded.reason, session, remaining);
  if (recorded.opCount !== context.plan.ops.length)
    return recoveryFailure("batch_recovery_unresolved", session, remaining);
  const readBlocks = ports.documents.readBlocks;
  if (readBlocks === undefined) return recoveryFailure("batch_recovery_unresolved", session, remaining);
  const rows = await readBlocks.call(ports.documents, input.artifactId, input.tabId);
  const ordered = [...rows].sort(
    (left, right) => left.ordinal - right.ordinal || left.blockId.localeCompare(right.blockId),
  );
  const touched = ordered.filter((row) => row.seq === recorded.seq);
  const liveTouched = touched.filter((row) => row.deletedAt === null);
  if (liveTouched.length === 0) return recoveryFailure("batch_recovery_unresolved", session, remaining);
  const targetIds = new Set(context.delivery.completedReservationIds);
  const targetList = [...targetIds];
  const ordinalOf = new Map(ordered.map((row) => [row.blockId, row.ordinal] as const));
  const pendingEnded = [...targetList].sort(
    (left, right) =>
      (ordinalOf.get(left) ?? Number.MAX_SAFE_INTEGER) - (ordinalOf.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
  const stored: StoredResult = {
    content: {
      seq: recorded.seq,
      applied: context.plan.ops.length,
      blocks: liveTouched.map((row) => ({
        id: row.blockId,
        line: row.line,
        endLine: row.endLine,
        hash: row.hash,
        rev: row.rev,
      })),
      deletedBlocks: touched.filter((row) => row.deletedAt !== null).map((row) => row.blockId),
      notices: pendingEnded.length === 0 ? [] : [{ code: "pending_ended", ids: pendingEnded }],
    },
    delivery: context.delivery,
    plan: {
      ...context.plan,
      realMintedIds: liveTouched.filter((row) => !targetIds.has(row.blockId)).map((row) => row.blockId),
    },
  };
  const projected = projectStoredShareable(session, stored);
  if (!projected.ok) return recoveryFailure("batch_recovery_unresolved", session, remaining);
  const incomplete = await persistRecoveredBatch({
    ports,
    session,
    idempotencyKey: input.idempotencyKey,
    payloadDigest,
    sessionTabId: input.tabId,
    stored,
    contentSeq: recorded.seq,
    now,
    kind: "markdown",
  });
  if (incomplete !== null) return incomplete;
  return completeStoredDelivery({
    ports,
    input,
    kind: "markdown",
    session,
    stored,
    contentSeq: recorded.seq,
    replayed: true,
    now,
  });
};

const recoverPendingScene = async (params: {
  ports: GenerationDeliveryPorts;
  input: {
    artifactId: string;
    tabId: string;
    ownerId: string;
    baseSeq: number;
    idempotencyKey: string;
  };
  session: GenerationSessionRecord;
  existing: GenerationBatchRecord;
  payloadDigest: string;
  now: Date;
}): Promise<GenerationDeliveryResult> => {
  const { ports, input, session, existing, payloadDigest, now } = params;
  const remaining = usablePendingIds(session);
  const context = readPendingContext(existing.result);
  if (context === null || context.plan.kind !== "canvas")
    return recoveryFailure("batch_recovery_unresolved", session, remaining);
  const recorded = await recordedOperationFor({
    ports,
    session,
    artifactId: input.artifactId,
    tabId: input.tabId,
    idempotencyKey: input.idempotencyKey,
    payloadDigest,
  });
  if (!recorded.ok) return recoveryFailure(recorded.reason, session, remaining);
  if (recorded.opCount !== context.plan.ops.length)
    return recoveryFailure("batch_recovery_unresolved", session, remaining);
  const frames: FrameHtmlChange[] = [];
  for (const op of context.plan.ops) {
    if (!isRecord(op) || op.op !== "add_frame" || !isRecord(op.frame)) continue;
    const frameId = op.frame.id;
    const html = op.frame.html;
    if (typeof frameId !== "string" || frameId.length === 0)
      return recoveryFailure("batch_recovery_unresolved", session, remaining);
    if (typeof html !== "string") continue;
    frames.push({ id: frameId, htmlSha256: sceneArtboardDigest(html) });
  }
  const stored: StoredResult = {
    content: {
      seq: recorded.seq,
      applied: context.plan.ops.length,
      boxes: [],
      violations: [],
      frames,
    },
    delivery: context.delivery,
    plan: context.plan,
  };
  const projected = projectStoredShareable(session, stored);
  if (!projected.ok) return recoveryFailure("batch_recovery_unresolved", session, remaining);
  const incomplete = await persistRecoveredBatch({
    ports,
    session,
    idempotencyKey: input.idempotencyKey,
    payloadDigest,
    sessionTabId: input.tabId,
    stored,
    contentSeq: recorded.seq,
    now,
    kind: "canvas",
  });
  if (incomplete !== null) return incomplete;
  return completeStoredDelivery({
    ports,
    input,
    kind: "canvas",
    session,
    stored,
    contentSeq: recorded.seq,
    replayed: true,
    now,
  });
};

const handleExistingMarkdown = async (params: {
  ports: GenerationDeliveryPorts;
  input: {
    artifactId: string;
    tabId: string;
    ownerId: string;
    baseSeq: number;
    idempotencyKey: string;
  };
  session: GenerationSessionRecord;
  existing: GenerationBatchRecord;
  payloadDigest: string;
  now: Date;
}): Promise<GenerationDeliveryResult> => {
  const { ports, input, session, existing, payloadDigest, now } = params;
  if (existing.payloadDigest !== payloadDigest)
    return deliveryFailure("operation_rejected", "request_payload_mismatch", {
      currentSeq: await currentDraftSeq(ports, input.artifactId, input.tabId),
      generation: snapshotOfSession(session),
      remaining: await usableRemaining(ports, session),
    });
  if (existing.status === "rejected") {
    const storedFailure = buildStoredFailure(existing.failure);
    return {
      ...storedFailure,
      generation: snapshotOfSession(session),
      remaining: await usableRemaining(ports, session),
      replayed: true,
    };
  }
  if (existing.status === "pending")
    return recoverPendingMarkdown({ ports, input, session, existing, payloadDigest, now });
  const stored = readStoredResult(existing.result);
  if (stored === null)
    return deliveryFailure("error", "batch_result_missing", {
      generation: snapshotOfSession(session),
      remaining: await usableRemaining(ports, session),
    });
  const contentSeq = existing.contentSeq ?? stored.content.seq;
  if (existing.status === "content_applied")
    return completeStoredDelivery({
      ports,
      input,
      kind: "markdown",
      session,
      stored,
      contentSeq,
      replayed: true,
      now,
    });
  const fresh =
    (await ports.store.readSession({
      lookup: { sessionId: session.id },
      ownerId: input.ownerId,
    })) ?? session;
  return successValueOf({
    ports,
    kind: "markdown",
    artifactId: input.artifactId,
    tabId: input.tabId,
    baseSeq: input.baseSeq,
    session: fresh,
    stored,
    contentSeq,
    replayed: true,
  });
};

const handleExistingScene = async (params: {
  ports: GenerationDeliveryPorts;
  input: {
    artifactId: string;
    tabId: string;
    ownerId: string;
    baseSeq: number;
    idempotencyKey: string;
  };
  session: GenerationSessionRecord;
  existing: GenerationBatchRecord;
  payloadDigest: string;
  now: Date;
}): Promise<GenerationDeliveryResult> => {
  const { ports, input, session, existing, payloadDigest, now } = params;
  if (existing.payloadDigest !== payloadDigest)
    return deliveryFailure("operation_rejected", "request_payload_mismatch", {
      currentSeq: await currentDraftSeq(ports, input.artifactId, input.tabId),
      generation: snapshotOfSession(session),
      remaining: usablePendingIds(session),
    });
  if (existing.status === "rejected") {
    const storedFailure = buildStoredFailure(existing.failure);
    return {
      ...storedFailure,
      generation: snapshotOfSession(session),
      remaining: usablePendingIds(session),
      replayed: true,
    };
  }
  if (existing.status === "pending")
    return recoverPendingScene({ ports, input, session, existing, payloadDigest, now });
  const stored = readStoredResult(existing.result);
  if (stored === null)
    return deliveryFailure("error", "batch_result_missing", {
      generation: snapshotOfSession(session),
      remaining: usablePendingIds(session),
    });
  const contentSeq = existing.contentSeq ?? stored.content.seq;
  if (existing.status === "content_applied")
    return completeStoredDelivery({
      ports,
      input,
      kind: "canvas",
      session,
      stored,
      contentSeq,
      replayed: true,
      now,
    });
  const fresh =
    (await ports.store.readSession({
      lookup: { sessionId: session.id },
      ownerId: input.ownerId,
    })) ?? session;
  return successValueOf({
    ports,
    kind: "canvas",
    artifactId: input.artifactId,
    tabId: input.tabId,
    baseSeq: input.baseSeq,
    session: fresh,
    stored,
    contentSeq,
    replayed: true,
  });
};

export type DeliverGenerationDocumentInput = {
  artifactId: string;
  tabId: string;
  ownerId: string;
  authorKind: DocumentAuthorKind;
  authorId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: readonly DocumentOperation[];
  generation?: GenerationDeliveryBlock;
  now?: Date;
};

export async function deliverGenerationDocument(
  ports: GenerationDeliveryPorts,
  input: DeliverGenerationDocumentInput,
): Promise<GenerationDeliveryResult> {
  const now = input.now ?? ports.now?.() ?? new Date();
  const session = await ports.store.readSession({
    lookup: { artifactId: input.artifactId, tabId: input.tabId },
    ownerId: input.ownerId,
  });
  if (session === null) return { mode: "historical" };
  if (session.kind !== "markdown")
    return deliveryFailure("validation", "generation_kind_mismatch", {
      generation: snapshotOfSession(session),
    });
  if (input.generation === undefined && session.status !== "active") return { mode: "historical" };
  const parsedBlock = parseDeliveryBlock(input.generation);
  if (!parsedBlock.ok) return failureFromGenerationFailure(parsedBlock, session, await usableRemaining(ports, session));
  const block = parsedBlock.value;
  if (block.sessionId !== session.id)
    return deliveryFailure("validation", "generation_session_id_mismatch", {
      generation: snapshotOfSession(session),
      remaining: await usableRemaining(ports, session),
    });
  const payloadDigest = batchDigestOf({
    kind: "markdown",
    artifactId: input.artifactId,
    tabId: input.tabId,
    sessionId: session.id,
    block,
    ops: input.ops,
  });
  const existing = await ports.store.readBatch({ sessionId: session.id, key: input.idempotencyKey });
  if (existing !== null) return handleExistingMarkdown({ ports, input, session, existing, payloadDigest, now });
  if (session.status !== "active")
    return deliveryFailure("generation_not_active", "generation_not_active", {
      status: session.status,
      generation: snapshotOfSession(session),
      remaining: await usableRemaining(ports, session),
    });
  if (!Array.isArray(input.ops) || input.ops.length === 0)
    return deliveryFailure("validation", "operations_required", {
      generation: snapshotOfSession(session),
      remaining: await usableRemaining(ports, session),
    });
  for (const [index, raw] of input.ops.entries()) {
    if (!isRecord(raw) || raw.op !== "replace_block")
      return deliveryFailure("operation_rejected", "generation_replace_block_required", {
        opIndex: index,
        generation: snapshotOfSession(session),
        remaining: await usableRemaining(ports, session),
      });
    if (typeof raw.blockId !== "string" || raw.blockId.length === 0 || typeof raw.markdown !== "string")
      return deliveryFailure("validation", "operation_invalid", {
        opIndex: index,
        generation: snapshotOfSession(session),
        remaining: await usableRemaining(ports, session),
      });
    if (raw.ifHash !== undefined && (typeof raw.ifHash !== "string" || raw.ifHash.length === 0))
      return deliveryFailure("validation", "if_hash_invalid", {
        opIndex: index,
        generation: snapshotOfSession(session),
        remaining: await usableRemaining(ports, session),
      });
    if (raw.ifRev !== undefined && (!Number.isSafeInteger(raw.ifRev) || (raw.ifRev as number) < 0))
      return deliveryFailure("validation", "if_rev_invalid", {
        opIndex: index,
        generation: snapshotOfSession(session),
        remaining: await usableRemaining(ports, session),
      });
  }
  const ledger = await liveRowsOf(ports, input.artifactId, input.tabId);
  if (!ledger.ok) return failureFromGenerationFailure(ledger, session, await usableRemaining(ports, session));
  const liveRows = ledger.value;
  const livePending = new Set(liveRows.filter((row) => row.kind === "pending").map((row) => row.blockId));
  const baseRemaining = usablePendingIds(session, livePending);
  const planById = new Map(session.reservations.map((reservation) => [reservation.id, reservation]));
  const seen = new Set<string>();
  const requests: ReservationRequest[] = [];
  const targetDraftBlocks: { blockId: string; hash: string; rev: number }[] = [];
  const unavailable: GenerationUnavailable[] = [];
  let guardFailure: GenerationDeliveryFailure | null = null;
  for (const [index, raw] of input.ops.entries()) {
    const op = raw as Extract<DocumentOperation, { op: "replace_block" }>;
    if (seen.has(op.blockId))
      return deliveryFailure("operation_rejected", "duplicate_reservation", {
        opIndex: index,
        reservationId: op.blockId,
        generation: snapshotOfSession(session),
        remaining: baseRemaining,
      });
    seen.add(op.blockId);
    const planRow = planById.get(op.blockId);
    if (planRow === undefined) {
      unavailable.push({ reservationId: op.blockId, reason: "not_in_plan" });
      continue;
    }
    if (planRow.state === "completed") {
      unavailable.push({ reservationId: op.blockId, reason: "already_delivered" });
      continue;
    }
    if (planRow.state === "withdrawn") {
      unavailable.push({ reservationId: op.blockId, reason: "withdrawn" });
      continue;
    }
    const liveRow = liveRows.find((row) => row.blockId === op.blockId);
    if (liveRow === undefined || liveRow.kind !== "pending") {
      unavailable.push({ reservationId: op.blockId, reason: "withdrawn" });
      continue;
    }
    if (
      (op.ifHash !== undefined && op.ifHash !== liveRow.hash) ||
      (op.ifRev !== undefined && op.ifRev !== liveRow.rev)
    ) {
      if (guardFailure === null)
        guardFailure = deliveryFailure("operation_rejected", "stale_block", {
          opIndex: index,
          blockId: op.blockId,
          currentHash: liveRow.hash,
          currentRev: liveRow.rev,
          generation: snapshotOfSession(session),
          remaining: baseRemaining,
        });
      continue;
    }
    targetDraftBlocks.push({ blockId: liveRow.blockId, hash: liveRow.hash, rev: liveRow.rev });
    requests.push({ op: "complete", reservationId: op.blockId, markdown: op.markdown });
  }
  if (unavailable.length > 0)
    return deliveryFailure("operation_rejected", unavailableReason(unavailable), {
      reservationId: unavailable[0]?.reservationId,
      unavailable,
      generation: snapshotOfSession(session),
      remaining: baseRemaining,
    });
  if (guardFailure !== null) return guardFailure;
  const resolution = resolveReservations({
    blocks: liveRows.map((row) => ({
      id: row.blockId,
      kind: row.kind,
      hash: row.hash,
      deleted: row.deletedAt !== null,
    })),
    plan: session.reservations.map((reservation) => reservation.id),
    requests,
  });
  if (!resolution.ok) {
    const unavailableMapped = resolution.unavailable.map((row) => ({
      reservationId: row.reservationId,
      reason: row.reason as GenerationUnavailableReason,
    }));
    return deliveryFailure(
      "operation_rejected",
      resolution.unavailable.length === 0 ? resolution.reason : unavailableReason(unavailableMapped),
      {
        ...(resolution.reservationId === null ? {} : { reservationId: resolution.reservationId }),
        ...(unavailableMapped.length === 0 ? {} : { unavailable: unavailableMapped }),
        generation: snapshotOfSession(session),
        remaining: baseRemaining,
      },
    );
  }
  const resolvedOps = resolution.operations;
  const completedIds = input.ops.map((raw) => (raw as { blockId: string }).blockId);
  const remainingAfter = baseRemaining.filter((id) => !completedIds.includes(id));
  if (block.nextIntent.present && block.nextIntent.value !== null) {
    const targetId = block.nextIntent.value.reservationId;
    if (targetId !== undefined) {
      const target = planById.get(targetId);
      let reason: GenerationUnavailableReason | null = null;
      if (completedIds.includes(targetId)) reason = "already_delivered";
      else if (target === undefined) reason = "not_in_plan";
      else if (target.state === "completed") reason = "already_delivered";
      else if (target.state === "withdrawn") reason = "withdrawn";
      else if (!livePending.has(targetId)) reason = "withdrawn";
      if (reason !== null)
        return deliveryFailure("operation_rejected", "reservation_unavailable", {
          reservationId: targetId,
          unavailable: [{ reservationId: targetId, reason }],
          generation: snapshotOfSession(session),
          remaining: remainingAfter,
        });
    }
  }
  const projection = projectGenerationShareable({
    kind: "markdown",
    shareable: session.shareable,
    shareableSeq: session.shareableSeq,
    draft: { blocks: liveRows.map((row) => ({ blockId: row.blockId, hash: row.hash, rev: row.rev })) },
    batch: resolvedOps,
  });
  if (!projection.ok) return failureFromGenerationFailure(projection, session, remainingAfter);
  const deliveryPlan: DeliveryProjectionPlan = {
    kind: "markdown",
    reservationIds: completedIds,
    ops: resolvedOps,
    draft: { blocks: targetDraftBlocks },
  };
  const deliveryMeta = {
    completedReservationIds: completedIds,
    nextIntent: block.nextIntent,
    close: block.close,
  };
  const claim = await ports.store.claimBatch({
    sessionId: session.id,
    artifactId: input.artifactId,
    tabId: input.tabId,
    kind: "markdown",
    key: input.idempotencyKey,
    payloadDigest,
    result: { plan: deliveryPlan, delivery: deliveryMeta },
    now,
  });
  if (claim.outcome === "existing")
    return handleExistingMarkdown({ ports, input, session, existing: claim.record, payloadDigest, now });
  const internalKey = internalBatchKey(session.id, input.idempotencyKey);
  let applied: DocumentResult<AppliedOperations>;
  try {
    applied = await applyOperations({
      store: ports.documents,
      artifactStore: ports.artifactStore,
      artifactId: input.artifactId,
      tabId: input.tabId,
      authorKind: input.authorKind,
      authorId: input.authorId,
      baseSeq: input.baseSeq,
      idempotencyKey: internalKey,
      ops: resolvedOps,
      payloadFingerprint: payloadDigest,
      now,
    });
  } catch {
    await releasePendingBatch(ports.store, session.id, input.idempotencyKey);
    return deliveryFailure("error", "generation_content_persist_failed", {
      retryable: true,
      generation: snapshotOfSession(session),
      remaining: remainingAfter,
    });
  }
  if (!applied.ok) {
    const failure = documentFailureToDelivery(applied, session, remainingAfter);
    if (applied.kind === "operation_rejected")
      await recordRejectedBatch(ports.store, session.id, input.idempotencyKey, failure, now);
    else await releasePendingBatch(ports.store, session.id, input.idempotencyKey);
    return failure;
  }
  const beforeIds = new Set(liveRows.map((row) => row.blockId));
  const realMintedIds = applied.value.blocks.filter((block) => !beforeIds.has(block.id)).map((block) => block.id);
  if (projection.value.minted.length !== realMintedIds.length)
    return deliveryFailure("error", "projection_id_parity_failed", {
      generation: snapshotOfSession(session),
      remaining: remainingAfter,
    });
  const stored: StoredResult = {
    content: {
      seq: applied.value.seq,
      applied: applied.value.applied,
      blocks: applied.value.blocks,
      deletedBlocks: applied.value.deletedBlocks,
      notices: applied.value.notices,
    },
    delivery: deliveryMeta,
    plan: { ...deliveryPlan, realMintedIds },
  };
  try {
    const recorded = await recordContentApplied(
      ports.store,
      session.id,
      input.idempotencyKey,
      applied.value.seq,
      stored,
      now,
    );
    if (!recorded) {
      const fresh = await ports.store.readBatch({ sessionId: session.id, key: input.idempotencyKey });
      if (fresh !== null && fresh.status !== "pending" && fresh.status !== "rejected")
        return handleExistingMarkdown({ ports, input, session, existing: fresh, payloadDigest, now });
      return deliveryFailure("error", "batch_persistence_failed", {
        retryable: true,
        generation: snapshotOfSession(session),
        remaining: remainingAfter,
      });
    }
  } catch {
    return deliveryFailure("error", "batch_persistence_failed", {
      retryable: true,
      generation: snapshotOfSession(session),
      remaining: remainingAfter,
    });
  }
  return completeStoredDelivery({
    ports,
    input,
    kind: "markdown",
    session,
    stored,
    contentSeq: applied.value.seq,
    replayed: false,
    now,
  });
}

export type DeliverGenerationSceneInput = {
  artifactId: string;
  ownerId: string;
  authorKind: DocumentAuthorKind;
  authorId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: readonly SceneOperation[];
  generation?: GenerationDeliveryBlock;
  now?: Date;
};

const sceneDraftFramesOf = (scene: SceneAnyDocument) =>
  scene.frames.map((frame) => {
    const html = frameHtmlOf(frame);
    return {
      frameId: frame.id,
      htmlDigest: html === null ? null : sceneArtboardDigest(html),
    };
  });

const homePageOf = (scene: SceneAnyDocument): string => {
  const pages = (scene as { pages?: { id?: unknown }[] }).pages;
  if (Array.isArray(pages)) {
    const first = pages[0];
    if (first !== undefined && typeof first.id === "string" && first.id.length > 0) return first.id;
  }
  return CANVAS_INITIAL_PAGE_ID;
};

export async function deliverGenerationScene(
  ports: GenerationDeliveryPorts,
  input: DeliverGenerationSceneInput,
): Promise<GenerationDeliveryResult> {
  const now = input.now ?? ports.now?.() ?? new Date();
  const tabId = MAIN_TAB_ID;
  const session = await ports.store.readSession({
    lookup: { artifactId: input.artifactId, tabId },
    ownerId: input.ownerId,
  });
  if (session === null) return { mode: "historical" };
  if (session.kind !== "canvas")
    return deliveryFailure("validation", "generation_kind_mismatch", {
      generation: snapshotOfSession(session),
    });
  if (input.generation === undefined && session.status !== "active") return { mode: "historical" };
  const parsedBlock = parseDeliveryBlock(input.generation);
  if (!parsedBlock.ok) return failureFromGenerationFailure(parsedBlock, session, usablePendingIds(session));
  const block = parsedBlock.value;
  if (block.sessionId !== session.id)
    return deliveryFailure("validation", "generation_session_id_mismatch", {
      generation: snapshotOfSession(session),
      remaining: usablePendingIds(session),
    });
  const payloadDigest = batchDigestOf({
    kind: "canvas",
    artifactId: input.artifactId,
    tabId,
    sessionId: session.id,
    block,
    ops: input.ops,
  });
  const existing = await ports.store.readBatch({ sessionId: session.id, key: input.idempotencyKey });
  if (existing !== null)
    return handleExistingScene({
      ports,
      input: { ...input, tabId },
      session,
      existing,
      payloadDigest,
      now,
    });
  if (session.status !== "active")
    return deliveryFailure("generation_not_active", "generation_not_active", {
      status: session.status,
      generation: snapshotOfSession(session),
      remaining: usablePendingIds(session),
    });
  if (!Array.isArray(input.ops) || input.ops.length === 0)
    return deliveryFailure("validation", "operations_required", {
      generation: snapshotOfSession(session),
      remaining: usablePendingIds(session),
    });
  for (const [index, raw] of input.ops.entries()) {
    if (!isRecord(raw) || raw.op !== "add_frame")
      return deliveryFailure("operation_rejected", "generation_add_frame_required", {
        opIndex: index,
        generation: snapshotOfSession(session),
        remaining: usablePendingIds(session),
      });
    if (!isRecord(raw.frame) || typeof raw.frame.id !== "string" || raw.frame.id.length === 0)
      return deliveryFailure("validation", "operation_invalid", {
        opIndex: index,
        generation: snapshotOfSession(session),
        remaining: usablePendingIds(session),
      });
  }
  const opened = await openDraft({
    store: ports.documents,
    artifactStore: ports.artifactStore,
    artifactId: input.artifactId,
    tabId,
    now,
  });
  if (!opened.ok) return documentFailureToDelivery(opened, session, usablePendingIds(session));
  if ("doc" in opened.value)
    return deliveryFailure("validation", "version_mismatch", {
      generation: snapshotOfSession(session),
      remaining: usablePendingIds(session),
    });
  if (opened.value.scene === null)
    return deliveryFailure("error", "draft_state_invalid", {
      generation: snapshotOfSession(session),
      remaining: usablePendingIds(session),
    });
  if (input.baseSeq !== opened.value.seq)
    return deliveryFailure("concurrent_edit", "base_sequence_is_stale", {
      retryable: true,
      currentSeq: opened.value.seq,
      generation: snapshotOfSession(session),
      remaining: usablePendingIds(session),
    });
  const scene = opened.value.scene;
  const homePage = homePageOf(scene);
  const planById = new Map(session.reservations.map((reservation) => [reservation.id, reservation]));
  const baseRemaining = usablePendingIds(session);
  const seen = new Set<string>();
  const unavailable: GenerationUnavailable[] = [];
  for (const [index, raw] of input.ops.entries()) {
    const op = raw as { op: "add_frame"; frame: Record<string, unknown> };
    const frameId = op.frame.id as string;
    if (seen.has(frameId))
      return deliveryFailure("operation_rejected", "duplicate_reservation", {
        opIndex: index,
        reservationId: frameId,
        generation: snapshotOfSession(session),
        remaining: baseRemaining,
      });
    seen.add(frameId);
    const planRow = planById.get(frameId);
    if (planRow === undefined) {
      unavailable.push({ reservationId: frameId, reason: "not_in_plan" });
      continue;
    }
    if (planRow.state === "completed") {
      unavailable.push({ reservationId: frameId, reason: "already_delivered" });
      continue;
    }
    if (planRow.state === "withdrawn") {
      unavailable.push({ reservationId: frameId, reason: "withdrawn" });
      continue;
    }
    const placement = planRow.placement;
    if (placement !== undefined) {
      const x = op.frame.x;
      const y = op.frame.y;
      const w = op.frame.w;
      const h = op.frame.h;
      const geometryMatch = x === placement.x && y === placement.y && w === placement.w && h === placement.h;
      const page = op.frame.page;
      const effectivePage = typeof page === "string" && page.length > 0 ? page : homePage;
      const pageMatch = placement.pageId === undefined || effectivePage === placement.pageId;
      if (!geometryMatch || !pageMatch)
        return deliveryFailure("operation_rejected", "reservation_placement_mismatch", {
          opIndex: index,
          reservationId: frameId,
          generation: snapshotOfSession(session),
          remaining: baseRemaining,
        });
    }
  }
  if (unavailable.length > 0)
    return deliveryFailure("operation_rejected", unavailableReason(unavailable), {
      reservationId: unavailable[0]?.reservationId,
      unavailable,
      generation: snapshotOfSession(session),
      remaining: baseRemaining,
    });
  const completedIds = input.ops.map((raw) => (raw as { frame: { id: string } }).frame.id);
  const remainingAfter = baseRemaining.filter((id) => !completedIds.includes(id));
  if (block.nextIntent.present && block.nextIntent.value !== null) {
    const targetId = block.nextIntent.value.reservationId;
    if (targetId !== undefined) {
      const target = planById.get(targetId);
      const reason: GenerationUnavailableReason | null = completedIds.includes(targetId)
        ? "already_delivered"
        : target === undefined
          ? "not_in_plan"
          : target.state === "completed"
            ? "already_delivered"
            : target.state === "withdrawn"
              ? "withdrawn"
              : null;
      if (reason !== null)
        return deliveryFailure("operation_rejected", "reservation_unavailable", {
          reservationId: targetId,
          unavailable: [{ reservationId: targetId, reason }],
          generation: snapshotOfSession(session),
          remaining: remainingAfter,
        });
    }
  }
  const projection = projectGenerationShareable({
    kind: "canvas",
    shareable: session.shareable,
    shareableSeq: session.shareableSeq,
    draft: { frames: sceneDraftFramesOf(scene) },
    batch: input.ops,
    allowNodeFrames: true,
  });
  if (!projection.ok) return failureFromGenerationFailure(projection, session, remainingAfter);
  const deliveryPlan: DeliveryProjectionPlan = {
    kind: "canvas",
    reservationIds: completedIds,
    ops: input.ops,
    draft: { frames: sceneDraftFramesOf(scene) },
  };
  const deliveryMeta = {
    completedReservationIds: completedIds,
    nextIntent: block.nextIntent,
    close: block.close,
  };
  const claim = await ports.store.claimBatch({
    sessionId: session.id,
    artifactId: input.artifactId,
    tabId,
    kind: "canvas",
    key: input.idempotencyKey,
    payloadDigest,
    result: { plan: deliveryPlan, delivery: deliveryMeta },
    now,
  });
  if (claim.outcome === "existing")
    return handleExistingScene({
      ports,
      input: { ...input, tabId },
      session,
      existing: claim.record,
      payloadDigest,
      now,
    });
  const internalKey = internalBatchKey(session.id, input.idempotencyKey);
  let applied: DocumentResult<AppliedOperations>;
  try {
    applied = await applyOperations({
      store: ports.documents,
      artifactStore: ports.artifactStore,
      artifactId: input.artifactId,
      authorKind: input.authorKind,
      authorId: input.authorId,
      baseSeq: input.baseSeq,
      idempotencyKey: internalKey,
      ops: [...input.ops],
      payloadFingerprint: payloadDigest,
      now,
    });
  } catch {
    await releasePendingBatch(ports.store, session.id, input.idempotencyKey);
    return deliveryFailure("error", "generation_content_persist_failed", {
      retryable: true,
      generation: snapshotOfSession(session),
      remaining: remainingAfter,
    });
  }
  if (!applied.ok) {
    const failure = documentFailureToDelivery(applied, session, remainingAfter);
    if (applied.kind === "operation_rejected")
      await recordRejectedBatch(ports.store, session.id, input.idempotencyKey, failure, now);
    else await releasePendingBatch(ports.store, session.id, input.idempotencyKey);
    return failure;
  }
  const stored: StoredResult = {
    content: {
      seq: applied.value.seq,
      applied: applied.value.applied,
      boxes: applied.value.boxes,
      violations: applied.value.violations,
      frames: applied.value.frames,
    },
    delivery: deliveryMeta,
    plan: deliveryPlan,
  };
  try {
    const recorded = await recordContentApplied(
      ports.store,
      session.id,
      input.idempotencyKey,
      applied.value.seq,
      stored,
      now,
    );
    if (!recorded) {
      const fresh = await ports.store.readBatch({ sessionId: session.id, key: input.idempotencyKey });
      if (fresh !== null && fresh.status !== "pending" && fresh.status !== "rejected")
        return handleExistingScene({
          ports,
          input: { ...input, tabId },
          session,
          existing: fresh,
          payloadDigest,
          now,
        });
      return deliveryFailure("error", "batch_persistence_failed", {
        retryable: true,
        generation: snapshotOfSession(session),
        remaining: remainingAfter,
      });
    }
  } catch {
    return deliveryFailure("error", "batch_persistence_failed", {
      retryable: true,
      generation: snapshotOfSession(session),
      remaining: remainingAfter,
    });
  }
  return completeStoredDelivery({
    ports,
    input: {
      artifactId: input.artifactId,
      tabId,
      ownerId: input.ownerId,
      baseSeq: input.baseSeq,
      idempotencyKey: input.idempotencyKey,
    },
    kind: "canvas",
    session,
    stored,
    contentSeq: applied.value.seq,
    replayed: false,
    now,
  });
}
