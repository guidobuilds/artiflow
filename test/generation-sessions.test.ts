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
  kind: "markdown" | "canvas";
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
    kind: "markdown" | "canvas";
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
      kind: "markdown",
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

test("create markdown with outline uses real block ids, revision 1 and draft seq 0", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "create-outline",
    title: "Informe trimestral",
    outline: [{ label: "Intro" }, { label: "Cierre" }],
  });
  assert.equal(snapshot.kind, "markdown");
  assert.equal(snapshot.title, "Informe trimestral");
  assert.equal(snapshot.tabId, MAIN_TAB_ID);
  assert.equal(snapshot.status, "active");
  assert.equal(snapshot.activity, "working");
  assert.equal(snapshot.currentIntent, null);
  assert.equal(snapshot.progressSeq, 0);
  assert.equal(snapshot.shareableSeq, 0);
  assert.equal(snapshot.closedAt, null);
  assert.equal(snapshot.createdAt, NOW.toISOString());
  assert.deepEqual(
    snapshot.reservations.map((reservation) => [reservation.label, reservation.state]),
    [
      ["Intro", "pending"],
      ["Cierre", "pending"],
    ],
  );
  const expectedText = "# Informe trimestral\n\n> [!pending] Intro\n\n> [!pending] Cierre\n";
  expectDraftUnchanged(world, snapshot.artifactId, expectedText, 0);
  const ledger = await liveLedgerOf(world, snapshot.artifactId);
  assert.deepEqual(
    ledger.map((row) => row.kind),
    ["heading", "pending", "pending"],
  );
  const introRow = ledger[1];
  const cierreRow = ledger[2];
  assert.ok(introRow && cierreRow);
  assert.equal(reservationOf(snapshot, 0).id, introRow.blockId);
  assert.equal(reservationOf(snapshot, 1).id, cierreRow.blockId);
  assert.match(introRow.blockId, /^b_[0-9a-f]{8}$/);
  assert.equal(introRow.meta?.intent, "Intro");
  assert.equal(world.documents.revisions.length, 1);
  const artifact = world.documents.artifacts.get(snapshot.artifactId);
  assert.ok(artifact);
  assert.equal(artifact.publishedSeq, 0);
  assert.equal(artifact.currentRevisionId, world.documents.revisions[0]?.id);
  const session = storedSession(world, snapshot.sessionId);
  assert.equal(session.shareableSeq, 0);
  assert.ok("text" in session.shareable);
  const shareable = session.shareable;
  assert.equal(shareable.text, expectedText);
  assert.equal(shareable.formatVersion, DOCUMENT_FORMAT_VERSION);
  assert.deepEqual(
    shareable.blocks.map((row) => [row.blockId, row.kind, row.origin]),
    [
      [ledger[0]?.blockId, "heading", "shared"],
      [introRow.blockId, "pending", "shared"],
      [cierreRow.blockId, "pending", "shared"],
    ],
  );
  const read = valueOf(
    await readGeneration(world.ports, { ownerId: OWNER, target: { artifactId: snapshot.artifactId } }),
    "read by artifact",
  );
  assert.deepEqual(read, snapshot);
  const bySession = valueOf(
    await getGeneration(world.ports, { ownerId: OWNER, target: { sessionId: snapshot.sessionId } }),
    "get by session",
  );
  assert.deepEqual(bySession, snapshot);
  assert.equal(world.store.mutateCalls, 0);
});

test("create markdown without outline starts with the title and no reservations", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, { idempotencyKey: "create-plain", title: "Notas" });
  assert.deepEqual(snapshot.reservations, []);
  expectDraftUnchanged(world, snapshot.artifactId, "# Notas\n", 0);
  const ledger = await liveLedgerOf(world, snapshot.artifactId);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0]?.kind, "heading");
  const session = storedSession(world, snapshot.sessionId);
  assert.ok("text" in session.shareable);
  assert.equal(session.shareable.blocks.length, 1);
  assert.equal(session.shareable.blocks[0]?.origin, "shared");
  assert.equal(world.documents.revisions.length, 1);
});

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
      kind: "markdown",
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
      kind: "markdown",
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
    kind: "markdown",
    title: "Informe",
    ...overrides,
  });

test("creation idempotency replays, rejects payload mismatch and isolates owners", async () => {
  const world = createWorld();
  const first = await startSession(world, {
    idempotencyKey: "create-idem",
    title: "Informe",
    outline: [{ label: "Intro" }],
  });
  const replay = await startSession(world, {
    idempotencyKey: "create-idem",
    title: "Informe",
    outline: [{ label: "Intro" }],
  });
  assert.deepEqual(replay, first);
  assert.equal(world.documents.artifacts.size, 1);
  assert.equal(world.store.sessions.size, 1);
  assert.equal(world.documents.revisions.length, 1);
  assert.equal(world.store.keys.size, 1);

  const mismatch = refusalOf(
    await startSessionRefusal(world, {
      idempotencyKey: "create-idem",
      title: "Otro título",
      outline: [{ label: "Intro" }],
    }),
    "payload mismatch",
  );
  assert.equal(mismatch.kind, "request_payload_mismatch");
  assert.equal(mismatch.reason, "request_payload_mismatch");
  assert.equal(world.documents.artifacts.size, 1);
  assert.equal(world.store.sessions.size, 1);

  const otherOutline = refusalOf(
    await startSessionRefusal(world, {
      idempotencyKey: "create-idem",
      title: "Informe",
      outline: [{ label: "Otra" }],
    }),
    "outline mismatch",
  );
  assert.equal(otherOutline.kind, "request_payload_mismatch");

  const otherOwner = await startSession(world, {
    ownerId: OTHER,
    idempotencyKey: "create-idem",
    title: "Informe",
    outline: [{ label: "Intro" }],
  });
  assert.notEqual(otherOwner.artifactId, first.artifactId);
  assert.notEqual(otherOwner.sessionId, first.sessionId);
  assert.equal(world.documents.artifacts.size, 2);
  assert.equal(world.store.sessions.size, 2);

  assert.equal(
    refusalOf(
      await readGeneration(world.ports, { ownerId: OTHER, target: { artifactId: first.artifactId } }),
      "foreign read",
    ).kind,
    "not_found",
  );
  assert.equal(
    refusalOf(
      await runUpdate(world, { sessionId: first.sessionId }, { kind: "cancel" }, { ownerId: OTHER }),
      "foreign update",
    ).kind,
    "not_found",
  );
  assert.equal(
    refusalOf(
      await readGeneration(world.ports, { ownerId: OTHER, target: { sessionId: first.sessionId } }),
      "foreign session read",
    ).reason,
    "generation_not_found",
  );
});

test("concurrent creation with the same key creates a single artifact and the retry replays", async () => {
  const world = createWorld();
  const input = {
    ownerId: OWNER,
    idempotencyKey: "create-race",
    kind: "markdown",
    title: "Carrera",
    outline: [{ label: "Intro" }],
  };
  const [left, right] = await Promise.all([startGeneration(world.ports, input), startGeneration(world.ports, input)]);
  const winners = [left, right].filter((result) => result.ok);
  const losers = [left, right].filter((result) => !result.ok);
  assert.equal(winners.length >= 1, true);
  assert.equal(world.documents.artifacts.size, 1);
  assert.equal(world.store.sessions.size, 1);
  assert.equal(world.documents.revisions.length, 1);
  for (const loser of losers) {
    if (loser.ok) assert.fail("unreachable");
    assert.equal(loser.kind, "conflict");
    assert.equal(loser.reason, "creation_in_progress");
    assert.equal(loser.retryable, true);
  }
  const winner = winners[0];
  assert.ok(winner);
  if (!winner.ok) assert.fail("unreachable");
  const retry = await startGeneration(world.ports, input);
  const retried = valueOf(retry, "retry creation");
  assert.equal(retried.artifactId, winner.value.artifactId);
  assert.equal(retried.sessionId, winner.value.sessionId);
  assert.equal(world.documents.artifacts.size, 1);
  assert.equal(world.store.sessions.size, 1);
  assert.equal(world.documents.revisions.length, 1);
});

test("creation failure discards the artifact and releases the key so a retry succeeds", async () => {
  const world = createWorld();
  world.store.failCreateSession = new Error("injected persistence failure");
  const failed = refusalOf(
    await startSessionRefusal(world, { idempotencyKey: "create-fail", title: "Falla" }),
    "creation persistence failure",
  );
  assert.equal(failed.kind, "error");
  assert.equal(failed.reason, "generation_create_failed");
  assert.equal(world.documents.artifacts.size, 0);
  assert.equal(world.documents.revisions.length, 0);
  assert.equal(world.documents.drafts.size, 0);
  assert.equal(world.documents.blockRows.size, 0);
  assert.equal(world.driver.objects.size, 0);
  assert.equal(world.store.sessions.size, 0);
  assert.equal(world.store.keys.size, 0);
  const retried = await startSession(world, { idempotencyKey: "create-fail", title: "Falla" });
  assert.equal(retried.progressSeq, 0);
  assert.equal(world.documents.artifacts.size, 1);
  assert.equal(world.documents.revisions.length, 1);
  assert.equal(world.store.sessions.size, 1);
});

test("activity updates are idempotent and advance progress once", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "updates",
    outline: [{ label: "Intro" }, { label: "Cierre" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };

  world.advance(1000);
  const idle = await runUpdateOk(world, target, { kind: "activity", activity: "idle" });
  assert.equal(idle.snapshot.activity, "idle");
  assert.equal(idle.snapshot.progressSeq, 1);
  assert.equal(idle.snapshot.lastActivityAt, new Date(NOW.getTime() + 1000).toISOString());
  assert.equal(idle.replayed, false);
  const repeated = await runUpdateOk(world, target, { kind: "activity", activity: "idle" });
  assert.equal(repeated.snapshot.progressSeq, 1);
  assert.equal(repeated.snapshot.updatedAt, idle.snapshot.updatedAt);
  const working = await runUpdateOk(world, target, { kind: "activity", activity: "working" });
  assert.equal(working.snapshot.activity, "working");
  assert.equal(working.snapshot.progressSeq, 2);
  assert.equal(working.snapshot.shareableSeq, 0);
});

test("activity values, intent destination validation and clearing", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "intent",
    outline: [{ label: "Intro" }, { label: "Cierre" }],
  });
  const target: GenerationTarget = { artifactId: snapshot.artifactId, tabId: MAIN_TAB_ID };
  const intro = reservationOf(snapshot, 0);
  const cierre = reservationOf(snapshot, 1);

  const invalidActivity = refusalOf(
    await runUpdate(world, target, { kind: "activity", activity: "sleeping" }),
    "invalid activity",
  );
  assert.equal(invalidActivity.kind, "validation");
  assert.equal(invalidActivity.reason, "activity_invalid");
  assert.equal(storedSession(world, snapshot.sessionId).progressSeq, 0);

  const setIntent = await runUpdateOk(world, target, {
    kind: "intent",
    intent: { label: "Redactando intro", reservationId: intro.id },
  });
  assert.deepEqual(setIntent.snapshot.currentIntent, { label: "Redactando intro", reservationId: intro.id });
  assert.equal(setIntent.snapshot.progressSeq, 1);
  assert.equal(setIntent.snapshot.shareableSeq, 0);
  const sameIntent = await runUpdateOk(world, target, {
    kind: "intent",
    intent: { label: "Redactando intro", reservationId: intro.id },
  });
  assert.equal(sameIntent.snapshot.progressSeq, 1);

  const unknownTarget = refusalOf(
    await runUpdate(world, target, {
      kind: "intent",
      intent: { label: "Fantasma", reservationId: "b_deadbeef" },
    }),
    "unknown intent target",
  );
  assert.equal(unknownTarget.kind, "operation_rejected");
  assert.equal(unknownTarget.reason, "reservation_unavailable");
  assert.deepEqual(unknownTarget.unavailable, [{ reservationId: "b_deadbeef", reason: "not_in_plan" }]);
  assert.equal(storedSession(world, snapshot.sessionId).progressSeq, 1);

  const cleared = await runUpdateOk(world, target, { kind: "intent", intent: null });
  assert.equal(cleared.snapshot.currentIntent, null);
  assert.equal(cleared.snapshot.progressSeq, 2);
  assert.deepEqual(
    cleared.snapshot.reservations.map((reservation) => reservation.state),
    ["pending", "pending"],
  );

  const emptyLabel = refusalOf(
    await runUpdate(world, target, { kind: "intent", intent: { label: "   " } }),
    "empty intent label",
  );
  assert.equal(emptyLabel.reason, "intent_label_invalid");
  const longLabel = refusalOf(
    await runUpdate(world, target, { kind: "intent", intent: { label: "x".repeat(201) } }),
    "long intent label",
  );
  assert.equal(longLabel.reason, "intent_label_invalid");
  const newlineLabel = refusalOf(
    await runUpdate(world, target, { kind: "intent", intent: { label: "dos\nlineas" } }),
    "newline intent label",
  );
  assert.equal(newlineLabel.reason, "intent_label_is_one_line");

  setReservationState(world, snapshot.sessionId, cierre.id, "completed");
  const completedTarget = refusalOf(
    await runUpdate(world, target, {
      kind: "intent",
      intent: { label: "Entrega", reservationId: cierre.id },
    }),
    "completed intent target",
  );
  assert.equal(completedTarget.kind, "operation_rejected");
  assert.deepEqual(completedTarget.unavailable, [{ reservationId: cierre.id, reason: "already_delivered" }]);
});

test("withdraw clears intent and rejects unknown pending states through reconciliation", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "intent-withdraw",
    outline: [{ label: "Intro" }, { label: "Cierre" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const intro = reservationOf(snapshot, 0);
  const cierre = reservationOf(snapshot, 1);
  await runUpdateOk(world, target, {
    kind: "intent",
    intent: { label: "Escribiendo cierre", reservationId: cierre.id },
  });
  const applied = await runUpdateOk(world, target, {
    kind: "withdraw",
    reservationIds: [cierre.id],
  });
  assert.equal(applied.snapshot.currentIntent, null);
  assert.equal(reservationOf(applied.snapshot, 0).id, intro.id);
  assert.equal(reservationOf(applied.snapshot, 1).state, "withdrawn");
  const after = refusalOf(
    await runUpdate(world, target, { kind: "intent", intent: { label: "Tarde", reservationId: cierre.id } }),
    "withdrawn intent target",
  );
  assert.deepEqual(after.unavailable, [{ reservationId: cierre.id, reason: "withdrawn" }]);
});

test("readGeneration reconciles human deletions and edits without restoring or publishing", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "reconcile",
    outline: [{ label: "Intro" }, { label: "Riesgos" }, { label: "Cierre" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const intro = reservationOf(snapshot, 0);
  const riesgos = reservationOf(snapshot, 1);
  const cierre = reservationOf(snapshot, 2);
  await runUpdateOk(world, target, {
    kind: "intent",
    intent: { label: "Revisando riesgos", reservationId: riesgos.id },
  });
  const ledgerBefore = await liveLedgerOf(world, snapshot.artifactId);
  const riesgosRow = ledgerBefore.find((row) => row.blockId === riesgos.id);
  const cierreRow = ledgerBefore.find((row) => row.blockId === cierre.id);
  assert.ok(riesgosRow && cierreRow);
  const humanWithdrawal = await completeReservations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId: snapshot.artifactId,
    authorKind: "person",
    authorId: OWNER,
    idempotencyKey: "human-withdraw-1",
    plan: [intro.id, riesgos.id, cierre.id],
    requests: [{ op: "withdraw", reservationId: riesgos.id }],
    now: world.ports.now?.() ?? NOW,
  });
  assert.equal(humanWithdrawal.ok, true, humanWithdrawal.ok ? "" : humanWithdrawal.reason);
  const humanEdit = await applyOperations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId: snapshot.artifactId,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 1,
    idempotencyKey: "human-replace-cierre",
    ops: [{ op: "replace_block", blockId: cierre.id, markdown: "Contenido humano privado", ifHash: cierreRow.hash }],
    now: world.ports.now?.() ?? NOW,
  });
  assert.equal(humanEdit.ok, true, humanEdit.ok ? "" : humanEdit.reason);
  const draftTextBefore = world.documents.draftText(snapshot.artifactId);
  assert.equal(draftTextBefore.includes("Contenido humano privado"), true);
  const artifact = world.documents.artifacts.get(snapshot.artifactId);
  assert.ok(artifact);
  const revisionIdBefore = artifact.currentRevisionId;
  const mutateCallsBefore = world.store.mutateCalls;

  const reconciled = valueOf(
    await readGeneration(world.ports, { ownerId: OWNER, target: { artifactId: snapshot.artifactId } }),
    "reconciled read",
  );
  assert.deepEqual(
    reconciled.reservations.map((reservation) => [reservation.id, reservation.state]),
    [
      [intro.id, "pending"],
      [riesgos.id, "withdrawn"],
      [cierre.id, "withdrawn"],
    ],
  );
  assert.equal(reconciled.currentIntent, null);
  assert.equal(reconciled.progressSeq, 2);
  assert.equal(reconciled.shareableSeq, 1);
  assert.equal(world.store.mutateCalls, mutateCallsBefore + 1);
  const session = storedSession(world, snapshot.sessionId);
  assert.ok("text" in session.shareable);
  assert.equal(session.shareable.text.includes("Riesgos"), false);
  assert.equal(session.shareable.text.includes("Cierre"), false);
  assert.equal(session.shareable.text.includes("Contenido humano privado"), false);
  assert.equal(session.shareable.text.includes("Intro"), true);
  assert.equal(
    session.shareable.blocks.some((row) => row.blockId === riesgos.id),
    false,
  );
  assert.equal(
    session.shareable.blocks.some((row) => row.blockId === cierre.id),
    false,
  );
  assert.equal(
    session.shareable.blocks.some((row) => row.blockId === intro.id),
    true,
  );
  assert.equal(
    session.shareable.blocks.every((row) => row.origin === "shared"),
    true,
  );
  assert.equal(world.documents.draftText(snapshot.artifactId), draftTextBefore);
  assert.equal(artifact.publishedSeq, 0);
  assert.equal(artifact.currentRevisionId, revisionIdBefore);
  assert.equal(world.documents.revisions.length, 1);

  const secondRead = valueOf(
    await readGeneration(world.ports, { ownerId: OWNER, target: { sessionId: snapshot.sessionId } }),
    "second read",
  );
  assert.deepEqual(secondRead, reconciled);
  assert.equal(world.store.mutateCalls, mutateCallsBefore + 1);
});

test("append markdown inserts real placeholders, preserves ids, replays and compensates failures", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "append-base",
    outline: [{ label: "Intro" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const humanNote = await applyOperations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId: snapshot.artifactId,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "append-human-note",
    ops: [{ op: "append_blocks", text: "Nota humana privada." }],
    now: world.ports.now?.() ?? NOW,
  });
  assert.equal(humanNote.ok, true, humanNote.ok ? "" : humanNote.reason);
  const ledgerWithHuman = await liveLedgerOf(world, snapshot.artifactId);
  const shareableBefore = storedSession(world, snapshot.sessionId).shareable;

  const appended = await runUpdateOk(
    world,
    target,
    { kind: "append", reservations: [{ label: "Riesgos" }, { label: "Cierre" }] },
    { idempotencyKey: "append-key" },
  );
  assert.equal(appended.replayed, false);
  assert.equal(appended.snapshot.progressSeq, 1);
  assert.equal(appended.snapshot.shareableSeq, 1);
  assert.deepEqual(
    appended.reservationsAdded.map((reservation) => [reservation.label, reservation.state]),
    [
      ["Riesgos", "pending"],
      ["Cierre", "pending"],
    ],
  );
  const ledgerAfter = await liveLedgerOf(world, snapshot.artifactId);
  for (const row of ledgerWithHuman) {
    const next = ledgerAfter.find((entry) => entry.blockId === row.blockId);
    assert.ok(next, `block ${row.blockId} survives append`);
    assert.equal(next.hash, row.hash);
    assert.equal(next.kind, row.kind);
  }
  for (const added of appended.reservationsAdded) {
    const row = ledgerAfter.find((entry) => entry.blockId === added.id);
    assert.ok(row, `reservation ${added.id} has a real block`);
    assert.equal(row.kind, "pending");
    const index = appended.snapshot.reservations.findIndex((reservation) => reservation.id === added.id);
    assert.equal(index >= 1, true);
  }
  assert.equal(world.documents.draftText(snapshot.artifactId).includes("Nota humana privada."), true);
  assert.equal(world.documents.draftText(snapshot.artifactId).includes("> [!pending] Riesgos"), true);
  const shareableAfter = storedSession(world, snapshot.sessionId).shareable;
  assert.notDeepEqual(shareableAfter, shareableBefore);
  if (!("text" in shareableBefore)) throw new Error("expected markdown shareable before append");
  if (!("text" in shareableAfter)) throw new Error("expected markdown shareable after append");
  const beforeBlocks = shareableBefore.blocks;
  const afterBlocks = shareableAfter.blocks;
  assert.equal(shareableAfter.text.includes("> [!pending] Riesgos"), true);
  assert.equal(shareableAfter.text.includes("> [!pending] Cierre"), true);
  assert.equal(shareableAfter.text.includes("Nota humana privada."), false);
  assert.equal(shareableAfter.text.includes("> [!pending] Intro"), true);
  for (const added of appended.reservationsAdded) {
    const block = afterBlocks.find((entry) => entry.blockId === added.id);
    assert.ok(block, `appended reservation ${added.id} is in the confirmed shareable`);
    assert.equal(block.kind, "pending");
  }
  for (const existing of beforeBlocks) {
    const kept = afterBlocks.find((entry) => entry.blockId === existing.blockId);
    assert.ok(kept);
    assert.equal(kept.hash, existing.hash);
  }
  assert.equal(world.documents.revisions.length, 1);

  const replay = await runUpdateOk(
    world,
    target,
    { kind: "append", reservations: [{ label: "Riesgos" }, { label: "Cierre" }] },
    { idempotencyKey: "append-key" },
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.snapshot.progressSeq, 1);
  assert.equal(replay.snapshot.shareableSeq, 1);
  assert.deepEqual(replay.reservationsAdded, []);
  const ledgerReplay = await liveLedgerOf(world, snapshot.artifactId);
  assert.equal(ledgerReplay.length, ledgerAfter.length);
  assert.equal(world.documents.draftText(snapshot.artifactId).split("> [!pending] Riesgos").length - 1, 1);

  const mismatch = refusalOf(
    await runUpdate(
      world,
      target,
      { kind: "append", reservations: [{ label: "Otra" }] },
      { idempotencyKey: "append-key" },
    ),
    "append payload mismatch",
  );
  assert.equal(mismatch.kind, "request_payload_mismatch");

  const beforeFailureText = world.documents.draftText(snapshot.artifactId);
  const beforeFailureLedger = ledgerReplay.map((row) => row.blockId);
  world.store.failMutateSession = new Error("injected mutate failure");
  const failed = refusalOf(
    await runUpdate(
      world,
      target,
      { kind: "append", reservations: [{ label: "Falla" }] },
      { idempotencyKey: "append-fail" },
    ),
    "append persistence failure",
  );
  assert.equal(failed.kind, "error");
  assert.equal(failed.reason, "generation_update_failed");
  assert.equal(world.documents.draftText(snapshot.artifactId), beforeFailureText);
  const ledgerAfterFailure = await liveLedgerOf(world, snapshot.artifactId);
  assert.deepEqual(
    ledgerAfterFailure.map((row) => row.blockId),
    beforeFailureLedger,
  );
  assert.equal(
    ledgerAfterFailure.some((row) => row.meta?.intent === "Falla"),
    false,
  );
  assert.equal(storedSession(world, snapshot.sessionId).progressSeq, 1);
  assert.equal(storedSession(world, snapshot.sessionId).shareableSeq, 1);
  assert.equal(storedSession(world, snapshot.sessionId).reservations.length, 3);
  assert.equal(world.store.keys.has(`${OWNER}\u0000update\u0000append-fail`), false);

  const retried = await runUpdateOk(
    world,
    target,
    { kind: "append", reservations: [{ label: "Falla" }] },
    { idempotencyKey: "append-fail" },
  );
  assert.equal(retried.snapshot.progressSeq, 2);
  assert.equal(retried.snapshot.shareableSeq, 2);
  const shareableRetried = storedSession(world, snapshot.sessionId).shareable;
  assert.ok("text" in shareableRetried);
  assert.equal(shareableRetried.text.includes("> [!pending] Falla"), true);
  assert.equal(shareableRetried.text.includes("Nota humana privada."), false);
  assert.equal(retried.reservationsAdded.length, 1);
  const retriedId = retried.reservationsAdded[0]?.id;
  assert.ok(retriedId);
  const ledgerRetried = await liveLedgerOf(world, snapshot.artifactId);
  assert.equal(ledgerRetried.filter((row) => row.meta?.intent === "Falla").length, 1);
  assert.equal(
    ledgerRetried.some((row) => row.blockId === retriedId && row.kind === "pending"),
    true,
  );

  const badLabel = refusalOf(
    await runUpdate(
      world,
      target,
      { kind: "append", reservations: [{ label: "Mal\nLabel" }] },
      { idempotencyKey: "append-bad-label" },
    ),
    "append bad label",
  );
  assert.equal(badLabel.reason, "reservation_label_is_one_line");
  assert.equal(world.store.keys.has(`${OWNER}\u0000update\u0000append-bad-label`), false);
  const emptyAppend = refusalOf(await runUpdate(world, target, { kind: "append", reservations: [] }), "append empty");
  assert.equal(emptyAppend.reason, "reservations_required");
});

test("append canvas creates stable plan ids and placement rules without touching the scene", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "canvas-append",
    kind: "canvas",
    title: "Landing",
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const appended = await runUpdateOk(
    world,
    target,
    {
      kind: "append",
      reservations: [
        { label: "Portada", placement: { x: 1, y: 2, w: 100, h: 80 } },
        { label: "Detalle", placement: { pageId: "page-1", x: 10, y: 20, w: 30, h: 40 } },
      ],
    },
    { idempotencyKey: "canvas-append-key" },
  );
  assert.equal(appended.snapshot.progressSeq, 1);
  assert.equal(appended.snapshot.shareableSeq, 0);
  assert.equal(appended.reservationsAdded.length, 2);
  for (const added of appended.reservationsAdded) assert.match(added.id, /^frm_[0-9a-f]{8}$/);
  assert.deepEqual(reservationOf(appended.snapshot, 0).placement, { x: 1, y: 2, w: 100, h: 80 });
  assert.deepEqual(reservationOf(appended.snapshot, 1).placement, {
    pageId: "page-1",
    x: 10,
    y: 20,
    w: 30,
    h: 40,
  });
  const session = storedSession(world, snapshot.sessionId);
  assert.ok("scene" in session.shareable);
  assert.deepEqual(session.shareable.frames, []);
  assert.equal(session.shareable.scene.frames.length, 0);
  const replay = await runUpdateOk(
    world,
    target,
    {
      kind: "append",
      reservations: [
        { label: "Portada", placement: { x: 1, y: 2, w: 100, h: 80 } },
        { label: "Detalle", placement: { pageId: "page-1", x: 10, y: 20, w: 30, h: 40 } },
      ],
    },
    { idempotencyKey: "canvas-append-key" },
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.snapshot.reservations.length, 2);
  const badPage = refusalOf(
    await runUpdate(
      world,
      target,
      { kind: "append", reservations: [{ label: "Otra", placement: { pageId: "page-2", x: 0, y: 0, w: 10, h: 10 } }] },
      { idempotencyKey: "canvas-append-bad" },
    ),
    "canvas unknown page",
  );
  assert.equal(badPage.reason, "reservation_placement_page_unknown");
  const markdownPlacement = refusalOf(
    await runUpdate(
      world,
      { sessionId: (await startSession(world, { idempotencyKey: "md-for-placement" })).sessionId },
      { kind: "append", reservations: [{ label: "Otra", placement: { x: 0, y: 0, w: 10, h: 10 } }] },
    ),
    "markdown placement on append",
  );
  assert.equal(markdownPlacement.reason, "reservation_placement_requires_canvas");
  assert.equal(storedSession(world, snapshot.sessionId).reservations.length, 2);
});

test("withdraw markdown removes only the placeholder, updates shareable and rejects completed atomically", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "withdraw-md",
    outline: [{ label: "Intro" }, { label: "Riesgos" }, { label: "Cierre" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const intro = reservationOf(snapshot, 0);
  const riesgos = reservationOf(snapshot, 1);
  const cierre = reservationOf(snapshot, 2);
  const humanNote = await applyOperations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId: snapshot.artifactId,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "withdraw-human-note",
    ops: [{ op: "append_blocks", text: "Nota humana privada." }],
    now: world.ports.now?.() ?? NOW,
  });
  assert.equal(humanNote.ok, true, humanNote.ok ? "" : humanNote.reason);
  await runUpdateOk(world, target, {
    kind: "intent",
    intent: { label: "Redactando riesgos", reservationId: riesgos.id },
  });
  const ledgerBefore = await liveLedgerOf(world, snapshot.artifactId);
  const preservedBefore = ledgerBefore
    .filter((row) => row.blockId !== riesgos.id)
    .map((row) => [row.blockId, row.kind, row.hash]);
  const artifact = world.documents.artifacts.get(snapshot.artifactId);
  assert.ok(artifact);
  const revisionIdBefore = artifact.currentRevisionId;

  const withdrawn = await runUpdateOk(
    world,
    target,
    { kind: "withdraw", reservationIds: [riesgos.id] },
    { idempotencyKey: "withdraw-key" },
  );
  assert.equal(withdrawn.replayed, false);
  assert.deepEqual(withdrawn.reservationsWithdrawn, [riesgos.id]);
  assert.deepEqual(
    withdrawn.snapshot.reservations.map((reservation) => [reservation.id, reservation.state]),
    [
      [intro.id, "pending"],
      [riesgos.id, "withdrawn"],
      [cierre.id, "pending"],
    ],
  );
  assert.equal(withdrawn.snapshot.currentIntent, null);
  assert.equal(withdrawn.snapshot.progressSeq, 2);
  assert.equal(withdrawn.snapshot.shareableSeq, 1);
  const draftText = world.documents.draftText(snapshot.artifactId);
  assert.equal(draftText.includes("> [!pending] Riesgos"), false);
  assert.equal(draftText.includes("> [!pending] Intro"), true);
  assert.equal(draftText.includes("> [!pending] Cierre"), true);
  assert.equal(draftText.includes("Nota humana privada."), true);
  const ledgerAfter = await liveLedgerOf(world, snapshot.artifactId);
  assert.equal(
    ledgerAfter.some((row) => row.blockId === riesgos.id),
    false,
  );
  assert.deepEqual(
    ledgerAfter.map((row) => [row.blockId, row.kind, row.hash]),
    preservedBefore,
  );
  const session = storedSession(world, snapshot.sessionId);
  assert.ok("text" in session.shareable);
  assert.equal(session.shareable.text.includes("Riesgos"), false);
  assert.equal(session.shareable.text.includes("Intro"), true);
  assert.equal(session.shareable.text.includes("Cierre"), true);
  assert.equal(session.shareable.text.includes("Nota humana privada."), false);
  assert.equal(
    session.shareable.blocks.some((row) => row.blockId === riesgos.id),
    false,
  );
  assert.equal(
    session.shareable.blocks.some((row) => row.blockId === intro.id),
    true,
  );
  assert.equal(artifact.publishedSeq, 0);
  assert.equal(artifact.currentRevisionId, revisionIdBefore);
  assert.equal(world.documents.revisions.length, 1);

  const replay = await runUpdateOk(
    world,
    target,
    { kind: "withdraw", reservationIds: [riesgos.id] },
    { idempotencyKey: "withdraw-key" },
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.snapshot.progressSeq, 2);
  assert.equal(replay.snapshot.shareableSeq, 1);
  assert.equal(world.documents.draftText(snapshot.artifactId), draftText);

  const secondWithdraw = refusalOf(
    await runUpdate(
      world,
      target,
      { kind: "withdraw", reservationIds: [riesgos.id] },
      { idempotencyKey: "withdraw-again" },
    ),
    "withdraw already withdrawn",
  );
  assert.deepEqual(secondWithdraw.unavailable, [{ reservationId: riesgos.id, reason: "withdrawn" }]);

  setReservationState(world, snapshot.sessionId, intro.id, "completed");
  const beforeMixedText = world.documents.draftText(snapshot.artifactId);
  const beforeMixedSession = storedSession(world, snapshot.sessionId);
  const mixed = refusalOf(
    await runUpdate(
      world,
      target,
      { kind: "withdraw", reservationIds: [cierre.id, intro.id] },
      { idempotencyKey: "withdraw-mixed" },
    ),
    "withdraw completed atomically",
  );
  assert.equal(mixed.kind, "operation_rejected");
  assert.equal(mixed.reason, "reservation_unavailable");
  assert.deepEqual(mixed.unavailable, [{ reservationId: intro.id, reason: "already_delivered" }]);
  assert.equal(world.documents.draftText(snapshot.artifactId), beforeMixedText);
  const afterMixedSession = storedSession(world, snapshot.sessionId);
  assert.deepEqual(afterMixedSession.reservations, beforeMixedSession.reservations);
  assert.equal(afterMixedSession.progressSeq, beforeMixedSession.progressSeq);
  assert.equal(afterMixedSession.shareableSeq, beforeMixedSession.shareableSeq);
  assert.equal(world.store.keys.has(`${OWNER}\u0000update\u0000withdraw-mixed`), false);

  const unknown = refusalOf(
    await runUpdate(world, target, { kind: "withdraw", reservationIds: ["b_00000000"] }),
    "withdraw unknown",
  );
  assert.deepEqual(unknown.unavailable, [{ reservationId: "b_00000000", reason: "not_in_plan" }]);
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

test("lifecycle transitions are idempotent, terminal and never delete artifacts or content", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "lifecycle",
    outline: [{ label: "Intro" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const intro = reservationOf(snapshot, 0);
  assert.equal(world.documents.artifacts.has(snapshot.artifactId), true);
  const draftSeq = world.documents.drafts.get(world.documents.draftKey(snapshot.artifactId))?.seq ?? -1;

  await runUpdateOk(world, target, { kind: "intent", intent: { label: "Trabajando", reservationId: intro.id } });
  const completed = await runUpdateOk(world, target, { kind: "complete" }, { idempotencyKey: "close-key" });
  assert.equal(completed.snapshot.status, "completed");
  assert.equal(completed.snapshot.activity, "idle");
  assert.equal(completed.snapshot.currentIntent, null);
  assert.notEqual(completed.snapshot.closedAt, null);
  assert.equal(completed.snapshot.progressSeq, 2);
  assert.equal(completed.snapshot.shareableSeq, 0);
  assert.deepEqual(completed.snapshot.reservations, snapshot.reservations);
  assert.equal(world.documents.artifacts.has(snapshot.artifactId), true);
  assert.equal(world.documents.revisions.length, 1);
  assert.equal(world.documents.drafts.get(world.documents.draftKey(snapshot.artifactId))?.seq, draftSeq);

  const completedAgain = await runUpdateOk(world, target, { kind: "complete" });
  assert.equal(completedAgain.snapshot.progressSeq, 2);
  assert.equal(completedAgain.snapshot.updatedAt, completed.snapshot.updatedAt);
  const completedReplay = await runUpdateOk(world, target, { kind: "complete" }, { idempotencyKey: "close-key" });
  assert.equal(completedReplay.replayed, true);
  assert.equal(completedReplay.snapshot.progressSeq, 2);
  assert.equal(
    refusalOf(await runUpdate(world, target, { kind: "cancel" }), "cancel completed").reason,
    "generation_already_completed",
  );
  assert.equal(
    refusalOf(await runUpdate(world, target, { kind: "fail" }), "fail completed").reason,
    "generation_already_completed",
  );
  assert.equal(
    refusalOf(await runUpdate(world, target, { kind: "resume" }), "resume completed").reason,
    "generation_already_completed",
  );
  const closedActivity = refusalOf(
    await runUpdate(world, target, { kind: "activity", activity: "idle" }),
    "activity on completed",
  );
  assert.equal(closedActivity.kind, "conflict");
  assert.equal(closedActivity.reason, "generation_not_active");
  assert.equal(closedActivity.status, "completed");
  assert.equal(
    refusalOf(await runUpdate(world, target, { kind: "withdraw", reservationIds: [intro.id] }), "withdraw on completed")
      .reason,
    "generation_not_active",
  );
  const keyReuse = refusalOf(
    await runUpdate(world, target, { kind: "cancel" }, { idempotencyKey: "close-key" }),
    "reused update key with different payload",
  );
  assert.equal(keyReuse.kind, "request_payload_mismatch");

  const second = await startSession(world, { idempotencyKey: "lifecycle-fail" });
  const secondTarget: GenerationTarget = { sessionId: second.sessionId };
  const failed = await runUpdateOk(world, secondTarget, { kind: "fail" }, { idempotencyKey: "fail-key" });
  assert.equal(failed.snapshot.status, "failed");
  assert.equal(failed.snapshot.activity, "idle");
  assert.equal(failed.snapshot.progressSeq, 1);
  assert.notEqual(failed.snapshot.closedAt, null);
  const failedAgain = await runUpdateOk(world, secondTarget, { kind: "fail" });
  assert.equal(failedAgain.snapshot.progressSeq, 1);
  assert.equal(
    refusalOf(await runUpdate(world, secondTarget, { kind: "cancel" }), "cancel failed").reason,
    "generation_already_failed",
  );
  assert.equal(
    refusalOf(await runUpdate(world, secondTarget, { kind: "complete" }), "complete failed").reason,
    "generation_failed",
  );
  const resumed = await runUpdateOk(world, secondTarget, { kind: "resume" });
  assert.equal(resumed.snapshot.status, "active");
  assert.equal(resumed.snapshot.activity, "working");
  assert.equal(resumed.snapshot.closedAt, null);
  assert.equal(resumed.snapshot.progressSeq, 2);
  const resumeAgain = await runUpdateOk(world, secondTarget, { kind: "resume" });
  assert.equal(resumeAgain.snapshot.progressSeq, 2);
  await runUpdateOk(world, secondTarget, { kind: "activity", activity: "idle" });
  const resumedIdle = await runUpdateOk(world, secondTarget, { kind: "resume" });
  assert.equal(resumedIdle.snapshot.activity, "working");

  const third = await startSession(world, { idempotencyKey: "lifecycle-cancel" });
  const thirdTarget: GenerationTarget = { sessionId: third.sessionId };
  const cancelled = await runUpdateOk(world, thirdTarget, { kind: "cancel" });
  assert.equal(cancelled.snapshot.status, "cancelled");
  assert.equal(cancelled.snapshot.activity, "idle");
  assert.equal(cancelled.snapshot.progressSeq, 1);
  const cancelledAgain = await runUpdateOk(world, thirdTarget, { kind: "cancel" });
  assert.equal(cancelledAgain.snapshot.progressSeq, 1);
  assert.equal(
    refusalOf(await runUpdate(world, thirdTarget, { kind: "resume" }), "resume cancelled").reason,
    "generation_cancelled",
  );
  assert.equal(
    refusalOf(await runUpdate(world, thirdTarget, { kind: "complete" }), "complete cancelled").reason,
    "generation_cancelled",
  );
  assert.equal(
    refusalOf(await runUpdate(world, thirdTarget, { kind: "fail" }), "fail cancelled").reason,
    "generation_cancelled",
  );
  const reusedKey = refusalOf(
    await runUpdate(world, thirdTarget, { kind: "fail" }, { idempotencyKey: "fail-key" }),
    "reused update key across targets",
  );
  assert.equal(reusedKey.kind, "request_payload_mismatch");
  assert.equal(world.documents.artifacts.size, 3);
  assert.equal(world.documents.revisions.length, 3);
});

test("closed sessions are frozen on read and deletion of a pending block is not reconciled", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "closed-read",
    outline: [{ label: "Intro" }],
  });
  await runUpdateOk(world, { sessionId: snapshot.sessionId }, { kind: "complete" });
  const intro = reservationOf(snapshot, 0);
  const ledger = await liveLedgerOf(world, snapshot.artifactId);
  const row = ledger.find((entry) => entry.blockId === intro.id);
  assert.ok(row);
  const deleted = await applyOperations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId: snapshot.artifactId,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "closed-human-delete",
    ops: [{ op: "delete_block", blockId: intro.id, ifHash: row.hash }],
    now: world.ports.now?.() ?? NOW,
  });
  assert.equal(deleted.ok, true, deleted.ok ? "" : deleted.reason);
  const mutationsBefore = world.store.mutateCalls;
  const read = valueOf(
    await readGeneration(world.ports, { ownerId: OWNER, target: { sessionId: snapshot.sessionId } }),
    "closed read",
  );
  assert.equal(reservationOf(read, 0).state, "pending");
  assert.equal(read.status, "completed");
  assert.equal(read.shareableSeq, 0);
  assert.equal(world.store.mutateCalls, mutationsBefore);
});

test("expectedProgressSeq conflicts are retryable with current sequence and concurrent updates do not lose work", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "concurrency",
    outline: [{ label: "Intro" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const intro = reservationOf(snapshot, 0);
  const first = await runUpdateOk(world, target, { kind: "activity", activity: "idle" }, { expectedProgressSeq: 0 });
  assert.equal(first.snapshot.progressSeq, 1);
  const stale = refusalOf(
    await runUpdate(world, target, { kind: "activity", activity: "working" }, { expectedProgressSeq: 0 }),
    "stale expected sequence",
  );
  assert.equal(stale.kind, "conflict");
  assert.equal(stale.reason, "progress_seq_mismatch");
  assert.equal(stale.retryable, true);
  assert.equal(stale.currentProgressSeq, 1);
  assert.equal(storedSession(world, snapshot.sessionId).activity, "idle");
  assert.equal(storedSession(world, snapshot.sessionId).progressSeq, 1);

  const [left, right] = await Promise.all([
    runUpdateOk(world, target, { kind: "activity", activity: "working" }, { idempotencyKey: "concurrent-a" }),
    runUpdateOk(
      world,
      target,
      { kind: "intent", intent: { label: "En paralelo", reservationId: intro.id } },
      { idempotencyKey: "concurrent-b" },
    ),
  ]);
  assert.equal(left.replayed, false);
  assert.equal(right.replayed, false);
  const final = storedSession(world, snapshot.sessionId);
  assert.equal(final.progressSeq, 3);
  assert.equal(final.activity, "working");
  assert.deepEqual(final.currentIntent, { label: "En paralelo", reservationId: intro.id });
});

test("shareable projection reuses domain projection, exposes no private blocks and withdraw is pure", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "shareable",
    outline: [{ label: "Intro" }],
  });
  const intro = reservationOf(snapshot, 0);
  const sessionBefore = storedSession(world, snapshot.sessionId);
  assert.ok("text" in sessionBefore.shareable);
  const base = sessionBefore.shareable;
  const baseBlock = base.blocks.find((row) => row.blockId === intro.id);
  assert.ok(baseBlock);
  const humanNote = await applyOperations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId: snapshot.artifactId,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "projection-human",
    ops: [{ op: "append_blocks", text: "Borrador privado humano." }],
    now: world.ports.now?.() ?? NOW,
  });
  assert.equal(humanNote.ok, true, humanNote.ok ? "" : humanNote.reason);
  const ledger = await liveLedgerOf(world, snapshot.artifactId);
  const draft = { blocks: ledger.map((row) => ({ blockId: row.blockId, hash: row.hash, rev: row.rev })) };

  const projected = valueOf(
    projectGenerationShareable({
      kind: "markdown",
      shareable: sessionBefore.shareable,
      shareableSeq: sessionBefore.shareableSeq,
      draft,
      batch: [
        {
          op: "replace_block",
          blockId: intro.id,
          markdown: "Contenido entregado por el agente.",
          ifHash: baseBlock.hash,
        },
      ],
    }),
    "shareable projection",
  );
  assert.equal(projected.shareableSeq, 1);
  assert.ok("text" in projected.shareable);
  assert.equal(projected.shareable.text.includes("Contenido entregado por el agente."), true);
  assert.equal(projected.shareable.text.includes("Borrador privado humano."), false);
  assert.equal(projected.shareable.text.includes("> [!pending] Intro"), false);
  assert.equal(
    projected.shareable.blocks.some((row) => row.blockId === intro.id),
    true,
  );
  assert.deepEqual(storedSession(world, snapshot.sessionId).shareable, sessionBefore.shareable);

  const humanDraft = {
    blocks: ledger.map((row) =>
      row.blockId === intro.id
        ? { blockId: row.blockId, hash: "0".repeat(16), rev: row.rev }
        : { blockId: row.blockId, hash: row.hash, rev: row.rev },
    ),
  };
  const refused = refusalOf(
    projectGenerationShareable({
      kind: "markdown",
      shareable: sessionBefore.shareable,
      shareableSeq: sessionBefore.shareableSeq,
      draft: humanDraft,
      batch: [
        {
          op: "replace_block",
          blockId: intro.id,
          markdown: "Sobrescribir",
          ifHash: baseBlock.hash,
        },
      ],
    }),
    "destination changed",
  );
  assert.equal(refused.kind, "operation_rejected");
  assert.equal(refused.reason, "projection_destination_changed");

  const dirtyBase = shareableBaseOf("markdown", base);
  assert.ok("blocks" in dirtyBase);
  assert.equal(
    dirtyBase.blocks.every((row) => row.origin === "shared"),
    true,
  );
  const removed = valueOf(withdrawShareableReservation("markdown", base, intro.id), "pure withdraw");
  assert.equal(removed.changed, true);
  assert.ok("text" in removed.shareable);
  assert.equal(removed.shareable.text.includes("Intro"), false);
  assert.equal(removed.shareable.text.includes("# Informe"), true);
  assert.equal(removed.shareable.blocks.length, 1);
  const missing = valueOf(withdrawShareableReservation("markdown", base, "b_ffffffff"), "withdraw missing");
  assert.equal(missing.changed, false);
  const notPending = refusalOf(
    withdrawShareableReservation("markdown", projected.shareable, intro.id),
    "withdraw delivered",
  );
  assert.equal(notPending.reason, "shareable_reservation_not_pending");

  const canvasSnapshot = await startSession(world, {
    idempotencyKey: "shareable-canvas",
    kind: "canvas",
    title: "Canvas",
    outline: [{ label: "Portada" }],
  });
  const canvasSession = storedSession(world, canvasSnapshot.sessionId);
  const kindMismatch = refusalOf(
    projectGenerationShareable({
      kind: "markdown",
      shareable: canvasSession.shareable,
      shareableSeq: 0,
      draft: { blocks: [] },
      batch: [],
    }),
    "kind mismatch",
  );
  assert.equal(kindMismatch.reason, "shareable_kind_mismatch");
  const canvasEmpty = refusalOf(
    projectGenerationShareable({
      kind: "canvas",
      shareable: canvasSession.shareable,
      shareableSeq: 0,
      draft: { frames: [] },
      batch: [],
    }),
    "empty scene batch",
  );
  assert.equal(canvasEmpty.kind, "operation_rejected");
  assert.equal(canvasEmpty.reason, "projection_empty_batch");
  assert.ok(canvasEmpty.projection);
  const canvasWithdraw = valueOf(
    withdrawShareableReservation("canvas", canvasSession.shareable, reservationOf(canvasSnapshot, 0).id),
    "canvas withdraw pure",
  );
  assert.equal(canvasWithdraw.changed, false);
});

test("getGeneration by artifact rejects unsupported targets and missing sessions", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, { idempotencyKey: "targets" });
  const missing = refusalOf(
    await readGeneration(world.ports, { ownerId: OWNER, target: { sessionId: randomUUID() } }),
    "missing session",
  );
  assert.equal(missing.kind, "not_found");
  assert.equal(missing.reason, "generation_not_found");
  const badTab = refusalOf(
    await readGeneration(world.ports, {
      ownerId: OWNER,
      target: { artifactId: snapshot.artifactId, tabId: "Bad Tab" },
    }),
    "invalid tab",
  );
  assert.equal(badTab.reason, "tab_id_invalid");
  const missingArtifact = refusalOf(
    await readGeneration(world.ports, { ownerId: OWNER, target: { artifactId: randomUUID() } }),
    "missing artifact",
  );
  assert.equal(missingArtifact.reason, "generation_not_found");
  const badOwner = refusalOf(
    await startSessionRefusal(world, { ownerId: "", idempotencyKey: "no-owner" }),
    "empty owner",
  );
  assert.equal(badOwner.reason, "owner_id_required");
  assert.equal(
    refusalOf(
      await runUpdate(world, { sessionId: snapshot.sessionId }, { kind: "cancel" }, { expectedProgressSeq: 9 }),
      "stale expected on lifecycle",
    ).currentProgressSeq,
    0,
  );
});

test("withdraw markdown retries after a persistence failure without duplicating deletions", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "withdraw-retry",
    outline: [{ label: "Intro" }, { label: "Cierre" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const intro = reservationOf(snapshot, 0);
  const cierre = reservationOf(snapshot, 1);
  const draftBefore = world.documents.draftText(snapshot.artifactId);
  const ledgerBefore = await liveLedgerOf(world, snapshot.artifactId);
  world.store.failMutateSession = new Error("injected mutate failure");
  const failed = refusalOf(
    await runUpdate(
      world,
      target,
      { kind: "withdraw", reservationIds: [cierre.id] },
      { idempotencyKey: "withdraw-retry-key" },
    ),
    "withdraw persistence failure",
  );
  assert.equal(failed.kind, "error");
  assert.equal(world.documents.draftText(snapshot.artifactId).includes("> [!pending] Cierre"), false);
  const stalePlan = storedSession(world, snapshot.sessionId);
  assert.equal(stalePlan.progressSeq, 0);
  assert.equal(stalePlan.shareableSeq, 0);
  assert.equal(stalePlan.reservations[1]?.state, "pending");
  assert.equal(world.documents.operations.filter((row) => row.artifactId === snapshot.artifactId).length, 1);

  const retried = await runUpdateOk(
    world,
    target,
    { kind: "withdraw", reservationIds: [cierre.id] },
    { idempotencyKey: "withdraw-retry-key" },
  );
  assert.equal(retried.replayed, false);
  assert.equal(retried.snapshot.progressSeq, 1);
  assert.equal(retried.snapshot.shareableSeq, 1);
  assert.deepEqual(
    retried.snapshot.reservations.map((reservation) => [reservation.id, reservation.state]),
    [
      [intro.id, "pending"],
      [cierre.id, "withdrawn"],
    ],
  );
  assert.equal(world.documents.operations.filter((row) => row.artifactId === snapshot.artifactId).length, 1);
  assert.equal(world.documents.draftText(snapshot.artifactId).includes("> [!pending] Cierre"), false);
  assert.equal(world.documents.draftText(snapshot.artifactId).includes("> [!pending] Intro"), true);
  const ledgerAfter = await liveLedgerOf(world, snapshot.artifactId);
  assert.deepEqual(
    ledgerAfter.map((row) => row.blockId),
    ledgerBefore.filter((row) => row.blockId !== cierre.id).map((row) => row.blockId),
  );
  const session = storedSession(world, snapshot.sessionId);
  assert.ok("text" in session.shareable);
  assert.equal(session.shareable.text.includes("Cierre"), false);
  assert.equal(session.shareable.text.includes("Intro"), true);
  assert.notEqual(world.documents.draftText(snapshot.artifactId), draftBefore);
  assert.equal(world.documents.revisions.length, 1);
  const replay = await runUpdateOk(
    world,
    target,
    { kind: "withdraw", reservationIds: [cierre.id] },
    { idempotencyKey: "withdraw-retry-key" },
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.snapshot.progressSeq, 1);
});

test("stale expectedProgressSeq on append compensates the placeholder and leaves no partial state", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "append-stale",
    outline: [{ label: "Intro" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const draftTextBefore = world.documents.draftText(snapshot.artifactId);
  const ledgerBefore = await liveLedgerOf(world, snapshot.artifactId);
  const stale = refusalOf(
    await runUpdate(
      world,
      target,
      { kind: "append", reservations: [{ label: "Tarde" }] },
      { idempotencyKey: "append-stale-key", expectedProgressSeq: 5 },
    ),
    "stale expected append",
  );
  assert.equal(stale.kind, "conflict");
  assert.equal(stale.reason, "progress_seq_mismatch");
  assert.equal(stale.retryable, true);
  assert.equal(stale.currentProgressSeq, 0);
  assert.equal(world.documents.draftText(snapshot.artifactId), draftTextBefore);
  const ledgerAfter = await liveLedgerOf(world, snapshot.artifactId);
  assert.deepEqual(
    ledgerAfter.map((row) => row.blockId),
    ledgerBefore.map((row) => row.blockId),
  );
  assert.equal(storedSession(world, snapshot.sessionId).progressSeq, 0);
  assert.equal(storedSession(world, snapshot.sessionId).reservations.length, 1);
  assert.equal(world.store.keys.has(`${OWNER}\u0000update\u0000append-stale-key`), false);
  const retried = await runUpdateOk(world, target, { kind: "append", reservations: [{ label: "Tarde" }] });
  assert.equal(retried.snapshot.progressSeq, 1);
  assert.equal(retried.reservationsAdded.length, 1);
});

test("markdown append and withdraw announce applied operations for open rooms", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "notify",
    outline: [{ label: "Intro" }],
  });
  const target: GenerationTarget = { sessionId: snapshot.sessionId };
  const events: { artifactId: string; tabId: string; authorKind: string }[] = [];
  const detach = onOperationsApplied((event) => {
    if (event.artifactId !== snapshot.artifactId) return;
    events.push({ artifactId: event.artifactId, tabId: event.tabId, authorKind: event.authorKind });
  });
  try {
    const appended = await runUpdateOk(
      world,
      target,
      { kind: "append", reservations: [{ label: "Nueva" }] },
      { idempotencyKey: "notify-append" },
    );
    const added = appended.reservationsAdded[0];
    assert.ok(added);
    const withdrawn = await runUpdateOk(world, target, {
      kind: "withdraw",
      reservationIds: [added.id],
    });
    assert.equal(withdrawn.snapshot.progressSeq, 2);
  } finally {
    detach();
  }
  assert.equal(events.length, 2);
  assert.equal(
    events.every((event) => event.tabId === MAIN_TAB_ID),
    true,
  );
  assert.equal(
    events.every((event) => event.authorKind === "agent"),
    true,
  );
});
