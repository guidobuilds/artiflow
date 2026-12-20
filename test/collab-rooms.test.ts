import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  applyOperations,
  openDraft,
  MAIN_TAB_ID,
  type ArtifactDocumentState,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
  type TabRecord,
} from "../apps/api/src/domain/documents/service.ts";
import { readMarkdownFromFragment, replaceMarkdownInFragment } from "@artiflow/domain/markdown-doc";
import {
  COLLAB_MARKDOWN_FIELD,
  attachRoomsToDocumentWrites,
  createRooms,
  type Room,
  type RoomConnection,
} from "../apps/api/src/collab/rooms.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";

const NOW = new Date("2026-11-22T09:00:00.000Z");
const START = "# Start\n\nopening";
const EDITED = "# Start\n\nopening edited by a human";
const AGENT = "# Start\n\nopening edited by an agent";
const NOTES = "# Notes\n\nthe notes tab";

const draftKey = (artifactId: string, tabId: string = MAIN_TAB_ID): string => `${artifactId}:${tabId}`;

type FakeRevision = SnapshotRecord & { id: string; revision: number };
type FakeOperation = OperationRecord & { id: string };

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

function fakeStore(seed: { artifactId: string; publishedSeq?: number } = { artifactId: "a1" }) {
  const artifacts = new Map<string, { publishedSeq: number; currentRevisionId: string | null; kind: string }>();
  const drafts = new Map<string, DraftRecord>();
  const tabs = new Map<string, TabRecord>();
  const operations: FakeOperation[] = [];
  const revisions: FakeRevision[] = [];
  let gate: Promise<void> | null = null;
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
    async readAppliedOperations(
      artifactId: string,
      afterSeq: number,
      toSeq: number,
      tabId?: string,
    ): Promise<OperationRecord[]> {
      return operations
        .filter((row) => row.artifactId === artifactId && row.result === "applied")
        .filter((row) => (row.tabId ?? MAIN_TAB_ID) === (tabId ?? MAIN_TAB_ID))
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((left, right) => left.seq - right.seq);
    },
    commitOperation: (input) =>
      serial(async () => {
        if (gate !== null) await gate;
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
    holdCommits: () => {
      let release = (): void => undefined;
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        gate = null;
        release();
      };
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

type Seeded = ReturnType<typeof fakeStore>;

const textOf = (seeded: Seeded, artifactId = "a1", tabId: string = MAIN_TAB_ID): string => {
  const draft = seeded.drafts.get(draftKey(artifactId, tabId));
  assert.ok(draft, "the draft exists");
  return (draft.state as { text: string }).text;
};

const roomText = (room: Room): string => readMarkdownFromFragment(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD));

function editRoom(room: Room, text: string): void {
  room.doc.transact(() => replaceMarkdownInFragment(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), text), null);
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function client(userId: string): RoomConnection & { updates: Uint8Array[]; awareness: Uint8Array[] } {
  const updates: Uint8Array[] = [];
  const awareness: Uint8Array[] = [];
  return {
    userId,
    updates,
    awareness,
    sendUpdate: (update: Uint8Array): void => {
      updates.push(update);
    },
    sendAwareness: (update: Uint8Array): void => {
      awareness.push(update);
    },
  };
}

async function joined(
  seeded: Seeded,
  rooms: ReturnType<typeof createRooms>,
  userId: string,
  tabId: string = MAIN_TAB_ID,
): Promise<{ room: Room; socket: ReturnType<typeof client> }> {
  const socket = client(userId);
  const outcome = await rooms.join({ artifactId: "a1", tabId, connection: socket });
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.reason);
  if (!outcome.ok) throw new Error("unreachable");
  return { room: outcome.room, socket };
}

test("the first join loads the current draft and a second join shares the same room", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 2 });
  const { store: artifactStore, driver } = memoryStore();
  seeded.seedSnapshot(driver, START);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 20, log: (): void => undefined });
  const first = await joined(seeded, rooms, "person-1");
  assert.equal(roomText(first.room), START, "the room loads the draft text into its fragment");
  const second = await joined(seeded, rooms, "person-2");
  assert.equal(second.room, first.room, "one room per artifact");
  assert.equal(rooms.size(), 1);
  assert.deepEqual(
    [...first.room.clients].map((entry) => entry.userId),
    ["person-1", "person-2"],
  );
  await rooms.closeAll();
});

test("opening and closing a document whose stored text is not canonical appends no operation", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  const raw = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
  seeded.drafts.set(draftKey("a1"), {
    artifactId: "a1",
    tabId: MAIN_TAB_ID,
    seq: 0,
    formatVersion: 1,
    state: { formatVersion: 1, text: raw },
    updatedByUserId: null,
    updatedAt: NOW,
  });
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 20, log: (): void => undefined });
  const { room, socket } = await joined(seeded, rooms, "person-1");
  assert.notEqual(roomText(room), raw, "the fixture is a stored text the editor serialises differently");
  await rooms.leave({ room, connection: socket });
  assert.equal(seeded.operations.length, 0, "joining a document does not rewrite its stored bytes");
  assert.equal(seeded.revisions.length, 0);
});

test("an edit is flushed once at quiescence and appends no snapshot", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 20, log: (): void => undefined });
  const { room } = await joined(seeded, rooms, "person-1");
  editRoom(room, EDITED);
  await waitFor(() => seeded.operations.length === 1, "the debounced flush");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(seeded.operations.length, 1, "quiescence appends exactly one row");
  assert.equal(seeded.revisions.length, 0, "no snapshot below the threshold");
  assert.equal(textOf(seeded), EDITED);
  assert.equal(room.lastFlushed.text, EDITED);
  assert.equal(room.lastFlushed.seq, 1);
  await rooms.closeAll();
});

test("the last leave flushes the room, destroys it, and the store keeps the client text", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const { room, socket } = await joined(seeded, rooms, "person-1");
  editRoom(room, EDITED);
  await rooms.leave({ room, connection: socket });
  assert.equal(rooms.size(), 0, "the room is gone with its last client");
  assert.equal(rooms.room("a1", MAIN_TAB_ID), undefined);
  assert.equal(seeded.operations.length, 1, "the final flush appends one row");
  assert.equal(textOf(seeded), EDITED, "the store keeps exactly what the clients had");
  assert.equal(seeded.operations[0]?.authorId, "person-1");
});

test("a room whose final flush is still in flight survives a rejoin", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const { room, socket } = await joined(seeded, rooms, "person-1");
  editRoom(room, EDITED);
  const release = seeded.holdCommits();
  const leaving = rooms.leave({ room, connection: socket });
  await waitFor(() => room.clients.size === 0, "the last client leaving");
  const rejoined = await rooms.join({ artifactId: "a1", tabId: MAIN_TAB_ID, connection: client("person-2") });
  assert.equal(rejoined.ok, true);
  if (!rejoined.ok) return;
  assert.equal(rejoined.room, room, "the closing room is reused instead of reloaded");
  release();
  await leaving;
  assert.equal(rooms.room("a1", MAIN_TAB_ID), room, "the room survives because a client came back");
  assert.equal(roomText(room), EDITED);
  await rooms.closeAll();
  assert.equal(rooms.size(), 0);
});

test("an agent write invalidates the room, reaches its clients and is not flushed twice", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 20, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  const { room, socket } = await joined(seeded, rooms, "person-1");
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "agent-key-1",
    ops: [{ op: "replace_document", text: AGENT }],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  await waitFor(() => roomText(room) === AGENT, "the invalidated room text");
  assert.ok(socket.updates.length > 0, "the invalidation is broadcast as an update");
  assert.deepEqual([room.lastFlushed.text, room.lastFlushed.seq], [AGENT, 1]);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(seeded.operations.length, 1, "the invalidation adopts the base instead of appending a row");
  assert.equal(textOf(seeded), AGENT);
  detach();
  await rooms.closeAll();
});

test("two tabs of one artifact keep independent rooms and a write invalidates only its own tab", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", tabId: MAIN_TAB_ID, now: NOW });
  seeded.addTab("a1", "notes");
  seeded.drafts.set(draftKey("a1", "notes"), {
    artifactId: "a1",
    tabId: "notes",
    seq: 0,
    formatVersion: 1,
    state: { formatVersion: 1, text: NOTES },
    updatedByUserId: null,
    updatedAt: NOW,
  });
  const editedNotes = `${NOTES}\n\nedited in the notes tab`;
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 20, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  const main = await joined(seeded, rooms, "person-1", MAIN_TAB_ID);
  const notes = await joined(seeded, rooms, "person-1", "notes");
  try {
    assert.notEqual(main.room, notes.room, "each tab owns its own room");
    assert.deepEqual([notes.room.artifactId, notes.room.tabId], ["a1", "notes"]);
    assert.equal(rooms.size(), 2, "rooms are keyed per tab, not per document");
    assert.equal(rooms.room("a1", "notes"), notes.room);
    assert.equal(roomText(main.room), "", "the main room loads the main draft");
    assert.equal(roomText(notes.room), NOTES, "the notes room loads the notes draft");

    editRoom(notes.room, editedNotes);
    await waitFor(() => seeded.operations.length === 1, "the notes flush");
    assert.equal(seeded.operations[0]?.tabId, "notes", "the flush names the tab it belongs to");
    assert.equal(textOf(seeded, "a1", "notes"), editedNotes);
    assert.equal(textOf(seeded, "a1", MAIN_TAB_ID), "", "the notes flush leaves the main draft alone");
    assert.equal(roomText(main.room), "", "the notes flush leaves the main room alone");

    const applied = await applyOperations({
      store: seeded.store,
      artifactStore,
      artifactId: "a1",
      tabId: "notes",
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: 1,
      idempotencyKey: "agent-key-notes",
      ops: [{ op: "replace_document", text: AGENT }],
      now: NOW,
    });
    assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
    await waitFor(() => roomText(notes.room) === AGENT, "the notes room to adopt the agent text");
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual([notes.room.lastFlushed.text, notes.room.lastFlushed.seq], [AGENT, 2]);
    assert.equal(roomText(main.room), "", "the main room is not invalidated by the notes write");
    assert.equal(main.socket.updates.length, 0, "the main client receives nothing from the notes write");
    assert.equal(textOf(seeded, "a1", "notes"), AGENT);
    assert.equal(textOf(seeded, "a1", MAIN_TAB_ID), "", "the main draft is still untouched");
    assert.deepEqual(
      seeded.operations.map((row) => [row.tabId, row.seq, row.authorKind]),
      [
        ["notes", 1, "person"],
        ["notes", 2, "agent"],
      ],
      "the notes tab holds its own history and the invalidation appends no row",
    );
  } finally {
    detach();
    await rooms.closeAll();
  }
});

const BASE = "# Start\n\nopening\n\ntail";
const HUMAN = "# Start\n\nopening typed by a human\n\ntail";
const HUMAN_MORE = "# Start\n\nopening typed by a human\n\ntail extended by a human";
const HUMAN_DURING_READ = "# Start\n\nopening typed during the remote read\n\ntail";
const OVERLAP_HUMAN = "# Start\n\nopening typed by a human\n\ntail";
const OVERLAP_AGENT = "# Start\n\nopening rewritten by an agent\n\ntail";
const NUDGE_ONE = "agent nudge one";
const NUDGE_TWO = "agent nudge two";

const countOf = (text: string, marker: string): number => text.split(marker).length - 1;

const statusOf = (outcome: unknown): string =>
  typeof outcome === "object" && outcome !== null && "status" in outcome
    ? String((outcome as { status: unknown }).status)
    : "none";

const assertOnce = (text: string, marker: string, label: string, where: string): void => {
  assert.equal(
    countOf(text, marker),
    1,
    `${label}: ${where} holds ${JSON.stringify(marker)} ${countOf(text, marker)} time(s) instead of exactly once: ${JSON.stringify(text)}`,
  );
};

const seedDraft = (seeded: Seeded, text: string): void => {
  seeded.drafts.set(draftKey("a1"), {
    artifactId: "a1",
    tabId: MAIN_TAB_ID,
    seq: 0,
    formatVersion: 1,
    state: { formatVersion: 1, text },
    updatedByUserId: null,
    updatedAt: NOW,
  });
};

const storeText = async (seeded: Seeded, artifactStore: ReturnType<typeof memoryStore>["store"]): Promise<string> => {
  const reopened = await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  assert.ok(reopened.ok, reopened.ok ? "" : reopened.reason);
  if (!reopened.ok) throw new Error("unreachable");
  if ("doc" in reopened.value) throw new Error("expected a text draft");
  return reopened.value.text;
};

const assertSurvivorsIn = (
  text: string,
  input: { label: string; human: string[]; remote: string[]; base: string[] },
): void => {
  for (const marker of input.base) assertOnce(text, marker, input.label, "base");
  for (const marker of input.human) assertOnce(text, marker, input.label, "human");
  for (const marker of input.remote) assertOnce(text, marker, input.label, "remote");
};

const expectSurvivors = async (input: {
  room: Room;
  seeded: Seeded;
  artifactStore: ReturnType<typeof memoryStore>["store"];
  label: string;
  human: string[];
  remote: string[];
  base: string[];
}): Promise<void> => {
  assertSurvivorsIn(roomText(input.room), input);
  await waitFor(() => {
    const stored = textOf(input.seeded);
    return [...input.base, ...input.human, ...input.remote].every((marker) => stored.includes(marker));
  }, `${input.label}: both sides persisted`);
  assertSurvivorsIn(await storeText(input.seeded, input.artifactStore), input);
};

test("a remote invalidation without local edits adopts the remote text and loses nothing", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  try {
    const { room } = await joined(seeded, rooms, "person-1");
    const applied = await applyOperations({
      store: seeded.store,
      artifactStore,
      artifactId: "a1",
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: 0,
      idempotencyKey: "agent-key-control",
      ops: [{ op: "replace_document", text: AGENT }],
      now: NOW,
      notify: false,
    });
    assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
    const outcome = await rooms.invalidate("a1", MAIN_TAB_ID);
    assert.equal(roomText(room), AGENT, "the room adopts the remote text when it has nothing pending");
    assert.deepEqual([room.lastFlushed.text, room.lastFlushed.seq], [AGENT, 1]);
    assert.equal(await storeText(seeded, artifactStore), AGENT);
    assert.equal(
      seeded.operations.filter((row) => row.authorKind === "person" && row.result === "applied").length,
      0,
      "the control invalidation appends no person row",
    );
    assert.equal(statusOf(outcome), "adopted", "the control invalidation reports the adoption");
  } finally {
    await rooms.closeAll();
  }
});

test("an invalidation whose flush keeps losing the sequence race reconciles instead of dropping the human text", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  seedDraft(seeded, BASE);
  let nudges = 0;
  const nudgesOk: boolean[] = [];
  const store: DocumentStore = {
    ...seeded.store,
    commitOperation: (input) => {
      if (nudges < 2) {
        nudges += 1;
        const nudge = applyOperations({
          store: seeded.store,
          artifactStore,
          artifactId: "a1",
          authorKind: "agent",
          authorId: "agent-1",
          baseSeq: seeded.drafts.get(draftKey("a1"))?.seq ?? 0,
          idempotencyKey: `agent-nudge-${nudges}`,
          ops: [{ op: "append_blocks", text: nudges === 1 ? NUDGE_ONE : NUDGE_TWO }],
          now: NOW,
          notify: false,
        }).then((outcome) => {
          nudgesOk.push(outcome.ok);
        });
        return nudge.then(() => seeded.store.commitOperation(input));
      }
      return seeded.store.commitOperation(input);
    },
  };
  const rooms = createRooms({ store, artifactStore, debounceMs: 20, log: (): void => undefined });
  try {
    const { room } = await joined(seeded, rooms, "person-1");
    assert.equal(roomText(room), BASE, "the room loads the non-empty common base");
    editRoom(room, HUMAN);
    assert.equal(roomText(room), HUMAN, "the human text is in the doc before the invalidation");
    const outcome = await rooms.invalidate("a1", MAIN_TAB_ID);
    assert.deepEqual(nudgesOk, [true, true], "both agent writes landed so the flush raced twice");
    const docText = roomText(room);
    assert.ok(docText.includes("typed by a human"), `the doc lost the human text: ${JSON.stringify(docText)}`);
    assert.ok(docText.includes(NUDGE_ONE), `the doc lost the remote text: ${JSON.stringify(docText)}`);
    assert.equal(statusOf(outcome), "reconciled", "the invalidation reports how it ended");
    await waitFor(
      () => seeded.operations.some((row) => row.authorKind === "person" && row.result === "applied"),
      "the reconciled human text reaches the store",
    );
    await expectSurvivors({
      room,
      seeded,
      artifactStore,
      label: "two lost sequence races",
      human: ["typed by a human"],
      remote: [NUDGE_ONE, NUDGE_TWO],
      base: ["# Start", "tail"],
    });
  } finally {
    await rooms.closeAll();
  }
});

test("text typed while the invalidation reads the remote draft is kept and then saved", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  seedDraft(seeded, BASE);
  let armed = false;
  let signalEntry = (): void => undefined;
  let release = (): void => undefined;
  const entered = new Promise<void>((resolve) => {
    signalEntry = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store: DocumentStore = {
    ...seeded.store,
    readDraft: async (...args: Parameters<DocumentStore["readDraft"]>) => {
      if (armed) {
        armed = false;
        signalEntry();
        await gate;
      }
      return seeded.store.readDraft(...args);
    },
  };
  const rooms = createRooms({ store, artifactStore, debounceMs: 20, log: (): void => undefined });
  try {
    const { room } = await joined(seeded, rooms, "person-1");
    assert.equal(roomText(room), BASE);
    armed = true;
    const invalidating = rooms.invalidate("a1", MAIN_TAB_ID);
    await entered;
    editRoom(room, HUMAN_DURING_READ);
    release();
    const outcome = await invalidating;
    const docText = roomText(room);
    assert.ok(
      docText.includes("typed during the remote read"),
      `the doc lost the text typed during the remote read: ${JSON.stringify(docText)}`,
    );
    assert.equal(statusOf(outcome), "reconciled", "the typing survives and is reported");
    await expectSurvivors({
      room,
      seeded,
      artifactStore,
      label: "typing during the remote read",
      human: ["typed during the remote read"],
      remote: [],
      base: ["# Start", "tail"],
    });
  } finally {
    await rooms.closeAll();
  }
});

test("text typed while the invalidation is saving is kept and then saved", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  seedDraft(seeded, BASE);
  let signalEntry = (): void => undefined;
  const entered = new Promise<void>((resolve) => {
    signalEntry = resolve;
  });
  const store: DocumentStore = {
    ...seeded.store,
    commitOperation: (input) => {
      signalEntry();
      return seeded.store.commitOperation(input);
    },
  };
  const rooms = createRooms({ store, artifactStore, debounceMs: 20, log: (): void => undefined });
  try {
    const { room } = await joined(seeded, rooms, "person-1");
    editRoom(room, HUMAN);
    const release = seeded.holdCommits();
    const invalidating = rooms.invalidate("a1", MAIN_TAB_ID);
    await entered;
    editRoom(room, HUMAN_MORE);
    release();
    const outcome = await invalidating;
    const docText = roomText(room);
    assert.ok(
      docText.includes("extended by a human"),
      `the doc lost the text typed during the save: ${JSON.stringify(docText)}`,
    );
    assert.equal(statusOf(outcome), "reconciled", "the typing during the save survives and is reported");
    await expectSurvivors({
      room,
      seeded,
      artifactStore,
      label: "typing during the save",
      human: ["typed by a human", "extended by a human"],
      remote: [],
      base: ["# Start", "tail"],
    });
  } finally {
    await rooms.closeAll();
  }
});

test("text typed while the invalidation flushes merges with the reconciled remote text", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  seedDraft(seeded, BASE);
  let signalPerson = (): void => undefined;
  let signalAgent = (): void => undefined;
  const personEntered = new Promise<void>((resolve) => {
    signalPerson = resolve;
  });
  const agentLanded = new Promise<void>((resolve) => {
    signalAgent = resolve;
  });
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store: DocumentStore = {
    ...seeded.store,
    commitOperation: (input) => {
      if (input.operation.authorKind === "person") {
        signalPerson();
        return gate.then(() => seeded.store.commitOperation(input));
      }
      return seeded.store.commitOperation(input).then((result) => {
        signalAgent();
        return result;
      });
    },
  };
  const rooms = createRooms({ store, artifactStore, debounceMs: 20, log: (): void => undefined });
  try {
    const { room } = await joined(seeded, rooms, "person-1");
    editRoom(room, HUMAN);
    const invalidating = rooms.invalidate("a1", MAIN_TAB_ID);
    await personEntered;
    const nudge = applyOperations({
      store,
      artifactStore,
      artifactId: "a1",
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: 0,
      idempotencyKey: "agent-nudge-during-flush",
      ops: [{ op: "append_blocks", text: NUDGE_ONE }],
      now: NOW,
      notify: false,
    });
    await agentLanded;
    assert.equal((await nudge).ok, true, "the agent write lands while the person's save waits");
    editRoom(room, HUMAN_MORE);
    release();
    const outcome = await invalidating;
    const docText = roomText(room);
    assert.ok(docText.includes("extended by a human"), `the doc lost the typing: ${JSON.stringify(docText)}`);
    assert.ok(docText.includes(NUDGE_ONE), `the doc lost the remote text: ${JSON.stringify(docText)}`);
    assert.equal(statusOf(outcome), "reconciled", "the invalidation reports how it ended");
    await expectSurvivors({
      room,
      seeded,
      artifactStore,
      label: "typing during the flush",
      human: ["typed by a human", "extended by a human"],
      remote: [NUDGE_ONE],
      base: ["# Start", "tail"],
    });
  } finally {
    await rooms.closeAll();
  }
});

test("overlapping local and remote edits are reported as a conflict and neither side clobbers the other", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  seedDraft(seeded, BASE);
  const logs: string[] = [];
  const rooms = createRooms({
    store: seeded.store,
    artifactStore,
    debounceMs: 20,
    log: (line) => logs.push(line),
  });
  try {
    const { room } = await joined(seeded, rooms, "person-1");
    editRoom(room, OVERLAP_HUMAN);
    const applied = await applyOperations({
      store: seeded.store,
      artifactStore,
      artifactId: "a1",
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: 0,
      idempotencyKey: "agent-overlap-key",
      ops: [{ op: "replace_document", text: OVERLAP_AGENT }],
      now: NOW,
      notify: false,
    });
    assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
    const outcome = await rooms.invalidate("a1", MAIN_TAB_ID);
    const docText = roomText(room);
    assert.ok(docText.includes("typed by a human"), `the doc lost the human side: ${JSON.stringify(docText)}`);
    assert.equal(
      await storeText(seeded, artifactStore),
      OVERLAP_AGENT,
      "the store lost the remote side to a blind retry",
    );
    assert.ok(!docText.includes("rewritten by an agent"), "a fake merge put the remote replacement into the doc");
    assert.equal(
      seeded.operations.filter((row) => row.authorKind === "person" && row.result === "applied").length,
      0,
      "a person row was appended for a conflicted flush",
    );
    assert.equal(statusOf(outcome), "conflict", "overlapping edits are signalled, not silently merged");
    editRoom(room, `${OVERLAP_HUMAN}\n\nand more`);
    await waitFor(
      () => logs.some((line) => line.includes("skipped while a conflict is pending")),
      "the follow-up flush is refused",
    );
    assert.equal(await storeText(seeded, artifactStore), OVERLAP_AGENT, "a conflicted room overwrote the remote text");
    assert.ok(roomText(room).includes("and more"), "the human keeps typing locally");
    assert.equal(
      seeded.operations.filter((row) => row.authorKind === "person" && row.result === "applied").length,
      0,
      "follow-up edits were saved while the conflict was unresolved",
    );
  } finally {
    await rooms.closeAll();
  }
});

test("an update from a connection that is not in the room is attributed to that connection instead of the previous author", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 20, log: (): void => undefined });
  try {
    const first = await joined(seeded, rooms, "person-1");
    const second = await joined(seeded, rooms, "person-2");
    const left = await joined(seeded, rooms, "person-3");
    await rooms.leave({ room: first.room, connection: left.socket });
    first.room.doc.transact(
      () => replaceMarkdownInFragment(first.room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), EDITED),
      first.socket,
    );
    await waitFor(() => seeded.operations.length === 1, "the member edit to save");
    assert.equal(seeded.operations[0]?.authorId, "person-1");
    const firstUpdates = first.socket.updates.length;
    const secondUpdates = second.socket.updates.length;
    first.room.doc.transact(
      () => replaceMarkdownInFragment(first.room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), NOTES),
      left.socket,
    );
    await waitFor(() => seeded.operations.length === 2, "the left connection's edit to save");
    assert.equal(
      seeded.operations[1]?.authorId,
      "person-3",
      "the left connection's edit is attributed to its own user, not the previous author",
    );
    assert.notEqual(seeded.operations[1]?.authorId, "person-1");
    assert.ok(first.socket.updates.length > firstUpdates, "the remaining first client receives the update");
    assert.ok(second.socket.updates.length > secondUpdates, "the remaining second client receives the update");
    const stranger = client("person-4");
    first.room.doc.transact(
      () =>
        replaceMarkdownInFragment(first.room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), `${NOTES}\n\nstranger edit`),
      stranger,
    );
    await waitFor(() => seeded.operations.length === 3, "the stranger connection's edit to save");
    assert.equal(seeded.operations[2]?.authorId, "person-4");
  } finally {
    await rooms.closeAll();
  }
});

test("a final flush that fails keeps the room and its edits recoverable when the client returns", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  let failing = true;
  const flakyStore: DocumentStore = {
    ...seeded.store,
    commitOperation: async (input) => {
      if (failing) return { committed: false };
      return seeded.store.commitOperation(input);
    },
  };
  const rooms = createRooms({ store: flakyStore, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const first = await joined(seeded, rooms, "person-1");
  editRoom(first.room, EDITED);
  await rooms.leave({ room: first.room, connection: first.socket });
  assert.equal(rooms.room("a1", MAIN_TAB_ID), first.room, "the failed final flush keeps the room alive");
  assert.equal(first.room.conflict, "sequence_race_lost_twice");
  assert.equal(first.room.lastFlushOutcome?.status, "failed");
  assert.equal(roomText(first.room), EDITED, "the unsaved edits stay in the retained room");
  assert.equal(seeded.operations.length, 0);

  failing = false;
  const rejoined = await joined(seeded, rooms, "person-2");
  assert.equal(rejoined.room, first.room, "rejoining recovers the same room and edits");
  await rooms.closeAll();
  assert.equal(seeded.operations.length, 1, "the recovered room flushes once the store accepts writes");
  assert.equal(textOf(seeded), EDITED);
});
