import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import OriginWebSocket from "ws";

import { readMarkdownFromFragment, replaceMarkdownInFragment } from "@artiflow/domain/markdown-doc";

import type { ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import {
  applyOperations,
  MAIN_TAB_ID,
  type ArtifactDocumentState,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
  type TabRecord,
} from "../apps/api/src/domain/documents/service.ts";
import {
  COLLAB_MARKDOWN_FIELD,
  attachRoomsToDocumentWrites,
  createRooms,
  type Rooms,
} from "../apps/api/src/collab/rooms.ts";
import { announceShareAccessChanged } from "../apps/api/src/collab/share-changes.ts";
import {
  attachCollabServer,
  attachCollabToShareChanges,
  COLLAB_CLOSE_TRY_AGAIN,
  documentAuthorizer,
  type CollabAuthorizer,
  type CollabServer,
} from "../apps/api/src/collab/socket.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";

const DOC_ID = "6f1c2a9e-4b7d-4e3a-9c1f-2d8e5b7a4c10";
const ORIGIN = "http://127.0.0.1:5173";
const NOW = new Date("2026-11-22T09:00:00.000Z");
const START = "# Start\n\nopening";
const AGENT = "# Start\n\nan agent wrote this";
const NOTES = "# Notes\n\nthe notes tab";

const draftKey = (artifactId: string, tabId: string = MAIN_TAB_ID): string => `${artifactId}:${tabId}`;

type FakeRevision = SnapshotRecord & { id: string; revision: number };
type FakeOperation = OperationRecord & { id: string };

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

function fakeStore(seed: { artifactId: string; publishedSeq?: number } = { artifactId: DOC_ID }) {
  const artifacts = new Map<string, { publishedSeq: number; currentRevisionId: string | null; kind: string }>();
  const drafts = new Map<string, DraftRecord>();
  const tabs = new Map<string, TabRecord>();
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
      const mine = revisions.filter((revision) => revision.artifactId === artifactId);
      const current = mine.find((revision) => revision.id === artifact.currentRevisionId);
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
    async readTabs(artifactId: string): Promise<TabRecord[]> {
      return [...tabs.values()].filter((tab) => tab.artifactId === artifactId);
    },
    async insertTab(input: { tab: TabRecord }): Promise<{ inserted: boolean }> {
      const key = draftKey(input.tab.artifactId, input.tab.tabId);
      if (tabs.has(key)) return { inserted: false };
      tabs.set(key, input.tab);
      return { inserted: true };
    },
    async readDraft(artifactId: string, tabId?: string): Promise<DraftRecord | null> {
      return drafts.get(draftKey(artifactId, tabId)) ?? null;
    },
    async insertDraftIfAbsent(record: DraftRecord): Promise<DraftRecord> {
      const key = draftKey(record.artifactId, record.tabId);
      if (!drafts.has(key)) drafts.set(key, record);
      return drafts.get(key) as DraftRecord;
    },
    async readOperation(artifactId: string, idempotencyKey: string): Promise<OperationRecord | null> {
      return operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null;
    },
    async readSnapshotAtOrBefore(artifactId: string, seq: number, tabId?: string) {
      const candidates = revisions
        .filter((row) => row.artifactId === artifactId && (row.tabId ?? MAIN_TAB_ID) === (tabId ?? MAIN_TAB_ID))
        .filter((row) => row.seqTo <= seq)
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
        if (
          input.draft &&
          operations.some(
            (row) =>
              row.artifactId === input.operation.artifactId &&
              (row.tabId ?? MAIN_TAB_ID) === (input.operation.tabId ?? MAIN_TAB_ID) &&
              row.result === "applied" &&
              row.seq === input.operation.seq,
          )
        )
          return { committed: false };
        operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        if (input.draft) drafts.set(draftKey(input.draft.artifactId, input.draft.tabId), input.draft);
        return { committed: true };
      }),
    commitSnapshot: (input) =>
      serial(async () => {
        const artifact = artifacts.get(input.revision.artifactId);
        if (!artifact) return { committed: false, revisionId: null, revisionNumber: null };
        if (
          artifact.publishedSeq !== input.expectedPublishedSeq ||
          (drafts.get(draftKey(input.revision.artifactId, input.revision.tabId))?.seq ?? artifact.publishedSeq) !==
            input.expectedDraftSeq
        )
          return { committed: false, revisionId: null, revisionNumber: null };
        const revisionNumber = revisions.filter((row) => row.artifactId === input.revision.artifactId).length + 1;
        const id = `revision-${revisionNumber}`;
        revisions.push({ ...input.revision, id, revision: revisionNumber });
        artifact.publishedSeq = input.revision.seqTo;
        artifact.currentRevisionId = id;
        return { committed: true, revisionId: id, revisionNumber };
      }),
  };
  artifacts.set(seed.artifactId, {
    publishedSeq: seed.publishedSeq ?? 0,
    currentRevisionId: null,
    kind: "markdown",
  });
  return {
    store,
    drafts,
    tabs,
    operations,
    revisions,
    addTab: (artifactId: string, tabId: string): void => {
      tabs.set(draftKey(artifactId, tabId), {
        artifactId,
        tabId,
        name: tabId,
        position: tabs.size,
        publishedSeq: 0,
        currentRevisionId: null,
      });
    },
    seedSnapshot: (driver: MemoryDriver, text: string): void => {
      const artifactId = seed.artifactId;
      const bytes = new TextEncoder().encode(text);
      const storageKey = `artifacts/revision-${revisions.length + 1}`;
      driver.seed(storageKey, bytes);
      const artifact = artifacts.get(artifactId) as {
        publishedSeq: number;
        currentRevisionId: string | null;
        kind: string;
      };
      const id = `revision-${revisions.length + 1}`;
      revisions.push({
        id,
        revision: revisions.length + 1,
        artifactId,
        formatVersion: 1,
        seqFrom: 0,
        seqTo: artifact.publishedSeq,
        sizeBytes: bytes.length,
        sha256: digestOf(text),
        storageKey,
        blockIndex: null,
        createdAt: NOW,
      });
      artifact.currentRevisionId = id;
    },
  };
}

const SESSION_COOKIE = "artiflow.session_token";
const ACCESS = new Map<string, { access: string; kind: string }>([
  [`person-1:${DOC_ID}`, { access: "owner", kind: "markdown" }],
  [`person-2:${DOC_ID}`, { access: "editor", kind: "markdown" }],
  [`person-3:${DOC_ID}`, { access: "reader", kind: "markdown" }],
  [`person-4:${DOC_ID}`, { access: "owner", kind: "html" }],
]);

const authorizer: CollabAuthorizer = documentAuthorizer({
  sessionUserId: async (headers: Headers): Promise<string | null> => {
    const cookie = headers.get("cookie") ?? "";
    const match = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(cookie);
    return match?.[1] ?? null;
  },
  documentAccess: async (userId: string, artifactId: string) => ACCESS.get(`${userId}:${artifactId}`) ?? null,
});

const documentText = (doc: Y.Doc): string => readMarkdownFromFragment(doc.getXmlFragment(COLLAB_MARKDOWN_FIELD));

function writeDocument(doc: Y.Doc, text: string): void {
  doc.transact(() => replaceMarkdownInFragment(doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), text), "test-client");
}

function paragraphText(doc: Y.Doc): Y.XmlText {
  const paragraph = doc
    .getXmlFragment(COLLAB_MARKDOWN_FIELD)
    .toArray()
    .find((item) => item instanceof Y.XmlElement && item.nodeName === "paragraph");
  assert.ok(paragraph instanceof Y.XmlElement, "the room document has a paragraph to type into");
  const text = paragraph.get(0);
  assert.ok(text instanceof Y.XmlText, "the paragraph carries text");
  return text;
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function socketFor(cookie: string): typeof OriginWebSocket {
  return class extends OriginWebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      super(address, protocols, { origin: ORIGIN, headers: { cookie: `${SESSION_COOKIE}=${cookie}` } });
    }
  } as unknown as typeof OriginWebSocket;
}

type Harness = {
  baseUrl: string;
  rooms: Rooms;
  collab: CollabServer;
  close: () => Promise<void>;
};

async function startHarness(
  rooms: Rooms,
  reauthorizeMs?: number,
  authorize: CollabAuthorizer = authorizer,
): Promise<Harness> {
  const server = createServer((_request, response) => {
    response.statusCode = 404;
    response.end();
  });
  const collab = attachCollabServer({ server, rooms, authorize, allowedOrigin: ORIGIN, reauthorizeMs });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `ws://127.0.0.1:${port}/api/collab`,
    rooms,
    collab,
    close: async (): Promise<void> => {
      await collab.close();
      await rooms.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function collabFor(seeded: ReturnType<typeof fakeStore>, artifactStore: ArtifactStore) {
  return createRooms({ store: seeded.store, artifactStore, debounceMs: 25, log: (): void => undefined });
}

function gatedJoin(rooms: Rooms): { rooms: Rooms; joined: Promise<void>; release: () => void } {
  let release: () => void = () => undefined;
  let started: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const joined = new Promise<void>((resolve) => {
    started = resolve;
  });
  return {
    rooms: {
      ...rooms,
      join: async (input) => {
        started();
        await gate;
        return rooms.join(input);
      },
    },
    joined,
    release,
  };
}

function varUintBytes(value: number): number[] {
  const bytes: number[] = [];
  let remaining = value;
  while (remaining > 127) {
    bytes.push((remaining % 128) | 128);
    remaining = Math.floor(remaining / 128);
  }
  bytes.push(remaining);
  return bytes;
}

function editMessage(text: string): Uint8Array {
  const doc = new Y.Doc();
  writeDocument(doc, text);
  const update = Y.encodeStateAsUpdate(doc);
  return Uint8Array.from([0, 2, ...varUintBytes(update.byteLength), ...update]);
}

type Refusal = { code: number | null; reason: string; messages: number };

async function refusalOf(url: string, cookie: string | null): Promise<Refusal> {
  const socket =
    cookie === null
      ? new OriginWebSocket(url, { origin: ORIGIN })
      : new OriginWebSocket(url, { origin: ORIGIN, headers: { cookie: `${SESSION_COOKIE}=${cookie}` } });
  const messages: unknown[] = [];
  let code: number | null = null;
  let reason = "";
  socket.on("message", (data) => messages.push(data));
  socket.on("close", (closed: number, why: Buffer) => {
    code = closed;
    reason = why.toString("utf8");
  });
  socket.on("error", () => undefined);
  await waitFor(() => code !== null, `the socket to close (${cookie ?? "no cookie"})`);
  await new Promise((resolve) => setTimeout(resolve, 25));
  return { code, reason, messages: messages.length };
}

async function upgradeStatus(url: string, origin: string | undefined): Promise<number | "open" | "dropped"> {
  const socket = new OriginWebSocket(url, {
    ...(origin === undefined ? {} : { origin }),
    headers: { cookie: `${SESSION_COOKIE}=person-1` },
  });
  return await new Promise((resolve) => {
    socket.on("unexpected-response", (_request, response) => {
      resolve(response.statusCode ?? 0);
      socket.terminate();
    });
    socket.on("open", () => {
      resolve("open");
      socket.terminate();
    });
    socket.on("error", () => resolve("dropped"));
  });
}

test("two clients join the same document, load its draft and converge on an update", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID, publishedSeq: 2 });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms);
  const first = new Y.Doc();
  const second = new Y.Doc();
  const firstProvider = new WebsocketProvider(harness.baseUrl, DOC_ID, first, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-1") as never,
  });
  const secondProvider = new WebsocketProvider(harness.baseUrl, DOC_ID, second, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-2") as never,
  });
  try {
    await waitFor(() => firstProvider.synced, "the first client to sync");
    await waitFor(() => secondProvider.synced, "the second client to sync");
    assert.equal(documentText(first), START, "the room loads the draft text");
    assert.equal(documentText(second), START);
    assert.equal(rooms.size(), 1, "both clients share one room");
    writeDocument(first, `${START}\n\nwritten by the first client`);
    await waitFor(
      () => documentText(second).includes("written by the first client"),
      "the update to reach the second client",
    );
    writeDocument(second, `reply\n${START}\n\nwritten by the first client`);
    await waitFor(() => documentText(first).startsWith("reply\n"), "the update to reach the first client");
  } finally {
    firstProvider.destroy();
    secondProvider.destroy();
    first.destroy();
    second.destroy();
    await harness.close();
  }
});

test("two clients typing at once merge into a single flushed operation that carries both edits", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 400, log: (): void => undefined });
  const harness = await startHarness(rooms);
  const first = new Y.Doc();
  const second = new Y.Doc();
  const firstProvider = new WebsocketProvider(harness.baseUrl, DOC_ID, first, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-1") as never,
  });
  const secondProvider = new WebsocketProvider(harness.baseUrl, DOC_ID, second, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-2") as never,
  });
  const draftText = (): string =>
    (seeded.drafts.get(draftKey(DOC_ID, MAIN_TAB_ID))?.state as { text: string } | undefined)?.text ?? "";
  try {
    await waitFor(() => firstProvider.synced && secondProvider.synced, "both clients to sync");
    assert.equal(documentText(first), START);
    paragraphText(first).insert(0, "first writer: ");
    paragraphText(second).insert(0, "second writer: ");
    await waitFor(
      () => documentText(first).includes("first writer: ") && documentText(first).includes("second writer: "),
      "the two concurrent edits to merge in the first client",
    );
    await waitFor(() => seeded.operations.length === 1, "the merged flush");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(seeded.operations.length, 1, "one operation carries both concurrent edits");
    assert.ok(
      draftText().includes("first writer: ") && draftText().includes("second writer: "),
      `the stored text keeps both edits: ${JSON.stringify(draftText())}`,
    );
    const ops = JSON.stringify(seeded.operations[0]?.ops);
    assert.ok(ops.includes("first writer: ") && ops.includes("second writer: "), "the operation itself names both");
  } finally {
    firstProvider.destroy();
    secondProvider.destroy();
    first.destroy();
    second.destroy();
    await harness.close();
  }
});

test("an unauthorized, foreign or read-only socket is closed with a policy code and receives no document", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID, publishedSeq: 2 });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms);
  const url = `${harness.baseUrl}/${DOC_ID}`;
  try {
    assert.deepEqual(await refusalOf(url, null), { code: 4401, reason: "unauthorized", messages: 0 });
    assert.deepEqual(await refusalOf(url, "person-9"), { code: 4404, reason: "not_found", messages: 0 });
    assert.deepEqual(await refusalOf(url, "person-3"), { code: 4403, reason: "forbidden", messages: 0 });
    assert.deepEqual(await refusalOf(url, "person-4"), { code: 4403, reason: "not_a_document", messages: 0 });
    assert.equal(rooms.size(), 0, "a refused socket opens no room");
  } finally {
    await harness.close();
  }
});

test("an agent write reaches the room and its connected clients after invalidation", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore } = memoryStore();
  const rooms = collabFor(seeded, artifactStore);
  const detach = attachRoomsToDocumentWrites(rooms);
  const harness = await startHarness(rooms);
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(harness.baseUrl, DOC_ID, doc, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-1") as never,
  });
  try {
    await waitFor(() => provider.synced, "the human client to sync");
    writeDocument(doc, `typed before the agent\n${START}`);
    await waitFor(() => seeded.operations.length === 1, "the human edit to flush");
    const applied = await applyOperations({
      store: seeded.store,
      artifactStore,
      artifactId: DOC_ID,
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: 1,
      idempotencyKey: "agent-key-1",
      ops: [{ op: "replace_document", text: AGENT }],
      now: NOW,
    });
    assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
    await waitFor(() => documentText(doc) === AGENT, "the agent text to reach the client");
  } finally {
    detach();
    provider.destroy();
    doc.destroy();
    await harness.close();
  }
});

test("a human flush that landed first makes the racing agent write refuse instead of merging", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore } = memoryStore();
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms);
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(harness.baseUrl, DOC_ID, doc, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-1") as never,
  });
  try {
    await waitFor(() => provider.synced, "the human client to sync");
    writeDocument(doc, `the human wrote first\n${START}`);
    await waitFor(() => seeded.operations.length === 1, "the human edit to flush");
    const refused = await applyOperations({
      store: seeded.store,
      artifactStore,
      artifactId: DOC_ID,
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: 0,
      idempotencyKey: "agent-key-1",
      ops: [{ op: "replace_document", text: AGENT }],
      now: NOW,
    });
    assert.equal(refused.ok, false, "the agent's base sequence is stale");
    if (refused.ok) return;
    assert.equal(refused.kind, "concurrent_edit");
    assert.equal(refused.currentSeq, 1);
    assert.equal(seeded.operations.length, 1, "the refused agent write appends no row");
  } finally {
    provider.destroy();
    doc.destroy();
    await harness.close();
  }
});

test("an upgrade from another origin, or with no origin, is refused before the socket opens", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms);
  const url = `${harness.baseUrl}/${DOC_ID}`;
  try {
    assert.equal(await upgradeStatus(url, "https://attacker.example"), 403);
    assert.equal(await upgradeStatus(url, undefined), 403);
    assert.equal(await upgradeStatus(url, ORIGIN), "open");
  } finally {
    await harness.close();
  }
});

test("a malformed or non-UUID document address is refused and the server keeps serving", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms);
  try {
    assert.equal(await upgradeStatus(`${harness.baseUrl}/%E0%A4%A`, ORIGIN), 400);
    assert.equal(await upgradeStatus(`${harness.baseUrl}/%`, ORIGIN), 400);
    assert.equal(await upgradeStatus(`${harness.baseUrl}/not-a-document`, ORIGIN), 404);
    assert.equal(await upgradeStatus(`${harness.baseUrl}/${DOC_ID}`, ORIGIN), "open");
  } finally {
    await harness.close();
  }
});

test("an open socket is closed once its access is revoked", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms, 20);
  const key = `person-2:${DOC_ID}`;
  const granted = ACCESS.get(key);
  assert.ok(granted, "the editor starts with access");
  const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-2` },
  });
  let code: number | null = null;
  socket.on("close", (closed: number) => {
    code = closed;
  });
  socket.on("error", () => undefined);
  try {
    await waitFor(() => rooms.size() === 1, "the editor to join the room");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(code, null, "a socket with access stays open across checks");
    ACCESS.delete(key);
    await waitFor(() => code !== null, "the revoked socket to close");
    assert.equal(code, 4404);
  } finally {
    ACCESS.set(key, granted);
    socket.terminate();
    await harness.close();
  }
});

test("a share change to reader or commenter closes an open editor without waiting for the interval", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms, 60_000);
  const detach = attachCollabToShareChanges(harness.collab);
  const key = `person-2:${DOC_ID}`;
  const granted = ACCESS.get(key);
  assert.ok(granted, "the editor starts with access");
  try {
    for (const role of ["reader", "commenter"]) {
      ACCESS.set(key, granted);
      const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
        origin: ORIGIN,
        headers: { cookie: `${SESSION_COOKIE}=person-2` },
      });
      let code: number | null = null;
      socket.on("close", (closed: number) => {
        code = closed;
      });
      socket.on("error", () => undefined);
      await waitFor(() => rooms.size() === 1, "the editor to join the room");
      assert.equal(code, null, "an editor stays connected");
      ACCESS.set(key, { access: role, kind: "markdown" });
      announceShareAccessChanged({ artifactId: DOC_ID, userId: "person-2" });
      await waitFor(() => code !== null, `the ${role} downgrade to close the socket`);
      assert.equal(code, 4403, `an editor changed to ${role} no longer qualifies`);
      socket.terminate();
      await waitFor(() => rooms.size() === 0, "the room to close after the socket");
    }
  } finally {
    ACCESS.set(key, granted);
    detach();
    await harness.close();
  }
});

test("removing a share closes that editor as not found without waiting for the interval", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms, 60_000);
  const detach = attachCollabToShareChanges(harness.collab);
  const key = `person-2:${DOC_ID}`;
  const granted = ACCESS.get(key);
  assert.ok(granted, "the editor starts with access");
  const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-2` },
  });
  let code: number | null = null;
  socket.on("close", (closed: number) => {
    code = closed;
  });
  socket.on("error", () => undefined);
  try {
    await waitFor(() => rooms.size() === 1, "the editor to join the room");
    ACCESS.delete(key);
    announceShareAccessChanged({ artifactId: DOC_ID, userId: "person-2" });
    await waitFor(() => code !== null, "the removed editor's socket to close");
    assert.equal(code, 4404);
  } finally {
    ACCESS.set(key, granted);
    socket.terminate();
    detach();
    await harness.close();
  }
});

test("changing a reader to editor leaves the open sessions of other people untouched", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms, 60_000);
  const detach = attachCollabToShareChanges(harness.collab);
  const readerKey = `person-3:${DOC_ID}`;
  const readerAccess = ACCESS.get(readerKey);
  assert.ok(readerAccess, "the reader starts with read access");
  const owner = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-1` },
  });
  const editor = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-2` },
  });
  let ownerCode: number | null = null;
  let editorCode: number | null = null;
  owner.on("close", (closed: number) => {
    ownerCode = closed;
  });
  editor.on("close", (closed: number) => {
    editorCode = closed;
  });
  owner.on("error", () => undefined);
  editor.on("error", () => undefined);
  try {
    await waitFor(() => rooms.room(DOC_ID, MAIN_TAB_ID)?.clients.size === 2, "both sessions to join");
    ACCESS.set(readerKey, { access: "editor", kind: "markdown" });
    announceShareAccessChanged({ artifactId: DOC_ID, userId: "person-3" });
    announceShareAccessChanged({ artifactId: DOC_ID, userId: "person-2" });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(ownerCode, null, "the owner's session stays open");
    assert.equal(editorCode, null, "an editor who still qualifies stays open");
    assert.equal(rooms.room(DOC_ID, MAIN_TAB_ID)?.clients.size, 2, "both sessions are still attached");
  } finally {
    ACCESS.set(readerKey, readerAccess);
    owner.terminate();
    editor.terminate();
    detach();
    await harness.close();
  }
});

test("the legacy artifact address and an explicit main address join the same main-tab room", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID, publishedSeq: 2 });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms);
  const legacy = new Y.Doc();
  const explicit = new Y.Doc();
  const legacyProvider = new WebsocketProvider(harness.baseUrl, DOC_ID, legacy, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-1") as never,
  });
  const explicitProvider = new WebsocketProvider(harness.baseUrl, `${DOC_ID}/${MAIN_TAB_ID}`, explicit, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-2") as never,
  });
  try {
    await waitFor(() => legacyProvider.synced && explicitProvider.synced, "both clients to sync");
    assert.equal(documentText(legacy), START);
    assert.equal(documentText(explicit), START);
    assert.equal(rooms.size(), 1, "the legacy and the explicit main address share one room");
    assert.equal(rooms.room(DOC_ID, MAIN_TAB_ID)?.clients.size, 2);
    writeDocument(legacy, `${START}\n\nfrom the legacy client`);
    await waitFor(
      () => documentText(explicit).includes("from the legacy client"),
      "the update to reach the client on the explicit main address",
    );
  } finally {
    legacyProvider.destroy();
    explicitProvider.destroy();
    legacy.destroy();
    explicit.destroy();
    await harness.close();
  }
});

test("a tab address opens only its own tab's room and its flushes stay in that tab", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore } = memoryStore();
  seeded.addTab(DOC_ID, "notes");
  seeded.drafts.set(draftKey(DOC_ID, "notes"), {
    artifactId: DOC_ID,
    tabId: "notes",
    seq: 0,
    formatVersion: 1,
    state: { formatVersion: 1, text: NOTES },
    updatedByUserId: null,
    updatedAt: NOW,
  });
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms);
  const mainDoc = new Y.Doc();
  const notesDoc = new Y.Doc();
  const mainProvider = new WebsocketProvider(harness.baseUrl, DOC_ID, mainDoc, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-1") as never,
  });
  const notesProvider = new WebsocketProvider(harness.baseUrl, `${DOC_ID}/notes`, notesDoc, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-2") as never,
  });
  try {
    await waitFor(() => mainProvider.synced && notesProvider.synced, "both clients to sync");
    assert.equal(documentText(mainDoc), "", "the main address loads the main draft");
    assert.equal(documentText(notesDoc), NOTES, "the tab address loads that tab's draft");
    assert.notEqual(rooms.room(DOC_ID, MAIN_TAB_ID), rooms.room(DOC_ID, "notes"));
    assert.equal(rooms.size(), 2, "one room per tab");

    writeDocument(notesDoc, `${NOTES}\n\nonly in the notes tab`);
    await waitFor(() => seeded.operations.length === 1, "the notes flush");
    assert.equal(seeded.operations[0]?.tabId, "notes", "the flush names the tab it was typed in");
    assert.equal(documentText(mainDoc), "", "the main tab sees nothing of the notes edit");
    assert.equal(
      (seeded.drafts.get(draftKey(DOC_ID, MAIN_TAB_ID))?.state as { text: string } | undefined)?.text,
      "",
      "the main draft keeps its own text",
    );
    assert.equal(
      (seeded.drafts.get(draftKey(DOC_ID, "notes"))?.state as { text: string } | undefined)?.text,
      `${NOTES}\n\nonly in the notes tab`,
      "the notes draft keeps the typed text",
    );
  } finally {
    mainProvider.destroy();
    notesProvider.destroy();
    mainDoc.destroy();
    notesDoc.destroy();
    await harness.close();
  }
});

test("a malformed tab address is refused and an unknown tab closes the socket", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore } = memoryStore();
  const rooms = collabFor(seeded, artifactStore);
  const harness = await startHarness(rooms);
  try {
    assert.equal(await upgradeStatus(`${harness.baseUrl}/${DOC_ID}/Bad_Tab`, ORIGIN), 400);
    assert.equal(await upgradeStatus(`${harness.baseUrl}/${DOC_ID}/main/extra`, ORIGIN), 400);
    assert.equal(await upgradeStatus(`${harness.baseUrl}/${DOC_ID}/%E0%A4%A`, ORIGIN), 400);
    assert.deepEqual(await refusalOf(`${harness.baseUrl}/${DOC_ID}/notes`, "person-1"), {
      code: 4404,
      reason: "unknown_tab",
      messages: 0,
    });
  } finally {
    await harness.close();
  }
});

test("a share removed while the room is joining closes the socket without applying a queued edit", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const base = collabFor(seeded, artifactStore);
  const gated = gatedJoin(base);
  const harness = await startHarness(gated.rooms, 60_000);
  const key = `person-2:${DOC_ID}`;
  const granted = ACCESS.get(key);
  assert.ok(granted, "the editor starts with access");
  const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-2` },
  });
  let code: number | null = null;
  socket.on("close", (closed: number) => {
    code = closed;
  });
  socket.on("error", () => undefined);
  const opened = new Promise<void>((resolve) => {
    socket.on("open", () => resolve());
  });
  try {
    await Promise.all([gated.joined, opened]);
    ACCESS.delete(key);
    socket.send(editMessage("# Queued\n\nwhile the share was removed"));
    gated.release();
    await waitFor(() => code !== null, "the socket to close");
    assert.equal(code, 4404);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(seeded.operations.length, 0, "the queued edit was never applied");
    assert.equal(base.size(), 0, "the room was released");
  } finally {
    ACCESS.set(key, granted);
    socket.terminate();
    await harness.close();
  }
});

test("an editor changed to a viewer while the room is joining has its queued edit refused", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const base = collabFor(seeded, artifactStore);
  const gated = gatedJoin(base);
  const harness = await startHarness(gated.rooms, 60_000);
  const key = `person-2:${DOC_ID}`;
  const granted = ACCESS.get(key);
  assert.ok(granted, "the editor starts with access");
  const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-2` },
  });
  let code: number | null = null;
  socket.on("close", (closed: number) => {
    code = closed;
  });
  socket.on("error", () => undefined);
  const opened = new Promise<void>((resolve) => {
    socket.on("open", () => resolve());
  });
  try {
    await Promise.all([gated.joined, opened]);
    ACCESS.set(key, { access: "reader", kind: "markdown" });
    socket.send(editMessage("# Queued\n\nwhile the role was downgraded"));
    gated.release();
    await waitFor(() => code !== null, "the socket to close");
    assert.equal(code, 4403);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(seeded.operations.length, 0, "the queued edit was refused");
    assert.equal(base.size(), 0, "the room was released");
  } finally {
    ACCESS.set(key, granted);
    socket.terminate();
    await harness.close();
  }
});

test("a normal connection still synchronises its queued messages", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const base = collabFor(seeded, artifactStore);
  const gated = gatedJoin(base);
  const harness = await startHarness(gated.rooms, 60_000);
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(harness.baseUrl, DOC_ID, doc, {
    disableBc: true,
    WebSocketPolyfill: socketFor("person-1") as never,
  });
  try {
    await gated.joined;
    await waitFor(() => provider.ws !== null && provider.ws.readyState === 1, "the client socket to open");
    writeDocument(doc, `# Queued before the join\n\n${START}`);
    gated.release();
    await waitFor(() => provider.synced, "the normal connection to synchronise");
    assert.match(documentText(doc), /Queued before the join/);
    await waitFor(() => seeded.operations.length >= 1, "the queued edit to flush");
  } finally {
    provider.destroy();
    doc.destroy();
    await harness.close();
  }
});

test("a socket closed during the second authorization read releases its room once", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const base = collabFor(seeded, artifactStore);
  let leaves = 0;
  const rooms: Rooms = {
    ...base,
    leave: async (input) => {
      leaves += 1;
      return base.leave(input);
    },
  };
  let reads = 0;
  let releaseRead: () => void = () => undefined;
  let readStarted: () => void = () => undefined;
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    readStarted = resolve;
  });
  const authorize: CollabAuthorizer = async (input) => {
    reads += 1;
    if (reads === 2) {
      readStarted();
      await readGate;
    }
    return authorizer(input);
  };
  const harness = await startHarness(rooms, 60_000, authorize);
  const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-1` },
  });
  socket.on("error", () => undefined);
  try {
    await waiting;
    assert.equal(leaves, 0, "the room is joined while the second read is pending");
    assert.equal(base.size(), 1);
    assert.equal(reads, 2);
    socket.close();
    await waitFor(() => leaves === 1, "the closed socket to release its room");
    await waitFor(() => base.size() === 0, "the room to be removed");
    releaseRead();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(leaves, 1, "the room is released once");
    harness.collab.reauthorize({ artifactId: DOC_ID, userId: "person-1" });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(reads, 2, "the closed session is no longer reauthorized");
  } finally {
    releaseRead();
    socket.terminate();
    await harness.close();
  }
});

test("an edit sent after a periodic refusal by a silent client is not applied and the socket is terminated", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const base = collabFor(seeded, artifactStore);
  const harness = await startHarness(base, 20);
  const key = `person-2:${DOC_ID}`;
  const granted = ACCESS.get(key);
  assert.ok(granted, "the editor starts with access");
  const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-2` },
  });
  socket.on("error", () => undefined);
  const opened = new Promise<void>((resolve) => {
    socket.once("open", () => resolve());
  });
  const synced = new Promise<void>((resolve) => {
    socket.once("message", () => resolve());
  });
  try {
    await Promise.all([opened, synced]);
    socket.pause();
    ACCESS.set(key, { access: "reader", kind: "markdown" });
    await waitFor(() => base.size() === 0, "the refused session to leave its room");
    socket.send(editMessage("# Refused\n\nwritten after the refusal"));
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(seeded.operations.length, 0, "the edit after the refusal was not applied");
    assert.equal(harness.collab.socketCount(), 1, "the silent client has not answered the close");
    await waitFor(() => harness.collab.socketCount() === 0, "the silent client to be terminated", 2500);
  } finally {
    ACCESS.set(key, granted);
    socket.terminate();
    await harness.close();
  }
});

test("an edit sent after an announced refusal by a silent client is not applied and the socket is terminated", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const base = collabFor(seeded, artifactStore);
  const harness = await startHarness(base, 60_000);
  const detach = attachCollabToShareChanges(harness.collab);
  const key = `person-2:${DOC_ID}`;
  const granted = ACCESS.get(key);
  assert.ok(granted, "the editor starts with access");
  const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-2` },
  });
  socket.on("error", () => undefined);
  const opened = new Promise<void>((resolve) => {
    socket.once("open", () => resolve());
  });
  const synced = new Promise<void>((resolve) => {
    socket.once("message", () => resolve());
  });
  try {
    await Promise.all([opened, synced]);
    socket.pause();
    ACCESS.delete(key);
    announceShareAccessChanged({ artifactId: DOC_ID, userId: "person-2" });
    await waitFor(() => base.size() === 0, "the refused session to leave its room");
    socket.send(editMessage("# Refused\n\nwritten after the announced refusal"));
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(seeded.operations.length, 0, "the edit after the refusal was not applied");
    assert.equal(harness.collab.socketCount(), 1, "the silent client has not answered the close");
    await waitFor(() => harness.collab.socketCount() === 0, "the silent client to be terminated", 2500);
  } finally {
    ACCESS.set(key, granted);
    socket.terminate();
    detach();
    await harness.close();
  }
});

test("a failed second read closes with try again later, applies nothing and releases the room once", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const base = collabFor(seeded, artifactStore);
  let leaves = 0;
  const rooms: Rooms = {
    ...base,
    leave: async (input) => {
      leaves += 1;
      return base.leave(input);
    },
  };
  let reads = 0;
  let rejectRead: (error: Error) => void = () => undefined;
  let readStarted: () => void = () => undefined;
  const readGate = new Promise<never>((_, reject) => {
    rejectRead = reject;
  });
  const waiting = new Promise<void>((resolve) => {
    readStarted = resolve;
  });
  const authorize: CollabAuthorizer = async (input) => {
    reads += 1;
    if (reads === 2) {
      readStarted();
      await readGate;
    }
    return authorizer(input);
  };
  const harness = await startHarness(rooms, 60_000, authorize);
  const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-2` },
  });
  let code: number | null = null;
  socket.on("close", (closed: number) => {
    code = closed;
  });
  socket.on("error", () => undefined);
  const opened = new Promise<void>((resolve) => {
    socket.once("open", () => resolve());
  });
  try {
    await Promise.all([opened, waiting]);
    socket.send(editMessage("# Queued\n\nwhile the second read was pending"));
    rejectRead(new Error("lookup failed"));
    await waitFor(() => code !== null, "the socket to close after the failed read");
    assert.equal(code, COLLAB_CLOSE_TRY_AGAIN);
    assert.equal(code, 1013);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(seeded.operations.length, 0, "the queued edit was not applied");
    assert.equal(leaves, 1, "the room was released once");
    await waitFor(() => base.size() === 0, "the room to be removed");
    harness.collab.reauthorize({ artifactId: DOC_ID, userId: "person-2" });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(reads, 2, "the closed session is no longer reauthorized");
  } finally {
    rejectRead(new Error("cleanup"));
    socket.terminate();
    await harness.close();
  }
});

test("a failed periodic read keeps the open session", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const base = collabFor(seeded, artifactStore);
  let reads = 0;
  const authorize: CollabAuthorizer = async (input) => {
    reads += 1;
    if (reads >= 3) throw new Error("periodic lookup failed");
    return authorizer(input);
  };
  const harness = await startHarness(base, 20, authorize);
  const socket = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-1` },
  });
  let code: number | null = null;
  socket.on("close", (closed: number) => {
    code = closed;
  });
  socket.on("error", () => undefined);
  const synced = new Promise<void>((resolve) => {
    socket.once("message", () => resolve());
  });
  try {
    await synced;
    await waitFor(() => reads >= 3, "the periodic read to fail");
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(code, null, "the session stays open after a failed periodic read");
    assert.equal(harness.collab.socketCount(), 1);
    assert.equal(base.size(), 1, "the room is still joined");
    const before = reads;
    harness.collab.reauthorize({ artifactId: DOC_ID, userId: "person-1" });
    await waitFor(() => reads > before, "the registered session to be checked again");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(code, null);
    assert.equal(harness.collab.socketCount(), 1);
  } finally {
    socket.terminate();
    await harness.close();
  }
});

test("a malformed queued message stops the loop so the following edit is not applied and reaches nobody", async () => {
  const seeded = fakeStore({ artifactId: DOC_ID });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const base = collabFor(seeded, artifactStore);
  let reads = 0;
  let releaseRead: () => void = () => undefined;
  let readStarted: () => void = () => undefined;
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    readStarted = resolve;
  });
  const authorize: CollabAuthorizer = async (input) => {
    reads += 1;
    if (reads === 2) {
      readStarted();
      await readGate;
    }
    return authorizer(input);
  };
  const harness = await startHarness(base, 60_000, authorize);
  const first = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-2` },
  });
  first.on("error", () => undefined);
  let firstCode: number | null = null;
  first.on("close", (closed: number) => {
    firstCode = closed;
  });
  const firstOpened = new Promise<void>((resolve) => {
    first.once("open", () => resolve());
  });
  const second = new OriginWebSocket(`${harness.baseUrl}/${DOC_ID}`, {
    origin: ORIGIN,
    headers: { cookie: `${SESSION_COOKIE}=person-1` },
  });
  second.on("error", () => undefined);
  const secondMessages: unknown[] = [];
  second.on("message", (data: unknown) => secondMessages.push(data));
  const secondSynced = new Promise<void>((resolve) => {
    second.once("message", () => resolve());
  });
  let secondCode: number | null = null;
  second.on("close", (closed: number) => {
    secondCode = closed;
  });
  try {
    await Promise.all([firstOpened, waiting]);
    await secondSynced;
    await waitFor(() => base.room(DOC_ID, MAIN_TAB_ID)?.clients.size === 2, "the second person to join the same room");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const deliveredBefore = secondMessages.length;
    first.send(Uint8Array.from([0, 99]));
    first.send(editMessage("# Queued after the malformed message\n\nshould never apply"));
    releaseRead();
    await waitFor(() => firstCode !== null, "the first client to be refused as a protocol error");
    assert.equal(firstCode, 1002);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(seeded.operations.length, 0, "nothing was saved");
    assert.equal(base.room(DOC_ID, MAIN_TAB_ID)?.clients.size, 1, "only the second person stays in the room");
    assert.equal(secondMessages.length, deliveredBefore, "nothing reaches the second person");
    assert.equal(secondCode, null, "the second person's session stays open");
    const room = base.room(DOC_ID, MAIN_TAB_ID);
    assert.ok(room, "the room is still open for the second person");
    assert.equal(readMarkdownFromFragment(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD)), START);
  } finally {
    first.terminate();
    second.terminate();
    await harness.close();
  }
});
