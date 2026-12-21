import { randomUUID } from "node:crypto";

import type { DocumentOperation } from "@artiflow/domain/document-operations";
import { createDocV2SubtreeGuard, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { indexStateNodes, type DocV2TabOperation } from "@artiflow/domain/doc-v2-operations";
import { sceneBytes, validateSceneV2 } from "@artiflow/domain/scene";
import type { DocV2WriteTransport, DocV2WriteTransportInput } from "@artiflow/mcp-server/doc-v2-tools";

import {
  applyOperations,
  ensureBlocks,
  openDraft,
  type BlockRecord,
  type DocumentFailure,
  type DocumentStore,
} from "../documents/service.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";
import {
  GENERATION_PENDING_MARKER,
  GENERATION_PLAN_MAX_RESERVATIONS,
  generationDocumentAuthorId,
  generationFailure,
  generationOk,
  generationStartPayloadDigest,
  generationUpdatePayloadDigest,
  newCanvasReservationId,
  normalizeGenerationTabId,
  parseGenerationActivity,
  parseGenerationIdempotencyKey,
  parseGenerationIntent,
  parseGenerationKind,
  parseGenerationOutline,
  parseGenerationReservationRequestsStructure,
  parseGenerationTitle,
  parseGenerationWithdrawIds,
  validateGenerationRequestsForKind,
  type GenerationCurrentIntent,
  type GenerationFailure,
  type GenerationKind,
  type GenerationReservation,
  type GenerationReservationPlacement,
  type GenerationReservationRequest,
  type GenerationResult,
  type GenerationSessionRecord,
  type GenerationShareable,
  type GenerationSnapshot,
  type GenerationTargetDescriptor,
  type GenerationUnavailable,
  type NormalizedGenerationMutation,
  type ShareableDocV2,
} from "./model.ts";
import {
  hasPendingReservations,
  nextGenerationActivity,
  nextGenerationAppend,
  nextGenerationIntent,
  nextGenerationLifecycle,
  nextGenerationWithdraw,
  reconcileGenerationSession,
  snapshotOf,
} from "./session-state.ts";
import { buildInitialShareableDocument, buildInitialShareableScene, initialCanvasScene } from "./shareable.ts";
import {
  applyDocV2TabOperationsForGeneration,
  buildDocV2ProgressiveState,
  deterministicNodeId,
  docV2GenerationPayloadDigest,
  docV2GenerationRequestKey,
  docV2PlaceholderNode,
  inFlightReservationIds,
  isDocV2GenerationSession,
  projectDocV2Shareable,
  subtreeDigestOf,
} from "./doc-v2.ts";
import type {
  EditAnnouncementStore,
  GenerationRequestClaim,
  GenerationRequestRef,
  GenerationStore,
  GenerationSessionLookup,
} from "./store.ts";

export type GenerationArtifactCreated = {
  revisionId: string;
  revisionNumber: number;
  storageKey: string;
  sizeBytes: number;
};

export type GenerationArtifactFailure = { ok: false; kind: string; reason: string };
export type GenerationArtifactCreateResult = { ok: true; value: GenerationArtifactCreated } | GenerationArtifactFailure;

export type GenerationArtifactPort = {
  create(input: {
    ownerId: string;
    artifactId: string;
    title: string;
    kind: GenerationKind;
    bytes: Uint8Array;
  }): Promise<GenerationArtifactCreateResult>;
  discard(input: { artifactId: string; storageKey: string }): Promise<void>;
};

export type GenerationDocV2Support = {
  enabled: boolean;
  createArtifact(input: {
    ownerId: string;
    artifactId: string;
    title: string;
    state: DocV2State;
    tabId: string;
    now: Date;
  }): Promise<GenerationArtifactCreateResult>;
  writeTransport?: DocV2WriteTransport;
};

import type { DocV2GenerationInterruption } from "../notifications/notifications.ts";

export type GenerationPorts = {
  store: GenerationStore;
  documents: DocumentStore;
  artifactStore: ArtifactStore;
  artifacts: GenerationArtifactPort;
  announcements?: EditAnnouncementStore;
  docV2?: GenerationDocV2Support;
  notifyInterruption?: (event: DocV2GenerationInterruption) => Promise<void>;
  now?: () => Date;
  newId?: () => string;
};

export type GenerationTarget = { sessionId: string } | { artifactId: string; tabId?: string };

export type StartGenerationInput = {
  ownerId: string;
  idempotencyKey: string;
  kind: string;
  title: string;
  tabId?: string;
  outline?: readonly {
    label: string;
    placement?: GenerationReservationPlacement;
    type?: string;
    level?: number;
  }[];
};

export type ReadGenerationInput = {
  ownerId: string;
  target: GenerationTarget;
};

export type GenerationMutationInput =
  | { kind: "activity"; activity: string }
  | { kind: "intent"; intent: GenerationCurrentIntent | null }
  | {
      kind: "append";
      reservations: readonly {
        label: string;
        placement?: GenerationReservationPlacement;
        type?: string;
        level?: number;
      }[];
    }
  | { kind: "withdraw"; reservationIds: readonly string[] }
  | { kind: "cancel" }
  | { kind: "fail" }
  | { kind: "complete" }
  | { kind: "resume" };

export type UpdateGenerationInput = {
  ownerId: string;
  target: GenerationTarget;
  idempotencyKey?: string;
  expectedProgressSeq?: number;
  mutation: GenerationMutationInput;
  callerScopes?: readonly string[];
  surface?: "web" | "mcp" | "plugin" | "api";
};

export type GenerationUpdateValue = {
  snapshot: GenerationSnapshot;
  replayed: boolean;
  reservationsAdded: readonly GenerationReservation[];
  reservationsWithdrawn: readonly string[];
};

type ParsedTarget = { lookup: GenerationSessionLookup; descriptor: GenerationTargetDescriptor };

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

const documentFailureOf = (failure: DocumentFailure): GenerationFailure => {
  const extra: Omit<GenerationFailure, "ok" | "kind" | "reason"> = {};
  if (failure.currentSeq !== undefined) extra.currentSeq = failure.currentSeq;
  if (failure.opIndex !== undefined) extra.opIndex = failure.opIndex;
  if (failure.blockId !== undefined) extra.reservationId = failure.blockId;
  if (failure.kind === "concurrent_edit")
    return generationFailure("conflict", failure.reason, { ...extra, retryable: true });
  if (failure.kind === "validation") return generationFailure("validation", failure.reason, extra);
  if (failure.kind === "not_found") return generationFailure("not_found", failure.reason, extra);
  if (failure.kind === "operation_rejected") return generationFailure("operation_rejected", failure.reason, extra);
  return generationFailure("error", failure.reason, extra);
};

const artifactFailureOf = (failure: GenerationArtifactFailure): GenerationFailure => {
  if (failure.kind === "validation" || failure.kind === "too_large")
    return generationFailure("validation", failure.reason);
  if (failure.kind === "conflict") return generationFailure("conflict", failure.reason, { retryable: true });
  if (failure.kind === "not_found") return generationFailure("not_found", failure.reason);
  return generationFailure("error", failure.reason);
};

const parseTarget = (target: unknown): GenerationResult<ParsedTarget> => {
  if (typeof target !== "object" || target === null || Array.isArray(target))
    return generationFailure("validation", "generation_target_invalid");
  const record = target as Record<string, unknown>;
  if ("sessionId" in record) {
    if (!isNonEmptyString(record.sessionId)) return generationFailure("validation", "session_id_invalid");
    return generationOk({
      lookup: { sessionId: record.sessionId },
      descriptor: { sessionId: record.sessionId },
    });
  }
  if (!isNonEmptyString(record.artifactId)) return generationFailure("validation", "artifact_id_required");
  const tabId = normalizeGenerationTabId(record.tabId);
  if (!tabId.ok) return tabId;
  return generationOk({
    lookup: { artifactId: record.artifactId, tabId: tabId.value },
    descriptor: { artifactId: record.artifactId, tabId: tabId.value },
  });
};

const liveLedgerOf = async (
  ports: GenerationPorts,
  artifactId: string,
  tabId: string,
): Promise<GenerationResult<readonly BlockRecord[]>> => {
  const ensured = await ensureBlocks({ store: ports.documents, artifactId, tabId });
  if (!ensured.ok) return documentFailureOf(ensured);
  return generationOk(
    ensured.value.filter((row) => row.deletedAt === null).sort((left, right) => left.ordinal - right.ordinal),
  );
};

const parseMutation = (value: unknown): GenerationResult<NormalizedGenerationMutation> => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return generationFailure("validation", "mutation_invalid");
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  if (typeof kind !== "string") return generationFailure("validation", "mutation_invalid");
  if (kind === "activity") {
    const activity = parseGenerationActivity(record.activity);
    if (!activity.ok) return activity;
    return generationOk({ kind: "activity", activity: activity.value });
  }
  if (kind === "intent") {
    const intent = parseGenerationIntent(record.intent);
    if (!intent.ok) return intent;
    return generationOk({ kind: "intent", intent: intent.value });
  }
  if (kind === "append") {
    const requests = parseGenerationReservationRequestsStructure(record.reservations);
    if (!requests.ok) return requests;
    return generationOk({ kind: "append", requests: requests.value });
  }
  if (kind === "withdraw") {
    const ids = parseGenerationWithdrawIds(record.reservationIds);
    if (!ids.ok) return ids;
    return generationOk({ kind: "withdraw", reservationIds: ids.value });
  }
  if (kind === "cancel" || kind === "fail" || kind === "complete" || kind === "resume") return generationOk({ kind });
  return generationFailure("validation", "mutation_invalid");
};

const releaseQuietly = async (store: GenerationStore, request: GenerationRequestRef): Promise<void> => {
  try {
    await store.releaseRequest({
      ownerId: request.ownerId,
      operation: request.operation,
      key: request.key,
    });
  } catch (error) {
    console.error(`[generation] request release failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
};

const discardQuietly = async (
  ports: GenerationPorts,
  artifact: { artifactId: string; storageKey: string },
): Promise<void> => {
  try {
    await ports.artifacts.discard(artifact);
  } catch (error) {
    console.error(`[generation] artifact discard failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
};

const transportFailureToGeneration = (failure: {
  kind: string;
  reason: string;
  currentSeq?: number;
  retryable?: boolean;
  status?: string;
}): GenerationFailure => {
  const kind =
    failure.kind === "forbidden"
      ? "forbidden"
      : failure.kind === "not_found"
        ? "not_found"
        : failure.kind === "validation"
          ? "validation"
          : failure.kind === "concurrent_edit"
            ? "conflict"
            : failure.kind === "operation_rejected"
              ? "operation_rejected"
              : failure.kind === "request_payload_mismatch"
                ? "request_payload_mismatch"
                : "error";
  return generationFailure(kind, failure.reason, {
    ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
    ...(failure.kind === "concurrent_edit" || failure.retryable === true ? { retryable: true } : {}),
  });
};

const docV2LiveDraft = async (
  ports: GenerationPorts,
  session: GenerationSessionRecord,
): Promise<GenerationResult<{ seq: number; state: DocV2State }>> => {
  const draft = await ports.documents.readDraft?.(session.artifactId, session.tabId);
  if (draft === null || draft === undefined) return generationFailure("not_found", "draft_not_found");
  if (draft.formatVersion !== 2) {
    if (draft.formatVersion === 1) return generationFailure("validation", "version_mismatch");
    return generationFailure("validation", "unsupported_document_version");
  }
  const validated = validateDocV2State(draft.state, { tabId: session.tabId });
  if (!validated.ok) return generationFailure("validation", validated.error.reason);
  return generationOk({ seq: draft.seq, state: validated.value });
};

const writeDocV2GenerationOps = async (
  ports: GenerationPorts,
  session: GenerationSessionRecord,
  input: {
    callerScopes?: readonly string[];
    requestKey: string;
    baseSeq: number;
    operations: readonly DocV2TabOperation[];
    toolInputDigest: string;
  },
): Promise<GenerationResult<{ seq: number }>> => {
  const transport = ports.docV2?.writeTransport;
  if (transport === undefined) return generationFailure("error", "doc_v2_write_transport_required");
  const payload: DocV2WriteTransportInput = {
    artifactId: session.artifactId,
    tabId: session.tabId,
    baseSeq: input.baseSeq,
    requestKey: input.requestKey,
    toolInputDigest: input.toolInputDigest,
    appliedOps: input.operations.length,
    operations: [
      {
        kind: "tab_batch",
        tabId: session.tabId,
        baseSeq: input.baseSeq,
        operations: [...input.operations],
      },
    ],
    caller: { userId: session.ownerId, scopes: [...(input.callerScopes ?? [])] },
  };
  const written = await transport.write(payload);
  if (!written.ok) return transportFailureToGeneration(written);
  const tab = written.value.tabs.find((entry) => entry.tabId === session.tabId) ?? written.value.tabs[0];
  return generationOk({ seq: tab?.seq ?? input.baseSeq });
};

const appendDocV2Reservations = async (input: {
  ports: GenerationPorts;
  session: GenerationSessionRecord;
  requests: readonly GenerationReservationRequest[];
  request: GenerationRequestRef | undefined;
  expectedProgressSeq: number | undefined;
  callerScopes: readonly string[] | undefined;
  now: Date;
}): Promise<
  GenerationResult<{
    outcome: GenerationSessionRecord;
    added: readonly GenerationReservation[];
  }>
> => {
  const { ports, session, requests, request, expectedProgressSeq, callerScopes, now } = input;
  const live = await docV2LiveDraft(ports, session);
  if (!live.ok) return live;
  const keySeed = request?.key ?? `manual-${randomUUID()}`;
  const taken = new Set(indexStateNodes(live.value.state).map((entry) => entry.nodeId));
  const rootIds: string[] = [];
  const entries: GenerationReservation[] = [];
  for (const [index, entry] of requests.entries()) {
    const seed = `${session.id}:append:${keySeed}:${index}`;
    const rootId = deterministicNodeId(seed);
    taken.add(rootId);
    rootIds.push(rootId);
    let childCounter = 0;
    const mint = (): string => {
      for (;;) {
        const candidate = deterministicNodeId(`${seed}:child:${childCounter}`);
        childCounter += 1;
        if (!taken.has(candidate)) {
          taken.add(candidate);
          return candidate;
        }
      }
    };
    docV2PlaceholderNode(entry, rootId, taken, mint);
    entries.push({
      id: rootId,
      label: entry.label,
      state: "pending",
      ...(entry.type === undefined ? {} : { type: entry.type }),
      ...(entry.level === undefined ? {} : { level: entry.level }),
    });
  }
  const existing = rootIds.filter((id) => subtreeDigestOf(live.value.state, id) !== null);
  const allExisting = existing.length === rootIds.length;
  if (existing.length > 0 && !allExisting) return generationFailure("error", "append_recovery_unresolved");
  let stateForGuards = live.value.state;
  if (!allExisting) {
    const rebuiltTaken = new Set(indexStateNodes(live.value.state).map((entry) => entry.nodeId));
    const nodes = requests.map((entry, index) => {
      const seed = `${session.id}:append:${keySeed}:${index}`;
      const rootId = rootIds[index] as string;
      rebuiltTaken.add(rootId);
      let childCounter = 0;
      const mint = (): string => {
        for (;;) {
          const candidate = deterministicNodeId(`${seed}:child:${childCounter}`);
          childCounter += 1;
          if (!rebuiltTaken.has(candidate)) {
            rebuiltTaken.add(candidate);
            return candidate;
          }
        }
      };
      return docV2PlaceholderNode(entry, rootId, rebuiltTaken, mint);
    });
    const op: DocV2TabOperation = {
      op: "insert_nodes",
      parent: "doc",
      index: live.value.state.doc.content.length,
      nodes,
    };
    const applied = applyDocV2TabOperationsForGeneration(live.value.state, [op], { tabId: session.tabId });
    if (!applied.ok) return applied;
    stateForGuards = applied.value;
    const requestKey = docV2GenerationRequestKey(session.id, "append", keySeed);
    const toolInputDigest = docV2GenerationPayloadDigest({
      operation: "generation-append-doc-v2",
      sessionId: session.id,
      requestKey,
      baseSeq: live.value.seq,
      operations: [op],
    });
    const written = await writeDocV2GenerationOps(ports, session, {
      ...(callerScopes === undefined ? {} : { callerScopes }),
      requestKey,
      baseSeq: live.value.seq,
      operations: [op],
      toolInputDigest,
    });
    if (!written.ok) return written;
  }
  const withGuards: GenerationReservation[] = entries.map((entry) => {
    const guard = subtreeDigestOf(stateForGuards, entry.id);
    if (guard === null) return entry;
    return { ...entry, guard };
  });
  const placeholders = withGuards.map((entry) => ({ id: entry.id, label: entry.label, hash: "", rev: 0 }));
  const outcome = await ports.store.mutateSession({
    sessionId: session.id,
    ownerId: session.ownerId,
    ...(expectedProgressSeq === undefined ? {} : { expectedProgressSeq }),
    ...(request === undefined ? {} : { request }),
    mutate: (current) => nextGenerationAppend(current, withGuards, now, { placeholders }),
  });
  if (outcome.outcome === "refused") return outcome.failure;
  return generationOk({ outcome: outcome.session, added: withGuards });
};

const deletePlaceholderOps = (state: DocV2State, session: GenerationSessionRecord, ids: readonly string[]) => {
  const ops: DocV2TabOperation[] = [];
  for (const id of ids) {
    const reservation = session.reservations.find((entry) => entry.id === id);
    if (reservation === undefined || reservation.state !== "pending") continue;
    const digest = subtreeDigestOf(state, id);
    if (digest === null) continue;
    if (reservation.guard !== undefined && digest !== reservation.guard) continue;
    const guardResult = createDocV2SubtreeGuard(state, id);
    if (!guardResult.ok) continue;
    const guard = guardResult.value;
    ops.push({
      op: "delete_node",
      node: { nodeId: id },
      guards: [{ kind: "id", guard }],
    });
  }
  return ops;
};

const removeDocV2Placeholders = async (input: {
  ports: GenerationPorts;
  session: GenerationSessionRecord;
  operations: readonly DocV2TabOperation[];
  requestKey: string;
  baseSeq: number;
  callerScopes: readonly string[] | undefined;
}): Promise<GenerationResult<void>> => {
  if (input.operations.length === 0) return generationOk(undefined);
  const toolInputDigest = docV2GenerationPayloadDigest({
    operation: "generation-remove-doc-v2",
    sessionId: input.session.id,
    requestKey: input.requestKey,
    baseSeq: input.baseSeq,
    operations: input.operations,
  });
  const written = await writeDocV2GenerationOps(input.ports, input.session, {
    ...(input.callerScopes === undefined ? {} : { callerScopes: input.callerScopes }),
    requestKey: input.requestKey,
    baseSeq: input.baseSeq,
    operations: input.operations,
    toolInputDigest,
  });
  if (!written.ok) return written;
  return generationOk(undefined);
};

export async function startGeneration(
  ports: GenerationPorts,
  input: StartGenerationInput,
): Promise<GenerationResult<GenerationSnapshot>> {
  if (typeof input?.ownerId !== "string" || input.ownerId.length === 0)
    return generationFailure("validation", "owner_id_required");
  const kind = parseGenerationKind(input.kind);
  if (!kind.ok) return kind;
  const title = parseGenerationTitle(input.title);
  if (!title.ok) return title;
  const tabId = normalizeGenerationTabId(input.tabId);
  if (!tabId.ok) return tabId;
  const key = parseGenerationIdempotencyKey(input.idempotencyKey);
  if (!key.ok) return key;
  const outline = parseGenerationOutline(kind.value, input.outline);
  if (!outline.ok) return outline;
  const now = ports.now?.() ?? new Date();
  const ownerId = input.ownerId;
  const payloadDigest = generationStartPayloadDigest({
    kind: kind.value,
    title: title.value,
    tabId: tabId.value,
    outline: outline.value,
  });
  const request: GenerationRequestRef = {
    ownerId,
    operation: "start",
    key: key.value,
    payloadDigest,
    now,
  };
  let claim: GenerationRequestClaim;
  try {
    claim = await ports.store.claimRequest(request);
  } catch {
    return generationFailure("error", "generation_store_unavailable");
  }
  if (claim.outcome === "existing") {
    if (claim.record.payloadDigest !== payloadDigest)
      return generationFailure("request_payload_mismatch", "request_payload_mismatch");
    if (claim.record.completedAt === null || claim.record.sessionId === null)
      return generationFailure("conflict", "creation_in_progress", { retryable: true });
    try {
      const existing = await ports.store.readSession({
        lookup: { sessionId: claim.record.sessionId },
        ownerId,
      });
      if (existing === null) return generationFailure("error", "creation_session_missing");
      return generationOk(snapshotOf(existing));
    } catch {
      return generationFailure("error", "generation_store_unavailable");
    }
  }
  const newId = ports.newId ?? randomUUID;
  const sessionId = newId();
  const artifactId = newId();
  let created: { artifactId: string; storageKey: string } | null = null;
  const release = async (failure: GenerationFailure): Promise<GenerationResult<GenerationSnapshot>> => {
    if (created !== null) await discardQuietly(ports, created);
    await releaseQuietly(ports.store, request);
    return failure;
  };
  try {
    if (kind.value === "markdown" && ports.docV2?.enabled === true) {
      const built = buildDocV2ProgressiveState({ title: title.value, outline: outline.value.entries });
      if (!built.ok) return release(built);
      const createdDoc = await ports.docV2.createArtifact({
        ownerId,
        artifactId,
        title: title.value,
        state: built.value.state,
        tabId: tabId.value,
        now,
      });
      if (!createdDoc.ok) return release(artifactFailureOf(createdDoc));
      created = { artifactId, storageKey: createdDoc.value.storageKey };
      const projected = projectDocV2Shareable({
        state: built.value.state,
        reservations: built.value.reservations,
      });
      if (!projected.ok) return release(projected);
      const session: GenerationSessionRecord = {
        id: sessionId,
        artifactId,
        ownerId,
        tabId: tabId.value,
        kind: "markdown",
        title: title.value,
        status: "active",
        activity: "working",
        currentIntent: null,
        reservations: built.value.reservations,
        progressSeq: 0,
        shareableSeq: 0,
        shareable: projected.value satisfies ShareableDocV2,
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
        closedAt: null,
      };
      const stored = await ports.store.createSession({ session, request });
      if (stored.outcome === "refused") return release(stored.failure);
      created = null;
      return generationOk(snapshotOf(stored.session));
    }
    let bytes: Uint8Array;
    if (kind.value === "markdown") {
      const text = outline.value.provided
        ? [
            `# ${title.value}`,
            ...outline.value.entries.map((entry) => `${GENERATION_PENDING_MARKER} ${entry.label}`),
          ].join("\n\n") + "\n"
        : `# ${title.value}\n`;
      bytes = new TextEncoder().encode(text);
    } else {
      const checked = validateSceneV2(initialCanvasScene());
      if (!checked.ok) return release(generationFailure("error", "initial_scene_invalid"));
      bytes = sceneBytes(checked.value);
    }
    const artifact = await ports.artifacts.create({
      ownerId,
      artifactId,
      title: title.value,
      kind: kind.value,
      bytes,
    });
    if (!artifact.ok) return release(artifactFailureOf(artifact));
    created = { artifactId, storageKey: artifact.value.storageKey };
    const opened = await openDraft({
      store: ports.documents,
      artifactStore: ports.artifactStore,
      artifactId,
      tabId: tabId.value,
      now,
    });
    if (!opened.ok) return release(documentFailureOf(opened));
    if ("doc" in opened.value) return release(generationFailure("validation", "version_mismatch"));
    let reservations: GenerationReservation[] = [];
    let shareable: GenerationShareable;
    if (kind.value === "markdown") {
      const ledger = await liveLedgerOf(ports, artifactId, tabId.value);
      if (!ledger.ok) return release(ledger);
      const pendingRows = ledger.value.filter((row) => row.kind === "pending");
      if (outline.value.provided) {
        if (pendingRows.length !== outline.value.entries.length)
          return release(generationFailure("error", "outline_blocks_mismatch"));
        for (const [index, entry] of outline.value.entries.entries()) {
          const row = pendingRows[index];
          if (row === undefined || (row.meta?.intent ?? "") !== entry.label)
            return release(generationFailure("error", "outline_blocks_mismatch"));
        }
        reservations = pendingRows.map((row, index) => {
          const entry = outline.value.entries[index] as GenerationReservationRequest;
          return { id: row.blockId, label: entry.label, state: "pending" as const };
        });
      } else if (pendingRows.length > 0) {
        return release(generationFailure("error", "outline_blocks_mismatch"));
      }
      shareable = buildInitialShareableDocument({
        formatVersion: opened.value.formatVersion,
        text: opened.value.text,
        rows: ledger.value,
      });
    } else {
      if (opened.value.scene === null) return release(generationFailure("error", "draft_state_invalid"));
      const checkedScene = validateSceneV2(opened.value.scene);
      if (!checkedScene.ok) return release(generationFailure("error", "draft_state_invalid"));
      const taken = new Set<string>();
      reservations = outline.value.entries.map((entry) => {
        const id = newCanvasReservationId(taken);
        taken.add(id);
        return {
          id,
          label: entry.label,
          state: "pending" as const,
          ...(entry.placement === undefined ? {} : { placement: entry.placement }),
        };
      });
      shareable = buildInitialShareableScene(checkedScene.value);
    }
    const session: GenerationSessionRecord = {
      id: sessionId,
      artifactId,
      ownerId,
      tabId: tabId.value,
      kind: kind.value,
      title: title.value,
      status: "active",
      activity: "working",
      currentIntent: null,
      reservations,
      progressSeq: 0,
      shareableSeq: 0,
      shareable,
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
      closedAt: null,
    };
    const stored = await ports.store.createSession({ session, request });
    if (stored.outcome === "refused") return release(stored.failure);
    created = null;
    return generationOk(snapshotOf(stored.session));
  } catch {
    return release(generationFailure("error", "generation_create_failed"));
  }
}

export async function readGeneration(
  ports: GenerationPorts,
  input: ReadGenerationInput,
): Promise<GenerationResult<GenerationSnapshot>> {
  if (typeof input?.ownerId !== "string" || input.ownerId.length === 0)
    return generationFailure("validation", "owner_id_required");
  const target = parseTarget(input.target);
  if (!target.ok) return target;
  const ownerId = input.ownerId;
  try {
    let session = await ports.store.readSession({ lookup: target.value.lookup, ownerId });
    if (session === null) return generationFailure("not_found", "generation_not_found");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (isDocV2GenerationSession(session)) {
        const hasOpenReservations = session.reservations.some(
          (reservation) =>
            reservation.state === "pending" ||
            (reservation.state === "withdrawn" &&
              reservation.guard !== undefined &&
              reservation.withdrawnExplicitly !== true),
        );
        if (session.status !== "active" || !hasOpenReservations) break;
        const live = await docV2LiveDraft(ports, session);
        if (!live.ok) return live;
        const inFlight = await inFlightReservationIds(ports.store, session.id);
        const staleIds = session.reservations
          .filter((reservation) => {
            if (reservation.state !== "pending" || inFlight.has(reservation.id)) return false;
            const digest = subtreeDigestOf(live.value.state, reservation.id);
            return digest === null || (reservation.guard !== undefined && digest !== reservation.guard);
          })
          .map((reservation) => reservation.id);
        const revivedIds = session.reservations
          .filter((reservation) => {
            if (reservation.state !== "withdrawn" || reservation.guard === undefined) return false;
            if (reservation.withdrawnExplicitly === true) return false;
            if (inFlight.has(reservation.id)) return false;
            const digest = subtreeDigestOf(live.value.state, reservation.id);
            return digest !== null && digest === reservation.guard;
          })
          .map((reservation) => reservation.id);
        if (staleIds.length === 0 && revivedIds.length === 0) break;
        const now = ports.now?.() ?? new Date();
        const outcome = await ports.store.mutateSession({
          sessionId: session.id,
          ownerId,
          expectedProgressSeq: session.progressSeq,
          mutate: (current) => reconcileGenerationSession(current, staleIds, now, revivedIds),
        });
        if (outcome.outcome === "refused") {
          if (outcome.failure.retryable === true && outcome.failure.reason === "progress_seq_mismatch") {
            const fresh = await ports.store.readSession({ lookup: { sessionId: session.id }, ownerId });
            if (fresh === null) return generationFailure("not_found", "generation_not_found");
            session = fresh;
            continue;
          }
          return outcome.failure;
        }
        session = outcome.session;
        break;
      }
      if (session.kind !== "markdown" || session.status !== "active" || !hasPendingReservations(session)) break;
      const ledger = await liveLedgerOf(ports, session.artifactId, session.tabId);
      if (!ledger.ok) return ledger;
      const livePending = new Set(ledger.value.filter((row) => row.kind === "pending").map((row) => row.blockId));
      const inFlight = await inFlightReservationIds(ports.store, session.id);
      const staleIds = session.reservations
        .filter(
          (reservation) =>
            reservation.state === "pending" && !livePending.has(reservation.id) && !inFlight.has(reservation.id),
        )
        .map((reservation) => reservation.id);
      if (staleIds.length === 0) break;
      const now = ports.now?.() ?? new Date();
      const outcome = await ports.store.mutateSession({
        sessionId: session.id,
        ownerId,
        expectedProgressSeq: session.progressSeq,
        mutate: (current) => reconcileGenerationSession(current, staleIds, now),
      });
      if (outcome.outcome === "refused") {
        if (outcome.failure.retryable === true && outcome.failure.reason === "progress_seq_mismatch") {
          const fresh = await ports.store.readSession({ lookup: { sessionId: session.id }, ownerId });
          if (fresh === null) return generationFailure("not_found", "generation_not_found");
          session = fresh;
          continue;
        }
        return outcome.failure;
      }
      session = outcome.session;
      break;
    }
    return generationOk(snapshotOf(session));
  } catch {
    return generationFailure("error", "generation_read_failed");
  }
}

export const getGeneration = readGeneration;

export type GenerationSessionView = GenerationSnapshot & {
  draftSeq: number;
  publishedSeq: number;
};

export async function generationSessionView(
  documents: DocumentStore,
  snapshot: GenerationSnapshot,
): Promise<GenerationSessionView> {
  let publishedSeq = 0;
  const tabs = (await documents.readTabs?.(snapshot.artifactId)) ?? [];
  const tab = tabs.find((candidate) => candidate.tabId === snapshot.tabId);
  if (tab !== undefined) publishedSeq = tab.publishedSeq;
  else publishedSeq = (await documents.readArtifact(snapshot.artifactId))?.publishedSeq ?? 0;
  const draft = await documents.readDraft(snapshot.artifactId, snapshot.tabId);
  return { ...snapshot, draftSeq: draft?.seq ?? publishedSeq, publishedSeq };
}

const unavailableReasonOf = (reservation: GenerationReservation | undefined): GenerationUnavailable["reason"] => {
  if (reservation === undefined) return "not_in_plan";
  return reservation.state === "completed" ? "already_delivered" : "withdrawn";
};

const compensateBlocks = async (
  ports: GenerationPorts,
  session: GenerationSessionRecord,
  rows: readonly BlockRecord[],
  now: Date,
): Promise<void> => {
  if (rows.length === 0) return;
  try {
    const opened = await openDraft({
      store: ports.documents,
      artifactStore: ports.artifactStore,
      artifactId: session.artifactId,
      tabId: session.tabId,
      now,
    });
    if (!opened.ok || "doc" in opened.value) return;
    const ops: DocumentOperation[] = rows.map((row) => ({
      op: "delete_block",
      blockId: row.blockId,
      ifHash: row.hash,
    }));
    await applyOperations({
      store: ports.documents,
      artifactStore: ports.artifactStore,
      artifactId: session.artifactId,
      tabId: session.tabId,
      authorKind: "agent",
      authorId: generationDocumentAuthorId(session.id),
      baseSeq: opened.value.seq,
      idempotencyKey: `generation:${session.id}:compensate:${randomUUID()}`,
      ops,
      now,
      notify: true,
    });
  } catch (error) {
    console.error(`[generation] block compensation failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
};

const markdownPlaceholderMarkdown = (requests: readonly GenerationReservationRequest[]): string =>
  requests.map((entry) => `${GENERATION_PENDING_MARKER} ${entry.label}`).join("\n\n");

async function appendMarkdownReservations(input: {
  ports: GenerationPorts;
  session: GenerationSessionRecord;
  requests: readonly GenerationReservationRequest[];
  request: GenerationRequestRef | undefined;
  expectedProgressSeq: number | undefined;
  now: Date;
}): Promise<
  GenerationResult<{
    outcome: GenerationSessionRecord;
    added: readonly GenerationReservation[];
  }>
> {
  const { ports, session, requests, request, expectedProgressSeq, now } = input;
  const ledgerBefore = await liveLedgerOf(ports, session.artifactId, session.tabId);
  if (!ledgerBefore.ok) return ledgerBefore;
  const opened = await openDraft({
    store: ports.documents,
    artifactStore: ports.artifactStore,
    artifactId: session.artifactId,
    tabId: session.tabId,
    now,
  });
  if (!opened.ok) return documentFailureOf(opened);
  if ("doc" in opened.value) return documentFailureOf({ ok: false, kind: "validation", reason: "version_mismatch" });
  const markdown = markdownPlaceholderMarkdown(requests);
  const last = ledgerBefore.value.at(-1);
  const ops: DocumentOperation[] =
    last === undefined
      ? [{ op: "append_blocks", text: markdown }]
      : [{ op: "insert_blocks", afterBlockId: last.blockId, markdown }];
  const applied = await applyOperations({
    store: ports.documents,
    artifactStore: ports.artifactStore,
    artifactId: session.artifactId,
    tabId: session.tabId,
    authorKind: "agent",
    authorId: generationDocumentAuthorId(session.id),
    baseSeq: opened.value.seq,
    idempotencyKey: `generation:${session.id}:append:${randomUUID()}`,
    ops,
    now,
    notify: true,
  });
  if (!applied.ok) return documentFailureOf(applied);
  const ledgerAfter = await liveLedgerOf(ports, session.artifactId, session.tabId);
  if (!ledgerAfter.ok) return generationFailure("error", "append_ledger_unavailable");
  const beforeIds = new Set(ledgerBefore.value.map((row) => row.blockId));
  const candidates = ledgerAfter.value.filter((row) => !beforeIds.has(row.blockId));
  const matches =
    candidates.length === requests.length &&
    candidates.every((row, index) => row.kind === "pending" && (row.meta?.intent ?? "") === requests[index]?.label);
  if (!matches) {
    await compensateBlocks(
      ports,
      session,
      candidates.filter((row) => row.kind === "pending"),
      now,
    );
    return generationFailure("error", "append_blocks_mismatch");
  }
  const entries: GenerationReservation[] = candidates.map((row, index) => ({
    id: row.blockId,
    label: requests[index]?.label ?? "",
    state: "pending",
  }));
  const placeholders = candidates.map((row, index) => ({
    id: row.blockId,
    label: requests[index]?.label ?? "",
    hash: row.hash,
    rev: row.rev,
  }));
  let outcome: Awaited<ReturnType<GenerationStore["mutateSession"]>>;
  try {
    outcome = await ports.store.mutateSession({
      sessionId: session.id,
      ownerId: session.ownerId,
      ...(expectedProgressSeq === undefined ? {} : { expectedProgressSeq }),
      ...(request === undefined ? {} : { request }),
      mutate: (current) => nextGenerationAppend(current, entries, now, { placeholders }),
    });
  } catch (error) {
    await compensateBlocks(ports, session, candidates, now);
    throw error;
  }
  if (outcome.outcome === "refused") {
    await compensateBlocks(ports, session, candidates, now);
    return outcome.failure;
  }
  return generationOk({ outcome: outcome.session, added: entries });
}

export async function updateGeneration(
  ports: GenerationPorts,
  input: UpdateGenerationInput,
): Promise<GenerationResult<GenerationUpdateValue>> {
  if (typeof input?.ownerId !== "string" || input.ownerId.length === 0)
    return generationFailure("validation", "owner_id_required");
  const ownerId = input.ownerId;
  const target = parseTarget(input.target);
  if (!target.ok) return target;
  if (
    input.expectedProgressSeq !== undefined &&
    (!Number.isSafeInteger(input.expectedProgressSeq) || input.expectedProgressSeq < 0)
  )
    return generationFailure("validation", "progress_sequence_out_of_range");
  const mutation = parseMutation(input.mutation);
  if (!mutation.ok) return mutation;
  let key: string | undefined;
  if (input.idempotencyKey !== undefined) {
    const parsedKey = parseGenerationIdempotencyKey(input.idempotencyKey);
    if (!parsedKey.ok) return parsedKey;
    key = parsedKey.value;
  }
  const payloadDigest = generationUpdatePayloadDigest(target.value.descriptor, mutation.value);
  const now = ports.now?.() ?? new Date();
  const request: GenerationRequestRef | undefined =
    key === undefined ? undefined : { ownerId, operation: "update", key, payloadDigest, now };
  let claimed = false;
  let recoverIncomplete = false;
  if (request !== undefined) {
    let claim: GenerationRequestClaim;
    try {
      claim = await ports.store.claimRequest(request);
    } catch {
      return generationFailure("error", "generation_store_unavailable");
    }
    if (claim.outcome === "existing") {
      if (claim.record.payloadDigest !== payloadDigest)
        return generationFailure("request_payload_mismatch", "request_payload_mismatch");
      if (claim.record.completedAt === null || claim.record.sessionId === null) {
        recoverIncomplete = true;
        claimed = true;
      } else {
        try {
          const replayed = await ports.store.readSession({
            lookup: { sessionId: claim.record.sessionId },
            ownerId,
          });
          if (replayed === null) return generationFailure("error", "generation_replay_session_missing");
          return generationOk({
            snapshot: snapshotOf(replayed),
            replayed: true,
            reservationsAdded: [],
            reservationsWithdrawn: [],
          });
        } catch {
          return generationFailure("error", "generation_store_unavailable");
        }
      }
    }
    if (!recoverIncomplete) claimed = true;
  }
  const release = async (failure: GenerationFailure): Promise<GenerationResult<GenerationUpdateValue>> => {
    if (claimed && request !== undefined) {
      claimed = false;
      await releaseQuietly(ports.store, request);
    }
    return failure;
  };
  const success = (
    session: GenerationSessionRecord,
    added: readonly GenerationReservation[],
    withdrawn: readonly string[],
  ): GenerationResult<GenerationUpdateValue> => {
    claimed = false;
    return generationOk({
      snapshot: snapshotOf(session),
      replayed: false,
      reservationsAdded: added,
      reservationsWithdrawn: withdrawn,
    });
  };
  try {
    const session = await ports.store.readSession({ lookup: target.value.lookup, ownerId });
    if (session === null) return release(generationFailure("not_found", "generation_not_found"));
    if (recoverIncomplete && !isDocV2GenerationSession(session))
      return release(generationFailure("conflict", "update_in_progress", { retryable: true }));
    const mutationValue = mutation.value;
    if (mutationValue.kind === "activity") {
      const outcome = await ports.store.mutateSession({
        sessionId: session.id,
        ownerId,
        ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
        ...(request === undefined ? {} : { request }),
        mutate: (current) => nextGenerationActivity(current, mutationValue.activity, now),
      });
      if (outcome.outcome === "refused") return release(outcome.failure);
      return success(outcome.session, [], []);
    }
    if (mutationValue.kind === "intent") {
      const intent = mutationValue.intent;
      if (intent !== null && intent.reservationId !== undefined) {
        const targetReservation = session.reservations.find((reservation) => reservation.id === intent.reservationId);
        if (targetReservation === undefined || targetReservation.state !== "pending") {
          const reason = unavailableReasonOf(targetReservation);
          return release(
            generationFailure("operation_rejected", "reservation_unavailable", {
              reservationId: intent.reservationId,
              unavailable: [{ reservationId: intent.reservationId, reason }],
            }),
          );
        }
        if (isDocV2GenerationSession(session)) {
          const liveDraft = await docV2LiveDraft(ports, session);
          if (!liveDraft.ok) return release(liveDraft);
          const digest = subtreeDigestOf(liveDraft.value.state, intent.reservationId);
          if (digest === null || (targetReservation.guard !== undefined && digest !== targetReservation.guard))
            return release(
              generationFailure("operation_rejected", "reservation_unavailable", {
                reservationId: intent.reservationId,
                unavailable: [{ reservationId: intent.reservationId, reason: "withdrawn" }],
              }),
            );
        } else if (session.kind === "markdown") {
          const ledger = await liveLedgerOf(ports, session.artifactId, session.tabId);
          if (!ledger.ok) return release(ledger);
          const live = ledger.value.find((row) => row.blockId === intent.reservationId && row.kind === "pending");
          if (live === undefined)
            return release(
              generationFailure("operation_rejected", "reservation_unavailable", {
                reservationId: intent.reservationId,
                unavailable: [{ reservationId: intent.reservationId, reason: "withdrawn" }],
              }),
            );
        }
      }
      const outcome = await ports.store.mutateSession({
        sessionId: session.id,
        ownerId,
        ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
        ...(request === undefined ? {} : { request }),
        mutate: (current) => nextGenerationIntent(current, intent, now),
      });
      if (outcome.outcome === "refused") return release(outcome.failure);
      return success(outcome.session, [], []);
    }
    if (mutationValue.kind === "append") {
      const validated = validateGenerationRequestsForKind(session.kind, mutationValue.requests);
      if (!validated.ok) return release(validated);
      const requests = validated.value;
      if (session.status !== "active")
        return release(generationFailure("conflict", "generation_not_active", { status: session.status }));
      if (session.reservations.length + requests.length > GENERATION_PLAN_MAX_RESERVATIONS)
        return release(generationFailure("validation", "reservation_plan_full"));
      if (session.kind === "canvas") {
        const taken = new Set(session.reservations.map((reservation) => reservation.id));
        const entries: GenerationReservation[] = requests.map((entry) => {
          const id = newCanvasReservationId(taken);
          taken.add(id);
          return {
            id,
            label: entry.label,
            state: "pending" as const,
            ...(entry.placement === undefined ? {} : { placement: entry.placement }),
          };
        });
        const outcome = await ports.store.mutateSession({
          sessionId: session.id,
          ownerId,
          ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
          ...(request === undefined ? {} : { request }),
          mutate: (current) => nextGenerationAppend(current, entries, now),
        });
        if (outcome.outcome === "refused") return release(outcome.failure);
        return success(outcome.session, entries, []);
      }
      const appended = isDocV2GenerationSession(session)
        ? await appendDocV2Reservations({
            ports,
            session,
            requests,
            request,
            expectedProgressSeq: input.expectedProgressSeq,
            callerScopes: input.callerScopes,
            now,
          })
        : await appendMarkdownReservations({
            ports,
            session,
            requests,
            request,
            expectedProgressSeq: input.expectedProgressSeq,
            now,
          });
      if (!appended.ok) return release(appended);
      return success(appended.value.outcome, appended.value.added, []);
    }
    if (mutationValue.kind === "withdraw") {
      if (session.status !== "active")
        return release(generationFailure("conflict", "generation_not_active", { status: session.status }));
      const ids = mutationValue.reservationIds;
      const planById = new Map(session.reservations.map((reservation) => [reservation.id, reservation]));
      const docKey = key === undefined ? undefined : `generation:${session.id}:withdraw:${key}`;
      let previousDocApplied = false;
      if (docKey !== undefined) {
        try {
          const recorded = await ports.documents.readOperation?.(session.artifactId, docKey);
          previousDocApplied = recorded !== null && recorded !== undefined && recorded.result === "applied";
        } catch (error) {
          console.error(`[generation] operation lookup failed: ${error instanceof Error ? error.name : "unknown"}`);
        }
      }
      const unavailable: GenerationUnavailable[] = [];
      for (const id of ids) {
        const row = planById.get(id);
        if (row === undefined) unavailable.push({ reservationId: id, reason: "not_in_plan" });
        else if (row.state === "completed") unavailable.push({ reservationId: id, reason: "already_delivered" });
        else if (row.state === "withdrawn" && !previousDocApplied)
          unavailable.push({ reservationId: id, reason: "withdrawn" });
      }
      if (unavailable.length > 0)
        return release(
          generationFailure("operation_rejected", "reservation_unavailable", {
            reservationId: unavailable[0]?.reservationId,
            unavailable,
          }),
        );
      const pendingIds = ids.filter((id) => planById.get(id)?.state === "pending");
      if (isDocV2GenerationSession(session)) {
        if (pendingIds.length > 0) {
          const liveDraft = await docV2LiveDraft(ports, session);
          if (!liveDraft.ok) return release(liveDraft);
          const deleteOps = deletePlaceholderOps(liveDraft.value.state, session, pendingIds);
          const requestKey = docV2GenerationRequestKey(session.id, "withdraw", key ?? `manual-${randomUUID()}`);
          const removed = await removeDocV2Placeholders({
            ports,
            session,
            operations: deleteOps,
            requestKey,
            baseSeq: liveDraft.value.seq,
            callerScopes: input.callerScopes,
          });
          if (!removed.ok) return release(removed);
        }
        const outcome = await ports.store.mutateSession({
          sessionId: session.id,
          ownerId,
          ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
          ...(request === undefined ? {} : { request }),
          mutate: (current) => nextGenerationWithdraw(current, ids, now, { allowAlreadyWithdrawn: true }),
        });
        if (outcome.outcome === "refused") return release(outcome.failure);
        const withdrawn = ids.filter(
          (id) => outcome.session.reservations.find((reservation) => reservation.id === id)?.state === "withdrawn",
        );
        return success(outcome.session, [], withdrawn);
      }
      if (session.kind === "markdown" && !previousDocApplied && pendingIds.length > 0) {
        const ledger = await liveLedgerOf(ports, session.artifactId, session.tabId);
        if (!ledger.ok) return release(ledger);
        const targets: { blockId: string; hash: string }[] = [];
        for (const id of pendingIds) {
          const row = ledger.value.find((entry) => entry.blockId === id && entry.kind === "pending");
          if (row === undefined)
            return release(
              generationFailure("operation_rejected", "reservation_unavailable", {
                reservationId: id,
                unavailable: [{ reservationId: id, reason: "withdrawn" }],
              }),
            );
          targets.push({ blockId: row.blockId, hash: row.hash });
        }
        const opened = await openDraft({
          store: ports.documents,
          artifactStore: ports.artifactStore,
          artifactId: session.artifactId,
          tabId: session.tabId,
          now,
        });
        if (!opened.ok) return release(documentFailureOf(opened));
        if ("doc" in opened.value) return release(generationFailure("validation", "version_mismatch"));
        const ops: DocumentOperation[] = targets.map((targetBlock) => ({
          op: "delete_block",
          blockId: targetBlock.blockId,
          ifHash: targetBlock.hash,
        }));
        const applied = await applyOperations({
          store: ports.documents,
          artifactStore: ports.artifactStore,
          artifactId: session.artifactId,
          tabId: session.tabId,
          authorKind: "agent",
          authorId: generationDocumentAuthorId(session.id),
          baseSeq: opened.value.seq,
          idempotencyKey: docKey ?? `generation:${session.id}:withdraw:${randomUUID()}`,
          ops,
          now,
          notify: true,
        });
        if (!applied.ok) return release(documentFailureOf(applied));
      }
      const outcome = await ports.store.mutateSession({
        sessionId: session.id,
        ownerId,
        ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
        ...(request === undefined ? {} : { request }),
        mutate: (current) => nextGenerationWithdraw(current, ids, now, { allowAlreadyWithdrawn: true }),
      });
      if (outcome.outcome === "refused") return release(outcome.failure);
      const withdrawn = ids.filter(
        (id) => outcome.session.reservations.find((reservation) => reservation.id === id)?.state === "withdrawn",
      );
      return success(outcome.session, [], withdrawn);
    }
    if (mutationValue.kind === "complete" && isDocV2GenerationSession(session) && session.status === "active") {
      const pendingIds = session.reservations
        .filter((reservation) => reservation.state === "pending")
        .map((reservation) => reservation.id);
      if (pendingIds.length > 0) {
        const liveDraft = await docV2LiveDraft(ports, session);
        if (!liveDraft.ok) return release(liveDraft);
        const deleteOps = deletePlaceholderOps(liveDraft.value.state, session, pendingIds);
        const requestKey = docV2GenerationRequestKey(session.id, "complete", key ?? `manual-${randomUUID()}`);
        const removed = await removeDocV2Placeholders({
          ports,
          session,
          operations: deleteOps,
          requestKey,
          baseSeq: liveDraft.value.seq,
          callerScopes: input.callerScopes,
        });
        if (!removed.ok) return release(removed);
      }
    }
    const outcome = await ports.store.mutateSession({
      sessionId: session.id,
      ownerId,
      ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
      ...(request === undefined ? {} : { request }),
      mutate: (current) =>
        nextGenerationLifecycle(
          current,
          mutationValue.kind,
          now,
          isDocV2GenerationSession(current) && mutationValue.kind === "complete"
            ? { withdrawPendingOnComplete: true }
            : {},
        ),
    });
    if (outcome.outcome === "refused") return release(outcome.failure);
    if (
      (mutationValue.kind === "cancel" || mutationValue.kind === "fail") &&
      outcome.session.status !== "active" &&
      outcome.session.ownerId !== null &&
      ports.notifyInterruption !== undefined
    ) {
      const pendingReservations = session.reservations.filter((reservation) => reservation.state === "pending").length;
      await ports.notifyInterruption({
        artifactId: outcome.session.artifactId,
        sessionId: outcome.session.id,
        tabId: outcome.session.tabId,
        ownerId: outcome.session.ownerId,
        status: outcome.session.status === "cancelled" ? "cancelled" : "failed",
        pendingReservations,
        surface: input.surface ?? "api",
      });
    }
    return success(outcome.session, [], []);
  } catch {
    return release(generationFailure("error", "generation_update_failed"));
  }
}
