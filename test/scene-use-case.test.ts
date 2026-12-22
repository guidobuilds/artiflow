import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { canonicalScene, SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";

import type { Storage } from "../apps/api/src/adapters/storage/client.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { ArtifactStore } from "../apps/api/src/application/storage/artifact-store.ts";
import {
  type ArtifactDocumentState,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
} from "../apps/api/src/application/documents/service.ts";
import { createSceneUseCase } from "../apps/api/src/application/scene/use-case.ts";
import { type ScenePorts, type SceneRevision } from "../apps/api/src/application/scene/port.ts";
import { v2Scene } from "./scene-fixtures.ts";

const NOW = new Date("2026-11-21T12:00:00.000Z");
const OWNER = "user-1";
const CANVAS = "artifact-canvas";
const ARTBOARD_HTML = '<!doctype html><html><body><h1 id="card">Proposal</h1></body></html>';
const NEXT_ARTBOARD_HTML = '<!doctype html><html><body><h1 id="card">Accepted</h1></body></html>';
const SCENE_TEXT = canonicalScene(
  v2Scene([
    {
      id: "frame-1",
      name: "Home",
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      nodes: [{ id: "node-1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#eeeeee" }],
    },
    {
      id: "frame-2",
      name: "Proposal",
      x: 130,
      y: 0,
      w: 390,
      h: 640,
      html: ARTBOARD_HTML,
      mode: "fixed",
    },
  ]),
);

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type FakeRevision = SnapshotRecord & { id: string; revision: number };
type FakeOperation = OperationRecord & { id: string };
type FakeArtifact = {
  ownerId: string;
  kind: string;
  deletedAt: Date | null;
  publishedSeq: number;
  currentRevisionId: string | null;
};

function fakeStorage(): Storage & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const providerError = (status: number): Error =>
    Object.assign(new Error(`provider ${status}`), { $metadata: { httpStatusCode: status } });
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }): Promise<unknown> => {
      const name = command.constructor.name;
      const key = String(command.input.Key ?? "");
      const stored = objects.get(key);
      if (name === "HeadObjectCommand") {
        if (!stored) throw providerError(404);
        return { ContentLength: stored.length };
      }
      if (name === "PutObjectCommand") {
        objects.set(key, Uint8Array.from(command.input.Body as Uint8Array));
        return {};
      }
      if (name === "GetObjectCommand") {
        if (!stored) throw providerError(404);
        return {
          Body: (async function* (): AsyncIterable<Uint8Array> {
            yield stored;
          })(),
        };
      }
      throw new Error(`unexpected command ${name}`);
    },
  };
  return {
    client: client as unknown as Storage["client"],
    bucket: "test-bucket",
    checkBucket: async (): Promise<void> => undefined,
    destroy: (): void => undefined,
    objects,
  };
}

function fakeDocuments(seed: { kind: string; deletedAt?: Date | null }) {
  const storage = fakeStorage();
  const artifactStore = new ArtifactStore(new S3Driver(storage));
  const artifacts = new Map<string, FakeArtifact>();
  const drafts = new Map<string, DraftRecord>();
  const operations: FakeOperation[] = [];
  const revisions: FakeRevision[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const store: DocumentStore = {
    async readArtifact(artifactId: string): Promise<ArtifactDocumentState | null> {
      const artifact = artifacts.get(artifactId);
      if (!artifact) return null;
      const mine = revisions.filter((row) => row.artifactId === artifactId);
      const current = mine.find((row) => row.id === artifact.currentRevisionId);
      return {
        artifactId,
        kind: artifact.kind,
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.currentRevisionId,
        revisionCount: mine.length,
        latestSnapshot: current
          ? {
              storageKey: current.storageKey,
              sha256: current.sha256,
              formatVersion: current.formatVersion,
              createdAt: current.createdAt,
            }
          : null,
      };
    },
    async readDraft(artifactId: string): Promise<DraftRecord | null> {
      return drafts.get(artifactId) ?? null;
    },
    async insertDraftIfAbsent(record: DraftRecord): Promise<DraftRecord> {
      if (!drafts.has(record.artifactId)) drafts.set(record.artifactId, record);
      return drafts.get(record.artifactId) as DraftRecord;
    },
    async readOperation(artifactId: string, idempotencyKey: string): Promise<OperationRecord | null> {
      return operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null;
    },
    async readSnapshotAtOrBefore(artifactId: string, seq: number) {
      const candidates = revisions
        .filter((row) => row.artifactId === artifactId && row.seqTo <= seq)
        .sort((left, right) => right.seqTo - left.seqTo || right.revision - left.revision);
      const row = candidates[0];
      return row
        ? { seqTo: row.seqTo, storageKey: row.storageKey, sha256: row.sha256, formatVersion: row.formatVersion }
        : null;
    },
    async readAppliedOperations(artifactId: string, afterSeq: number, toSeq: number): Promise<OperationRecord[]> {
      return operations
        .filter((row) => row.artifactId === artifactId && row.result === "applied")
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((left, right) => left.seq - right.seq);
    },
    commitOperation: (input) =>
      serial(async () => {
        if (operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey))
          return { committed: false };
        operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        if (input.draft) drafts.set(input.draft.artifactId, input.draft);
        return { committed: true };
      }),
    commitSnapshot: (input) =>
      serial(async () => {
        const artifact = artifacts.get(input.revision.artifactId);
        if (!artifact) return { committed: false, revisionId: null, revisionNumber: null };
        if (
          artifact.publishedSeq !== input.expectedPublishedSeq ||
          (drafts.get(input.revision.artifactId)?.seq ?? artifact.publishedSeq) !== input.expectedDraftSeq
        )
          return { committed: false, revisionId: null, revisionNumber: null };
        const revisionNumber = revisions.filter((row) => row.artifactId === input.revision.artifactId).length + 1;
        const id = `revision-${revisionNumber}`;
        revisions.push({ ...input.revision, id, revision: revisionNumber });
        artifact.publishedSeq = input.revision.seqTo;
        artifact.currentRevisionId = id;
        if (input.draft) drafts.set(input.draft.artifactId, input.draft);
        return { committed: true, revisionId: id, revisionNumber };
      }),
  };
  const bytes = new TextEncoder().encode(SCENE_TEXT);
  const storageKey = "artifacts/canvas-1";
  storage.objects.set(storageKey, bytes);
  revisions.push({
    id: "revision-1",
    revision: 1,
    artifactId: CANVAS,
    formatVersion: SCENE_FORMAT_VERSION,
    seqFrom: 0,
    seqTo: 0,
    sizeBytes: bytes.length,
    sha256: digestOf(bytes),
    storageKey,
    blockIndex: null,
    createdAt: NOW,
  });
  artifacts.set(CANVAS, {
    ownerId: OWNER,
    kind: seed.kind,
    deletedAt: seed.deletedAt ?? null,
    publishedSeq: 0,
    currentRevisionId: "revision-1",
  });
  const sceneOfDraft = (): Scene => {
    const state = drafts.get(CANVAS)?.state as { scene: Scene } | undefined;
    assert.ok(state, "a draft for the artifact exists");
    return state.scene;
  };
  return { store, artifactStore, artifacts, drafts, operations, revisions, sceneOfDraft };
}

type AssetCall = { artifactId: string; contentType: string; bytes: Uint8Array };

function portsOf(
  fake: ReturnType<typeof fakeDocuments>,
  overrides: Partial<ScenePorts> = {},
): ScenePorts & { assetCalls: AssetCall[]; revisionQueries: { ownerId: string; artifactId: string }[] } {
  const assetCalls: AssetCall[] = [];
  const revisionQueries: { ownerId: string; artifactId: string }[] = [];
  const revision = (): SceneRevision => ({
    id: "revision-1",
    revisionNumber: 1,
    storageKey: "artifacts/canvas-1",
    sha256: digestOf(new TextEncoder().encode(SCENE_TEXT)),
    sizeBytes: new TextEncoder().encode(SCENE_TEXT).length,
    deletedAt: null,
    kind: "canvas",
    title: "Canvas",
  });
  return {
    assetCalls,
    revisionQueries,
    documents: fake.store,
    artifactStore: fake.artifactStore,
    readRevision: async (query) => {
      revisionQueries.push({ ownerId: query.ownerId, artifactId: query.artifactId });
      if (query.ownerId !== OWNER) return null;
      if (query.revisionId !== undefined && query.revisionId !== "revision-1") return null;
      return revision();
    },
    ownedArtifact: async ({ ownerId, artifactId }) => {
      const artifact = fake.artifacts.get(artifactId);
      if (!artifact || artifact.ownerId !== ownerId)
        return { ok: false, kind: "not_found", reason: "artifact_not_visible_to_owner" };
      return { ok: true, value: { kind: artifact.kind, deletedAt: artifact.deletedAt } };
    },
    sharedSource: async ({ viewerId, artifactId, revisionId }) => {
      if (viewerId !== OWNER) return null;
      const table: Record<string, { kind: string; deletedAt: Date | null; revisionId: string | null }> = {
        "artboard-ready": { kind: "html", deletedAt: null, revisionId },
        "artboard-stale": { kind: "html", deletedAt: null, revisionId: "revision-0" },
        "artboard-markdown": { kind: "doc", deletedAt: null, revisionId },
        "artboard-deleted": { kind: "html", deletedAt: NOW, revisionId },
      };
      const row = table[artifactId];
      return row === undefined ? null : { artifactId, ...row, revisionNumber: 2 };
    },
    currentSharedRevision: async ({ viewerId, artifactId }) =>
      viewerId === OWNER ? { revisionId: `current-${artifactId}`, revisionNumber: 9, kind: "html" } : null,
    storeAsset: async (input) => {
      assetCalls.push(input);
      if (input.bytes.length > 8)
        return { ok: false, kind: "too_large", reason: "payload_exceeds_asset_cap", maxBytes: 8 };
      return {
        ok: true,
        value: { sha256: digestOf(input.bytes), sizeBytes: input.bytes.length, contentType: "image/png" },
      };
    },
    ...overrides,
  };
}

test("a canvas apply commits the batch through the injected document store and publishes it", async () => {
  const fake = fakeDocuments({ kind: "canvas" });
  const ports = portsOf(fake);
  const applied = await createSceneUseCase(ports).deliverScene({
    artifactId: CANVAS,
    ownerId: OWNER,
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "batch-1",
    ops: [{ op: "move_node", id: "node-1", x: 10, y: 20 }],
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.deepEqual(applied.ok ? applied.value : {}, {
    artifactId: CANVAS,
    seq: 1,
    applied: 1,
    replayed: false,
    published: true,
    revisionId: "revision-2",
    publishedSeq: 1,
    publish: "published",
    publishFailure: null,
    boxes: [{ id: "node-1", frameId: "frame-1", x: 10, y: 20, w: 10, h: 10 }],
    violations: [],
    frames: [],
  });
  assert.equal(fake.drafts.get(CANVAS)?.seq, 1, "the draft sequence advanced once");
  assert.equal(fake.operations.length, 1, "one operation was committed");
  assert.equal(fake.artifacts.get(CANVAS)?.publishedSeq, 1, "the published pointer moved with the batch");
  const moved = fake
    .sceneOfDraft()
    .frames.flatMap((frame) => frame.nodes ?? [])
    .find((node) => node.id === "node-1");
  assert.deepEqual([moved?.x, moved?.y], [10, 20], "the draft carries the batch's move");
});

test("a canvas apply reports the frames whose html it changed and none for a move", async () => {
  const fake = fakeDocuments({ kind: "canvas" });
  const useCase = createSceneUseCase(portsOf(fake));
  const edited = await useCase.deliverScene({
    artifactId: CANVAS,
    ownerId: OWNER,
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "artboard-1",
    ops: [{ op: "update_frame", id: "frame-2", props: { html: NEXT_ARTBOARD_HTML } }],
  });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.deepEqual(edited.ok ? edited.value.frames : null, [
    { id: "frame-2", htmlSha256: sceneArtboardDigest(NEXT_ARTBOARD_HTML) },
  ]);
  const stored = fake.sceneOfDraft().frames.find((frame) => frame.id === "frame-2") as { html?: string };
  assert.equal(
    sceneArtboardDigest(stored.html ?? ""),
    sceneArtboardDigest(NEXT_ARTBOARD_HTML),
    "the report carries the digest of the html the draft holds",
  );
  const moved = await useCase.deliverScene({
    artifactId: CANVAS,
    ownerId: OWNER,
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "artboard-2",
    ops: [{ op: "update_frame", id: "frame-2", props: { x: 160 } }],
  });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.deepEqual(moved.ok ? moved.value.frames : null, [], "a move reports no frame html");
});

test("an artifact that is not a canvas is refused before any operation is committed", async () => {
  const fake = fakeDocuments({ kind: "doc" });
  const applied = await createSceneUseCase(portsOf(fake)).deliverScene({
    artifactId: CANVAS,
    ownerId: OWNER,
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "batch-1",
    ops: [{ op: "move_node", id: "node-1", x: 10, y: 20 }],
  });
  assert.deepEqual(applied, {
    ok: false,
    kind: "wrong_kind",
    reason: "artifact_is_not_a_canvas",
    artifactKind: "doc",
  });
  assert.deepEqual([fake.operations.length, fake.drafts.size], [0, 0], "nothing was written");
});

test("a deleted canvas is gone before any operation is committed", async () => {
  const fake = fakeDocuments({ kind: "canvas", deletedAt: NOW });
  const applied = await createSceneUseCase(portsOf(fake)).deliverScene({
    artifactId: CANVAS,
    ownerId: OWNER,
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "batch-1",
    ops: [{ op: "move_node", id: "node-1", x: 10, y: 20 }],
  });
  assert.deepEqual(applied, { ok: false, kind: "gone", reason: "artifact_deleted" });
  assert.deepEqual([fake.operations.length, fake.drafts.size], [0, 0], "nothing was written");
});

test("a draft read answers the owned artifact's current text and sequence", async () => {
  const fake = fakeDocuments({ kind: "canvas" });
  const draft = await createSceneUseCase(portsOf(fake)).readDraft(OWNER, CANVAS);
  assert.equal(draft.ok, true, JSON.stringify(draft));
  assert.deepEqual(draft.ok ? draft.value : {}, {
    artifactId: CANVAS,
    kind: "canvas",
    seq: 0,
    publishedSeq: 0,
    text: SCENE_TEXT,
  });
  assert.deepEqual(await createSceneUseCase(portsOf(fake)).readDraft("user-2", CANVAS), {
    ok: false,
    kind: "not_found",
    reason: "artifact_not_visible_to_owner",
  });
});

test("artboard states report every status the source rows imply", async () => {
  const fake = fakeDocuments({ kind: "canvas" });
  const states = await createSceneUseCase(portsOf(fake)).artboardStates(OWNER, [
    { artifactId: "artboard-ready", revisionId: "revision-1" },
    { artifactId: "artboard-stale", revisionId: "revision-1" },
    { artifactId: "artboard-markdown", revisionId: "revision-1" },
    { artifactId: "artboard-deleted", revisionId: "revision-1" },
    { artifactId: "artboard-unreadable", revisionId: "revision-1" },
  ]);
  assert.deepEqual(states, [
    {
      artifactId: "artboard-ready",
      revisionId: "revision-1",
      status: "ready",
      revisionNumber: 2,
      currentRevisionId: "current-artboard-ready",
      currentRevisionNumber: 9,
    },
    {
      artifactId: "artboard-stale",
      revisionId: "revision-1",
      status: "missing",
      revisionNumber: 2,
      currentRevisionId: "current-artboard-stale",
      currentRevisionNumber: 9,
    },
    {
      artifactId: "artboard-markdown",
      revisionId: "revision-1",
      status: "not_html",
      revisionNumber: 2,
      currentRevisionId: "current-artboard-markdown",
      currentRevisionNumber: 9,
    },
    {
      artifactId: "artboard-deleted",
      revisionId: "revision-1",
      status: "missing",
      revisionNumber: 2,
      currentRevisionId: "current-artboard-deleted",
      currentRevisionNumber: 9,
    },
    {
      artifactId: "artboard-unreadable",
      revisionId: "revision-1",
      status: "unavailable",
      revisionNumber: null,
      currentRevisionId: null,
      currentRevisionNumber: null,
    },
  ]);
});

test("an asset upload answers what the asset port stored and keeps its refusal", async () => {
  const fake = fakeDocuments({ kind: "canvas" });
  const ports = portsOf(fake);
  const useCase = createSceneUseCase(ports);
  const bytes = new Uint8Array([1, 2, 3]);
  assert.deepEqual(await useCase.uploadAsset({ ownerId: OWNER, artifactId: CANVAS, contentType: "image/png", bytes }), {
    ok: true,
    value: { sha256: digestOf(bytes), sizeBytes: 3, contentType: "image/png" },
  });
  assert.deepEqual(
    await useCase.uploadAsset({
      ownerId: OWNER,
      artifactId: CANVAS,
      contentType: "image/png",
      bytes: new Uint8Array(9),
    }),
    { ok: false, kind: "too_large", reason: "payload_exceeds_asset_cap", maxBytes: 8 },
  );
  const before = ports.assetCalls.length;
  const deleted = fakeDocuments({ kind: "canvas", deletedAt: NOW });
  assert.deepEqual(
    await createSceneUseCase(portsOf(deleted, { storeAsset: ports.storeAsset })).uploadAsset({
      ownerId: OWNER,
      artifactId: CANVAS,
      contentType: "image/png",
      bytes,
    }),
    { ok: false, kind: "gone", reason: "artifact_deleted" },
  );
  assert.equal(ports.assetCalls.length, before, "a refused artifact never reaches the asset store");
});

test("a revision read answers the current revision or the one the caller names", async () => {
  const fake = fakeDocuments({ kind: "canvas" });
  const ports = portsOf(fake);
  const useCase = createSceneUseCase(ports);
  const current = await useCase.selectReadRevision(OWNER, CANVAS);
  assert.deepEqual([current?.id, current?.revisionNumber, current?.kind], ["revision-1", 1, "canvas"]);
  assert.equal((await useCase.selectReadRevision(OWNER, CANVAS, "revision-1"))?.id, "revision-1");
  assert.equal(await useCase.selectReadRevision(OWNER, CANVAS, "revision-9"), null);
  assert.equal(await useCase.selectReadRevision("user-2", CANVAS), null);
  assert.deepEqual(
    ports.revisionQueries,
    [
      { ownerId: OWNER, artifactId: CANVAS },
      { ownerId: OWNER, artifactId: CANVAS },
      { ownerId: OWNER, artifactId: CANVAS },
      { ownerId: "user-2", artifactId: CANVAS },
    ],
    "every read reaches the injected port",
  );
});
