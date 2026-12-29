import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { sceneDraftResponseSchema, saveSceneRequestSchema, savedSceneSchema } from "@artiflow/contracts/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { SCENE_FORMAT_VERSION, canonicalScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import { createSceneApp } from "../apps/api/src/routes/scene.ts";
import { moveFrame, parseSceneDraft } from "../apps/dashboard/src/canvas/scene-api.ts";
import type { EditingOptions } from "../apps/api/src/routes/editing.ts";
import {
  FREEZE_INTERVAL_MS,
  restoreDocument,
  type ArtifactDocumentState,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
} from "../apps/api/src/application/documents/service.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { newRevisionStorageKey } from "../apps/api/src/application/storage/artifact-store.ts";
import { memoryStore, type MemoryDriverOptions } from "./helpers/storage-fakes.ts";

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";
const STRANGER_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const CANVAS_ID = randomUUID();
const DASHBOARD_ORIGIN = "http://127.0.0.1:5173";

const rect = (id: string, x: number, y: number): Record<string, unknown> => ({
  id,
  type: "rect",
  x,
  y,
  w: 20,
  h: 20,
  fill: "#eeeeee",
});
const label = (id: string, x: number, y: number): Record<string, unknown> => ({
  id,
  type: "text",
  x,
  y,
  w: 100,
  h: 20,
  text: "Hello",
});
const sceneOf = (nodes: Record<string, unknown>[]): Scene =>
  ({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [{ id: "f1", name: "Home", x: 40, y: 20, w: 300, h: 200, nodes, page: "page-1" }],
  }) as unknown as Scene;

const PUBLISHED = sceneOf([rect("n1", 10, 10), label("n2", 10, 60)]);
const DRAFTED = sceneOf([rect("n1", 40, 40), label("n2", 10, 60)]);
const DRAGGED = sceneOf([rect("n1", 120, 60), label("n2", 10, 60)]);
const RETITLED = sceneOf([rect("n1", 10, 10), { ...label("n2", 10, 60), text: "Hello there" }]);
const REORDERED = sceneOf([label("n2", 10, 60), rect("n1", 10, 10)]);

type RouteArtifact = {
  id: string;
  ownerId: string;
  kind: string;
  title: string;
  revisionId: string;
  revisionNumber: number;
  storageKey: string;
  sha256: string;
  publishedSeq: number;
  access: string;
};
type RouteRevision = SnapshotRecord & { id: string; revision: number };
type RouteOperation = OperationRecord & { id: string };

type WorldOptions = {
  kind?: string;
  access?: string;
  visible?: boolean;
  snapshotAgeMs?: number;
  draft?: { seq: number; scene: Scene };
  user?: string;
};

type Query = Promise<unknown[]> & Record<string, unknown>;

const builder = (results: () => unknown[]) => {
  const chain = (): Query => {
    const methods: Record<string, unknown> = {};
    const query: Query = Object.assign(Promise.resolve().then(results), methods);
    for (const name of [
      "select",
      "from",
      "leftJoin",
      "innerJoin",
      "where",
      "orderBy",
      "limit",
      "for",
      "set",
      "values",
      "returning",
      "insert",
      "update",
      "$dynamic",
    ])
      query[name] = () => query;
    return query;
  };
  return { select: chain, insert: chain, update: chain };
};

function routeWorld(options: WorldOptions = {}) {
  const bytes = new TextEncoder().encode(canonicalScene(PUBLISHED));
  const puts = { failing: false };
  const failures: MemoryDriverOptions = {
    get failPut() {
      return puts.failing ? "conflict" : undefined;
    },
  };
  const { store, driver } = memoryStore(failures);
  const storageKey = newRevisionStorageKey();
  driver.seed(storageKey, bytes);
  const sha256 = digestOf(bytes);
  const revisionId = randomUUID();
  const artifact: RouteArtifact = {
    id: CANVAS_ID,
    ownerId: OWNER_ID,
    kind: options.kind ?? "canvas",
    title: "Home",
    revisionId,
    revisionNumber: 1,
    storageKey,
    sha256,
    publishedSeq: 0,
    access: options.access ?? "owner",
  };
  const revisions: RouteRevision[] = [
    {
      id: revisionId,
      revision: 1,
      artifactId: CANVAS_ID,
      formatVersion: (options.kind ?? "canvas") === "markdown" ? 1 : 2,
      seqFrom: 0,
      seqTo: 0,
      sizeBytes: bytes.length,
      sha256,
      storageKey,
      blockIndex: null,
      createdAt: new Date(Date.now() - (options.snapshotAgeMs ?? 0)),
    },
  ];
  const drafts = new Map<string, DraftRecord>();
  if (options.draft)
    drafts.set(CANVAS_ID, {
      artifactId: CANVAS_ID,
      seq: options.draft.seq,
      formatVersion: 2,
      state: { formatVersion: 2, scene: options.draft.scene },
      updatedByUserId: null,
      updatedAt: new Date(),
    });
  const operations: RouteOperation[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const documents: DocumentStore = {
    readArtifact: async (artifactId: string): Promise<ArtifactDocumentState | null> => {
      if (artifactId !== CANVAS_ID) return null;
      const mine = revisions.filter((revision) => revision.artifactId === artifactId);
      const current = mine.find((revision) => revision.id === artifact.revisionId);
      return {
        artifactId,
        kind: artifact.kind,
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.revisionId,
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
    readDraft: async (artifactId: string) => drafts.get(artifactId) ?? null,
    insertDraftIfAbsent: async (record: DraftRecord) => {
      if (!drafts.has(record.artifactId)) drafts.set(record.artifactId, record);
      return drafts.get(record.artifactId) as DraftRecord;
    },
    readOperation: async (artifactId: string, idempotencyKey: string) =>
      operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null,
    readSnapshotAtOrBefore: async (artifactId: string, seq: number) => {
      const row = revisions
        .filter((revision) => revision.artifactId === artifactId && revision.seqTo <= seq)
        .sort((left, right) => right.seqTo - left.seqTo || right.revision - left.revision)[0];
      return row
        ? { seqTo: row.seqTo, storageKey: row.storageKey, sha256: row.sha256, formatVersion: row.formatVersion }
        : null;
    },
    readAppliedOperations: async (artifactId: string, afterSeq: number, toSeq: number) =>
      operations
        .filter((row) => row.artifactId === artifactId && row.result === "applied")
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((left, right) => left.seq - right.seq),
    commitOperation: (input) =>
      serial(async () => {
        if (operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey))
          return { committed: false };
        if (
          input.draft &&
          operations.some(
            (row) =>
              row.artifactId === input.operation.artifactId &&
              row.result === "applied" &&
              row.seq === input.operation.seq,
          )
        )
          return { committed: false };
        operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        if (input.draft) drafts.set(input.draft.artifactId, input.draft);
        return { committed: true };
      }),
    commitSnapshot: (input) =>
      serial(async () => {
        if (artifact.publishedSeq !== input.expectedPublishedSeq)
          return { committed: false, revisionId: null, revisionNumber: null };
        if ((drafts.get(input.revision.artifactId)?.seq ?? artifact.publishedSeq) !== input.expectedDraftSeq)
          return { committed: false, revisionId: null, revisionNumber: null };
        if (input.operation) {
          if (operations.some((row) => row.idempotencyKey === input.operation?.idempotencyKey))
            return { committed: false, revisionId: null, revisionNumber: null };
          operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        }
        const revisionNumber = revisions.filter((row) => row.artifactId === input.revision.artifactId).length + 1;
        const id = randomUUID();
        revisions.push({ ...input.revision, id, revision: revisionNumber });
        artifact.publishedSeq = input.revision.seqTo;
        artifact.revisionId = id;
        artifact.revisionNumber = revisionNumber;
        if (input.draft) drafts.set(input.draft.artifactId, input.draft);
        return { committed: true, revisionId: id, revisionNumber };
      }),
  };
  const queued = (results: unknown[][]) => {
    let index = 0;
    return builder(() => results[index++] ?? []);
  };
  const database = (results?: unknown[][]) => {
    const rows = results ?? [options.visible === false ? [] : [artifact]];
    const db: Record<string, unknown> = queued(rows);
    db.transaction = async (run: (tx: unknown) => Promise<unknown>) =>
      run(queued([[{ currentRevisionId: artifact.revisionId, deletedAt: null }], [], [{ id: artifact.id }]]));
    return { db } as unknown as Database;
  };
  const draftScene = (): Scene | null => {
    const record = drafts.get(CANVAS_ID);
    return record ? (record.state as { scene: Scene }).scene : null;
  };
  return {
    artifact,
    revisions,
    drafts,
    operations,
    documents,
    database,
    driver,
    store,
    puts,
    draftScene,
    user: options.user ?? OWNER_ID,
  };
}

type World = ReturnType<typeof routeWorld>;

const storedBytes = (world: World, key: string): string => {
  const stored = world.driver.objects.get(key);
  assert.ok(stored, "the published object exists");
  return new TextDecoder().decode(stored.bytes);
};

const sessionFor = (userId: string) =>
  ({ api: { getSession: async () => ({ user: { id: userId } }) } }) as unknown as EditingOptions["auth"];

const headers = { origin: DASHBOARD_ORIGIN, "content-type": "application/json" };

const appOf = (world: World, options: Partial<EditingOptions> = {}) =>
  createSceneApp({
    database: world.database(),
    auth: sessionFor(world.user),
    store: world.store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
    ...options,
  });

const read = (world: World, options: Partial<EditingOptions> = {}, extra: Record<string, string> = {}) =>
  appOf(world, options).request(`/api/artifacts/${CANVAS_ID}/scene`, {
    method: "GET",
    headers: { origin: DASHBOARD_ORIGIN, ...extra },
  });

const save = (world: World, body: unknown, options: Partial<EditingOptions> = {}, extra: Record<string, string> = {}) =>
  appOf(world, options).request(`/api/artifacts/${CANVAS_ID}/scene`, {
    method: "PUT",
    headers: { ...headers, ...extra },
    body: JSON.stringify(body),
  });

const bodyOf = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>;

const editorDocument = (scene: Scene): Scene =>
  ({ ...(scene as unknown as Record<string, unknown>), formatVersion: SCENE_FORMAT_VERSION }) as unknown as Scene;

test("a GET on a canvas with no draft returns the published scene and its sequences", async () => {
  const world = routeWorld();
  const response = await read(world);
  assert.equal(response.status, 200);
  const body = await bodyOf(response);
  assert.deepEqual(Object.keys(body).sort(), ["artifactId", "kind", "publishedSeq", "revisionId", "scene", "seq"]);
  assert.deepEqual(
    [body.kind, body.artifactId, body.revisionId, body.seq, body.publishedSeq],
    ["canvas", CANVAS_ID, world.artifact.revisionId, 0, 0],
    "the published pointer is the sequence a client sends back",
  );
  assert.deepEqual(body.scene, editorDocument(PUBLISHED), "the scene is materialised from the published snapshot");
  assert.deepEqual(sceneDraftResponseSchema.parse(body), body, "the read matches the wire contract");
  assert.equal(world.operations.length, 0, "a read appends no operation row");
  const draft = world.drafts.get(CANVAS_ID);
  assert.equal(draft?.seq, 0, "a read with no draft materialises one at the published sequence");
  assert.deepEqual(world.draftScene(), PUBLISHED);
});

test("a GET on a canvas with a draft returns the draft scene and the draft sequence", async () => {
  const world = routeWorld({ draft: { seq: 3, scene: DRAFTED } });
  const response = await read(world);
  assert.equal(response.status, 200);
  const body = await bodyOf(response);
  assert.deepEqual([body.seq, body.publishedSeq], [3, 0], "the draft sequence is what the editor must send back");
  assert.deepEqual(body.scene, editorDocument(DRAFTED), "the read follows the draft, not the published snapshot");
  assert.equal(body.revisionId, world.artifact.revisionId, "the revision is still the published one");
  assert.deepEqual(world.drafts.size, 1, "a read over an existing draft writes nothing");
});

test("a PUT with the right sequence applies and answers the new sequence", async () => {
  const world = routeWorld();
  const response = await save(world, { scene: RETITLED, expectedSeq: 0 });
  assert.equal(response.status, 200);
  const body = await bodyOf(response);
  assert.deepEqual(Object.keys(body).sort(), [
    "applied",
    "artifactId",
    "frozen",
    "publish",
    "publishFailure",
    "publishedSeq",
    "revisionId",
    "seq",
  ]);
  assert.deepEqual(
    [body.seq, body.publishedSeq, body.frozen, body.applied, body.revisionId],
    [1, 0, false, 1, world.artifact.revisionId],
    "an unfrozen save reports the draft sequence and keeps the published revision",
  );
  assert.equal(body.publish, "pending", "a stored draft with no snapshot yet is pending, not failed");
  assert.deepEqual(savedSceneSchema.parse(body), body, "the save matches the wire contract");
  assert.deepEqual(world.draftScene(), RETITLED);
  const again = await save(world, { scene: RETITLED, expectedSeq: 1 });
  assert.equal(again.status, 200);
  const repeated = await bodyOf(again);
  assert.deepEqual([repeated.seq, repeated.applied], [1, 0], "a save that changes nothing moves nothing");
  assert.equal(world.operations.length, 1, "a save that changes nothing appends no row");
});

const lockedScene = (x: number, locked = true): Scene =>
  ({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [{ id: "f1", name: "Home", x, y: 20, w: 300, h: 200, nodes: [rect("n1", 10, 10)], locked, page: "page-1" }],
  }) as unknown as Scene;

test("a canvas save that moves or deletes a locked artboard is refused with frame_locked and writes nothing", async () => {
  const locked = lockedScene(40);
  const world = routeWorld({ draft: { seq: 0, scene: locked } });
  const refused = [
    lockedScene(140),
    { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [] } as unknown as Scene,
  ];
  for (const scene of refused) {
    const response = await save(world, { scene, expectedSeq: 0 });
    assert.equal(response.status, 409);
    const body = await bodyOf(response);
    assert.equal(body.error, "operation_rejected");
    assert.equal(body.reason, "frame_locked");
    assert.deepEqual(world.draftScene(), locked, "a refused save leaves the draft untouched");
    assert.equal(
      world.operations.filter((row) => row.result === "applied").length,
      0,
      "a refused save applies no operation",
    );
  }
  const released = await save(world, { scene: lockedScene(40, false), expectedSeq: 0 });
  assert.equal(released.status, 200, "unlocking the artboard is accepted on its own");
  const moved = await save(world, { scene: lockedScene(140, false), expectedSeq: 1 });
  assert.equal(moved.status, 200, "moving it after unlocking is accepted");
  assert.equal((world.draftScene()?.frames[0] as { x?: number } | undefined)?.x, 140);
});

test("a canvas save that changes locked text, style, page or html is refused with frame_locked", async () => {
  const lockedTextScene = (options: { text?: string; fontSize?: number; page?: string } = {}): Scene =>
    ({
      formatVersion: 2,
      pages: [
        { id: "page-1", name: "Page 1" },
        { id: "page-2", name: "Page 2" },
      ],
      frames: [
        {
          id: "f1",
          name: "Home",
          x: 40,
          y: 20,
          w: 300,
          h: 200,
          locked: true,
          page: options.page ?? "page-1",
          nodes: [
            rect("n1", 10, 10),
            {
              id: "t1",
              type: "text",
              x: 50,
              y: 10,
              w: 100,
              h: 20,
              text: options.text ?? "Hello",
              style: { fontSize: options.fontSize ?? 16 },
            },
          ],
        },
      ],
    }) as unknown as Scene;
  const locked = lockedTextScene();
  const world = routeWorld({ draft: { seq: 0, scene: locked } });
  for (const scene of [
    lockedTextScene({ text: "Changed" }),
    lockedTextScene({ fontSize: 18 }),
    lockedTextScene({ page: "page-2" }),
  ]) {
    const response = await save(world, { scene, expectedSeq: 0 });
    assert.equal(response.status, 409);
    const body = await bodyOf(response);
    assert.equal(body.error, "operation_rejected");
    assert.equal(body.reason, "frame_locked");
    assert.deepEqual(world.draftScene(), locked, "a refused save leaves the draft untouched");
  }
  const lockedHtml = (html: string): Scene =>
    ({
      formatVersion: 2,
      pages: [{ id: "page-1", name: "Page 1" }],
      frames: [
        {
          id: "a",
          name: "Board",
          x: 0,
          y: 0,
          w: 390,
          h: 640,
          locked: true,
          page: "page-1",
          html,
          mode: "fixed",
        },
      ],
    }) as unknown as Scene;
  const originalHtml = "<!doctype html><html><head><title>Home</title></head><body><p>Home</p></body></html>";
  const changedHtml = "<!doctype html><html><head><title>Home</title></head><body><p>Changed</p></body></html>";
  const artboardWorld = routeWorld({ draft: { seq: 0, scene: lockedHtml(originalHtml) } });
  const refusedHtml = await save(artboardWorld, { scene: lockedHtml(changedHtml), expectedSeq: 0 });
  assert.equal(refusedHtml.status, 409);
  const htmlBody = await bodyOf(refusedHtml);
  assert.deepEqual([htmlBody.error, htmlBody.reason], ["operation_rejected", "frame_locked"]);
  assert.equal(
    (artboardWorld.draftScene() as unknown as { frames: { html?: string }[] }).frames[0]?.html,
    originalHtml,
  );
});

test("a PUT that changes one node's position appends one move and no snapshot", async () => {
  const world = routeWorld();
  const response = await save(world, { scene: DRAGGED, expectedSeq: 0 });
  assert.equal(response.status, 200);
  assert.equal(world.operations.length, 1, "a drag is one operation row");
  const row = world.operations[0];
  assert.equal(row?.authorKind, "person", "the editor writes as a person");
  assert.equal(row?.authorId, OWNER_ID);
  assert.deepEqual(
    row?.ops,
    [{ op: "move_node", id: "n1", x: 120, y: 60 }],
    "the row carries the difference, not the scene",
  );
  assert.equal(world.revisions.length, 1, "a drag writes no snapshot");
  assert.equal(world.driver.objects.size, 1, "a drag stores no object");
  assert.deepEqual(world.draftScene(), DRAGGED);
  const after = await bodyOf(await read(world));
  assert.deepEqual([after.seq, after.publishedSeq], [1, 0]);
  assert.deepEqual(after.scene, editorDocument(DRAGGED), "the next read serves the dragged scene");
});

test("a stale sequence refuses with concurrent_edit and the current sequence, and changes nothing", async () => {
  const world = routeWorld();
  assert.equal((await save(world, { scene: DRAFTED, expectedSeq: 0 })).status, 200);
  const response = await save(world, { scene: DRAGGED, expectedSeq: 0 });
  assert.equal(response.status, 409);
  assert.deepEqual(await bodyOf(response), {
    error: "concurrent_edit",
    currentSeq: 1,
    currentRevisionId: world.artifact.revisionId,
  });
  assert.equal(world.operations.length, 1, "a refused save appends no row");
  assert.equal(world.revisions.length, 1, "a refused save writes no snapshot");
  assert.equal(world.driver.objects.size, 1, "a refused save stores no object");
  assert.deepEqual(world.draftScene(), DRAFTED, "the accepted scene survives the refusal");
  const retry = await save(world, { scene: DRAGGED, expectedSeq: 1 });
  assert.equal(retry.status, 200, "the same scene lands once the client catches up");
  assert.deepEqual(world.draftScene(), DRAGGED);
  assert.equal(world.operations.length, 2);
});

test("a missing sequence refuses with sequence_required and writes nothing", async () => {
  const world = routeWorld();
  const clean = await save(world, { scene: DRAFTED });
  assert.equal(clean.status, 409);
  assert.deepEqual(await bodyOf(clean), {
    error: "sequence_required",
    currentSeq: 0,
    currentRevisionId: world.artifact.revisionId,
  });
  assert.equal((await save(world, { scene: DRAFTED, expectedSeq: 0 })).status, 200);
  const pending = await save(world, { scene: DRAGGED });
  assert.equal(pending.status, 409);
  assert.deepEqual(await bodyOf(pending), {
    error: "sequence_required",
    currentSeq: 1,
    currentRevisionId: world.artifact.revisionId,
  });
  assert.equal(world.operations.length, 1, "neither refusal appends an operation row");
  assert.deepEqual(world.draftScene(), DRAFTED, "neither refusal moves the draft");
});

test("a PUT that crosses the freeze threshold reports the new revision id", async () => {
  const world = routeWorld({ snapshotAgeMs: FREEZE_INTERVAL_MS + 60_000 });
  const publishedBefore = world.artifact.revisionId;
  const response = await save(world, { scene: DRAGGED, expectedSeq: 0 });
  assert.equal(response.status, 200);
  const body = await bodyOf(response);
  assert.deepEqual(
    [body.seq, body.publishedSeq, body.frozen],
    [1, 1, true],
    "the frozen save reports the published sequence",
  );
  assert.notEqual(body.revisionId, publishedBefore, "the frozen save reports the new revision");
  assert.equal(body.revisionId, world.revisions[1]?.id);
  assert.equal(world.revisions.length, 2, "the freeze writes exactly one snapshot");
  assert.equal(world.driver.objects.size, 2, "the snapshot is its own object");
  assert.equal(
    storedBytes(world, (world.revisions[1] as { storageKey: string }).storageKey),
    canonicalScene(DRAGGED),
    "the snapshot publishes the scene the editor asked for",
  );
});

test("a markdown artifact refuses with wrong_kind on both routes", async () => {
  const world = routeWorld({ kind: "doc" });
  const readResponse = await read(world);
  assert.deepEqual([readResponse.status, await bodyOf(readResponse)], [409, { error: "wrong_kind" }]);
  const saveResponse = await save(world, { scene: DRAFTED, expectedSeq: 0 });
  assert.deepEqual([saveResponse.status, await bodyOf(saveResponse)], [409, { error: "wrong_kind" }]);
  assert.equal(world.operations.length, 0);
  assert.equal(world.drafts.size, 0, "neither refusal opens a draft");
  assert.equal(world.driver.objects.size, 1);
});

test("a deck opens the same scene draft and saves through the same route", async () => {
  const world = routeWorld({ kind: "deck" });
  const response = await read(world);
  assert.equal(response.status, 200, "the deck route is the scene route");
  const body = await bodyOf(response);
  assert.deepEqual([body.seq, body.publishedSeq], [0, 0]);
  assert.deepEqual(body.scene, editorDocument(PUBLISHED), "the deck's slides are the published scene");
  assert.equal(world.drafts.size, 1, "reading a deck materialises its draft");
  const saved = await save(world, { scene: DRAGGED, expectedSeq: 0 });
  assert.equal(saved.status, 200);
  assert.deepEqual(await bodyOf(saved), {
    artifactId: CANVAS_ID,
    seq: 1,
    publishedSeq: 0,
    frozen: false,
    publish: "pending",
    publishFailure: null,
    applied: 1,
    revisionId: world.artifact.revisionId,
  });
  assert.deepEqual(world.operations[0]?.ops, [{ op: "move_node", id: "n1", x: 120, y: 60 }]);
  assert.deepEqual(world.draftScene(), DRAGGED, "the deck draft holds the slide the editor saved");
});

test("a deck restore applies one replace_scene and publishes it", async () => {
  const world = routeWorld({ kind: "deck" });
  const restored = await restoreDocument({
    store: world.documents,
    artifactStore: world.store,
    artifactId: CANVAS_ID,
    authorKind: "person",
    authorId: OWNER_ID,
    idempotencyKey: "restore-deck",
    scene: REORDERED,
  });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  if (!restored.ok) return;
  assert.equal(world.operations.length, 1, "a restore appends exactly one operation row");
  assert.deepEqual(
    world.operations[0]?.ops,
    [{ op: "replace_scene", scene: REORDERED }],
    "the deck restore is one replace_scene, never a text replacement",
  );
  assert.equal(world.revisions.length, 2, "a restore publishes exactly one snapshot");
  assert.equal(world.artifact.publishedSeq, restored.value.seq, "the restore publishes the deck it restored");
  assert.equal(
    storedBytes(world, (world.revisions[1] as { storageKey: string }).storageKey),
    canonicalScene(REORDERED),
    "the published bytes are the restored deck",
  );
  assert.deepEqual(world.draftScene(), REORDERED);
});

test("restoring a legacy scene with incomplete html keeps its bytes exact without strict completeness", async () => {
  for (const html of ["<!doctype html><html><body><h1>Hola</h1><p>Texto", "<!doctype html><html><head><style>body{"]) {
    const world = routeWorld({ kind: "deck" });
    const legacy: SceneV2 = {
      formatVersion: 2,
      pages: [{ id: "page-1", name: "Page 1" }],
      frames: [
        {
          id: "legacy",
          name: "Legacy",
          x: 0,
          y: 0,
          w: 390,
          h: 640,
          html,
          mode: "fixed" as const,
          page: "page-1",
        },
      ],
    };
    const restored = await restoreDocument({
      store: world.documents,
      artifactStore: world.store,
      artifactId: CANVAS_ID,
      authorKind: "person",
      authorId: OWNER_ID,
      idempotencyKey: `restore-legacy-${html.length}`,
      scene: legacy,
    });
    assert.equal(restored.ok, true, JSON.stringify(restored));
    if (!restored.ok) continue;
    assert.equal(world.revisions.length, 2);
    const stored = storedBytes(world, (world.revisions[1] as { storageKey: string }).storageKey);
    assert.equal(stored, canonicalScene(legacy));
    const restoredDraft = world.draftScene();
    assert.ok(restoredDraft);
    assert.equal(
      (restoredDraft.frames[0] as { html?: string } | undefined)?.html,
      html,
      "the restored draft keeps the legacy html exact",
    );
  }
});

test("revision restore refuses legacy text rewinds instead of touching a Doc", async () => {
  const world = routeWorld({ kind: "doc" });
  const restored = await restoreDocument({
    store: world.documents,
    artifactStore: world.store,
    artifactId: CANVAS_ID,
    authorKind: "person",
    authorId: OWNER_ID,
    idempotencyKey: "restore-markdown",
    text: "# Rewound\n",
  });
  assert.equal(restored.ok, false);
  if (!restored.ok) assert.equal(restored.reason, "version_mismatch");
  assert.equal(world.operations.length, 0);
  assert.equal(world.revisions.length, 1);
});

test("a caller without the editor grant refuses with forbidden on both routes", async () => {
  const world = routeWorld({ access: "viewer" });
  const readResponse = await read(world);
  assert.deepEqual([readResponse.status, await bodyOf(readResponse)], [403, { error: "forbidden" }]);
  const saveResponse = await save(world, { scene: DRAFTED, expectedSeq: 0 });
  assert.deepEqual([saveResponse.status, await bodyOf(saveResponse)], [403, { error: "forbidden" }]);
  assert.equal(world.operations.length, 0);
  assert.equal(world.drafts.size, 0);
  assert.equal(world.driver.objects.size, 1);
});

test("a reader cannot change the design system: the save refuses and writes nothing", async () => {
  const world = routeWorld({ access: "viewer" });
  const designed = {
    ...DRAFTED,
    system: { tokens: [{ id: "primary", kind: "color", name: "Primary", value: "#ff6a2b" }], components: [] },
  };
  const response = await save(world, { scene: designed, expectedSeq: 0 });
  assert.deepEqual([response.status, await bodyOf(response)], [403, { error: "forbidden" }]);
  assert.equal(world.operations.length, 0);
  assert.equal(world.drafts.size, 0);
});

test("an editor saves a design system and the next read serves it with its tokens", async () => {
  const world = routeWorld({ draft: { seq: 1, scene: DRAFTED } });
  const designed = {
    ...DRAFTED,
    system: {
      tokens: [{ id: "primary", kind: "color", name: "Primary", value: "#ff6a2b" }],
      components: [{ id: "card", name: "Card", entries: [{ selector: "#n2", textHint: "" }] }],
    },
  };
  const saved = await save(world, { scene: designed, expectedSeq: 1 });
  assert.equal(saved.status, 200, JSON.stringify(await bodyOf(saved.clone())));
  assert.equal(world.operations.length, 1);
  assert.equal((world.operations[0]?.ops as { op: string }[] | undefined)?.[0]?.op, "replace_scene");
  const draft = await read(world);
  const body = await bodyOf(draft);
  assert.deepEqual((body.scene as { system?: unknown }).system, designed.system);
});

test("another owner's canvas is not found on either route", async () => {
  const world = routeWorld({ access: "none", visible: false, user: STRANGER_ID });
  const readResponse = await read(world);
  assert.deepEqual([readResponse.status, await bodyOf(readResponse)], [404, { error: "not_found" }]);
  const saveResponse = await save(world, { scene: DRAFTED, expectedSeq: 0 });
  assert.deepEqual([saveResponse.status, await bodyOf(saveResponse)], [404, { error: "not_found" }]);
  assert.equal(world.operations.length, 0);
  assert.equal(world.drafts.size, 0);
});

test("an anonymous caller refuses with unauthorized on both routes", async () => {
  const world = routeWorld();
  const anonymous = { api: { getSession: async () => null } } as unknown as EditingOptions["auth"];
  assert.equal((await read(world, { auth: anonymous })).status, 401);
  assert.equal((await save(world, { scene: DRAFTED, expectedSeq: 0 }, { auth: anonymous })).status, 401);
  assert.equal(world.operations.length, 0);
});

test("the scene PUT keeps the origin and JSON guards the document save has", async () => {
  const world = routeWorld();
  const wrongOrigin = await save(world, { scene: DRAFTED, expectedSeq: 0 }, {}, { origin: "https://evil.example" });
  assert.deepEqual([wrongOrigin.status, await bodyOf(wrongOrigin)], [403, { error: "origin_not_allowed" }]);
  const wrongType = await save(world, { scene: DRAFTED, expectedSeq: 0 }, {}, { "content-type": "text/plain" });
  assert.deepEqual([wrongType.status, await bodyOf(wrongType)], [415, { error: "json_content_type_required" }]);
  assert.equal(world.operations.length, 0, "a refused save appends no row");
  assert.equal(world.drafts.size, 0, "a refused save opens no draft");
});

test("an oversize scene refuses with too_large and writes nothing", async () => {
  const world = routeWorld();
  const response = await save(world, { scene: DRAFTED, expectedSeq: 0 }, { maxArtifactBytes: 16 });
  assert.deepEqual([response.status, await bodyOf(response)], [413, { error: "too_large", maxBytes: 16 }]);
  assert.equal(world.operations.length, 0);
  assert.equal(world.drafts.size, 0);
});

test("an invalid scene keeps the operation_rejected vocabulary and writes nothing", async () => {
  const world = routeWorld();
  const outside = {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "f1",
        name: "Home",
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        page: "page-1",
        nodes: [rect("n1", 10, 10), rect("n1", 20, 20)],
      },
    ],
  };
  const response = await save(world, { scene: outside, expectedSeq: 0 });
  assert.equal(response.status, 409);
  assert.deepEqual(await bodyOf(response), {
    error: "operation_rejected",
    kind: "validation",
    reason: "duplicate_id",
    path: "frames[0].nodes[1].id",
  });
  assert.equal(world.operations.length, 0, "an invalid scene appends no row");
  assert.equal(world.revisions.length, 1, "an invalid scene writes no snapshot");
});

test("a reordering stays one reorder operation instead of a whole replacement", async () => {
  const world = routeWorld();
  const response = await save(world, { scene: REORDERED, expectedSeq: 0 });
  assert.equal(response.status, 200);
  const body = await bodyOf(response);
  assert.equal(body.applied, 1);
  assert.deepEqual(
    world.operations[0]?.ops,
    [{ op: "reorder_node", id: "n2", index: 0 }],
    "a pure reordering is expressed as a reorder, so the scene is never replaced whole",
  );
  assert.deepEqual(world.draftScene(), REORDERED);
});

test("the replay check keeps an expressible difference out of the fallback", async () => {
  const world = routeWorld();
  const renamed = sceneOf([rect("n1", 10, 10), label("n2", 10, 60), rect("n3", 60, 10)]);
  assert.equal((await save(world, { scene: renamed, expectedSeq: 0 })).status, 200);
  assert.deepEqual(
    world.operations[0]?.ops,
    [{ op: "add_node", frameId: "f1", node: rect("n3", 60, 10) }],
    "an addition stays one add_node instead of a whole-scene replacement",
  );
  const removed = sceneOf([rect("n1", 10, 10)]);
  assert.equal((await save(world, { scene: removed, expectedSeq: 1 })).status, 200);
  assert.deepEqual(
    world.operations[1]?.ops,
    [
      { op: "remove_node", id: "n2" },
      { op: "remove_node", id: "n3" },
    ],
    "removals stay id-addressed",
  );
});

test("an untidy scene body keeps the refusal vocabulary the wire already knows", async () => {
  const world = routeWorld();
  const missing = await save(world, { expectedSeq: 0 });
  assert.deepEqual([missing.status, await bodyOf(missing)], [400, { error: "scene_required" }]);
  const notAnObject = await save(world, { scene: "not a scene", expectedSeq: 0 });
  assert.deepEqual([notAnObject.status, await bodyOf(notAnObject)], [400, { error: "scene_required" }]);
  const badSequence = await save(world, { scene: DRAFTED, expectedSeq: -1 });
  assert.deepEqual([badSequence.status, await bodyOf(badSequence)], [400, { error: "expected_seq_invalid" }]);
  assert.equal(world.operations.length, 0);
  assert.equal(world.drafts.size, 0);
});

test("the wire contract names the scene envelope and refuses a body without one", () => {
  assert.equal(saveSceneRequestSchema.safeParse({ scene: DRAFTED }).success, true);
  assert.equal(saveSceneRequestSchema.safeParse({ scene: DRAFTED, expectedSeq: 0 }).success, true);
  assert.equal(saveSceneRequestSchema.safeParse({ expectedSeq: 0 }).success, false, "the scene is required");
  assert.equal(saveSceneRequestSchema.safeParse({ scene: "x" }).success, false, "a scene is an object");
  assert.equal(saveSceneRequestSchema.safeParse({ scene: DRAFTED, expectedSeq: -1 }).success, false);
  assert.equal(saveSceneRequestSchema.safeParse({ scene: DRAFTED, expectedSeq: 1.5 }).success, false);
});

const SOURCE_ARTIFACT = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const SOURCE_REVISION = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";

const sourcedScene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [
      {
        id: "f1",
        name: "Home",
        x: 40,
        y: 20,
        w: 390,
        h: 640,
        nodes: [],
        source: { artifactId: SOURCE_ARTIFACT, revisionId: SOURCE_REVISION, mode: "fixed" },
      },
    ],
  }) as unknown as Scene;

const pickPath = (frameId: string) => `/api/artifacts/${CANVAS_ID}/frames/${frameId}/pick`;

const pick = (world: World, frameId: string, options: Partial<EditingOptions> = {}) =>
  appOf(world, options).request(pickPath(frameId), { method: "GET", headers: { origin: DASHBOARD_ORIGIN } });

test("the pick endpoint refuses a frame that is not there and a frame without an artboard", async () => {
  const world = routeWorld({ draft: { seq: 0, scene: PUBLISHED } });
  const missing = await pick(world, "nope");
  assert.deepEqual([missing.status, await bodyOf(missing)], [404, { error: "unknown_frame" }]);
  const note = await pick(world, "f1");
  assert.deepEqual([note.status, await bodyOf(note)], [409, { error: "not_an_artboard" }]);
  assert.equal(world.operations.length, 0, "picking never writes the document");
});

test("the pick endpoint is closed to anyone who is not the editor or cannot see the design", async () => {
  const world = routeWorld({ draft: { seq: 0, scene: sourcedScene() } });
  const anonymous = { api: { getSession: async () => null } } as unknown as EditingOptions["auth"];
  assert.equal((await pick(world, "f1", { auth: anonymous })).status, 401);
  const stranger = routeWorld({
    access: "none",
    visible: false,
    user: STRANGER_ID,
    draft: { seq: 0, scene: sourcedScene() },
  });
  const refused = await pick(stranger, "f1");
  assert.deepEqual([refused.status, await bodyOf(refused)], [404, { error: "not_found" }]);
  assert.equal(stranger.operations.length, 0);
});

test("an editor creates an inline artboard and rewrites its html without losing it", async () => {
  const world = routeWorld({ draft: { seq: 3, scene: DRAFTED } });
  const opened = await read(world);
  const first = (await bodyOf(opened)).scene as { frames: Record<string, unknown>[] } & Record<string, unknown>;
  const htmlFrame = {
    id: "html-a",
    name: "Artboard",
    x: 0,
    y: 300,
    w: 390,
    h: 640,
    html: "<!doctype html><html><body><h1>One</h1></body></html>",
    mode: "fluid",
  };
  const created = await save(world, { scene: { ...first, frames: [...first.frames, htmlFrame] }, expectedSeq: 3 });
  assert.equal(created.status, 200, await created.text());
  const storedOnce = world.draftScene() as { formatVersion: number; frames: Record<string, unknown>[] };
  assert.equal(storedOnce.formatVersion, 2);
  const artboard = storedOnce.frames.find((frame) => frame.id === "html-a");
  assert.equal(artboard?.html, htmlFrame.html);
  assert.equal(artboard?.mode, "fluid");

  const reopened = await read(world);
  const second = (await bodyOf(reopened)).scene as { frames: Record<string, unknown>[] } & Record<string, unknown>;
  const renamed = second.frames.map((frame) =>
    frame.id === "html-a"
      ? { ...frame, html: "<!doctype html><html><body><h1>Two</h1></body></html>", mode: "fixed" }
      : frame,
  );
  const saved = await save(world, { scene: { ...second, frames: renamed }, expectedSeq: 4 });
  assert.equal(saved.status, 200, await saved.text());
  const storedTwice = world.draftScene() as { frames: Record<string, unknown>[] };
  const rewritten = storedTwice.frames.find((frame) => frame.id === "html-a");
  assert.equal(rewritten?.html, "<!doctype html><html><body><h1>Two</h1></body></html>");
  assert.equal(rewritten?.mode, "fixed");
  assert.equal(rewritten?.source, undefined, "a stored inline artboard carries no external source");
});

const inlineScene = (): Scene =>
  ({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page" }],
    frames: [
      {
        id: "html-a",
        name: "Artboard",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        html: "<!doctype html><html><body><h1>One</h1></body></html>",
        mode: "fluid",
        page: "page-1",
      },
    ],
  }) as unknown as Scene;

test("the editor pick still reads the draft when the published revision differs", async () => {
  const world = routeWorld({ draft: { seq: 1, scene: inlineScene() } });
  const draftPick = await pick(world, "html-a");
  const draftText = await draftPick.text();
  assert.equal(draftPick.status, 200, draftText);
  assert.match(draftText, /<h1>One<\/h1>/);
  const publishedPick = await appOf(world).request(`/api/artifacts/${CANVAS_ID}/published/frames/html-a/pick`, {
    method: "GET",
    headers: { origin: DASHBOARD_ORIGIN },
  });
  const publishedBody = await bodyOf(publishedPick);
  assert.equal(publishedPick.status, 404, "the published revision has no such artboard");
  assert.deepEqual(publishedBody, { error: "unknown_frame" });
  assert.equal(JSON.stringify(publishedBody).includes("<h1>One</h1>"), false);
});

test("the pick endpoint serves an artboard whose html lives in the scene", async () => {
  const world = routeWorld({ draft: { seq: 0, scene: inlineScene() } });
  const response = await pick(world, "html-a");
  assert.equal(response.status, 200);
  const payload = await bodyOf(response);
  assert.equal(payload.frameId, "html-a");
  assert.equal(payload.revisionId, null);
  assert.match(String(payload.htmlSha256), /^[0-9a-f]{64}$/);
  assert.equal(typeof payload.nonce, "string");
  assert.match(String(payload.html), /<h1>One<\/h1>/);
  assert.equal(String(payload.html).includes("allow-same-origin"), false);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(world.operations.length, 0, "rendering a pick never writes the document");
});

test("the editor loads a v2 draft through the scene client and a move keeps its HTML", async () => {
  const world = routeWorld({ draft: { seq: 0, scene: inlineScene() } });
  const opened = await read(world);
  assert.equal(opened.status, 200);
  const draft = parseSceneDraft(await bodyOf(opened));
  assert.notEqual(draft, null, "the client accepts the editor projection");
  const frame = draft?.scene.frames[0] as { source?: unknown; nodes?: unknown[]; html?: string; htmlDigest?: string };
  assert.equal(frame.source, undefined, "the draft never invents a revision slot for an inline artboard");
  assert.equal(frame.html, "<!doctype html><html><body><h1>One</h1></body></html>");
  assert.match(sceneArtboardDigest(String(frame.html)), /^[0-9a-f]{64}$/);
  assert.equal(frame.nodes, undefined, "an artboard carries html, never nodes");
  const placements = draft?.scene.frames.map((entry) => ({ frameId: entry.id, x: entry.x, y: entry.y })) ?? [];
  const moved = moveFrame(draft!.scene, placements, "html-a", 48, 24);
  const saved = await save(world, { scene: moved, expectedSeq: draft!.seq });
  assert.equal(saved.status, 200);
  const reopened = parseSceneDraft(await bodyOf(await read(world)));
  assert.equal(reopened?.scene.frames[0]?.x, 48);
  assert.equal(reopened?.scene.frames[0]?.y, 24);
  assert.equal(
    (reopened?.scene.frames[0] as { html?: string } | undefined)?.html,
    frame.html,
    "a move keeps the html of the artboard it moved",
  );
  const stored = world.draftScene() as unknown as { frames: { html?: string; x: number }[] };
  assert.equal(stored.frames[0]?.html, "<!doctype html><html><body><h1>One</h1></body></html>");
  assert.equal(stored.frames[0]?.x, 48);
});

const AGED_SNAPSHOT = FREEZE_INTERVAL_MS + 1;

test("a save whose snapshot write fails answers 200 with the confirmed sequence and a failed publish", async () => {
  const world = routeWorld({ snapshotAgeMs: AGED_SNAPSHOT });
  world.puts.failing = true;
  const response = await save(world, { scene: RETITLED, expectedSeq: 0, requestId: "save-00000001" });
  assert.equal(response.status, 200, "the draft was stored, so the save is not an error");
  const body = await bodyOf(response);
  assert.deepEqual(
    [body.seq, body.publishedSeq, body.publish, body.frozen, body.applied],
    [1, 0, "failed", false, 1],
    "the confirmed sequence and the failed publish are both reported",
  );
  assert.equal(body.revisionId, world.artifact.revisionId, "the previous published revision stays published");
  assert.deepEqual(savedSceneSchema.parse(body), body, "the failed publish matches the wire contract");
  assert.deepEqual(world.draftScene(), RETITLED, "the draft is stored");
  assert.equal(world.revisions.length, 1, "no revision describes the failed publish");
  assert.equal(world.operations.length, 1);
});

test("retrying the same requestId publishes the stored draft without a false conflict or a duplicate", async () => {
  const world = routeWorld({ snapshotAgeMs: AGED_SNAPSHOT });
  world.puts.failing = true;
  const failed = await save(world, { scene: RETITLED, expectedSeq: 0, requestId: "save-00000001" });
  assert.equal(failed.status, 200);
  assert.equal((await bodyOf(failed)).publish, "failed");
  world.puts.failing = false;
  const retried = await save(world, { scene: RETITLED, expectedSeq: 0, requestId: "save-00000001" });
  assert.equal(retried.status, 200, "the same identity is answered instead of a conflict");
  const body = await bodyOf(retried);
  assert.deepEqual(
    [body.seq, body.publishedSeq, body.publish, body.applied],
    [1, 1, "published", 0],
    "the retry publishes what was already stored",
  );
  assert.equal(world.operations.length, 1, "the retry does not duplicate the operation");
  assert.equal(world.revisions.length, 2, "the retry lands the snapshot");
  assert.deepEqual(world.draftScene(), RETITLED, "the stored scene is unchanged");
});

test("a new requestId with a stale sequence stays a real conflict", async () => {
  const world = routeWorld();
  const first = await save(world, { scene: RETITLED, expectedSeq: 0, requestId: "save-00000001" });
  assert.equal(first.status, 200);
  const second = await save(world, { scene: DRAGGED, expectedSeq: 0, requestId: "save-00000002" });
  assert.equal(second.status, 409);
  assert.deepEqual(await bodyOf(second), {
    error: "concurrent_edit",
    currentSeq: 1,
    currentRevisionId: world.artifact.revisionId,
  });
  assert.equal(world.operations.length, 1, "the refused save appends nothing");
  assert.deepEqual(world.draftScene(), RETITLED, "the refused save leaves the draft alone");
});

test("an invalid requestId is refused before anything is written", async () => {
  const world = routeWorld();
  const response = await save(world, { scene: RETITLED, expectedSeq: 0, requestId: "not a valid id" });
  assert.deepEqual([response.status, await bodyOf(response)], [400, { error: "request_id_invalid" }]);
  assert.equal(world.operations.length, 0);
  assert.equal(world.drafts.size, 0);
});

test("an unchanged save reports a pending publication and writes nothing", async () => {
  const world = routeWorld();
  await save(world, { scene: RETITLED, expectedSeq: 0, requestId: "save-00000001" });
  const again = await save(world, { scene: RETITLED, expectedSeq: 1, requestId: "save-00000002" });
  const body = await bodyOf(again);
  assert.deepEqual([body.seq, body.publish, body.applied], [1, "pending", 0]);
  assert.equal(world.operations.length, 1);
});

test("the same requestId with a different scene refuses and writes nothing", async () => {
  const world = routeWorld();
  const first = await save(world, { scene: RETITLED, expectedSeq: 0, requestId: "save-00000001" });
  assert.equal(first.status, 200);
  const reused = await save(world, { scene: DRAGGED, expectedSeq: 1, requestId: "save-00000001" });
  assert.equal(reused.status, 409, "a different payload is not a replay of the stored operation");
  assert.deepEqual(await bodyOf(reused), {
    error: "operation_rejected",
    kind: "operation_rejected",
    reason: "request_payload_mismatch",
    currentSeq: 1,
    currentRevisionId: world.artifact.revisionId,
  });
  assert.deepEqual(world.draftScene(), RETITLED, "the refused save leaves the stored scene alone");
  assert.equal(world.operations.length, 1, "the refused save appends no operation");
});

test("a late replay reports the operation sequence, never another writer's head", async () => {
  const world = routeWorld();
  const mine = await save(world, { scene: RETITLED, expectedSeq: 0, requestId: "save-00000001" });
  assert.equal(mine.status, 200);
  const other = await save(world, { scene: DRAGGED, expectedSeq: 1, requestId: "save-00000002" });
  assert.equal(other.status, 200);
  const reverted = await save(world, { scene: RETITLED, expectedSeq: 2, requestId: "save-00000003" });
  assert.equal(reverted.status, 200, "another writer can return the scene to the same content");
  const replayed = await save(world, { scene: RETITLED, expectedSeq: 1, requestId: "save-00000001" });
  assert.equal(replayed.status, 200);
  const body = await bodyOf(replayed);
  assert.deepEqual(
    [body.seq, body.headSeq],
    [1, 3],
    "the replay reports the sequence of the stored operation and the head separately",
  );
  const after = await save(world, { scene: DRAGGED, expectedSeq: 1, requestId: "save-00000004" });
  assert.equal(after.status, 409, "a client that stayed behind cannot overwrite the newer head");
  assert.deepEqual(world.draftScene(), RETITLED, "the newer head survives the late attempt");
  assert.equal(world.operations.length, 3, "no operation is appended by the late attempt");
});

test("an exact replay after another writer changed the same field is still answered as a replay", async () => {
  const world = routeWorld();
  const mine = await save(world, { scene: RETITLED, expectedSeq: 0, requestId: "save-00000001" });
  assert.equal(mine.status, 200);
  const others = sceneOf([rect("n1", 10, 10), { ...label("n2", 10, 60), text: "Other writer" }]);
  const other = await save(world, { scene: others, expectedSeq: 1 });
  assert.equal(other.status, 200, "another writer changes the same text field");
  const replay = await save(world, { scene: RETITLED, expectedSeq: 1, requestId: "save-00000001" });
  assert.equal(replay.status, 200, "the stored payload is recognised although the head moved");
  const body = await bodyOf(replay);
  assert.deepEqual(
    [body.seq, body.headSeq, body.applied, body.replayed],
    [1, 2, 0, undefined],
    "the replay reports its own sequence and the newer head",
  );
  assert.deepEqual(world.draftScene(), others, "the other writer's change survives the replay");
  assert.equal(world.operations.length, 2, "the replay appends no operation");
  const altered = await save(world, { scene: DRAGGED, expectedSeq: 2, requestId: "save-00000001" });
  assert.equal(altered.status, 409, "a different payload under the same identity still refuses");
  assert.equal((await bodyOf(altered)).reason, "request_payload_mismatch");
  assert.deepEqual(world.draftScene(), others, "the refused payload changes nothing");
  assert.equal(world.operations.length, 2);
});

test("a frame that is not an object in a PUT is refused as a validation error and writes nothing", async () => {
  const world = routeWorld({ draft: { seq: 2, scene: PUBLISHED } });
  for (const broken of [null, "nope", 7]) {
    const response = await save(world, {
      scene: { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [broken] },
      expectedSeq: 2,
    });
    assert.equal(response.status, 409, "an invalid frame is a refusal, never a server error");
    assert.deepEqual(await bodyOf(response), {
      error: "operation_rejected",
      kind: "validation",
      reason: "malformed_scene",
      path: "frames[0]",
    });
    assert.equal(world.drafts.get(CANVAS_ID)?.seq, 2, "the draft sequence did not move");
    assert.deepEqual(world.draftScene(), PUBLISHED, "the stored scene is untouched");
    assert.equal(world.operations.length, 0, "no operation row was appended");
  }
});

test("a move through the route keeps isInteractive and the untouched fields, and appends a move", async () => {
  const draftScene = {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "a1",
        name: "Home",
        x: 40,
        y: 20,
        w: 390,
        h: 640,
        html: "<!doctype html><html><body><h1>Home</h1></body></html>",
        mode: "fluid",
        page: "page-1",
        locked: false,
        isInteractive: true,
        delivery: "approved",
      },
    ],
  } as unknown as Scene;
  const world = routeWorld({ draft: { seq: 3, scene: draftScene } });
  const readBody = await bodyOf(await read(world));
  const scene = readBody.scene as Scene;
  const projected = scene.frames[0] as unknown as Record<string, unknown>;
  const moved = { ...scene, frames: scene.frames.map((frame) => ({ ...frame, x: (frame as { x: number }).x + 16 })) };
  const response = await save(world, { scene: moved, expectedSeq: 3 });
  assert.equal(response.status, 200);
  const saved = await bodyOf(response);
  assert.equal(saved.applied, 1);
  const stored = world.draftScene() as unknown as { frames: Record<string, unknown>[] };
  assert.equal(projected.isInteractive, true, "the projection already carries the flag");
  assert.deepEqual(
    [stored.frames[0]?.isInteractive, stored.frames[0]?.delivery, stored.frames[0]?.x, stored.frames[0]?.mode],
    [true, "approved", 56, "fluid"],
    "the stored artboard keeps what the move did not touch",
  );
  const moveOps = (world.operations[0]?.ops ?? []) as { op: string }[];
  assert.deepEqual(
    moveOps.map((op) => op.op),
    ["update_frame"],
    "the route persists a move, not a whole-scene replacement",
  );
});

test("a send-back with no change does not reactivate stale overrides", async () => {
  const stale = "0".repeat(64);
  const draftScene = {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "a1",
        name: "Home",
        x: 40,
        y: 20,
        w: 390,
        h: 640,
        html: "<!doctype html><html><body><h1>Home</h1></body></html>",
        mode: "fluid",
        page: "page-1",
        overrides: { htmlDigest: stale, entries: [] },
      },
    ],
  } as unknown as Scene;
  const world = routeWorld({ draft: { seq: 4, scene: draftScene } });
  const readBody = await bodyOf(await read(world));
  const response = await save(world, { scene: readBody.scene, expectedSeq: 4 });
  const saved = await bodyOf(response);
  const stored = world.draftScene() as unknown as { frames: { overrides?: { htmlDigest?: string } }[] };
  assert.equal(response.status, 200);
  assert.deepEqual([saved.applied, saved.seq], [0, 4], "an unchanged send-back applies nothing");
  assert.equal(world.operations.length, 0, "and appends no operation row");
  assert.equal(stored.frames[0]?.overrides?.htmlDigest, stale, "the stale digest is not repaired by reading");
});

const migrate = (world: World, options: Partial<EditingOptions> = {}) =>
  appOf(world, options).request(`/api/artifacts/${CANVAS_ID}/scene/migrate`, {
    method: "POST",
    headers,
    body: "{}",
  });

const v1Draft = (frame: Record<string, unknown>): Scene => ({ formatVersion: 1, frames: [frame] }) as unknown as Scene;

const seedV1 = (scene: Scene): World => {
  const world = routeWorld({ draft: { seq: 5, scene } });
  const record = world.drafts.get(CANVAS_ID);
  if (record) record.formatVersion = 1;
  return world;
};

test("a GET reports a retired draft instead of migrating it", async () => {
  const world = seedV1(
    v1Draft({
      id: "f1",
      name: "Home",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      nodes: [],
      source: {
        artifactId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
        revisionId: "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70",
        mode: "fluid",
      },
    }),
  );
  const response = await read(world);
  assert.equal(response.status, 409, "the retired format is refused with a typed answer");
  const body = await bodyOf(response);
  assert.equal(body.error, "unsupported_scene_format");
  assert.equal(world.operations.length, 0, "the read appends no operation");
  assert.equal(world.drafts.get(CANVAS_ID)?.formatVersion, 1, "the stored draft is left exactly as it was");
});

test("the retired migration endpoint no longer exists", async () => {
  const world = seedV1(v1Draft({ id: "f1", name: "Home", x: 0, y: 0, w: 300, h: 200, nodes: [rect("n1", 10, 10)] }));
  const response = await migrate(world);
  assert.equal(response.status, 404, "the route that upgraded a scene is gone");
  assert.equal(world.operations.length, 0, "and nothing was recorded");
  assert.equal(world.drafts.get(CANVAS_ID)?.formatVersion, 1, "the stored draft keeps its bytes");
});

test("a retired draft cannot be written back through the same route", async () => {
  const world = seedV1(
    v1Draft({
      id: "f1",
      name: "Home",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      nodes: [],
      source: {
        artifactId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
        revisionId: "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70",
        mode: "fluid",
      },
    }),
  );
  const response = await save(world, { scene: world.draftScene(), expectedSeq: 5 });
  assert.equal(response.status, 409, "a save over a retired draft is refused by name");
  const body = await bodyOf(response);
  assert.equal(body.error, "unsupported_scene_format");
  assert.equal(world.operations.length, 0, "nothing was written");
});
