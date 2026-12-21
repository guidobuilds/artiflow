import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";

import { DOCUMENT_FORMAT_VERSION } from "@artiflow/domain/document-operations";
import { SCENE_FORMAT_VERSION, canonicalScene, readScene } from "@artiflow/domain/scene";

import { ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import {
  MAIN_TAB_ID,
  applyOperations,
  completeReservations,
  ensureBlocks,
  onOperationsApplied,
  type ArtifactDocumentState,
  type BlockRecord,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
} from "../apps/api/src/domain/documents/service.ts";
import {
  generationFailure,
  type GenerationFailure,
  type GenerationReservation,
  type GenerationResult,
  type GenerationSessionRecord,
  type GenerationSnapshot,
} from "../apps/api/src/domain/generation/model.ts";
import {
  getGeneration,
  readGeneration,
  startGeneration,
  updateGeneration,
  type GenerationArtifactCreateResult,
  type GenerationArtifactPort,
  type GenerationPorts,
  type GenerationTarget,
  type GenerationUpdateValue,
  type StartGenerationInput,
  type UpdateGenerationInput,
} from "../apps/api/src/domain/generation/service.ts";
import type {
  GenerationBatchClaim,
  GenerationBatchRecord,
  GenerationCreateSessionInput,
  GenerationCreateSessionOutcome,
  GenerationRequestClaim,
  GenerationRequestKeyRecord,
  GenerationSessionLookup,
  GenerationSessionMutationInput,
  GenerationSessionOutcome,
  GenerationStore,
} from "../apps/api/src/domain/generation/store.ts";
import {
  projectGenerationShareable,
  shareableBaseOf,
  withdrawShareableReservation,
} from "../apps/api/src/domain/generation/shareable.ts";
import { memoryDriver, type MemoryDriver } from "./helpers/storage-fakes.ts";

const OWNER = "owner-a";
const OTHER = "owner-b";
const NOW = new Date("2026-11-21T12:00:00.000Z");

type FakeArtifact = {
  id: string;
  ownerId: string;
  title: string;
  kind: "doc" | "canvas";
  publishedSeq: number;
  currentRevisionId: string | null;
  latestSnapshot: { storageKey: string; sha256: string; formatVersion: number; createdAt: Date } | null;
};

type FakeRevision = SnapshotRecord & { id: string; revision: number };

class MemoryDocumentWorld {
  readonly artifacts = new Map<string, FakeArtifact>();
  readonly revisions: FakeRevision[] = [];
  readonly drafts = new Map<string, DraftRecord>();
  readonly blockRows = new Map<string, BlockRecord>();
  readonly operations: OperationRecord[] = [];
  private tail: Promise<unknown> = Promise.resolve();

  readonly artifactStore: ArtifactStore;
  readonly clock: () => Date;

  constructor(artifactStore: ArtifactStore, clock: () => Date) {
    this.artifactStore = artifactStore;
    this.clock = clock;
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run, run);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  draftKey(artifactId: string, tabId = MAIN_TAB_ID): string {
    return `${artifactId}\u0000${tabId}`;
  }

  blockKey(artifactId: string, tabId: string, blockId: string): string {
    return `${artifactId}\u0000${tabId}\u0000${blockId}`;
  }

  liveBlocks(artifactId: string, tabId = MAIN_TAB_ID): BlockRecord[] {
    return [...this.blockRows.values()]
      .filter((row) => row.artifactId === artifactId && (row.tabId ?? MAIN_TAB_ID) === tabId && row.deletedAt === null)
      .sort((left, right) => left.ordinal - right.ordinal);
  }

  draftText(artifactId: string, tabId = MAIN_TAB_ID): string {
    const draft = this.drafts.get(this.draftKey(artifactId, tabId));
    assert.ok(draft, "the draft exists");
    const state = draft.state as { text?: string };
    assert.equal(typeof state.text, "string");
    return state.text as string;
  }

  documentStore(): DocumentStore {
    // oxlint-disable-next-line typescript/no-this-alias
    const world = this;
    return {
      async readArtifact(id: string): Promise<ArtifactDocumentState | null> {
        const artifact = world.artifacts.get(id);
        if (artifact === undefined) return null;
        return {
          artifactId: id,
          kind: artifact.kind,
          publishedSeq: artifact.publishedSeq,
          currentRevisionId: artifact.currentRevisionId,
          revisionCount: world.revisions.filter((row) => row.artifactId === id).length,
          latestSnapshot: artifact.latestSnapshot,
        };
      },
      async readDraft(id: string, tabId = MAIN_TAB_ID) {
        return world.drafts.get(world.draftKey(id, tabId)) ?? null;
      },
      async insertDraftIfAbsent(record) {
        const key = world.draftKey(record.artifactId, record.tabId ?? MAIN_TAB_ID);
        if (!world.drafts.has(key)) world.drafts.set(key, record);
        return world.drafts.get(key) as DraftRecord;
      },
      async readOperation(id: string, idempotencyKey: string) {
        return world.operations.find((row) => row.artifactId === id && row.idempotencyKey === idempotencyKey) ?? null;
      },
      async readBlocks(id: string, tabId = MAIN_TAB_ID) {
        return [...world.blockRows.values()].filter(
          (row) => row.artifactId === id && (row.tabId ?? MAIN_TAB_ID) === tabId,
        );
      },
      insertBlocks(input) {
        return world.serial(async () => {
          const tabId = input.tabId ?? MAIN_TAB_ID;
          const draft = world.drafts.get(world.draftKey(input.artifactId, tabId));
          if ((draft?.seq ?? 0) !== input.expectedSeq) return { inserted: false };
          if (world.liveBlocks(input.artifactId, tabId).length > 0) return { inserted: false };
          for (const row of input.blocks)
            world.blockRows.set(world.blockKey(input.artifactId, tabId, row.blockId), row);
          return { inserted: true };
        });
      },
      async readSnapshotAtOrBefore(id: string, seq: number, tabId = MAIN_TAB_ID) {
        const row = world.revisions
          .filter((entry) => entry.artifactId === id && (entry.tabId ?? MAIN_TAB_ID) === tabId && entry.seqTo <= seq)
          .sort((left, right) => right.seqTo - left.seqTo || right.revision - left.revision)[0];
        return row === undefined
          ? null
          : {
              seqTo: row.seqTo,
              storageKey: row.storageKey,
              sha256: row.sha256,
              formatVersion: row.formatVersion,
              createdAt: row.createdAt,
            };
      },
      async readAppliedOperations(id: string, afterSeq: number, toSeq: number, tabId = MAIN_TAB_ID) {
        return world.operations
          .filter(
            (row) =>
              row.artifactId === id &&
              (row.tabId ?? MAIN_TAB_ID) === tabId &&
              row.result === "applied" &&
              row.seq > afterSeq &&
              row.seq <= toSeq,
          )
          .sort((left, right) => left.seq - right.seq);
      },
      commitOperation(input) {
        return world.serial(async () => {
          if (world.operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey))
            return { committed: false };
          world.operations.push(input.operation);
          if (input.draft)
            world.drafts.set(world.draftKey(input.draft.artifactId, input.draft.tabId ?? MAIN_TAB_ID), input.draft);
          if (input.blocks !== undefined && input.blocks.length > 0) {
            const tabId = input.operation.tabId ?? MAIN_TAB_ID;
            const touched = new Set(input.blocks.map((block) => block.blockId));
            for (const [key, row] of world.blockRows.entries()) {
              if (
                row.artifactId === input.operation.artifactId &&
                (row.tabId ?? MAIN_TAB_ID) === tabId &&
                touched.has(row.blockId)
              )
                world.blockRows.delete(key);
            }
            for (const row of input.blocks)
              world.blockRows.set(world.blockKey(row.artifactId, row.tabId ?? tabId, row.blockId), row);
          }
          return { committed: true };
        });
      },
      commitSnapshot(input) {
        return world.serial(async () => {
          const artifact = world.artifacts.get(input.revision.artifactId);
          if (artifact === undefined) return { committed: false, revisionId: null, revisionNumber: null };
          const tabId = input.revision.tabId ?? MAIN_TAB_ID;
          const draft = world.drafts.get(world.draftKey(input.revision.artifactId, tabId));
          if (
            artifact.publishedSeq !== input.expectedPublishedSeq ||
            (draft?.seq ?? artifact.publishedSeq) !== input.expectedDraftSeq
          )
            return { committed: false, revisionId: null, revisionNumber: null };
          if (
            input.operation !== undefined &&
            world.operations.some((row) => row.idempotencyKey === input.operation?.idempotencyKey)
          )
            return { committed: false, revisionId: null, revisionNumber: null };
          if (input.operation !== undefined) world.operations.push(input.operation);
          const revisionId = randomUUID();
          const revisionNumber =
            world.revisions.filter((row) => row.artifactId === input.revision.artifactId).length + 1;
          world.revisions.push({ ...input.revision, tabId, id: revisionId, revision: revisionNumber });
          artifact.publishedSeq = input.revision.seqTo;
          artifact.currentRevisionId = revisionId;
          if (input.draft)
            world.drafts.set(world.draftKey(input.draft.artifactId, input.draft.tabId ?? MAIN_TAB_ID), input.draft);
          return { committed: true, revisionId, revisionNumber };
        });
      },
    };
  }

  artifactPort(): GenerationArtifactPort {
    // oxlint-disable-next-line typescript/no-this-alias
    const world = this;
    return {
      async create(input): Promise<GenerationArtifactCreateResult> {
        const sha256 = createHash("sha256").update(input.bytes).digest("hex");
        const storageKey = `artifacts/${randomUUID()}`;
        const stored = await world.artifactStore.putRevisionAtKey(storageKey, input.bytes, sha256);
        if (!stored.ok) return { ok: false, kind: stored.kind, reason: stored.reason };
        const revisionId = randomUUID();
        const formatVersion = input.kind === "canvas" ? SCENE_FORMAT_VERSION : DOCUMENT_FORMAT_VERSION;
        const now = world.clock();
        world.artifacts.set(input.artifactId, {
          id: input.artifactId,
          ownerId: input.ownerId,
          title: input.title,
          kind: input.kind,
          publishedSeq: 0,
          currentRevisionId: revisionId,
          latestSnapshot: { storageKey, sha256, formatVersion, createdAt: now },
        });
        world.revisions.push({
          id: revisionId,
          revision: 1,
          artifactId: input.artifactId,
          tabId: MAIN_TAB_ID,
          formatVersion,
          seqFrom: 0,
          seqTo: 0,
          sizeBytes: input.bytes.length,
          sha256,
          storageKey,
          blockIndex: null,
          createdAt: now,
        });
        return {
          ok: true,
          value: { revisionId, revisionNumber: 1, storageKey, sizeBytes: input.bytes.length },
        };
      },
      async discard(input): Promise<void> {
        world.artifacts.delete(input.artifactId);
        const revisions = world.revisions.filter((row) => row.artifactId !== input.artifactId);
        world.revisions.length = 0;
        world.revisions.push(...revisions);
        for (const key of world.drafts.keys())
          if (key.startsWith(`${input.artifactId}\u0000`)) world.drafts.delete(key);
        for (const [key, row] of world.blockRows.entries())
          if (row.artifactId === input.artifactId) world.blockRows.delete(key);
        const operations = world.operations.filter((row) => row.artifactId !== input.artifactId);
        world.operations.length = 0;
        world.operations.push(...operations);
        await world.artifactStore.deleteRevision(input.storageKey);
      },
    };
  }
}

class MemoryGenerationStore implements GenerationStore {
  readonly sessions = new Map<string, GenerationSessionRecord>();
  readonly keys = new Map<string, GenerationRequestKeyRecord>();
  readonly batches = new Map<string, GenerationBatchRecord>();
  failCreateSession: Error | null = null;
  failMutateSession: Error | null = null;
  mutateCalls = 0;
  private tail: Promise<unknown> = Promise.resolve();

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run, run);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private keyOf(ownerId: string, operation: string, key: string): string {
    return `${ownerId}\u0000${operation}\u0000${key}`;
  }

  private batchKey(sessionId: string, key: string): string {
    return `${sessionId}\u0000${key}`;
  }

  async claimRequest(input: {
    ownerId: string;
    operation: "start" | "update";
    key: string;
    payloadDigest: string;
    now: Date;
  }): Promise<GenerationRequestClaim> {
    return this.serial(async () => {
      const key = this.keyOf(input.ownerId, input.operation, input.key);
      const existing = this.keys.get(key);
      if (existing !== undefined) return { outcome: "existing", record: structuredClone(existing) };
      const record: GenerationRequestKeyRecord = {
        ownerId: input.ownerId,
        operation: input.operation,
        key: input.key,
        payloadDigest: input.payloadDigest,
        artifactId: null,
        sessionId: null,
        createdAt: input.now,
        completedAt: null,
      };
      this.keys.set(key, record);
      return { outcome: "claimed", record: structuredClone(record) };
    });
  }

  async releaseRequest(input: { ownerId: string; operation: "start" | "update"; key: string }): Promise<void> {
    return this.serial(async () => {
      const key = this.keyOf(input.ownerId, input.operation, input.key);
      const row = this.keys.get(key);
      if (row !== undefined && row.completedAt === null) this.keys.delete(key);
    });
  }

  async createSession(input: GenerationCreateSessionInput): Promise<GenerationCreateSessionOutcome> {
    return this.serial(async () => {
      if (this.failCreateSession !== null) {
        const failure = this.failCreateSession;
        this.failCreateSession = null;
        throw failure;
      }
      const key = this.keyOf(input.request.ownerId, input.request.operation, input.request.key);
      const keyRow = this.keys.get(key);
      if (keyRow === undefined || keyRow.completedAt !== null)
        return { outcome: "refused", failure: generationFailure("conflict", "request_key_missing") };
      if (keyRow.payloadDigest !== input.request.payloadDigest)
        return {
          outcome: "refused",
          failure: generationFailure("request_payload_mismatch", "request_payload_mismatch"),
        };
      const duplicated = [...this.sessions.values()].some(
        (session) => session.artifactId === input.session.artifactId && session.tabId === input.session.tabId,
      );
      if (duplicated)
        return { outcome: "refused", failure: generationFailure("conflict", "generation_session_exists") };
      this.sessions.set(input.session.id, structuredClone(input.session));
      keyRow.artifactId = input.session.artifactId;
      keyRow.sessionId = input.session.id;
      keyRow.completedAt = input.request.now;
      return { outcome: "written", session: structuredClone(input.session) };
    });
  }

  async readSession(input: {
    lookup: GenerationSessionLookup;
    ownerId: string;
  }): Promise<GenerationSessionRecord | null> {
    let row: GenerationSessionRecord | undefined;
    if ("sessionId" in input.lookup) row = this.sessions.get(input.lookup.sessionId);
    else {
      const lookup = input.lookup;
      row = [...this.sessions.values()].find(
        (session) => session.artifactId === lookup.artifactId && session.tabId === lookup.tabId,
      );
    }
    if (row === undefined || row.ownerId !== input.ownerId) return null;
    return structuredClone(row);
  }

  async mutateSession(input: GenerationSessionMutationInput): Promise<GenerationSessionOutcome> {
    return this.serial(async () => {
      this.mutateCalls += 1;
      if (this.failMutateSession !== null) {
        const failure = this.failMutateSession;
        this.failMutateSession = null;
        throw failure;
      }
      const current = this.sessions.get(input.sessionId);
      if (current === undefined || current.ownerId !== input.ownerId)
        return { outcome: "refused", failure: generationFailure("not_found", "generation_not_found") };
      if (input.expectedProgressSeq !== undefined && current.progressSeq !== input.expectedProgressSeq)
        return {
          outcome: "refused",
          failure: generationFailure("conflict", "progress_seq_mismatch", {
            retryable: true,
            currentProgressSeq: current.progressSeq,
          }),
        };
      let keyRow: GenerationRequestKeyRecord | undefined;
      if (input.request !== undefined) {
        keyRow = this.keys.get(this.keyOf(input.request.ownerId, input.request.operation, input.request.key));
        if (keyRow === undefined)
          return { outcome: "refused", failure: generationFailure("conflict", "request_key_missing") };
        if (keyRow.payloadDigest !== input.request.payloadDigest)
          return {
            outcome: "refused",
            failure: generationFailure("request_payload_mismatch", "request_payload_mismatch"),
          };
        if (keyRow.completedAt !== null)
          return {
            outcome: "refused",
            failure: generationFailure("conflict", "request_key_already_completed"),
          };
      }
      const mutation = await input.mutate(structuredClone(current));
      if (mutation.kind === "refusal") return { outcome: "refused", failure: mutation.failure };
      const finalize = () => {
        if (input.request !== undefined && keyRow !== undefined) {
          keyRow.artifactId = current.artifactId;
          keyRow.sessionId = current.id;
          keyRow.completedAt = input.request.now;
        }
      };
      const finalizeBatch = (): boolean => {
        if (input.batch === undefined) return true;
        const batchId = this.batchKey(input.sessionId, input.batch.key);
        const batchRow = this.batches.get(batchId);
        if (batchRow === undefined || batchRow.status !== "content_applied") return false;
        this.batches.set(batchId, { ...batchRow, status: "completed", updatedAt: input.batch.now });
        return true;
      };
      if (mutation.kind === "noop") {
        if (!finalizeBatch())
          return { outcome: "refused", failure: generationFailure("conflict", "batch_finalize_failed") };
        finalize();
        return { outcome: "noop", session: structuredClone(current) };
      }
      const next = mutation.session;
      if (
        next.id !== current.id ||
        next.artifactId !== current.artifactId ||
        next.ownerId !== current.ownerId ||
        next.tabId !== current.tabId ||
        next.kind !== current.kind
      )
        return { outcome: "refused", failure: generationFailure("validation", "session_identity_changed") };
      if (next.progressSeq <= current.progressSeq)
        return {
          outcome: "refused",
          failure: generationFailure("validation", "progress_sequence_not_advanced"),
        };
      if (next.shareableSeq < current.shareableSeq)
        return {
          outcome: "refused",
          failure: generationFailure("validation", "shareable_sequence_regressed"),
        };
      if (!finalizeBatch())
        return { outcome: "refused", failure: generationFailure("conflict", "batch_finalize_failed") };
      this.sessions.set(next.id, structuredClone(next));
      finalize();
      return { outcome: "written", session: structuredClone(next) };
    });
  }

  async claimBatch(input: {
    sessionId: string;
    artifactId: string;
    tabId: string;
    kind: "doc" | "canvas";
    key: string;
    payloadDigest: string;
    result?: unknown;
    now: Date;
  }): Promise<GenerationBatchClaim> {
    return this.serial(async () => {
      const batchId = this.batchKey(input.sessionId, input.key);
      const existing = this.batches.get(batchId);
      if (existing !== undefined) return { outcome: "existing", record: structuredClone(existing) };
      const record: GenerationBatchRecord = {
        sessionId: input.sessionId,
        artifactId: input.artifactId,
        tabId: input.tabId,
        kind: input.kind,
        key: input.key,
        payloadDigest: input.payloadDigest,
        status: "pending",
        contentSeq: null,
        result: input.result === undefined ? null : structuredClone(input.result),
        failure: null,
        createdAt: input.now,
        updatedAt: input.now,
      };
      this.batches.set(batchId, record);
      return { outcome: "claimed", record: structuredClone(record) };
    });
  }

  async readBatch(input: { sessionId: string; key: string }): Promise<GenerationBatchRecord | null> {
    const row = this.batches.get(this.batchKey(input.sessionId, input.key));
    return row === undefined ? null : structuredClone(row);
  }

  async listInFlightBatches(sessionId: string): Promise<readonly GenerationBatchRecord[]> {
    return [...this.batches.values()]
      .filter((row) => row.sessionId === sessionId && (row.status === "pending" || row.status === "content_applied"))
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .map((row) => structuredClone(row));
  }

  async recordBatch(input: {
    sessionId: string;
    key: string;
    status: "content_applied" | "rejected";
    contentSeq?: number | null;
    result?: unknown;
    failure?: unknown;
    now: Date;
  }): Promise<boolean> {
    return this.serial(async () => {
      const batchId = this.batchKey(input.sessionId, input.key);
      const row = this.batches.get(batchId);
      if (row === undefined || row.status !== "pending") return false;
      this.batches.set(batchId, {
        ...row,
        status: input.status,
        ...(input.contentSeq === undefined ? {} : { contentSeq: input.contentSeq }),
        ...(input.result === undefined ? {} : { result: input.result }),
        ...(input.failure === undefined ? {} : { failure: input.failure }),
        updatedAt: input.now,
      });
      return true;
    });
  }

  async releaseBatch(input: { sessionId: string; key: string }): Promise<void> {
    return this.serial(async () => {
      const batchId = this.batchKey(input.sessionId, input.key);
      const row = this.batches.get(batchId);
      if (row !== undefined && row.status === "pending") this.batches.delete(batchId);
    });
  }
}

const createWorld = () => {
  let clock = NOW;
  const driver: MemoryDriver = memoryDriver();
  const artifactStore = new ArtifactStore(driver);
  const documents = new MemoryDocumentWorld(artifactStore, () => clock);
  const store = new MemoryGenerationStore();
  const ports: GenerationPorts = {
    store,
    documents: documents.documentStore(),
    artifactStore,
    artifacts: documents.artifactPort(),
    now: () => clock,
    newId: () => randomUUID(),
  };
  return {
    ports,
    documents,
    store,
    driver,
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
  };
};

type World = ReturnType<typeof createWorld>;

const valueOf = <T>(result: GenerationResult<T>, label: string): T => {
  assert.equal(result.ok, true, `${label}: ${result.ok ? "" : `${result.kind}/${result.reason}`}`);
  if (!result.ok) assert.fail("unreachable");
  return result.value;
};

const refusalOf = <T>(result: GenerationResult<T>, label: string): GenerationFailure => {
  assert.equal(result.ok, false, `${label}: expected a typed refusal`);
  if (result.ok) assert.fail("unreachable");
  return result;
};

const startSession = async (world: World, overrides: Partial<StartGenerationInput> = {}): Promise<GenerationSnapshot> =>
  valueOf(
    await startGeneration(world.ports, {
      ownerId: OWNER,
      idempotencyKey: `start-${randomUUID()}`,
      kind: "doc",
      title: "Informe",
      ...overrides,
    }),
    "start generation",
  );

const runUpdate = (
  world: World,
  target: GenerationTarget,
  mutation: UpdateGenerationInput["mutation"],
  extra: { ownerId?: string; idempotencyKey?: string; expectedProgressSeq?: number } = {},
) =>
  updateGeneration(world.ports, {
    ownerId: extra.ownerId ?? OWNER,
    target,
    mutation,
    ...(extra.idempotencyKey === undefined ? {} : { idempotencyKey: extra.idempotencyKey }),
    ...(extra.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: extra.expectedProgressSeq }),
  });

const runUpdateOk = async (
  world: World,
  target: GenerationTarget,
  mutation: UpdateGenerationInput["mutation"],
  extra: { ownerId?: string; idempotencyKey?: string; expectedProgressSeq?: number } = {},
): Promise<GenerationUpdateValue> => valueOf(await runUpdate(world, target, mutation, extra), "update generation");

const liveLedgerOf = async (world: World, artifactId: string): Promise<BlockRecord[]> => {
  const ensured = await ensureBlocks({ store: world.ports.documents, artifactId, tabId: MAIN_TAB_ID });
  assert.equal(ensured.ok, true, ensured.ok ? "" : ensured.reason);
  if (!ensured.ok) assert.fail("unreachable");
  return ensured.value.filter((row) => row.deletedAt === null).sort((left, right) => left.ordinal - right.ordinal);
};

const reservationOf = (snapshot: GenerationSnapshot, index: number): GenerationReservation => {
  const reservation = snapshot.reservations[index];
  assert.ok(reservation, `reservation ${index} exists`);
  return reservation;
};

const setReservationState = (world: World, sessionId: string, reservationId: string, state: "completed") => {
  const session = world.store.sessions.get(sessionId);
  assert.ok(session, "session exists");
  world.store.sessions.set(sessionId, {
    ...session,
    reservations: session.reservations.map((reservation) =>
      reservation.id === reservationId ? { ...reservation, state } : reservation,
    ),
    progressSeq: session.progressSeq + 1,
    updatedAt: world.ports.now?.() ?? NOW,
  });
};

const storedSession = (world: World, sessionId: string): GenerationSessionRecord => {
  const session = world.store.sessions.get(sessionId);
  assert.ok(session, "session exists");
  return session;
};

const expectDraftUnchanged = (world: World, artifactId: string, expectedText: string, expectedSeq: number) => {
  assert.equal(world.documents.draftText(artifactId), expectedText);
  assert.equal(world.documents.drafts.get(world.documents.draftKey(artifactId))?.seq, expectedSeq);
};



test("create canvas builds a valid minimal scene and plans outline ids with optional placement", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "create-canvas",
    kind: "canvas",
    title: "Landing",
    outline: [{ label: "Portada", placement: { pageId: "page-1", x: 0, y: 0, w: 320, h: 200 } }, { label: "Detalle" }],
  });
  assert.equal(snapshot.kind, "canvas");
  assert.equal(snapshot.progressSeq, 0);
  assert.equal(snapshot.shareableSeq, 0);
  assert.equal(snapshot.reservations.length, 2);
  const portada = reservationOf(snapshot, 0);
  const detalle = reservationOf(snapshot, 1);
  assert.match(portada.id, /^frm_[0-9a-f]{8}$/);
  assert.match(detalle.id, /^frm_[0-9a-f]{8}$/);
  assert.notEqual(portada.id, detalle.id);
  assert.deepEqual(portada.placement, { pageId: "page-1", x: 0, y: 0, w: 320, h: 200 });
  assert.equal("placement" in detalle, false);
  assert.equal(snapshot.title, "Landing");
  const draft = world.documents.drafts.get(world.documents.draftKey(snapshot.artifactId));
  assert.ok(draft);
  assert.equal(draft.seq, 0);
  const state = draft.state as { formatVersion: number; scene: unknown };
  assert.equal(state.formatVersion, SCENE_FORMAT_VERSION);
  assert.deepEqual(state.scene, {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [],
  });
  assert.equal(readScene(canonicalScene(state.scene as never)).ok, true);
  const session = storedSession(world, snapshot.sessionId);
  assert.ok("scene" in session.shareable);
  assert.deepEqual(session.shareable.frames, []);
  assert.equal(session.shareable.scene.formatVersion, SCENE_FORMAT_VERSION);
  assert.equal(world.documents.revisions.length, 1);

  const plain = await startSession(world, {
    idempotencyKey: "create-canvas-plain",
    kind: "canvas",
    title: "Sin outline",
  });
  assert.deepEqual(plain.reservations, []);
  assert.equal(plain.progressSeq, 0);
});

test("validation rejects unsupported kinds, bad labels, placement rules and bad geometry", async () => {
  const world = createWorld();
  assert.equal(
    refusalOf(
      await startGeneration(world.ports, {
        ownerId: OWNER,
        idempotencyKey: "bad-kind",
        kind: "deck",
        title: "Deck",
      }),
      "unsupported kind",
    ).reason,
    "generation_kind_unsupported",
  );
  assert.equal(world.documents.artifacts.size, 0);
  assert.equal(world.store.sessions.size, 0);
  assert.equal(world.store.keys.size, 0);

  const markdownPlacement = refusalOf(
    await startGeneration(world.ports, {
      ownerId: OWNER,
      idempotencyKey: "bad-placement",
      kind: "doc",
      title: "Doc",
      outline: [{ label: "Intro", placement: { x: 0, y: 0, w: 10, h: 10 } }],
    }),
    "markdown placement",
  );
  assert.equal(markdownPlacement.reason, "reservation_placement_requires_canvas");

  const newlineLabel = refusalOf(
    await startGeneration(world.ports, {
      ownerId: OWNER,
      idempotencyKey: "bad-label",
      kind: "doc",
      title: "Doc",
      outline: [{ label: "Dos\nlíneas" }],
    }),
    "label newline",
  );
  assert.equal(newlineLabel.reason, "reservation_label_is_one_line");

  const unknownPage = refusalOf(
    await startSessionRefusal(world, {
      idempotencyKey: "bad-page",
      kind: "canvas",
      title: "Canvas",
      outline: [{ label: "Portada", placement: { pageId: "page-9", x: 0, y: 0, w: 10, h: 10 } }],
    }),
    "unknown page",
  );
  assert.equal(unknownPage.reason, "reservation_placement_page_unknown");

  const zeroWidth = refusalOf(
    await startSessionRefusal(world, {
      idempotencyKey: "bad-geometry",
      kind: "canvas",
      title: "Canvas",
      outline: [{ label: "Portada", placement: { x: 0, y: 0, w: 0, h: 10 } }],
    }),
    "zero width",
  );
  assert.equal(zeroWidth.reason, "reservation_placement_invalid");

  const nonFinite = refusalOf(
    await startSessionRefusal(world, {
      idempotencyKey: "bad-finite",
      kind: "canvas",
      title: "Canvas",
      outline: [{ label: "Portada", placement: { x: Number.POSITIVE_INFINITY, y: 0, w: 10, h: 10 } }],
    }),
    "non finite",
  );
  assert.equal(nonFinite.reason, "reservation_placement_invalid");

  const newlineTitle = refusalOf(
    await startSessionRefusal(world, { idempotencyKey: "bad-title", title: "Titulo\nCortado" }),
    "title newline",
  );
  assert.equal(newlineTitle.reason, "title_is_one_line");
  assert.equal(world.documents.artifacts.size, 0);
  assert.equal(world.store.keys.size, 0);
});

const startSessionRefusal = async (
  world: World,
  overrides: Partial<StartGenerationInput>,
): Promise<GenerationResult<GenerationSnapshot>> =>
  startGeneration(world.ports, {
    ownerId: OWNER,
    idempotencyKey: `start-${randomUUID()}`,
    kind: "doc",
    title: "Informe",
    ...overrides,
  });











test("withdraw canvas marks the plan withdrawn without creating or removing frames", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "withdraw-canvas",
    kind: "canvas",
    title: "Landing",
    outline: [{ label: "Portada" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const portada = reservationOf(snapshot, 0);
  const withdrawn = await runUpdateOk(
    world,
    target,
    { kind: "withdraw", reservationIds: [portada.id] },
    { idempotencyKey: "withdraw-canvas-key" },
  );
  assert.equal(withdrawn.snapshot.progressSeq, 1);
  assert.equal(withdrawn.snapshot.shareableSeq, 0);
  assert.equal(reservationOf(withdrawn.snapshot, 0).state, "withdrawn");
  const session = storedSession(world, snapshot.sessionId);
  assert.ok("scene" in session.shareable);
  assert.deepEqual(session.shareable.frames, []);
  const replay = await runUpdateOk(
    world,
    target,
    { kind: "withdraw", reservationIds: [portada.id] },
    { idempotencyKey: "withdraw-canvas-key" },
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.snapshot.progressSeq, 1);
  const repeated = refusalOf(
    await runUpdate(world, target, { kind: "withdraw", reservationIds: [portada.id] }),
    "canvas withdraw twice",
  );
  assert.equal(repeated.reason, "reservation_unavailable");
});








