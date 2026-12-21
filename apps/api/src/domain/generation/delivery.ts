import { frameHtmlOf, type SceneAnyDocument } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import type { SceneNodeBox, SceneOperation, SceneViolation } from "@artiflow/domain/scene-operations";

import {
  MAIN_TAB_ID,
  applyOperations,
  openDraft,
  operationDigest,
  type AppliedOperations,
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
  notices?: readonly DocumentNotice[];
  frames?: readonly FrameHtmlChange[];
  boxes?: readonly SceneNodeBox[];
  violations?: readonly SceneViolation[];
};

type DeliveryProjectionPlan = {
  kind: "canvas";
  reservationIds: readonly string[];
  ops: readonly SceneOperation[];
  draft: { frames: readonly { frameId: string; htmlDigest: string | null }[] };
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

const documentFailureToDelivery = (
  failure: DocumentFailure,
  session: GenerationSessionRecord,
  remaining: readonly string[],
): GenerationDeliveryFailure =>
  deliveryFailure(failure.kind === "concurrent_edit" ? "conflict" : failure.kind, failure.reason, {
    ...(failure.kind === "concurrent_edit" ? { retryable: true } : {}),
    ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
    ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
    generation: snapshotOfSession(session),
    remaining,
  });

const usablePendingIds = (session: GenerationSessionRecord, livePendingIds?: ReadonlySet<string>): string[] =>
  session.reservations
    .filter((reservation) => {
      if (reservation.state !== "pending") return false;
      if (session.kind === "doc" && livePendingIds !== undefined) return livePendingIds.has(reservation.id);
      return true;
    })
    .map((reservation) => reservation.id);

const currentDraftSeq = async (ports: GenerationDeliveryPorts, artifactId: string, tabId: string): Promise<number> => {
  const draft = await ports.documents.readDraft(artifactId, tabId);
  if (draft !== null) return draft.seq;
  const artifact = await ports.documents.readArtifact(artifactId);
  return artifact?.publishedSeq ?? 0;
};

const readPlan = (value: unknown): DeliveryProjectionPlan | null => {
  if (!isRecord(value)) return null;
  const plan = value as Record<string, unknown>;
  if (plan.kind !== "canvas") return null;
  if (!Array.isArray(plan.reservationIds) || !Array.isArray(plan.ops) || !isRecord(plan.draft)) return null;
  if (!Array.isArray((plan.draft as Record<string, unknown>).frames)) return null;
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
  const remaining = usablePendingIds(input.session);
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
        usablePendingIds(input.session),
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
      remaining: usablePendingIds(input.session),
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
      remaining: usablePendingIds(input.session),
    });
  }
  if (!recorded)
    return deliveryFailure("conflict", "batch_recovery_in_progress", {
      retryable: true,
      generation: snapshotOfSession(input.session),
      remaining: usablePendingIds(input.session),
    });
  return null;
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
