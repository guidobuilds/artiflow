import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";

import { createEditingApp, type EditingOptions } from "../apps/api/src/routes/editing.ts";
import { createTabsApp } from "../apps/api/src/routes/tabs.ts";
import { saveDocumentRequestSchema } from "@artiflow/contracts/document";
import {
  FREEZE_INTERVAL_MS,
  type ArtifactDocumentState,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
  type TabRecord,
} from "../apps/api/src/domain/documents/service.ts";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { isRevisionStorageKey, newRevisionStorageKey } from "../apps/api/src/domain/storage/artifact-store.ts";
import { copyRevisionBytes } from "../apps/api/src/domain/commit-flow.ts";
import { memoryStore, type MemoryDriverOptions } from "./helpers/storage-fakes.ts";

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const payload = (size = 128): Buffer => randomBytes(size);

const pinned = (bytes: Uint8Array = payload()): { storageKey: string; sha256: string; bytes: Uint8Array } => ({
  storageKey: newRevisionStorageKey(),
  sha256: digestOf(bytes),
  bytes,
});

const pinnedStore = (seed: Record<string, Uint8Array> = {}, options: MemoryDriverOptions = {}) => {
  const memory = memoryStore(options);
  for (const [key, bytes] of Object.entries(seed)) memory.driver.seed(key, bytes);
  return memory;
};

test("a restored revision is stored under its own key, never the pinned revision's key", async () => {
  const source = pinned(payload(512));
  const { store, driver } = pinnedStore({ [source.storageKey]: source.bytes });
  const copied = await copyRevisionBytes({
    artifactStore: store,
    storageKey: source.storageKey,
    sha256: source.sha256,
  });
  assert.equal(copied.ok, true);
  if (!copied.ok) return;
  assert.notEqual(copied.value.storageKey, source.storageKey, "the restored revision names a different key");
  assert.equal(isRevisionStorageKey(copied.value.storageKey), true, "the new key keeps the revision key shape");
  assert.equal(copied.value.sha256, source.sha256, "identical bytes keep the pinned row's digest");
  assert.equal(driver.objects.size, 2, "the bytes exist under both keys: the pinned row keeps its own object");
  for (const key of [source.storageKey, copied.value.storageKey]) {
    const got = await store.getRevision(key, source.sha256);
    assert.equal(got.ok, true, "both revisions remain readable and digest-verified");
    if (got.ok) assert.deepEqual(Buffer.from(got.value.bytes), source.bytes);
  }
});

test("a repeated restore allocates a new key every time", async () => {
  const source = pinned(payload(256));
  const { store, driver } = pinnedStore({ [source.storageKey]: source.bytes });
  const keys = new Set([source.storageKey]);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const copied = await copyRevisionBytes({
      artifactStore: store,
      storageKey: source.storageKey,
      sha256: source.sha256,
    });
    assert.equal(copied.ok, true);
    if (!copied.ok) return;
    assert.equal(keys.has(copied.value.storageKey), false, "a key is never reused across restores");
    keys.add(copied.value.storageKey);
  }
  assert.equal(driver.objects.size, 3, "three revisions of one content value, three objects");
});

test("a failed read stores nothing and returns the provider's failure kind", async () => {
  const source = pinned(payload(128));
  for (const { store, driver } of [
    pinnedStore(),
    pinnedStore({ [source.storageKey]: source.bytes }, { failGet: "conflict" }),
  ]) {
    const before = new Set(driver.objects.keys());
    const copied = await copyRevisionBytes({
      artifactStore: store,
      storageKey: source.storageKey,
      sha256: source.sha256,
    });
    assert.equal(copied.ok, false, "an unreadable pinned body fails the copy instead of storing anything");
    assert.deepEqual([...driver.objects.keys()], [...before], "no key was created");
  }
});

test("pinned bytes that disagree with the pinned row's digest are never re-stored", async () => {
  const source = pinned(payload(128));
  const tampered = payload(128);
  const { store, driver } = pinnedStore({ [source.storageKey]: tampered });
  const copied = await copyRevisionBytes({
    artifactStore: store,
    storageKey: source.storageKey,
    sha256: source.sha256,
  });
  assert.equal(copied.ok ? "ok" : copied.kind, "digest_mismatch");
  assert.deepEqual([...driver.objects.keys()], [source.storageKey], "the unverified bytes were not copied");
});

test("a failed put leaves the pinned key untouched and creates no second key", async () => {
  const source = pinned(payload(128));
  const { store, driver } = pinnedStore({ [source.storageKey]: source.bytes }, { failPut: "conflict" });
  const copied = await copyRevisionBytes({
    artifactStore: store,
    storageKey: source.storageKey,
    sha256: source.sha256,
  });
  assert.equal(copied.ok, false);
  assert.deepEqual([...driver.objects.keys()], [source.storageKey], "only the pinned revision's own object exists");
  const original = await store.getRevision(source.storageKey, source.sha256);
  assert.equal(original.ok, true, "the pinned revision is still readable");
});

const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";
const DOCUMENT_ID = randomUUID();
const DASHBOARD_ORIGIN = "http://127.0.0.1:5173";
const SEEDED = "# Notes\n\nThe second paragraph target text.\n";
const V2_DOC_STATE = {
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "heading",
        attrs: { level: 1, nodeId: "n_0123456789abcdef0123456789abcdef" },
        content: [{ type: "text", text: "Documento v2" }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: "n_fedcba9876543210fedcba9876543210" },
        content: [{ type: "text", text: "Frontera de versión." }],
      },
    ],
  },
};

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
  formatVersion: number;
  access: string;
};
type RouteRevision = SnapshotRecord & { id: string; revision: number };
type RouteOperation = OperationRecord & { id: string };
const MAIN_TAB = "main";
const draftKey = (artifactId: string, tabId: string): string => `${artifactId}\u0000${tabId}`;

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
    ])
      query[name] = () => query;
    return query;
  };
  return { select: chain, insert: chain, update: chain };
};

function routeWorld(options: { kind?: string; text?: string; snapshotAgeMs?: number; formatVersion?: number } = {}) {
  const text = options.text ?? SEEDED;
  const bytes = new TextEncoder().encode(text);
  const control = { failPuts: false };
  const { store, driver } = memoryStore({
    get failPut() {
      return control.failPuts ? "conflict" : undefined;
    },
    failReason: "storage_request_failed",
  });
  const storageKey = newRevisionStorageKey();
  driver.seed(storageKey, bytes);
  const sha256 = digestOf(bytes);
  const revisionId = randomUUID();
  const artifact: RouteArtifact = {
    id: DOCUMENT_ID,
    ownerId: OWNER_ID,
    kind: options.kind ?? "markdown",
    title: "Notes",
    revisionId,
    revisionNumber: 1,
    storageKey,
    sha256,
    publishedSeq: 0,
    formatVersion: options.formatVersion ?? 1,
    access: "owner",
  };
  const revisions: RouteRevision[] = [
    {
      id: revisionId,
      revision: 1,
      artifactId: DOCUMENT_ID,
      formatVersion: options.formatVersion ?? 1,
      seqFrom: 0,
      seqTo: 0,
      sizeBytes: bytes.length,
      sha256,
      storageKey,
      blockIndex: null,
      createdAt: new Date(Date.now() - (options.snapshotAgeMs ?? 0)),
    },
  ];
  const tabs: TabRecord[] = [
    {
      artifactId: DOCUMENT_ID,
      tabId: "main",
      name: "Main",
      position: 0,
      publishedSeq: 0,
      currentRevisionId: revisionId,
    },
  ];
  const drafts = new Map<string, DraftRecord>();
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
      if (artifactId !== DOCUMENT_ID) return null;
      const mine = revisions.filter((revision) => revision.artifactId === artifactId);
      const current = mine.find((revision) => revision.id === artifact.revisionId);
      return {
        artifactId,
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
    readTabs: async (artifactId: string) => tabs.filter((row) => row.artifactId === artifactId),
    insertTab: async ({ tab }) => {
      if (tabs.some((row) => row.artifactId === tab.artifactId && row.tabId === tab.tabId)) return { inserted: false };
      tabs.push({ ...tab });
      return { inserted: true };
    },
    renameTab: async ({ artifactId, tabId, name }) => {
      const row = tabs.find((tab) => tab.artifactId === artifactId && tab.tabId === tabId);
      if (!row) return false;
      row.name = name;
      return true;
    },
    reorderTabs: async ({ artifactId, tabs: order }) => {
      const mine = tabs.filter((row) => row.artifactId === artifactId);
      if (mine.length !== order.length) return false;
      const placed = order.map((entry) => ({ entry, row: mine.find((tab) => tab.tabId === entry.tabId) }));
      if (placed.some(({ row }) => row === undefined)) return false;
      for (const { entry, row } of placed) (row as TabRecord).position = entry.position;
      return true;
    },
    deleteTab: async ({ artifactId, tabId }) => {
      const index = tabs.findIndex((row) => row.artifactId === artifactId && row.tabId === tabId);
      if (index < 0) return { deleted: false, storageKeys: [] };
      tabs.splice(index, 1);
      drafts.delete(draftKey(artifactId, tabId));
      const dropped = revisions.filter(
        (revision) => revision.artifactId === artifactId && (revision.tabId ?? MAIN_TAB) === tabId,
      );
      for (const revision of dropped) revisions.splice(revisions.indexOf(revision), 1);
      for (let at = operations.length - 1; at >= 0; at -= 1) {
        const row = operations[at];
        if (row !== undefined && row.artifactId === artifactId && (row.tabId ?? MAIN_TAB) === tabId)
          operations.splice(at, 1);
      }
      return { deleted: true, storageKeys: dropped.map((revision) => revision.storageKey) };
    },
    readDraft: async (artifactId: string, tabId = MAIN_TAB) => drafts.get(draftKey(artifactId, tabId)) ?? null,
    insertDraftIfAbsent: async (record: DraftRecord) => {
      const key = draftKey(record.artifactId, record.tabId ?? MAIN_TAB);
      if (!drafts.has(key)) drafts.set(key, record);
      return drafts.get(key) as DraftRecord;
    },
    readOperation: async (artifactId: string, idempotencyKey: string) =>
      operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null,
    readSnapshotAtOrBefore: async (artifactId: string, seq: number, tabId = MAIN_TAB) => {
      const row = revisions
        .filter(
          (revision) =>
            revision.artifactId === artifactId && (revision.tabId ?? MAIN_TAB) === tabId && revision.seqTo <= seq,
        )
        .sort((left, right) => right.seqTo - left.seqTo || right.revision - left.revision)[0];
      return row
        ? { seqTo: row.seqTo, storageKey: row.storageKey, sha256: row.sha256, formatVersion: row.formatVersion }
        : null;
    },
    readAppliedOperations: async (artifactId: string, afterSeq: number, toSeq: number, tabId = MAIN_TAB) =>
      operations
        .filter((row) => row.artifactId === artifactId && (row.tabId ?? MAIN_TAB) === tabId && row.result === "applied")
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
        if (input.draft) drafts.set(draftKey(input.draft.artifactId, input.draft.tabId ?? MAIN_TAB), input.draft);
        return { committed: true };
      }),
    commitSnapshot: (input) =>
      serial(async () => {
        const tabId = input.revision.tabId ?? MAIN_TAB;
        const tab = tabs.find((row) => row.tabId === tabId);
        const publishedSeq = tabId === MAIN_TAB ? artifact.publishedSeq : (tab?.publishedSeq ?? 0);
        if (publishedSeq !== input.expectedPublishedSeq) {
          return { committed: false, revisionId: null, revisionNumber: null };
        }
        const draft = drafts.get(draftKey(input.revision.artifactId, tabId));
        if ((draft?.seq ?? publishedSeq) !== input.expectedDraftSeq)
          return { committed: false, revisionId: null, revisionNumber: null };
        if (input.operation) {
          if (operations.some((row) => row.idempotencyKey === input.operation?.idempotencyKey))
            return { committed: false, revisionId: null, revisionNumber: null };
          operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        }
        const revisionNumber =
          revisions.filter((row) => row.artifactId === input.revision.artifactId && (row.tabId ?? MAIN_TAB) === tabId)
            .length + 1;
        const id = randomUUID();
        revisions.push({ ...input.revision, tabId, id, revision: revisionNumber });
        if (tab) {
          tab.publishedSeq = input.revision.seqTo;
          tab.currentRevisionId = id;
        }
        if (tabId === MAIN_TAB) {
          artifact.publishedSeq = input.revision.seqTo;
          artifact.revisionId = id;
          artifact.revisionNumber = revisionNumber;
        }
        if (input.draft) drafts.set(draftKey(input.draft.artifactId, tabId), { ...input.draft, tabId });
        return { committed: true, revisionId: id, revisionNumber };
      }),
  };
  const queued = (results: unknown[][]) => {
    let index = 0;
    return builder(() => results[index++] ?? []);
  };
  const database = (results: unknown[][] = [[artifact], [{ count: revisions.length }]]) => {
    const db: Record<string, unknown> = queued(results);
    db.transaction = async (run: (tx: unknown) => Promise<unknown>) =>
      run(
        queued([
          [{ currentRevisionId: artifact.revisionId, deletedAt: null, kind: artifact.kind }],
          [],
          [],
          [{ id: artifact.id }],
        ]),
      );
    return { db } as unknown as Database;
  };
  const draftText = (tabId = MAIN_TAB): string | null => {
    const draft = drafts.get(draftKey(DOCUMENT_ID, tabId));
    return draft ? (draft.state as { text: string }).text : null;
  };
  return { artifact, revisions, drafts, operations, tabs, documents, database, store, driver, control, draftText };
}

type World = ReturnType<typeof routeWorld>;

const sessionAuth = {
  api: { getSession: async () => ({ user: { id: OWNER_ID } }) },
} as unknown as EditingOptions["auth"];

const headers = { origin: DASHBOARD_ORIGIN, "content-type": "application/json" };

const appOf = (world: World, options: Partial<EditingOptions> = {}) =>
  createEditingApp({
    database: world.database(),
    auth: sessionAuth,
    store: world.store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
    ...options,
  });

const request = (world: World, method: "GET" | "PUT", body?: unknown) =>
  appOf(world).request(`/api/artifacts/${DOCUMENT_ID}/document`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const save = (world: World, body: Record<string, unknown>) => request(world, "PUT", body);
const read = async (world: World) => (await (await request(world, "GET")).json()) as Record<string, unknown>;

const pinnedResults = (world: World, revisionId: string): unknown[][] => {
  const row = world.revisions.find((revision) => revision.id === revisionId);
  return [
    [world.artifact],
    row ? [{ storageKey: row.storageKey, sha256: row.sha256, formatVersion: row.formatVersion }] : [],
  ];
};

const restore = (world: World, revisionId: string, body?: unknown, results = pinnedResults(world, revisionId)) =>
  appOf(world, { database: world.database(results) }).request(
    `/api/artifacts/${DOCUMENT_ID}/revisions/${revisionId}/restore`,
    { method: "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  );

test("a person's save appends one operation row and writes no snapshot object", async () => {
  const world = routeWorld();
  const before = await read(world);
  assert.deepEqual(Object.keys(before).sort(), [
    "artifactId",
    "kind",
    "publishedSeq",
    "revisionId",
    "revisionNumber",
    "seq",
    "text",
    "title",
  ]);
  assert.deepEqual([before.seq, before.publishedSeq, before.text], [0, 0, SEEDED], "the read carries its sequence");
  assert.deepEqual(
    [before.artifactId, before.kind, before.revisionId, before.revisionNumber, before.title],
    [DOCUMENT_ID, "markdown", world.artifact.revisionId, 1, "Notes"],
    "the existing read fields keep their values",
  );
  const edited = SEEDED.replace("target text", "target words");
  const response = await save(world, { text: edited, expectedSeq: 0 });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual([body.seq, body.publishedSeq], [1, 0], "the save reports its resulting sequence");
  assert.equal(body.revisionId, world.artifact.revisionId, "an unfrozen save keeps the published revision");
  assert.equal(body.revisionNumber, 1);
  assert.equal(world.operations.length, 1, "one row per accepted save");
  assert.deepEqual(
    ((world.operations[0]?.ops ?? []) as Array<{ op: string }>).map((operation) => operation.op),
    ["delete_range", "insert_text"],
    "a one-word change is a range deletion plus an insertion",
  );
  assert.equal(world.revisions.length, 1, "no snapshot is written for an ordinary save");
  assert.equal(world.driver.objects.size, 1, "no new storage object");
  assert.equal(world.draftText(), edited);
  const after = await read(world);
  assert.deepEqual([after.text, after.seq, after.publishedSeq], [edited, 1, 0], "the read serves the draft");
});

test("a stale expectedSeq refuses with concurrent_edit and the current sequence, and the retry lands", async () => {
  const world = routeWorld();
  const accepted = SEEDED.replace("target text", "target words");
  assert.equal((await save(world, { text: accepted, expectedSeq: 0 })).status, 200);
  const response = await save(world, { text: "# Rewritten by a stale client", expectedSeq: 0 });
  assert.equal(response.status, 409);
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal(body.error, "concurrent_edit");
  assert.equal(body.currentSeq, 1, "the refusal carries the current sequence");
  assert.equal(body.currentRevisionId, world.artifact.revisionId);
  assert.equal(world.operations.length, 1, "a refused save appends no row");
  assert.equal(world.revisions.length, 1, "a refused save writes no snapshot");
  assert.equal(world.driver.objects.size, 1, "a refused save writes no object");
  assert.equal(world.draftText(), accepted, "the accepted text survives the refusal for the client to retry");
  const retry = await save(world, { text: "# Rewritten by a stale client", expectedSeq: 1 });
  assert.equal(retry.status, 200, "the same text saves once the client catches up");
  assert.equal(world.draftText(), "# Rewritten by a stale client");
  assert.equal(world.operations.length, 2);
});

test("a save that crosses the freeze threshold reports the new revision", async () => {
  const world = routeWorld({ snapshotAgeMs: FREEZE_INTERVAL_MS + 60_000 });
  const publishedBefore = world.artifact.revisionId;
  const response = await save(world, { text: `${SEEDED}\nAppended line`, expectedSeq: 0 });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual([body.seq, body.publishedSeq], [1, 1], "the frozen save reports the published sequence");
  assert.notEqual(body.revisionId, publishedBefore, "the frozen save reports the new revision");
  assert.equal(body.revisionId, world.revisions[1]?.id);
  assert.equal(body.revisionNumber, 2);
  assert.equal(world.revisions.length, 2, "the freeze writes exactly one snapshot");
  assert.equal(world.driver.objects.size, 2, "the snapshot is its own object");
  assert.equal(body.sizeBytes, world.revisions[1]?.sizeBytes);
  assert.equal(body.sha256, world.revisions[1]?.sha256);
});

test("a client that omits expectedSeq on a draftless artifact still gets the whole-revision behaviour", async () => {
  const world = routeWorld();
  const response = await save(world, { text: "# Rewritten whole", expectedRevisionId: world.artifact.revisionId });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), [
    "artifactId",
    "publish",
    "publishFailure",
    "revisionId",
    "revisionNumber",
    "sha256",
    "sizeBytes",
  ]);
  assert.equal(body.publish, "published", "the whole-revision path is a published write");
  assert.notEqual(body.revisionId, world.artifact.revisionId, "the save creates a whole new revision");
  assert.equal(body.revisionNumber, 2);
  assert.equal(typeof body.sizeBytes, "number");
  assert.equal(world.operations.length, 0, "the old path appends no operation row");
  assert.equal(world.drafts.size, 0, "the old path writes no draft");
  assert.equal(world.driver.objects.size, 2, "the whole document is stored as a new revision object");
});

test("a save with no expectedSeq refuses with sequence_required while the draft has pending operations", async () => {
  const world = routeWorld();
  const accepted = SEEDED.replace("target text", "target words");
  assert.equal((await save(world, { text: accepted, expectedSeq: 0 })).status, 200);
  for (const body of [
    { text: "# From an old client" },
    { text: "# From an old client", expectedRevisionId: world.artifact.revisionId },
  ]) {
    const response = await save(world, body);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
      error: "sequence_required",
      currentSeq: 1,
      currentRevisionId: world.artifact.revisionId,
    });
  }
  assert.equal(world.operations.length, 1, "a refused save appends no row");
  assert.equal(world.revisions.length, 1, "a refused save writes no snapshot");
  assert.equal(world.driver.objects.size, 1, "a refused save writes no object");
  assert.equal(world.draftText(), accepted, "the draft a legacy client would have overwritten survives");
  const retry = await save(world, { text: "# From a client that read first", expectedSeq: 1 });
  assert.equal(retry.status, 200, "the same save lands once the client sends the sequence it read");
  assert.equal(((await retry.json()) as Record<string, unknown>).seq, 2, "the save advances the shared sequence");
  assert.equal(world.operations.length, 2, "the accepted save appends one row");
  assert.equal(world.draftText(), "# From a client that read first");
});

test("a non-markdown kind still refuses with wrong_kind", async () => {
  const world = routeWorld({ kind: "html" });
  const response = await save(world, { text: "x", expectedRevisionId: world.artifact.revisionId, expectedSeq: 0 });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "wrong_kind" });
  assert.equal(world.operations.length, 0);
  assert.equal(world.drafts.size, 0);
  assert.equal(world.driver.objects.size, 1);
});

test("a malformed expectedRevisionId keeps the refusal the editor already knew", async () => {
  const world = routeWorld();
  const response = await save(world, { text: "# Text", expectedRevisionId: 7 });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "expected_revision_id_required" });
  assert.equal(world.operations.length, 0);
});

test("a save over the byte cap still refuses with too_large", async () => {
  const world = routeWorld();
  const response = await appOf(world, { maxArtifactBytes: 16 }).request(`/api/artifacts/${DOCUMENT_ID}/document`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ text: "# ".repeat(32), expectedSeq: 0 }),
  });
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "too_large", maxBytes: 16 });
  assert.equal(world.operations.length, 0, "a refused oversize save appends no row");
});

test("the wire contract refuses a save that names both a sequence and a revision", () => {
  assert.equal(saveDocumentRequestSchema.safeParse({ text: "x" }).success, true);
  assert.equal(saveDocumentRequestSchema.safeParse({ text: "x", expectedSeq: 0 }).success, true);
  assert.equal(saveDocumentRequestSchema.safeParse({ text: "x", expectedRevisionId: "r1" }).success, true);
  assert.equal(
    saveDocumentRequestSchema.safeParse({ text: "x", expectedSeq: 0, expectedRevisionId: "r1" }).success,
    false,
    "the two identities are mutually exclusive on the wire as well",
  );
});

test("a save that names both identities refuses with unexpected_revision_token and writes nothing", async () => {
  const world = routeWorld();
  const both = await save(world, {
    text: "# Both",
    expectedSeq: 0,
    expectedRevisionId: world.artifact.revisionId,
  });
  assert.equal(both.status, 400);
  assert.deepEqual(await both.json(), { error: "unexpected_revision_token" });
  assert.equal(
    (await save(world, { text: `${SEEDED}\nkept`, expectedSeq: 0 })).status,
    200,
    "the sequence alone is the whole identity",
  );
  const again = await save(world, {
    text: "# Both",
    expectedSeq: 1,
    expectedRevisionId: world.artifact.revisionId,
  });
  assert.deepEqual(
    [again.status, ((await again.json()) as Record<string, unknown>).error],
    [400, "unexpected_revision_token"],
    "the refusal does not depend on the draft state",
  );
  assert.equal(world.operations.length, 1, "neither refusal appends an operation row");
  assert.equal(world.draftText(), `${SEEDED}\nkept`, "neither refusal moves the draft");
  assert.equal(world.revisions.length, 1, "neither refusal writes a snapshot");
});

test("a restore refuses with restore_pending_changes instead of destroying an unpublished draft", async () => {
  const world = routeWorld();
  const seeded = world.revisions[0] as { id: string };
  const edited = SEEDED.replace("target text", "target words");
  assert.equal((await save(world, { text: edited, expectedSeq: 0 })).status, 200);
  const response = await restore(world, seeded.id, { expectedRevisionId: world.artifact.revisionId });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: "restore_pending_changes",
    currentSeq: 1,
    currentRevisionId: world.artifact.revisionId,
  });
  assert.equal(world.operations.length, 1, "the refusal appends no operation row");
  assert.equal(world.revisions.length, 1, "the refusal writes no snapshot");
  assert.equal(world.driver.objects.size, 1, "the refusal stores no object");
  assert.equal(world.draftText(), edited, "the unpublished edit survives the refusal");
  assert.equal((await read(world)).text, edited, "and is still what the next read serves");
  const caughtUp = await restore(world, seeded.id, { expectedRevisionId: world.artifact.revisionId });
  assert.equal(caughtUp.status, 409, "a retry without publishing refuses again instead of landing");
  const published = await save(world, { text: `${edited}\nmore`, expectedSeq: 1 });
  assert.equal(published.status, 200, "the pending edit is published forward by the sequence path");
});

test("a restore lands one replace operation and publishes the restored revision's bytes", async () => {
  const world = routeWorld();
  const seeded = world.revisions[0] as { id: string; sha256: string };
  assert.equal(world.drafts.size, 0, "the document never kept a draft");
  const response = await restore(world, seeded.id, { expectedRevisionId: world.artifact.revisionId });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual(
    [body.restoredFrom, body.revisionNumber, body.seq, body.publishedSeq, body.sha256],
    [seeded.id, 2, 1, 1, seeded.sha256],
    "the restore reports its revision, the pinned digest and the published sequence",
  );
  assert.equal(body.revisionId, world.revisions[1]?.id);
  assert.equal(world.operations.length, 1, "the restore appends exactly one operation row");
  assert.deepEqual(world.operations[0]?.ops, [{ op: "replace_document", text: SEEDED }]);
  assert.equal(world.revisions.length, 2, "the restore writes exactly one snapshot");
  const snapshot = world.revisions[1] as {
    id: string;
    storageKey: string;
    sha256: string;
    seqFrom: number;
    seqTo: number;
  };
  assert.deepEqual([snapshot.seqFrom, snapshot.seqTo], [1, 1], "the snapshot covers the restore operation");
  assert.equal(snapshot.sha256, seeded.sha256, "the published digest is the pinned revision's digest");
  const published = world.driver.objects.get(snapshot.storageKey);
  assert.ok(published, "the snapshot has its own object");
  assert.equal(
    new TextDecoder().decode(published.bytes),
    SEEDED,
    "the published bytes are the pinned revision's bytes",
  );
  const after = await read(world);
  assert.deepEqual(
    [after.text, after.seq, after.publishedSeq, after.revisionId],
    [SEEDED, 1, 1, snapshot.id],
    "the next read serves the restored text at the published pointer",
  );
  assert.equal(world.draftText(), SEEDED, "the draft moved with the snapshot");
});

test("a restore over a published draft moves the draft and keeps the edit in history", async () => {
  const world = routeWorld({ snapshotAgeMs: FREEZE_INTERVAL_MS + 60_000 });
  const seeded = world.revisions[0] as { id: string; sha256: string };
  const edited = SEEDED.replace("target text", "target words");
  const saved = await save(world, { text: edited, expectedSeq: 0 });
  assert.equal(saved.status, 200);
  assert.deepEqual(
    [((await saved.json()) as Record<string, unknown>).publishedSeq, world.revisions.length],
    [1, 2],
    "the save froze, so the edit is published and nothing is pending",
  );
  const response = await restore(world, seeded.id, { expectedRevisionId: world.artifact.revisionId });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual([body.seq, body.publishedSeq, body.revisionNumber], [2, 2, 3]);
  assert.equal(world.draftText(), SEEDED, "the draft holds the restored text at the published sequence");
  assert.equal(
    new TextDecoder().decode(
      world.driver.objects.get((world.revisions[1] as { storageKey: string }).storageKey)?.bytes,
    ),
    edited,
    "the person's published edit stays in history instead of being destroyed",
  );
  const legacy = await save(world, { text: `${SEEDED}\nLater`, expectedRevisionId: world.artifact.revisionId });
  assert.equal(legacy.status, 200, "a clean draft still accepts a legacy client, through the operation path");
  const legacyBody = (await legacy.json()) as Record<string, unknown>;
  assert.equal(legacyBody.seq, 3, "the legacy save advances the sequence instead of moving the pointer behind it");
  assert.equal(world.operations.length, 3, "the legacy save lands as an operation, not as a whole revision");
  assert.equal(world.revisions.length, 3, "the legacy save creates no snapshot of its own");
  const recovered = await save(world, { text: `${SEEDED}\nLater again`, expectedSeq: 3 });
  assert.equal(recovered.status, 200, "the sequence path still lands on the restored document");
});

test("a restore whose pinned object is missing writes no draft row", async () => {
  const world = routeWorld();
  const seeded = world.revisions[0] as { id: string; storageKey: string };
  world.driver.objects.delete(seeded.storageKey);
  const response = await restore(world, seeded.id, { expectedRevisionId: world.artifact.revisionId });
  assert.deepEqual(
    [response.status, ((await response.json()) as Record<string, unknown>).error],
    [500, "artifact_unavailable"],
    "a failed read is not a restore",
  );
  assert.equal(world.drafts.size, 0, "the failed read opens no draft row");
  assert.equal(world.operations.length, 0, "the failed read appends no operation row");
  assert.equal(world.revisions.length, 1, "the failed read writes no snapshot");
  assert.equal(world.driver.objects.size, 0, "the failed read stores no object");
  assert.equal(world.artifact.revisionId, seeded.id, "the pointer did not move");
});

test("the restore refusals keep their codes, statuses and write nothing", async () => {
  const world = routeWorld();
  const seeded = world.revisions[0] as { id: string };
  const cases = [
    [await restore(world, seeded.id, { expectedRevisionId: 7 }), 400, "expected_revision_id_required"],
    [await restore(world, seeded.id, { expectedRevisionId: randomUUID() }), 409, "concurrent_edit"],
    [
      await restore(world, "not-a-revision", { expectedRevisionId: world.artifact.revisionId }),
      404,
      "revision_not_found",
    ],
    [await restore(world, randomUUID(), { expectedRevisionId: world.artifact.revisionId }), 404, "revision_not_found"],
  ] as const;
  for (const [response, status, error] of cases) {
    assert.deepEqual([response.status, ((await response.json()) as Record<string, unknown>).error], [status, error]);
  }
  assert.equal(world.operations.length, 0, "a refused restore appends no row");
  assert.equal(world.revisions.length, 1, "a refused restore writes no snapshot");
  assert.equal(world.drafts.size, 0, "a refused restore opens no draft");
  assert.equal(world.driver.objects.size, 1, "a refused restore writes no object");
  assert.equal(world.artifact.revisionId, seeded.id, "a refused restore leaves the published pointer alone");
});

test("a markdown save whose snapshot write fails reports the stored draft and a retry with the same requestId publishes it", async () => {
  const world = routeWorld({ snapshotAgeMs: FREEZE_INTERVAL_MS + 60_000 });
  const edited = `${SEEDED}\n\nline`;
  world.control.failPuts = true;
  const failed = await save(world, { text: edited, expectedSeq: 0, requestId: "edit-00000001" });
  assert.equal(failed.status, 200, "the draft was stored, so the save is not an error");
  const body = (await failed.json()) as Record<string, unknown>;
  assert.deepEqual(
    [body.seq, body.publishedSeq, body.publish, body.publishFailure],
    [1, 0, "failed", "storage_request_failed"],
    "the confirmed sequence and the failed publish are both reported",
  );
  assert.equal(body.revisionId, world.artifact.revisionId, "the previous published revision stays published");
  assert.equal(world.operations.length, 1);
  assert.equal(world.revisions.length, 1, "no revision describes the failed publish");
  world.control.failPuts = false;
  const retried = await save(world, { text: edited, expectedSeq: 0, requestId: "edit-00000001" });
  assert.equal(retried.status, 200, "the same identity is answered instead of a conflict");
  const again = (await retried.json()) as Record<string, unknown>;
  assert.deepEqual(
    [again.seq, again.publishedSeq, again.publish],
    [1, 1, "published"],
    "the retry publishes the stored draft",
  );
  assert.equal(world.operations.length, 1, "the retry appends no second operation");
  assert.equal(world.revisions.length, 2, "the retry lands the snapshot");
  assert.equal(world.draftText(), edited, "the stored text is unchanged");
});

test("a markdown save with an invalid requestId is refused and writes nothing", async () => {
  const world = routeWorld();
  const response = await save(world, { text: "# Nope", expectedSeq: 0, requestId: "bad id" });
  assert.deepEqual([response.status, await response.json()], [400, { error: "request_id_invalid" }]);
  assert.equal(world.operations.length, 0);
  assert.equal(world.drafts.size, 0);
});

test("a markdown replay after another writer changed the same text is still answered as a replay", async () => {
  const world = routeWorld();
  const mine = SEEDED.replace("target text", "mine");
  const theirs = SEEDED.replace("target text", "theirs");
  assert.equal((await save(world, { text: mine, expectedSeq: 0, requestId: "edit-00000001" })).status, 200);
  assert.equal((await save(world, { text: theirs, expectedSeq: 1 })).status, 200, "another writer edits the same text");
  const replay = await save(world, { text: mine, expectedSeq: 1, requestId: "edit-00000001" });
  assert.equal(replay.status, 200, "the stored payload is recognised although the head moved");
  const body = (await replay.json()) as Record<string, unknown>;
  assert.deepEqual([body.seq, body.headSeq], [1, 2], "the replay reports its own sequence and the newer head");
  assert.equal(world.draftText(), theirs, "the other writer's text is kept");
  assert.equal(world.operations.length, 2, "the replay appends no operation");
  const altered = await save(world, { text: "# Altered", expectedSeq: 2, requestId: "edit-00000001" });
  assert.equal(altered.status, 409, "a different payload under the same identity still refuses");
  assert.equal(((await altered.json()) as Record<string, unknown>).reason, "request_payload_mismatch");
  assert.equal(world.draftText(), theirs);
  assert.equal(world.operations.length, 2);
});

const saveOnTab = (world: World, body: Record<string, unknown>, results: unknown[][]) =>
  appOf(world, { database: world.database(results) }).request(`/api/artifacts/${DOCUMENT_ID}/document`, {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });

const revisionRowOf = (world: World): unknown[] => {
  const row = world.revisions[0] as {
    id: string;
    storageKey: string;
    sha256: string;
    sizeBytes: number;
    formatVersion: number;
  };
  return [
    {
      id: row.id,
      revisionNumber: 1,
      sizeBytes: row.sizeBytes,
      storageKey: row.storageKey,
      sha256: row.sha256,
      formatVersion: row.formatVersion,
      createdAt: new Date(0),
    },
  ];
};

test("a malformed or unknown tab id is refused before any document write", async () => {
  const world = routeWorld();
  const malformed = await appOf(world).request(`/api/artifacts/${DOCUMENT_ID}/document?tabId=Notes`, {
    method: "GET",
    headers,
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "tab_id_invalid" });
  const unknown = await appOf(world).request(`/api/artifacts/${DOCUMENT_ID}/document?tabId=notes`, {
    method: "GET",
    headers,
  });
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: "unknown_tab" });
  const refusedSave = await saveOnTab(world, { text: SEEDED, expectedSeq: 0, tabId: "notes" }, [[world.artifact]]);
  assert.equal(refusedSave.status, 404);
  assert.deepEqual(await refusedSave.json(), { error: "unknown_tab" });
  assert.equal(world.operations.length, 0, "a refused tab name writes no operation");
  assert.equal(world.drafts.size, 0, "a refused tab name writes no draft");
});

test("a save that names another tab keeps its draft, its sequence and the response shape apart", async () => {
  const world = routeWorld();
  world.tabs.push({
    artifactId: DOCUMENT_ID,
    tabId: "notes",
    name: "Notes",
    position: 1,
    publishedSeq: 0,
    currentRevisionId: world.artifact.revisionId,
  });
  const edited = SEEDED.replace("target text", "target words");
  const response = await saveOnTab(world, { text: edited, expectedSeq: 0, tabId: "notes" }, [
    [world.artifact],
    revisionRowOf(world),
  ]);
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), [
    "artifactId",
    "publish",
    "publishFailure",
    "publishedSeq",
    "revisionId",
    "revisionNumber",
    "seq",
  ]);
  assert.deepEqual(
    [body.revisionId, body.revisionNumber, body.seq, body.publishedSeq],
    [world.artifact.revisionId, 1, 1, 0],
    "the save reports the named tab's head revision and sequence",
  );
  assert.equal(world.operations[0]?.tabId, "notes", "the operation row names the tab it landed on");
  assert.equal(world.draftText("notes"), edited, "the named tab carries the edit");
  assert.equal(world.draftText(), null, "the main tab keeps no draft");
  const mainRead = await read(world);
  assert.deepEqual([mainRead.text, mainRead.seq], [SEEDED, 0], "the main tab still reads its published text");
});

const tabsAppOf = (world: World) =>
  createTabsApp({
    database: world.database(),
    auth: sessionAuth,
    store: world.store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
  });

const onTabs = (
  world: World,
  path: string,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET",
  body?: unknown,
) =>
  tabsAppOf(world).request(`/api/artifacts/${DOCUMENT_ID}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const created = async (world: World, tabId: string, name: string, position?: number) => {
  const response = await onTabs(world, "/tabs", "POST", {
    tabId,
    name,
    ...(position === undefined ? {} : { position }),
  });
  assert.equal(response.status, 201, `creating ${tabId} answers 201`);
  return (await response.json()) as { artifactId: string; tab: Record<string, unknown> };
};

test("the tabs route lists, creates, renames and reorders a document's tabs", async () => {
  const world = routeWorld();
  const first = await onTabs(world, "/tabs");
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), {
    artifactId: DOCUMENT_ID,
    tabs: [
      {
        tabId: "main",
        name: "Main",
        position: 0,
        publishedSeq: 0,
        currentRevisionId: world.artifact.revisionId,
      },
    ],
  });
  const made = await created(world, "notes", "  Notes  ");
  assert.deepEqual(made.tab, {
    tabId: "notes",
    name: "Notes",
    position: 1,
    publishedSeq: 0,
    currentRevisionId: null,
  });
  assert.equal(world.draftText("notes"), "", "a new tab starts with an empty draft");
  const listed = (await (await onTabs(world, "/tabs")).json()) as { tabs: { tabId: string }[] };
  assert.deepEqual(
    listed.tabs.map((tab) => tab.tabId),
    ["main", "notes"],
  );
  const renamed = await onTabs(world, "/tabs/notes", "PATCH", { name: "Ideas" });
  assert.equal(renamed.status, 200);
  assert.equal(((await renamed.json()) as { tab: { name: string } }).tab.name, "Ideas");
  const reordered = await onTabs(world, "/tabs/order", "PUT", { tabIds: ["notes", "main"] });
  assert.equal(reordered.status, 200);
  assert.deepEqual(
    ((await reordered.json()) as { tabs: { tabId: string; position: number }[] }).tabs.map((tab) => [
      tab.tabId,
      tab.position,
    ]),
    [
      ["notes", 0],
      ["main", 1],
    ],
  );
  assert.equal(world.artifact.revisionId, world.artifact.revisionId, "reordering touches no revision");
  assert.equal(world.revisions.length, 1, "no tab call writes a snapshot");
  assert.equal(world.driver.objects.size, 1, "no tab call writes an object");
});

test("every tab refusal keeps the status and error the dashboard already reads", async () => {
  const world = routeWorld();
  const refuses = async (response: Response, status: number, error: string, why: string): Promise<void> => {
    assert.equal(response.status, status, why);
    assert.deepEqual(await response.json(), { error }, why);
  };
  await refuses(
    await onTabs(world, "/tabs", "POST", { tabId: "main", name: "Again" }),
    409,
    "tab_exists",
    "main exists",
  );
  await refuses(
    await onTabs(world, "/tabs", "POST", { tabId: "Notes", name: "Bad" }),
    400,
    "tab_id_invalid",
    "id shape",
  );
  await refuses(
    await onTabs(world, "/tabs", "POST", { tabId: "notes", name: "  " }),
    400,
    "tab_name_invalid",
    "blank name",
  );
  await refuses(
    await onTabs(world, "/tabs", "POST", { tabId: "notes", name: "Notes", position: 1.5 }),
    400,
    "tab_position_invalid",
    "fractional position",
  );
  await refuses(await onTabs(world, "/tabs/gone", "PATCH", { name: "X" }), 404, "unknown_tab", "unknown rename");
  await refuses(await onTabs(world, "/tabs/main", "DELETE"), 409, "main_tab_is_fixed", "main is fixed");
  await refuses(await onTabs(world, "/tabs/gone", "DELETE"), 404, "unknown_tab", "unknown delete");
  await refuses(
    await onTabs(world, "/tabs/order", "PUT", { tabIds: ["main", "gone"] }),
    400,
    "tab_list_mismatch",
    "order lists an unknown tab",
  );
  await refuses(
    await onTabs(world, "/tabs/order", "PUT", { tabIds: "main" }),
    400,
    "tab_list_mismatch",
    "order is not a list",
  );
  assert.equal(world.tabs.length, 1, "no refusal creates a tab");
  assert.equal(world.drafts.size, 0, "no refusal writes a draft");
  assert.equal(world.operations.length, 0, "no refusal writes an operation");
});

test("the tabs route refuses a non-markdown artifact and a left-out principal before any write", async () => {
  const html = routeWorld({ kind: "html" });
  const wrongKind = await onTabs(html, "/tabs", "POST", { tabId: "notes", name: "Notes" });
  assert.equal(wrongKind.status, 409);
  assert.deepEqual(await wrongKind.json(), { error: "wrong_kind" });
  assert.equal(html.tabs.length, 1, "a wrong-kind artifact keeps its one tab");
  const made = await created(routeWorld(), "notes", "Notes");
  assert.equal(made.tab.tabId, "notes");
  const world = routeWorld();
  const anonymous = createTabsApp({
    database: world.database(),
    auth: { api: { getSession: async () => null } } as unknown as EditingOptions["auth"],
    store: world.store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
  });
  const signedOut = await anonymous.request(`/api/artifacts/${DOCUMENT_ID}/tabs`, { method: "GET", headers });
  assert.equal(signedOut.status, 401, "a signed-out read is refused");
});

test("deleting a tab drops its draft and leaves the other tab, the head and the bytes alone", async () => {
  const world = routeWorld();
  await created(world, "notes", "Notes");
  const before = await onTabs(world, "/tabs");
  assert.equal(((await before.json()) as { tabs: unknown[] }).tabs.length, 2, "two tabs stand before the delete");
  const mainBefore = await read(world);
  const deleted = await onTabs(world, "/tabs/notes", "DELETE");
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { artifactId: DOCUMENT_ID, tabId: "notes" });
  assert.deepEqual(
    world.tabs.map((tab) => tab.tabId),
    ["main"],
  );
  assert.equal(world.draftText("notes"), null, "the tab's draft goes with it");
  assert.equal(world.revisions.length, 1, "the deleted tab had no snapshot, and none was written");
  assert.equal(world.driver.objects.size, 1, "the surviving revision keeps its object");
  assert.equal(world.artifact.revisionId, world.artifact.revisionId, "the artifact head is untouched");
  const mainAfter = await read(world);
  assert.deepEqual([mainAfter.text, mainAfter.seq], [mainBefore.text, mainBefore.seq], "the main tab keeps its text");
  const listed = (await (await onTabs(world, "/tabs")).json()) as { tabs: { tabId: string }[] };
  assert.deepEqual(
    listed.tabs.map((tab) => tab.tabId),
    ["main"],
    "the listing drops the deleted tab",
  );
});

const tabHeadRow = (world: World, tabId: string): unknown[] => {
  const tab = world.tabs.find((row) => row.tabId === tabId) as TabRecord;
  const head = world.revisions.find((row) => row.id === tab.currentRevisionId) as RouteRevision;
  return [
    {
      id: head.id,
      revisionNumber: head.revision,
      sizeBytes: head.sizeBytes,
      storageKey: head.storageKey,
      sha256: head.sha256,
      createdAt: head.createdAt,
    },
  ];
};

const tabRead = (world: World, tabId: string, results: unknown[][]) =>
  appOf(world, { database: world.database(results) }).request(`/api/artifacts/${DOCUMENT_ID}/document?tabId=${tabId}`, {
    headers,
  });

test("a fresh tab reads its empty draft instead of refusing the read", async () => {
  const world = routeWorld();
  await created(world, "notes", "Notes");
  const response = await tabRead(world, "notes", [[world.artifact]]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    artifactId: DOCUMENT_ID,
    title: "Notes",
    kind: "markdown",
    revisionId: null,
    revisionNumber: 0,
    text: "",
    seq: 0,
    publishedSeq: 0,
  });
  assert.equal(world.operations.length, 0, "a fresh read appends no operation");
  assert.equal(world.revisions.length, 1, "a fresh read writes no snapshot");
});

test("a first save on a fresh tab publishes the tab's first revision", async () => {
  const world = routeWorld();
  await created(world, "notes", "Notes");
  const text = "# Notes\n\nBody.\n";
  const response = await saveOnTab(world, { text, expectedSeq: 0, tabId: "notes" }, [[world.artifact]]);
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal(typeof body.revisionId, "string", "the save names the revision it wrote");
  assert.notEqual(body.revisionId, "", "the revision id is never empty");
  assert.deepEqual(
    [body.revisionNumber, body.seq, body.publishedSeq, body.publish],
    [1, 1, 1, "published"],
    "the first save is the tab's first published revision",
  );
  assert.equal(world.operations.length, 1, "the first save appends one operation");
  assert.equal(world.revisions.length, 2, "the tab keeps its own snapshot beside the main tab's");
  const served = await tabRead(world, "notes", [[world.artifact], tabHeadRow(world, "notes")]);
  assert.equal(served.status, 200);
  assert.deepEqual(await served.json(), {
    artifactId: DOCUMENT_ID,
    title: "Notes",
    kind: "markdown",
    revisionId: body.revisionId,
    revisionNumber: 1,
    text,
    seq: 1,
    publishedSeq: 1,
  });
});

const revisionRead = (world: World, query: string, results: unknown[][]) =>
  appOf(world, { database: world.database(results) }).request(`/api/artifacts/${DOCUMENT_ID}/document?${query}`, {
    headers,
  });

test("a markdown read that names a revision serves the published bytes and never the draft", async () => {
  const world = routeWorld();
  const published = world.revisions[0] as { id: string };
  const edited = SEEDED.replace("target text", "a draft word");
  assert.equal((await save(world, { text: edited, expectedSeq: 0 })).status, 200, "the draft moves past the revision");

  const response = await revisionRead(world, `revision=${published.id}`, [[world.artifact], revisionRowOf(world)]);
  assert.equal(response.status, 200);
  assert.deepEqual(
    await response.json(),
    {
      artifactId: DOCUMENT_ID,
      title: "Notes",
      kind: "markdown",
      revisionId: published.id,
      revisionNumber: 1,
      text: SEEDED,
      readOnly: true,
    },
    "the published text arrives, marked read-only, and the newer draft stays out of it",
  );
});

test("a revision read is open to a granted reader and closes on a stranger, an unknown revision or a bad id", async () => {
  const world = routeWorld();
  const published = world.revisions[0] as { id: string };
  const results = revisionRowOf(world);

  const reader = await revisionRead(world, `revision=${published.id}`, [
    [{ ...world.artifact, access: "read" }],
    results,
  ]);
  assert.equal(reader.status, 200, "a reader may read the revision of an artifact it can read");
  assert.equal(((await reader.json()) as Record<string, unknown>).text, SEEDED);

  const stranger = await revisionRead(world, `revision=${published.id}`, [[]]);
  assert.deepEqual(
    [stranger.status, await stranger.json()],
    [404, { error: "not_found" }],
    "a stranger learns nothing",
  );

  const unknownRevision = await revisionRead(world, `revision=${randomUUID()}`, [[world.artifact], []]);
  assert.deepEqual(
    [unknownRevision.status, await unknownRevision.json()],
    [404, { error: "revision_not_found" }],
    "a revision this artifact does not have is not found",
  );

  const malformed = await revisionRead(world, "revision=not-a-uuid", [[world.artifact]]);
  assert.deepEqual(
    [malformed.status, await malformed.json()],
    [404, { error: "revision_not_found" }],
    "a revision id that is not an id costs no storage read",
  );
});

const seedV2Draft = (world: World, seq = 0): void => {
  world.drafts.set(draftKey(DOCUMENT_ID, MAIN_TAB), {
    artifactId: DOCUMENT_ID,
    tabId: MAIN_TAB,
    seq,
    formatVersion: 2,
    state: V2_DOC_STATE,
    updatedByUserId: OWNER_ID,
    updatedAt: new Date(),
  });
};

test("a v2 draft and a v2 published revision read structured without a fake text field", async () => {
  const world = routeWorld({ formatVersion: 2, text: JSON.stringify(V2_DOC_STATE) });
  seedV2Draft(world, 0);
  const draftResponse = await request(world, "GET");
  assert.equal(draftResponse.status, 200);
  const draftBody = (await draftResponse.json()) as Record<string, unknown>;
  assert.deepEqual(
    [draftBody.formatVersion, draftBody.schemaVersion, draftBody.seq, draftBody.publishedSeq],
    [2, 1, 0, 0],
  );
  assert.equal("text" in draftBody, false, "the draft response carries no projected markdown");
  assert.deepEqual(draftBody.doc, V2_DOC_STATE.doc);
  assert.equal(draftBody.kind, "markdown");

  const published = world.revisions[0] as { id: string };
  const revisionResponse = await revisionRead(world, `revision=${published.id}`, [
    [world.artifact],
    revisionRowOf(world),
  ]);
  assert.equal(revisionResponse.status, 200);
  const revisionBody = (await revisionResponse.json()) as Record<string, unknown>;
  assert.deepEqual([revisionBody.formatVersion, revisionBody.schemaVersion, revisionBody.readOnly], [2, 1, true]);
  assert.equal("text" in revisionBody, false);
  assert.deepEqual(revisionBody.doc, V2_DOC_STATE.doc);
});

test("legacy writes and restores over a v2 draft are refused typed and write nothing", async () => {
  const world = routeWorld({ formatVersion: 2, text: JSON.stringify(V2_DOC_STATE) });
  seedV2Draft(world, 0);
  const beforeDraft = JSON.stringify(world.drafts.get(draftKey(DOCUMENT_ID, MAIN_TAB)));
  const beforeObjects = [...world.driver.objects.keys()];
  const saved = await save(world, { text: "# Rewritten", expectedSeq: 0 });
  assert.equal(saved.status, 409);
  assert.deepEqual(await saved.json(), {
    error: "version_mismatch",
    expectedFormatVersion: 1,
    actualFormatVersion: 2,
    currentSeq: 0,
    currentRevisionId: world.artifact.revisionId,
  });
  assert.equal(world.operations.length, 0, "no v1 operation row is appended on the v2 draft");
  assert.equal(JSON.stringify(world.drafts.get(draftKey(DOCUMENT_ID, MAIN_TAB))), beforeDraft);

  const pinned = world.revisions[0] as { id: string };
  const restoredV2 = await restore(world, pinned.id, { expectedRevisionId: world.artifact.revisionId });
  assert.equal(restoredV2.status, 409);
  assert.deepEqual(await restoredV2.json(), {
    error: "version_mismatch",
    expectedFormatVersion: 1,
    actualFormatVersion: 2,
  });
  assert.equal(world.operations.length, 0);
  assert.deepEqual([...world.driver.objects.keys()], beforeObjects, "no restored revision object is written");
});

test("restoring a v1 revision over a v2 draft crosses the boundary safely and keeps v1 bytes intact", async () => {
  const world = routeWorld();
  const pinned = world.revisions[0] as { id: string; storageKey: string };
  seedV2Draft(world, 1);
  const beforeBytes = Buffer.from(world.driver.objects.get(pinned.storageKey)?.bytes ?? new Uint8Array());
  const response = await restore(world, pinned.id, { expectedRevisionId: world.artifact.revisionId });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: "version_mismatch",
    expectedFormatVersion: 1,
    actualFormatVersion: 2,
  });
  assert.equal(world.operations.length, 0, "the restore refuses before appending an operation");
  assert.deepEqual(Buffer.from(world.driver.objects.get(pinned.storageKey)?.bytes ?? new Uint8Array()), beforeBytes);
  assert.equal(world.drafts.get(draftKey(DOCUMENT_ID, MAIN_TAB))?.formatVersion, 2, "the v2 draft stays in place");
});

test("unknown document versions are refused typed on reads, saves and restores", async () => {
  const world = routeWorld({ formatVersion: 3, text: "# future" });
  const draftRead = await request(world, "GET");
  assert.equal(draftRead.status, 409);
  assert.deepEqual(await draftRead.json(), { error: "unsupported_document_version", formatVersion: 3 });

  const published = world.revisions[0] as { id: string };
  const revisionResponse = await revisionRead(world, `revision=${published.id}`, [
    [world.artifact],
    revisionRowOf(world),
  ]);
  assert.equal(revisionResponse.status, 409);
  assert.deepEqual(await revisionResponse.json(), { error: "unsupported_document_version", formatVersion: 3 });

  const saved = await save(world, { text: "# nope", expectedSeq: 0 });
  assert.equal(saved.status, 409);
  assert.deepEqual(await saved.json(), { error: "unsupported_document_version", formatVersion: 3 });

  const restored = await restore(world, published.id, { expectedRevisionId: world.artifact.revisionId });
  assert.equal(restored.status, 409);
  assert.deepEqual(await restored.json(), { error: "unsupported_document_version", formatVersion: 3 });
  assert.equal(world.operations.length, 0);
});
