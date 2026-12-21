import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { DOCUMENT_FORMAT_VERSION } from "../apps/api/src/domain/documents/constants.ts";
import { SCENE_FORMAT_VERSION } from "@artiflow/domain/scene";
import { canonicalDocBytes } from "@artiflow/domain/doc";

import { ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import {
  MAIN_TAB_ID,
  type ArtifactDocumentState,
  type BlockRecord,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
} from "../apps/api/src/domain/documents/service.ts";
import {
  generationFailure,
  type EditAnnouncementRecord,
  type GenerationSessionRecord,
} from "../apps/api/src/domain/generation/model.ts";
import type {
  EditAnnouncementLookup,
  EditAnnouncementStore,
  EditAnnouncementWriteInput,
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
import type {
  GenerationArtifactCreateResult,
  GenerationArtifactPort,
  GenerationPorts,
} from "../apps/api/src/domain/generation/service.ts";
import { memoryDriver, type MemoryDriver } from "./helpers/storage-fakes.ts";

export const OWNER = "owner-a";
export const OTHER = "owner-b";
export const NOW = new Date("2026-11-21T12:00:00.000Z");

export type FakeArtifact = {
  id: string;
  ownerId: string;
  title: string;
  kind: "doc" | "canvas";
  publishedSeq: number;
  currentRevisionId: string | null;
  latestSnapshot: { storageKey: string; sha256: string; formatVersion: number; createdAt: Date } | null;
};

type FakeRevision = SnapshotRecord & { id: string; revision: number };

export class MemoryDocumentWorld {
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

export class MemoryGenerationStore implements GenerationStore {
  readonly sessions = new Map<string, GenerationSessionRecord>();
  readonly keys = new Map<string, GenerationRequestKeyRecord>();
  readonly batches = new Map<string, GenerationBatchRecord>();
  failCreateSession: Error | null = null;
  failMutateSession: Error | null = null;
  failRecordBatch: Error | null = null;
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

  async readSessionByArtifact(input: { artifactId: string; tabId: string }): Promise<GenerationSessionRecord | null> {
    const row = [...this.sessions.values()].find(
      (session) => session.artifactId === input.artifactId && session.tabId === input.tabId,
    );
    return row === undefined ? null : structuredClone(row);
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
      if (this.failRecordBatch !== null) {
        const failure = this.failRecordBatch;
        this.failRecordBatch = null;
        throw failure;
      }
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

export class MemoryAnnouncementStore implements EditAnnouncementStore {
  readonly rows = new Map<string, EditAnnouncementRecord>();
  private keyOf(input: { artifactId: string; tabId: string }): string {
    return `${input.artifactId}\u0000${input.tabId}`;
  }
  async write(input: EditAnnouncementWriteInput): Promise<EditAnnouncementRecord> {
    const record = structuredClone(input.record);
    this.rows.set(this.keyOf(record), record);
    return structuredClone(record);
  }
  async read(input: EditAnnouncementLookup): Promise<EditAnnouncementRecord | null> {
    const row = this.rows.get(this.keyOf(input));
    if (row === undefined || row.ownerId !== input.ownerId) return null;
    return structuredClone(row);
  }
  async clear(input: EditAnnouncementLookup): Promise<void> {
    const key = this.keyOf(input);
    const row = this.rows.get(key);
    if (row !== undefined && row.ownerId === input.ownerId) this.rows.delete(key);
  }
}

export const createWorld = () => {
  let clock = NOW;
  const driver: MemoryDriver = memoryDriver();
  const artifactStore = new ArtifactStore(driver);
  const documents = new MemoryDocumentWorld(artifactStore, () => clock);
  const store = new MemoryGenerationStore();
  const announcements = new MemoryAnnouncementStore();
  const doc = {
    createArtifact: async (input: {
      ownerId: string;
      artifactId: string;
      title: string;
      state: Parameters<typeof canonicalDocBytes>[0];
      tabId: string;
      now: Date;
    }) => {
      const bytes = canonicalDocBytes(input.state);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const storageKey = `artifacts/${randomUUID()}`;
      const stored = await artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
      if (!stored.ok) return { ok: false as const, kind: stored.kind, reason: stored.reason };
      const revisionId = randomUUID();
      documents.artifacts.set(input.artifactId, {
        id: input.artifactId,
        ownerId: input.ownerId,
        title: input.title,
        kind: "doc",
        publishedSeq: 0,
        currentRevisionId: revisionId,
        latestSnapshot: { storageKey, sha256, formatVersion: DOCUMENT_FORMAT_VERSION, createdAt: input.now },
      });
      documents.revisions.push({
        id: revisionId,
        revision: 1,
        artifactId: input.artifactId,
        tabId: input.tabId,
        formatVersion: DOCUMENT_FORMAT_VERSION,
        seqFrom: 0,
        seqTo: 0,
        sizeBytes: bytes.length,
        sha256,
        storageKey,
        blockIndex: null,
        createdAt: input.now,
      });
      documents.drafts.set(documents.draftKey(input.artifactId, input.tabId), {
        artifactId: input.artifactId,
        tabId: input.tabId,
        seq: 0,
        formatVersion: DOCUMENT_FORMAT_VERSION,
        state: input.state,
        updatedByUserId: null,
        updatedAt: input.now,
      });
      return {
        ok: true as const,
        value: { revisionId, revisionNumber: 1, storageKey, sizeBytes: bytes.length },
      };
    },
  };
  const ports: GenerationPorts = {
    store,
    documents: documents.documentStore(),
    artifactStore,
    artifacts: documents.artifactPort(),
    doc,
    announcements,
    now: () => clock,
    newId: () => randomUUID(),
  };
  return {
    ports,
    documents,
    store,
    announcements,
    driver,
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
  };
};

export type World = ReturnType<typeof createWorld>;
