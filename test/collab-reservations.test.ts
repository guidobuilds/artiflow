import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import * as Y from "yjs";
import { documentBlocks } from "@artiflow/domain/document-operations";
import { reconcileBlocks } from "@artiflow/domain/document-blocks";
import { readMarkdownFromFragment, replaceMarkdownInFragment } from "@artiflow/domain/markdown-doc";

import {
  completeReservations,
  openDraft,
  MAIN_TAB_ID,
  type ArtifactDocumentState,
  type BlockRecord,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
  type TabRecord,
} from "../apps/api/src/domain/documents/service.ts";
import {
  attachRoomsToDocumentWrites,
  COLLAB_MARKDOWN_FIELD,
  createRooms,
  type Room,
  type RoomConnection,
} from "../apps/api/src/collab/rooms.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";

const NOW = new Date("2026-11-22T09:00:00.000Z");

const BASE = [
  "# Brief",
  "",
  "human note one",
  "",
  "> [!pending] draft the intro",
  "",
  "> [!pending] draft the outro",
  "",
  "human note two",
].join("\n");

const BASE_NATIVE = [
  "# Brief",
  "",
  "human note one",
  "",
  "> \\[!pending\\] draft the intro",
  "",
  "> \\[!pending\\] draft the outro",
  "",
  "human note two",
].join("\n");
const BETWEEN = BASE.replace("> [!pending] draft the intro\n", "> [!pending] draft the intro\n\nhuman note between\n");
const DELIVERED_INTRO = "The intro, delivered.";
const DELIVERED_OUTRO = "The outro, delivered.";

type FakeRevision = SnapshotRecord & { id: string; revision: number };
type FakeOperation = OperationRecord & { id: string };

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

function fakeStore(seed: { artifactId: string; publishedSeq?: number } = { artifactId: "a1" }) {
  const artifacts = new Map<string, { publishedSeq: number; currentRevisionId: string | null; kind: string }>();
  const drafts = new Map<string, DraftRecord>();
  const tabs = new Map<string, TabRecord>();
  const operations: FakeOperation[] = [];
  const revisions: FakeRevision[] = [];
  const blocks = new Map<string, BlockRecord[]>();
  const entered = new Set<string>();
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
  const ledgerKey = (artifactId: string, tabId: string): string => `${artifactId}:${tabId}`;
  const draftKey = (artifactId: string, tabId?: string): string => `${artifactId}:${tabId ?? MAIN_TAB_ID}`;
  const applyBlockRows = (rows: readonly BlockRecord[]): void => {
    if (rows.length === 0) return;
    const key = ledgerKey(rows[0]?.artifactId ?? seed.artifactId, rows[0]?.tabId ?? MAIN_TAB_ID);
    const ledger = blocks.get(key) ?? [];
    for (const row of rows) {
      const at = ledger.findIndex((entry) => entry.blockId === row.blockId);
      if (at === -1) ledger.push(row);
      else ledger[at] = row;
    }
    blocks.set(key, ledger);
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
      return drafts.get(draftKey(artifactId, tabId ?? MAIN_TAB_ID)) ?? null;
    },
    async insertDraftIfAbsent(record: DraftRecord): Promise<DraftRecord> {
      const key = draftKey(record.artifactId, record.tabId);
      if (!drafts.has(key)) drafts.set(key, record);
      return drafts.get(key) as DraftRecord;
    },
    async readOperation(artifactId: string, idempotencyKey: string): Promise<OperationRecord | null> {
      return operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null;
    },
    async readBlocks(artifactId: string, tabId?: string): Promise<BlockRecord[]> {
      return [...(blocks.get(ledgerKey(artifactId, tabId ?? MAIN_TAB_ID)) ?? [])];
    },
    async insertBlocks(input: { artifactId: string; tabId?: string; blocks: readonly BlockRecord[] }) {
      const key = ledgerKey(input.artifactId, input.tabId ?? MAIN_TAB_ID);
      if ((blocks.get(key) ?? []).some((row) => row.deletedAt === null)) return { inserted: false };
      blocks.set(key, [...input.blocks]);
      return { inserted: true };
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
        entered.add(input.operation.idempotencyKey);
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
        applyBlockRows(input.blocks ?? []);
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
    blocks,
    entered,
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
    holdCommitsOn: (): (() => void) => {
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

const draftKey = (artifactId: string, tabId: string = MAIN_TAB_ID): string => `${artifactId}:${tabId}`;

const textOf = (seeded: Seeded, artifactId = "a1", tabId: string = MAIN_TAB_ID): string => {
  const draft = seeded.drafts.get(draftKey(artifactId, tabId));
  assert.ok(draft, "the draft exists");
  return (draft.state as { text: string }).text;
};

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

const nativeRoomText = (room: Room): string => readMarkdownFromFragment(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD));

const findTextNode = (parent: Y.XmlFragment | Y.XmlElement, needle: string): Y.XmlText | undefined => {
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlText && child.toString().includes(needle)) return child;
    if (child instanceof Y.XmlElement) {
      const nested = findTextNode(child, needle);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
};

const countOf = (text: string, marker: string): number => text.split(marker).length - 1;

const assertOnce = (text: string, marker: string, where: string): void => {
  assert.equal(
    countOf(text, marker),
    1,
    `${where} holds ${JSON.stringify(marker)} ${countOf(text, marker)} time(s) instead of exactly once: ${JSON.stringify(text)}`,
  );
};

const assertAbsent = (text: string, marker: string, where: string): void => {
  assert.equal(countOf(text, marker), 0, `${where} still holds ${JSON.stringify(marker)}: ${JSON.stringify(text)}`);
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

const insertBlockRows = async (seeded: Seeded, text: string = BASE): Promise<void> => {
  const insertBlocks = seeded.store.insertBlocks;
  assert.ok(insertBlocks, "the fake store indexes blocks");
  await insertBlocks.call(seeded.store, { artifactId: "a1", blocks: blockRowsOf(text), expectedSeq: 0 });
};

const blockRowsOf = (text: string): BlockRecord[] =>
  reconcileBlocks([], documentBlocks(text)).blocks.map((block) => ({
    artifactId: "a1",
    tabId: MAIN_TAB_ID,
    blockId: block.id,
    kind: block.kind,
    ordinal: block.ordinal,
    line: block.line,
    endLine: block.endLine,
    hash: block.hash,
    seq: 0,
    rev: 0,
    meta: block.intent === undefined ? null : { intent: block.intent },
    deletedAt: null,
  }));

const storeText = async (seeded: Seeded, artifactStore: ReturnType<typeof memoryStore>["store"]): Promise<string> => {
  const reopened = await openDraft({ store: seeded.store, artifactStore, artifactId: "a1", now: NOW });
  assert.ok(reopened.ok, reopened.ok ? "" : reopened.reason);
  if (!reopened.ok) throw new Error("unreachable");
  if ("doc" in reopened.value) throw new Error("expected a text draft");
  return reopened.value.text;
};

const deliver = (
  seeded: Seeded,
  artifactStore: ReturnType<typeof memoryStore>["store"],
  plan: readonly string[],
  reservationId: string,
  markdown: string,
  key: string,
) =>
  completeReservations({
    store: seeded.store,
    artifactStore,
    artifactId: "a1",
    tabId: MAIN_TAB_ID,
    authorKind: "agent",
    authorId: "agent-1",
    idempotencyKey: key,
    plan,
    requests: [{ op: "complete", reservationId, markdown }],
  });

const withdraw = (
  seeded: Seeded,
  artifactStore: ReturnType<typeof memoryStore>["store"],
  plan: readonly string[],
  reservationId: string,
  key: string,
) =>
  completeReservations({
    store: seeded.store,
    artifactStore,
    artifactId: "a1",
    tabId: MAIN_TAB_ID,
    authorKind: "person",
    authorId: "person-1",
    idempotencyKey: key,
    plan,
    requests: [{ op: "withdraw", reservationId }],
  });

const ledgerOf = async (seeded: Seeded): Promise<BlockRecord[]> => {
  assert.ok(seeded.store.readBlocks, "the fake store indexes blocks");
  return seeded.store.readBlocks("a1", MAIN_TAB_ID);
};

const livePlan = async (seeded: Seeded): Promise<string[]> =>
  (await ledgerOf(seeded))
    .filter((row) => row.deletedAt === null && row.kind === "pending")
    .sort((left, right) => left.ordinal - right.ordinal)
    .map((row) => row.blockId);

const blockOf = async (seeded: Seeded, blockId: string): Promise<BlockRecord> => {
  const row = (await ledgerOf(seeded)).find((entry) => entry.blockId === blockId);
  assert.ok(row, `block ${blockId} exists in the ledger`);
  return row;
};

test("a delivery lands in the room with typing before and during it, and the room keeps saving", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  seedDraft(seeded, BASE);
  await insertBlockRows(seeded);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room } = await joined(rooms, "person-1");
    assert.equal(nativeRoomText(room), BASE_NATIVE, "the editor serializes the loaded draft natively");
    const plan = await livePlan(seeded);
    assert.equal(plan.length, 2, "two contiguous reservations are indexed");

    editRoom(room, BETWEEN);
    const release = seeded.holdCommitsOn();
    const delivering = deliver(seeded, artifactStore, plan, plan[0] as string, DELIVERED_INTRO, "deliver-intro");
    await waitFor(() => seeded.entered.has("deliver-intro"), "the delivery commit to be queued");
    editRoom(room, BETWEEN.replace("human note two", "human note two late"));
    release();
    const delivered = await delivering;
    assert.equal(delivered.ok, true, delivered.ok ? "" : delivered.reason);
    await waitFor(() => nativeRoomText(room).includes(DELIVERED_INTRO), "the delivered intro to reach the room");
    await waitFor(() => nativeRoomText(room).includes("human note between"), "the typed note to reach the room");
    const finalText = nativeRoomText(room);
    assertOnce(finalText, DELIVERED_INTRO, "the room");
    assertOnce(finalText, "human note between", "the room");
    assertOnce(finalText, "human note one", "the room");
    assertOnce(finalText, "human note two late", "the room");
    assertOnce(finalText, "draft the outro", "the room");
    assertAbsent(finalText, "draft the intro", "the room");
    assert.ok(
      finalText.includes("> \\[!pending\\] draft the outro"),
      `the remaining reservation stays readable in the editor: ${JSON.stringify(finalText)}`,
    );
    await waitFor(
      () =>
        textOf(seeded).includes("human note two late") &&
        textOf(seeded).includes(DELIVERED_INTRO) &&
        textOf(seeded).includes("> [!pending] draft the outro"),
      "the store to converge with the room",
    );
    const savedAfterDelivery = textOf(seeded);
    assert.equal(await storeText(seeded, artifactStore), savedAfterDelivery, "reopening confirms the result");
    assert.ok(savedAfterDelivery.includes("> [!pending] draft the outro"), "the store keeps the reservation marker");

    const deliveredRow = await blockOf(seeded, plan[0] as string);
    assert.equal(deliveredRow.kind, "paragraph", "the delivered reservation is no longer pending");
    assert.equal(deliveredRow.deletedAt, null, "the delivered block stays live");
    const outroRow = await blockOf(seeded, plan[1] as string);
    assert.equal(outroRow.kind, "pending", "the remaining reservation is still pending");
    assert.equal(outroRow.deletedAt, null, "the remaining reservation is not deleted");

    const rowsBefore = seeded.operations.length;
    editRoom(room, `${finalText}\n\nstill typing`);
    await rooms.invalidate("a1", MAIN_TAB_ID);
    await waitFor(() => seeded.operations.length > rowsBefore, "the follow-up flush");
    assert.ok(textOf(seeded).includes("still typing"), "the room saved again after the delivery");
    assert.equal(
      seeded.operations.filter((row) => row.result !== "applied").length,
      0,
      "every attempt ended applied or was never recorded",
    );
    detach();
    await rooms.closeAll();
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("a delivery that loses the sequence race is retried on the fresh base and the room converges", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  seedDraft(seeded, BASE);
  await insertBlockRows(seeded);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room } = await joined(rooms, "person-1");
    const plan = await livePlan(seeded);

    editRoom(room, BETWEEN);
    await rooms.invalidate("a1", MAIN_TAB_ID);
    await waitFor(() => textOf(seeded).includes("human note between"), "the typing flush");

    const release = seeded.holdCommitsOn();
    const delivering = deliver(seeded, artifactStore, plan, plan[0] as string, DELIVERED_INTRO, "deliver-intro-race");
    await waitFor(() => seeded.entered.has("deliver-intro-race"), "the delivery commit to be queued");
    editRoom(room, `${BETWEEN}\n\nperson note below`);
    const invalidating = rooms.invalidate("a1", MAIN_TAB_ID).catch(() => "thrown" as const);
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    const invalidation = await invalidating;
    assert.notEqual(invalidation, "thrown", "the invalidation survives the racing delivery");
    const first = await delivering;
    if (first.ok) {
      assert.equal(
        seeded.operations.some((row) => row.idempotencyKey === "deliver-intro-race" && row.result === "applied"),
        true,
        "the delivery recorded its row",
      );
    } else {
      assert.equal(first.reason, "sequence_taken", "the refusal names the sequence race");
    }

    const retried = await deliver(
      seeded,
      artifactStore,
      plan,
      plan[0] as string,
      DELIVERED_INTRO,
      "deliver-intro-retry",
    );
    if (!retried.ok && retried.reason === "reservation_already_delivered") {
      assert.ok(nativeRoomText(room).includes(DELIVERED_INTRO), "the delivery is in the room");
    } else {
      assert.equal(retried.ok, true, retried.ok ? "" : retried.reason);
    }
    await waitFor(() => nativeRoomText(room).includes(DELIVERED_INTRO), "the retried delivery to reach the room");
    await waitFor(
      () =>
        textOf(seeded).includes("human note between") &&
        textOf(seeded).includes("person note below") &&
        textOf(seeded).includes(DELIVERED_INTRO) &&
        textOf(seeded).includes("> [!pending] draft the outro"),
      "the store to converge with the room",
    );
    const finalText = nativeRoomText(room);
    assertOnce(finalText, DELIVERED_INTRO, "the room");
    assertOnce(finalText, "human note between", "the room");
    assertOnce(finalText, "person note below", "the room");
    assertOnce(finalText, "draft the outro", "the room");
    assert.ok(nativeRoomText(room).includes("> \\[!pending\\] draft the outro"), "the editor keeps the marker escaped");
    assert.equal(await storeText(seeded, artifactStore), textOf(seeded), "reopening confirms the result");
    assert.equal(
      seeded.operations.filter((row) => row.result !== "applied").length,
      0,
      "the refused attempt recorded no row",
    );
    detach();
    await rooms.closeAll();
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("a stale withdraw is refused after a confirmed delivery and erases nothing", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  seedDraft(seeded, BASE);
  await insertBlockRows(seeded);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room } = await joined(rooms, "person-1");
    const plan = await livePlan(seeded);
    const delivered = await deliver(seeded, artifactStore, plan, plan[0] as string, DELIVERED_INTRO, "deliver-order-a");
    assert.equal(delivered.ok, true, delivered.ok ? "" : delivered.reason);
    await waitFor(() => nativeRoomText(room).includes(DELIVERED_INTRO), "the delivery to reach the room");
    await waitFor(() => textOf(seeded).includes(DELIVERED_INTRO), "the store to converge with the room");
    const before = await storeText(seeded, artifactStore);

    const stale = await withdraw(seeded, artifactStore, plan, plan[0] as string, "withdraw-order-a");
    assert.equal(stale.ok, false, "a withdrawal after a delivery is refused");
    if (!stale.ok) assert.equal(stale.reason, "reservation_already_delivered", "the refusal names the stale order");

    assert.equal(await storeText(seeded, artifactStore), before, "the refused withdrawal changed no bytes");
    const deliveredRow = await blockOf(seeded, plan[0] as string);
    assert.equal(deliveredRow.kind, "paragraph", "the delivered block keeps its delivered kind");
    assert.equal(deliveredRow.deletedAt, null, "the delivered block was not deleted");
    assert.ok(nativeRoomText(room).includes(DELIVERED_INTRO), "the room keeps the delivery");
    assert.equal(await storeText(seeded, artifactStore), before, "reopening confirms the delivery survived");
    detach();
    await rooms.closeAll();
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("a withdrawal removes the placeholder and a late completion cannot resurrect it", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  seedDraft(seeded, BASE);
  await insertBlockRows(seeded);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room } = await joined(rooms, "person-1");
    const plan = await livePlan(seeded);
    const withdrawn = await withdraw(seeded, artifactStore, plan, plan[1] as string, "withdraw-order-b");
    assert.equal(withdrawn.ok, true, withdrawn.ok ? "" : withdrawn.reason);
    await waitFor(
      () => !nativeRoomText(room).includes("draft the outro"),
      "the room to drop the withdrawn placeholder",
    );
    await waitFor(
      () => !textOf(seeded).includes("draft the outro") && textOf(seeded).includes("human note two"),
      "the store to converge with the room",
    );
    const afterWithdraw = await storeText(seeded, artifactStore);
    assertAbsent(afterWithdraw, "draft the outro", "the store");
    assertOnce(afterWithdraw, "human note one", "the store");
    assertOnce(afterWithdraw, "human note two", "the store");
    assertOnce(afterWithdraw, "draft the intro", "the store");
    assert.ok(afterWithdraw.includes("> [!pending] draft the intro"), "the remaining reservation is still a marker");
    const withdrawnRow = await blockOf(seeded, plan[1] as string);
    assert.ok(withdrawnRow.deletedAt !== null, "the withdrawn block is soft deleted");
    assert.equal((await blockOf(seeded, plan[0] as string)).kind, "pending", "the remaining reservation stays pending");

    const late = await deliver(seeded, artifactStore, plan, plan[1] as string, DELIVERED_OUTRO, "deliver-order-b");
    assert.equal(late.ok, false, "a completion after a withdrawal is refused");
    if (!late.ok) assert.equal(late.reason, "reservation_withdrawn", "the refusal names the withdrawn state");

    assert.equal(await storeText(seeded, artifactStore), afterWithdraw, "the refused completion changed no bytes");
    assert.equal((await blockOf(seeded, plan[1] as string)).deletedAt !== null, true, "nothing was resurrected");
    assert.ok(!nativeRoomText(room).includes(DELIVERED_OUTRO), "the room did not resurrect the placeholder");
    assert.equal(await storeText(seeded, artifactStore), afterWithdraw, "reopening confirms the withdrawal");
    detach();
    await rooms.closeAll();
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("a person deleting a delivered placeholder leaves it deleted for the plan", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  seedDraft(seeded, BASE);
  await insertBlockRows(seeded);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room } = await joined(rooms, "person-1");
    const plan = await livePlan(seeded);
    const delivered = await deliver(
      seeded,
      artifactStore,
      plan,
      plan[0] as string,
      DELIVERED_INTRO,
      "deliver-then-delete",
    );
    assert.equal(delivered.ok, true, delivered.ok ? "" : delivered.reason);
    await waitFor(() => nativeRoomText(room).includes(DELIVERED_INTRO), "the delivery to reach the room");
    await waitFor(() => textOf(seeded).includes(DELIVERED_INTRO), "the store to converge with the room");

    editRoom(room, nativeRoomText(room).replace(`${DELIVERED_INTRO}\n\n`, ""));
    await rooms.invalidate("a1", MAIN_TAB_ID);
    await waitFor(() => !nativeRoomText(room).includes(DELIVERED_INTRO), "the room to drop the deleted block");
    await waitFor(
      () => !textOf(seeded).includes(DELIVERED_INTRO) && textOf(seeded).includes("human note two"),
      "the store to converge with the room",
    );
    assert.ok(textOf(seeded).includes("> [!pending] draft the outro"), "the untouched reservation stays pending");
    assert.equal((await blockOf(seeded, plan[1] as string)).kind, "pending", "the other reservation keeps pending");
    assert.equal(
      (await blockOf(seeded, plan[0] as string)).deletedAt !== null,
      true,
      "the deletion reached the ledger",
    );

    const stale = await withdraw(seeded, artifactStore, plan, plan[0] as string, "withdraw-deleted");
    assert.equal(stale.ok, false, "a withdrawal of a person-deleted block is refused");
    assert.ok(!nativeRoomText(room).includes(DELIVERED_INTRO), "the room did not resurrect the deleted block");
    assert.ok(!textOf(seeded).includes(DELIVERED_INTRO), "the store did not resurrect the deleted block");
    detach();
    await rooms.closeAll();
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("a delivery keeps untouched nodes and lets a connected replica keep typing", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  seedDraft(seeded, BASE);
  await insertBlockRows(seeded);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  const replica = new Y.Doc();
  try {
    const first = await joined(rooms, "person-1");
    const second = await joined(rooms, "person-2");
    assert.equal(first.room, second.room, "one room serves both connections");
    const plan = await livePlan(seeded);

    const fragment = first.room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD);
    const nodeWith = (marker: string): Y.XmlElement | undefined => {
      let found: Y.XmlElement | undefined;
      const visit = (parent: Y.XmlElement | Y.XmlFragment): void => {
        for (const node of parent.toArray()) {
          if (found === undefined && node.toString().includes(marker)) found = node as Y.XmlElement;
          if (node instanceof Y.XmlElement) visit(node);
        }
      };
      visit(fragment);
      return found;
    };
    const noteOneBefore = nodeWith("human note one");
    const outroBefore = nodeWith("draft the outro");
    assert.ok(noteOneBefore && outroBefore, "the fixtures resolve");

    const delivering = deliver(seeded, artifactStore, plan, plan[0] as string, DELIVERED_INTRO, "deliver-identity");
    assert.equal((await delivering).ok, true, "the delivery lands");
    await waitFor(() => nativeRoomText(first.room).includes(DELIVERED_INTRO), "the delivery to reach the room");
    await waitFor(
      () => textOf(seeded).includes(DELIVERED_INTRO) && textOf(seeded).includes("> [!pending] draft the outro"),
      "the store to converge with the room",
    );

    const after = fragment.toArray();
    assert.ok(after.includes(noteOneBefore as Y.XmlElement), "the untouched human note keeps its node identity");
    assert.ok(after.includes(outroBefore as Y.XmlElement), "the remaining reservation keeps its node identity");

    const noteTwo = nodeWith("human note two");
    assert.ok(noteTwo, "the trailing human note resolves");
    const target = noteTwo.toArray().find((child): child is Y.XmlText => child instanceof Y.XmlText);
    assert.ok(target instanceof Y.XmlText, "the paragraph holds a text node");
    const at = target.toString().indexOf("human note two") + "human note two".length;
    first.room.doc.transact(() => target.insert(at, " and late keys"), first.socket);
    await rooms.invalidate("a1", MAIN_TAB_ID);
    await waitFor(() => textOf(seeded).includes("and late keys"), "the late keystroke to be saved");
    assertOnce(textOf(seeded), "human note two and late keys", "the store");
    const lateRow = seeded.operations.filter((row) => row.authorKind === "person").at(-1);
    assert.ok(lateRow, "a person row recorded the keystroke");
    const lateOps = lateRow.ops as Array<{ op: string }>;
    assert.deepEqual(
      lateOps.map((op) => op.op),
      ["insert_text"],
      "the late keystroke saved as a plain insertion, not a block rewrite",
    );

    Y.applyUpdate(replica, Y.encodeStateAsUpdate(first.room.doc), "room-snapshot");
    const replicaFragment = replica.getXmlFragment(COLLAB_MARKDOWN_FIELD);
    assert.equal(
      readMarkdownFromFragment(replicaFragment),
      nativeRoomText(first.room),
      "the replica converged with the room",
    );
    const replicaText = readMarkdownFromFragment(replicaFragment).replace(
      "and late keys",
      "and late keys from the second seat",
    );
    replica.transact(() => replaceMarkdownInFragment(replicaFragment, replicaText), "second-seat");
    const sync = Y.encodeStateAsUpdate(replica, Y.encodeStateVector(first.room.doc));
    Y.applyUpdate(first.room.doc, sync, second.socket);
    await rooms.invalidate("a1", MAIN_TAB_ID);
    await waitFor(() => textOf(seeded).includes("from the second seat"), "the second seat's typing to be saved");
    assertOnce(textOf(seeded), "from the second seat", "the store");
    assert.ok(
      textOf(seeded).includes("> [!pending] draft the outro"),
      "the remaining reservation marker is still stored bare",
    );
    detach();
    await rooms.closeAll();
    replica.destroy();
  } finally {
    detach();
    await rooms.closeAll();
    replica.destroy();
  }
});

const FIDELITY = [
  "# Brief",
  "",
  "> Cita normal con [ref] y texto humano.",
  "",
  "> \\[!pending\\] repetido",
  "",
  "> [!pending] repetido",
  "",
  "Párrafo literal con \\[!pending\\] y `C:\\docs\\[!pending\\]\\file.txt`.",
  "",
  "```text",
  "C:\\docs\\[!pending\\]\\file.txt",
  "> \\[!pending\\] no es una reserva",
  "```",
  "",
  "> [!pending] escribir conclusiones",
].join("\n");

test("human escaped markers, code bytes and an identical quote survive a delivery and reopen", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  seedDraft(seeded, FIDELITY);
  await insertBlockRows(seeded, FIDELITY);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room, socket } = await joined(rooms, "person-1");
    const plan = await livePlan(seeded);
    assert.equal(plan.length, 2, "only the two real reservations start pending");
    const humanQuoteRow = (await ledgerOf(seeded)).find((row) => row.line === 5);
    assert.ok(humanQuoteRow, "the human escaped quote is indexed");
    assert.notEqual(humanQuoteRow.kind, "pending", "the escaped human quote is not a pending reservation");

    const paragraph = findTextNode(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), "Párrafo literal con");
    assert.ok(paragraph, "the literal paragraph text node exists");
    paragraph.insert(paragraph.length, " editado por persona");

    const conclusiones = plan[1] as string;
    const delivered = await deliver(
      seeded,
      artifactStore,
      plan,
      conclusiones,
      "Conclusiones entregadas por el agente.",
      "deliver-conclusiones",
    );
    assert.equal(delivered.ok, true, delivered.ok ? "" : delivered.reason);
    await waitFor(
      () => nativeRoomText(room).includes("Conclusiones entregadas por el agente."),
      "the delivery to reach the room",
    );
    await waitFor(() => nativeRoomText(room).includes("editado por persona"), "the typed edit to stay in the room");
    await waitFor(
      () =>
        textOf(seeded).includes("Conclusiones entregadas por el agente.") &&
        textOf(seeded).includes("editado por persona"),
      "the store to converge",
    );

    const expectedSaved = [
      "# Brief",
      "",
      "> Cita normal con \\[ref\\] y texto humano.",
      "",
      "> \\[!pending\\] repetido",
      "",
      "> [!pending] repetido",
      "",
      "Párrafo literal con \\[!pending\\] y `C:\\docs\\[!pending\\]\\file.txt`. editado por persona",
      "",
      "```text",
      "C:\\docs\\[!pending\\]\\file.txt",
      "> \\[!pending\\] no es una reserva",
      "```",
      "",
      "Conclusiones entregadas por el agente.",
    ].join("\n");
    assert.equal(textOf(seeded), expectedSaved, "saving preserves human markers, code bytes and the pending marker");
    assert.equal(await storeText(seeded, artifactStore), expectedSaved, "reopening keeps the same bytes");

    const savedBlocks = await ledgerOf(seeded);
    const livePendingAfterSave = savedBlocks.filter((row) => row.deletedAt === null && row.kind === "pending");
    assert.deepEqual(
      livePendingAfterSave.map((row) => row.line),
      [7],
      "only the legitimate remaining reservation stays pending after the delivery",
    );
    const humanAfterSave = savedBlocks.find((row) => row.line === 5);
    assert.notEqual(humanAfterSave?.kind, "pending", "the human escaped quote is still not a reservation");

    const attack = await deliver(
      seeded,
      artifactStore,
      [humanQuoteRow.blockId],
      humanQuoteRow.blockId,
      "El agente reemplazo la nota humana.",
      "attack-human-quote",
    );
    assert.equal(attack.ok, false, "the human escaped quote cannot be completed as a reservation");
    assert.equal(textOf(seeded), expectedSaved, "a refused completion changes no bytes");
    assert.ok(!textOf(seeded).includes("El agente reemplazo la nota humana."), "the human note was not replaced");

    await rooms.leave({ room, connection: socket });
    assert.equal(rooms.size(), 0, "the room closed and flushed");
    detach();

    const reopened = createRooms({
      store: seeded.store,
      artifactStore,
      debounceMs: 60_000,
      log: (): void => undefined,
    });
    const detachReopened = attachRoomsToDocumentWrites(reopened);
    try {
      const again = await joined(reopened, "person-2");
      assert.equal(
        nativeRoomText(again.room).includes("C:\\docs\\[!pending\\]\\file.txt"),
        true,
        "the reopened room keeps the code bytes",
      );
      assert.ok(
        nativeRoomText(again.room).includes("> \\[!pending\\] repetido"),
        "the reopened room shows the human escaped quote",
      );
      assert.equal(
        countOf(nativeRoomText(again.room), "> \\[!pending\\] repetido"),
        2,
        "both the human quote and the remaining reservation serialize escaped in the editor",
      );
      const reopenedParagraph = findTextNode(
        again.room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD),
        "Párrafo literal con",
      );
      assert.ok(reopenedParagraph, "the reopened literal paragraph exists");
      reopenedParagraph.insert(reopenedParagraph.length, " desde reapertura");
      await reopened.leave({ room: again.room, connection: again.socket });
      const expectedAfterEdit = expectedSaved.replace("editado por persona", "editado por persona desde reapertura");
      assert.equal(textOf(seeded), expectedAfterEdit, "the reopened room saves without re-escaping or corrupting");
      assert.equal(await storeText(seeded, artifactStore), expectedAfterEdit, "reopening confirms the edited result");
      const finalPending = (await ledgerOf(seeded)).filter((row) => row.deletedAt === null && row.kind === "pending");
      assert.deepEqual(
        finalPending.map((row) => row.line),
        [7],
        "the remaining reservation is still pending",
      );
    } finally {
      detachReopened();
      await reopened.closeAll();
    }
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("an escaped human quote stays escaped when the document has no pending blocks", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  const humanOnly = [
    "# Brief",
    "",
    "> \\[!pending\\] no es una reserva",
    "",
    "Párrafo con `C:\\docs\\[!pending\\]\\file.txt`.",
  ].join("\n");
  seedDraft(seeded, humanOnly);
  await insertBlockRows(seeded, humanOnly);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room, socket } = await joined(rooms, "person-1");
    assert.equal((await ledgerOf(seeded)).filter((row) => row.kind === "pending").length, 0, "no block starts pending");
    const paragraph = findTextNode(room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD), "Párrafo con");
    assert.ok(paragraph, "the paragraph text node exists");
    paragraph.insert(paragraph.length, " editado");
    await rooms.leave({ room, connection: socket });
    const expected = humanOnly.replace(
      "Párrafo con `C:\\docs\\[!pending\\]\\file.txt`.",
      "Párrafo con `C:\\docs\\[!pending\\]\\file.txt`. editado",
    );
    assert.equal(textOf(seeded), expected, "saving leaves the escaped quote and the code bytes intact");
    assert.equal(await storeText(seeded, artifactStore), expected, "reopening keeps the same bytes");
    assert.equal(
      (await ledgerOf(seeded)).filter((row) => row.deletedAt === null && row.kind === "pending").length,
      0,
      "the escaped human quote never becomes a pending block",
    );
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("Enter at the end of a reservation followed by human text keeps the original reservation and a normal note", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  const docC = ["# Brief", "", "> [!pending] Reserva uno", "", "> [!pending] Reserva dos", "", "tail"].join("\n");
  seedDraft(seeded, docC);
  await insertBlockRows(seeded, docC);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room, socket } = await joined(rooms, "person-1");
    const originalPlan = await livePlan(seeded);
    assert.equal(originalPlan.length, 2, "two contiguous reservations start pending");
    const originalRows = await ledgerOf(seeded);
    const firstOriginal = originalRows.find((row) => row.blockId === originalPlan[0]);
    const secondOriginal = originalRows.find((row) => row.blockId === originalPlan[1]);
    assert.ok(firstOriginal && secondOriginal, "both original rows exist");

    const fragment = room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD);
    const blockquotes = fragment
      .toArray()
      .filter((node): node is Y.XmlElement => node instanceof Y.XmlElement && node.nodeName === "blockquote");
    assert.equal(blockquotes.length, 2, "two reservation blockquotes load");
    const firstBlockquote = blockquotes[0];
    assert.ok(firstBlockquote, "the first reservation blockquote exists");
    const secondParagraph = new Y.XmlElement("paragraph");
    const noteText = new Y.XmlText();
    noteText.insert(0, "C-ENTRE-MK9");
    secondParagraph.insert(0, [noteText]);
    room.doc.transact(() => {
      firstBlockquote.insert(firstBlockquote.length, [secondParagraph]);
    }, socket);
    const entered = nativeRoomText(room);
    assert.equal(
      entered,
      [
        "# Brief",
        "",
        "> \\[!pending\\] Reserva uno",
        ">",
        "> C-ENTRE-MK9",
        "",
        "> \\[!pending\\] Reserva dos",
        "",
        "tail",
      ].join("\n"),
      "the editor holds the second paragraph inside the first blockquote",
    );

    const outcome = await rooms.invalidate("a1", MAIN_TAB_ID);
    assert.notEqual(outcome.status, "unavailable", "the room saves the typing");
    const expectedSaved = [
      "# Brief",
      "",
      "> [!pending] Reserva uno",
      "",
      "C-ENTRE-MK9",
      "",
      "> [!pending] Reserva dos",
      "",
      "tail",
    ].join("\n");
    assert.equal(textOf(seeded), expectedSaved, "saving preserves the original reservation and separates the note");
    assert.equal(await storeText(seeded, artifactStore), expectedSaved, "reopening keeps the split canonical text");

    const savedLedger = await ledgerOf(seeded);
    const livePending = savedLedger
      .filter((row) => row.deletedAt === null && row.kind === "pending")
      .sort((left, right) => left.ordinal - right.ordinal);
    assert.deepEqual(
      livePending.map((row) => row.blockId),
      originalPlan,
      "both original reservation ids stay live and pending",
    );
    assert.deepEqual(
      livePending.map((row) => row.meta?.intent),
      ["Reserva uno", "Reserva dos"],
      "no human note is absorbed into an intent",
    );
    const firstSaved = savedLedger.find((row) => row.blockId === originalPlan[0]);
    assert.equal(firstSaved?.deletedAt, null, "the first original reservation was not soft deleted");
    const noteRow = savedLedger.find((row) => row.line === 5);
    assert.ok(noteRow, "the human note is indexed");
    assert.equal(noteRow.kind, "paragraph", "the human note is a normal paragraph block");
    assert.notEqual(noteRow.blockId, originalPlan[0], "the note is not the reservation id");
    assert.notEqual(noteRow.blockId, originalPlan[1], "the note is not the second reservation id");
    assert.equal(countOf(textOf(seeded), "C-ENTRE-MK9"), 1, "the human note appears once");

    const deliverOne = await deliver(
      seeded,
      artifactStore,
      originalPlan,
      originalPlan[0] as string,
      "Uno entregada.",
      "deliver-doc-c-uno",
    );
    assert.equal(deliverOne.ok, true, deliverOne.ok ? "" : deliverOne.reason);
    await waitFor(() => nativeRoomText(room).includes("Uno entregada."), "the first delivery to reach the room");
    const deliverTwo = await deliver(
      seeded,
      artifactStore,
      originalPlan,
      originalPlan[1] as string,
      "Dos entregada.",
      "deliver-doc-c-dos",
    );
    assert.equal(deliverTwo.ok, true, deliverTwo.ok ? "" : deliverTwo.reason);
    await waitFor(() => nativeRoomText(room).includes("Dos entregada."), "the second delivery to reach the room");
    assert.equal(countOf(textOf(seeded), "C-ENTRE-MK9"), 1, "the note survives both deliveries once");
    assertOnce(textOf(seeded), "Uno entregada.", "the store");
    assertOnce(textOf(seeded), "Dos entregada.", "the store");
    assert.ok(!textOf(seeded).includes("[!pending]"), "no pending marker remains in the store");

    await rooms.leave({ room, connection: socket });
    assert.equal(rooms.size(), 0, "the room closed");
    const reopenedText = await storeText(seeded, artifactStore);
    assert.equal(reopenedText, textOf(seeded), "reopening confirms the delivered result");
    assertOnce(reopenedText, "C-ENTRE-MK9", "the reopened store");
    assertOnce(reopenedText, "Uno entregada.", "the reopened store");
    assertOnce(reopenedText, "Dos entregada.", "the reopened store");
    assert.equal(
      (await ledgerOf(seeded)).filter((row) => row.deletedAt === null && row.kind === "pending").length,
      0,
      "no reservation stays pending",
    );
    detach();
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("a canonical multiline reservation keeps its content and id when human adds a paragraph", async () => {
  const variants = [
    {
      label: "soft line break",
      canonical: "> [!pending] Reserva uno\n> con detalle",
      intent: "Reserva uno con detalle",
      native: "> \\[!pending\\] Reserva uno\n> con detalle",
    },
    {
      label: "two canonical paragraphs",
      canonical: "> [!pending] Reserva uno\n>\n> detalle",
      intent: "Reserva uno detalle",
      native: "> \\[!pending\\] Reserva uno\n>\n> detalle",
    },
  ];
  for (const variant of variants) {
    const seeded = fakeStore({ artifactId: "a1" });
    const { store: artifactStore } = memoryStore();
    const fixture = ["# Brief", "", variant.canonical, "", "> [!pending] Reserva dos", "", "tail"].join("\n");
    seedDraft(seeded, fixture);
    await insertBlockRows(seeded, fixture);
    const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
    const detach = attachRoomsToDocumentWrites(rooms);
    try {
      const { room, socket } = await joined(rooms, "person-1");
      const originalPlan = await livePlan(seeded);
      assert.equal(originalPlan.length, 2, `${variant.label}: two reservations start pending`);
      const fragment = room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD);
      const firstBlockquote = fragment
        .toArray()
        .find((node): node is Y.XmlElement => node instanceof Y.XmlElement && node.nodeName === "blockquote");
      assert.ok(firstBlockquote, `${variant.label}: the first reservation blockquote exists`);
      const extra = new Y.XmlElement("paragraph");
      const note = new Y.XmlText();
      note.insert(0, "C-MULTI");
      extra.insert(0, [note]);
      room.doc.transact(() => {
        firstBlockquote.insert(firstBlockquote.length, [extra]);
      }, socket);
      assert.ok(
        nativeRoomText(room).startsWith(`# Brief\n\n${variant.native}\n>\n> C-MULTI`),
        `${variant.label}: the editor produced the new paragraph inside the blockquote`,
      );
      await rooms.invalidate("a1", MAIN_TAB_ID);
      const expected = [
        "# Brief",
        "",
        variant.canonical,
        "",
        "C-MULTI",
        "",
        "> [!pending] Reserva dos",
        "",
        "tail",
      ].join("\n");
      assert.equal(textOf(seeded), expected, `${variant.label}: the canonical reservation and note are split`);
      assert.equal(await storeText(seeded, artifactStore), expected, `${variant.label}: reopening keeps the text`);
      const ledger = await ledgerOf(seeded);
      const pending = ledger
        .filter((row) => row.deletedAt === null && row.kind === "pending")
        .sort((left, right) => left.ordinal - right.ordinal);
      assert.deepEqual(
        pending.map((row) => row.blockId),
        originalPlan,
        `${variant.label}: both original ids stay pending`,
      );
      assert.deepEqual(
        pending.map((row) => row.meta?.intent),
        [variant.intent, "Reserva dos"],
        `${variant.label}: the original intent is unchanged`,
      );
      const noteRow = ledger.find((row) => row.line === variant.canonical.split("\n").length + 4);
      assert.ok(noteRow, `${variant.label}: the human note is indexed`);
      assert.equal(noteRow.kind, "paragraph", `${variant.label}: the human note is a normal paragraph`);
      await rooms.leave({ room, connection: socket });
      detach();
    } finally {
      detach();
      await rooms.closeAll();
    }
  }
});

const blockquoteNodes = (fragment: Y.XmlFragment): Y.XmlElement[] =>
  fragment
    .toArray()
    .filter((node): node is Y.XmlElement => node instanceof Y.XmlElement && node.nodeName === "blockquote");

const topParagraphWith = (fragment: Y.XmlFragment, text: string): Y.XmlElement | undefined =>
  fragment
    .toArray()
    .find(
      (node): node is Y.XmlElement =>
        node instanceof Y.XmlElement && node.nodeName === "paragraph" && node.toString().includes(text),
    );

const addParagraphInside = (blockquote: Y.XmlElement, text: string, origin: unknown): Y.XmlElement => {
  const paragraph = new Y.XmlElement("paragraph");
  const xmlText = new Y.XmlText();
  xmlText.insert(0, text);
  paragraph.insert(0, [xmlText]);
  blockquote.doc?.transact(() => {
    blockquote.insert(blockquote.length, [paragraph]);
  }, origin);
  return paragraph;
};

const applyNewUpdates = (replica: Y.Doc, socket: ReturnType<typeof client>, from: number): number => {
  for (const update of socket.updates.slice(from)) Y.applyUpdate(replica, update, "room");
  return socket.updates.length;
};

test("saving the split note synchronizes the live fragment before delivery and keeps the caret node intact", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  const docE = ["# Brief", "", "> [!pending] Reserva A", "", "> [!pending] Reserva B", "", "cola humana"].join("\n");
  seedDraft(seeded, docE);
  await insertBlockRows(seeded, docE);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  const secondReplica = new Y.Doc();
  try {
    const first = await joined(rooms, "person-1");
    const firstSocket = client("person-1");
    const secondSocket = client("person-2");
    const joinSecond = await rooms.join({ artifactId: "a1", tabId: MAIN_TAB_ID, connection: secondSocket });
    assert.equal(joinSecond.ok, true);
    const room = first.room;
    Y.applyUpdate(secondReplica, Y.encodeStateAsUpdate(room.doc), "initial-room");
    let replicaCursor = secondSocket.updates.length;
    const fragment = room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD);
    const initialQuotes = blockquoteNodes(fragment);
    assert.equal(initialQuotes.length, 2, "two contiguous reservation blockquotes");
    const firstQuote = initialQuotes[0];
    const secondQuote = initialQuotes[1];
    assert.ok(firstQuote && secondQuote, "both reservation nodes exist");
    const secondQuoteParagraph = secondQuote
      .toArray()
      .find((child): child is Y.XmlElement => child instanceof Y.XmlElement && child.nodeName === "paragraph");
    assert.ok(secondQuoteParagraph, "the second reservation paragraph exists");
    const secondQuoteText = secondQuoteParagraph.toArray()[0];
    assert.ok(secondQuoteText instanceof Y.XmlText, "the second reservation text node exists");
    const secondQuoteTextBefore = secondQuoteText.toString();

    addParagraphInside(firstQuote, "NOTA-E-UNENTER", firstSocket);
    replicaCursor = applyNewUpdates(secondReplica, secondSocket, replicaCursor);
    const saved = await rooms.invalidate("a1", MAIN_TAB_ID);
    assert.notEqual(saved.status, "unavailable", "the first save works");
    const expectedSaved = [
      "# Brief",
      "",
      "> [!pending] Reserva A",
      "",
      "NOTA-E-UNENTER",
      "",
      "> [!pending] Reserva B",
      "",
      "cola humana",
    ].join("\n");
    assert.equal(textOf(seeded), expectedSaved, "the canonical text splits the note");
    const originalPlan = await livePlan(seeded);
    assert.equal(originalPlan.length, 2, "both original reservations stay pending");

    assert.ok(fragment.toArray().includes(firstQuote), "the first reservation blockquote keeps its node identity");
    assert.ok(fragment.toArray().includes(secondQuote), "the untouched second reservation keeps its node identity");
    const syncedQuotes = blockquoteNodes(fragment);
    assert.equal(syncedQuotes.length, 2, "the live fragment has two blockquotes after the save sync");
    assert.equal(syncedQuotes[0], firstQuote, "the first blockquote node is preserved through the sync");
    assert.equal(syncedQuotes[1], secondQuote, "the second blockquote node is preserved through the sync");
    const firstChildren = firstQuote.toArray();
    assert.equal(firstChildren.length, 1, "the note is no longer nested inside the first blockquote");
    const noteParagraph = topParagraphWith(fragment, "NOTA-E-UNENTER");
    assert.ok(noteParagraph, "the human note is a top-level paragraph node after the save sync");
    assert.ok(
      fragment.toArray().indexOf(noteParagraph) > fragment.toArray().indexOf(firstQuote) &&
        fragment.toArray().indexOf(noteParagraph) < fragment.toArray().indexOf(secondQuote),
      "the human note sits as a normal paragraph between the two reservations",
    );
    assert.ok(
      secondQuoteParagraph.toArray().includes(secondQuoteText),
      "the second reservation text node identity survived",
    );
    assert.equal(secondQuoteText.toString(), secondQuoteTextBefore, "the second reservation text is intact");

    replicaCursor = applyNewUpdates(secondReplica, secondSocket, replicaCursor);
    const replicaFragment = secondReplica.getXmlFragment(COLLAB_MARKDOWN_FIELD);
    assert.equal(
      readMarkdownFromFragment(replicaFragment),
      readMarkdownFromFragment(fragment),
      "the second client converged",
    );
    assert.equal(blockquoteNodes(replicaFragment).length, 2, "the second client has the two reservation nodes");
    assert.ok(
      topParagraphWith(replicaFragment, "NOTA-E-UNENTER"),
      "the second client has the note as a normal paragraph",
    );

    const noteText = noteParagraph.toArray().find((child): child is Y.XmlText => child instanceof Y.XmlText);
    assert.ok(noteText, "the normal note paragraph exposes its text node");
    noteText.insert(noteText.length, " SIGUE");
    const deliverA = await deliver(
      seeded,
      artifactStore,
      originalPlan,
      originalPlan[0] as string,
      "Entrega A.",
      "doc-e-a",
    );
    assert.equal(deliverA.ok, true, deliverA.ok ? "" : deliverA.reason);
    await waitFor(() => nativeRoomText(room).includes("Entrega A."), "delivery A reaches the room");
    await waitFor(
      () => textOf(seeded).includes("Entrega A.") && textOf(seeded).includes("NOTA-E-UNENTER SIGUE"),
      "the store keeps the note edit and delivery A",
    );
    await waitFor(
      () => room.lastFlushed.seq === seeded.drafts.get(draftKey("a1"))?.seq,
      "the room sequence converges after delivery A",
    );
    assert.ok(fragment.toArray().includes(secondQuote), "the delivery keeps the second reservation blockquote node");
    assert.ok(secondQuoteParagraph.toArray().includes(secondQuoteText), "the delivery keeps the caret text node");
    assert.equal(
      secondQuoteText.toString(),
      secondQuoteTextBefore,
      "the second reservation is untouched by delivery A",
    );
    const syncedNoteAfterA = topParagraphWith(fragment, "NOTA-E-UNENTER SIGUE");
    assert.ok(syncedNoteAfterA, "the note survives delivery A as a normal paragraph");
    assert.equal(
      syncedNoteAfterA,
      noteParagraph,
      "the normal note paragraph keeps its node identity through delivery A",
    );
    assert.ok(syncedNoteAfterA.toArray().includes(noteText), "the caret text node stays attached to the note");
    assert.equal(syncedNoteAfterA.toArray()[0]?.toString(), "NOTA-E-UNENTER SIGUE");
    assert.deepEqual(await livePlan(seeded), [originalPlan[1]], "only reservation B remains with its original id");

    noteText.insert(noteText.length, " TRAS-E1");
    await rooms.invalidate("a1", MAIN_TAB_ID);
    await waitFor(() => textOf(seeded).includes("NOTA-E-UNENTER SIGUE TRAS-E1"), "the next keystroke saves");
    assert.deepEqual(await livePlan(seeded), [originalPlan[1]], "reservation B still holds its original id");
    const deliverB = await deliver(
      seeded,
      artifactStore,
      [originalPlan[1] as string],
      originalPlan[1] as string,
      "Entrega B.",
      "doc-e-b",
    );
    assert.equal(deliverB.ok, true, deliverB.ok ? "" : deliverB.reason);
    await waitFor(() => nativeRoomText(room).includes("Entrega B."), "delivery B reaches the room");
    await waitFor(() => textOf(seeded).includes("Entrega B."), "delivery B saves");
    replicaCursor = applyNewUpdates(secondReplica, secondSocket, replicaCursor);
    assert.equal(
      readMarkdownFromFragment(secondReplica.getXmlFragment(COLLAB_MARKDOWN_FIELD)),
      readMarkdownFromFragment(fragment),
      "both clients converge after both deliveries",
    );
    await rooms.leave({ room, connection: secondSocket });
    await rooms.leave({ room, connection: firstSocket });
    const finalExpected = [
      "# Brief",
      "",
      "Entrega A.",
      "",
      "NOTA-E-UNENTER SIGUE TRAS-E1",
      "",
      "Entrega B.",
      "",
      "cola humana",
    ].join("\n");
    assert.equal(textOf(seeded), finalExpected, "the stored final text keeps every marker once");
    assert.equal(await storeText(seeded, artifactStore), finalExpected, "reopening matches the final text");
    assert.equal((await ledgerOf(seeded)).filter((row) => row.deletedAt === null && row.kind === "pending").length, 0);
    detach();
  } finally {
    detach();
    await rooms.closeAll();
    secondReplica.destroy();
  }
});

test("editing a reservation after the note split keeps the note normal and deliverable without absorption", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  const fixture = ["# Brief", "", "> [!pending] Reserva A", "", "> [!pending] Reserva B", "", "cola humana"].join("\n");
  seedDraft(seeded, fixture);
  await insertBlockRows(seeded, fixture);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room, socket } = await joined(rooms, "person-1");
    const plan = await livePlan(seeded);
    const fragment = room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD);
    const firstQuote = blockquoteNodes(fragment)[0];
    assert.ok(firstQuote, "the first reservation blockquote exists");
    addParagraphInside(firstQuote, "NOTA-DIVERGENCIA", socket);
    await rooms.invalidate("a1", MAIN_TAB_ID);
    assert.ok(textOf(seeded).includes("> [!pending] Reserva A\n\nNOTA-DIVERGENCIA"), "first save splits the note");
    assert.deepEqual(await livePlan(seeded), plan, "the first save keeps both original ids");
    const reservationText = findTextNode(fragment, "Reserva A");
    assert.ok(reservationText, "the reservation text node is still editable in the live fragment");
    reservationText.insert(reservationText.length, " editada");
    await rooms.invalidate("a1", MAIN_TAB_ID);
    const expectedAfterEdit = [
      "# Brief",
      "",
      "> [!pending] Reserva A editada",
      "",
      "NOTA-DIVERGENCIA",
      "",
      "> [!pending] Reserva B",
      "",
      "cola humana",
    ].join("\n");
    assert.equal(textOf(seeded), expectedAfterEdit, "editing the reservation does not re-absorb the note");
    const ledger = await ledgerOf(seeded);
    const noteRow = ledger.find((row) => row.deletedAt === null && row.line === 5);
    assert.equal(noteRow?.kind, "paragraph", "the note remains a normal paragraph");
    const pending = ledger
      .filter((row) => row.deletedAt === null && row.kind === "pending")
      .sort((left, right) => left.ordinal - right.ordinal);
    assert.deepEqual(
      pending.map((row) => row.meta?.intent),
      ["Reserva A editada", "Reserva B"],
      "the note is not folded into the reservation intent",
    );
    assert.ok(fragment.toArray().includes(firstQuote), "the original reservation blockquote node keeps its identity");
    assert.ok(
      pending.some((row) => row.meta?.intent === "Reserva A editada"),
      "the edited reservation stays pending",
    );
    assert.equal(
      pending.some((row) => row.meta?.intent?.includes("NOTA-DIVERGENCIA")),
      false,
      "no pending intent includes the human note",
    );
    const reconstructedPlan = pending.map((row) => row.blockId);
    const deliverEdited = await deliver(
      seeded,
      artifactStore,
      reconstructedPlan,
      reconstructedPlan[0] as string,
      "Entrega A editada.",
      "doc-c-divergence-deliver",
    );
    assert.equal(deliverEdited.ok, true, deliverEdited.ok ? "" : deliverEdited.reason);
    await waitFor(() => nativeRoomText(room).includes("Entrega A editada."), "the delivery reaches the room");
    await waitFor(() => textOf(seeded).includes("Entrega A editada."), "the delivery saves");
    assert.equal(countOf(textOf(seeded), "NOTA-DIVERGENCIA"), 1, "the human note survives the delivery once");
    assert.ok(textOf(seeded).includes("NOTA-DIVERGENCIA"), "the human note was not deleted by the delivery");
    await waitFor(() => !textOf(seeded).includes("Reserva A editada"), "the edited reservation is delivered");
    assert.equal(await storeText(seeded, artifactStore), textOf(seeded), "reopening keeps the note and delivery");
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("editing the original reservation before the first save still splits the added note out", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  const fixture = ["# Brief", "", "> [!pending] Reserva A", "", "> [!pending] Reserva B", "", "cola humana"].join("\n");
  seedDraft(seeded, fixture);
  await insertBlockRows(seeded, fixture);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  try {
    const { room, socket } = await joined(rooms, "person-1");
    const fragment = room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD);
    const firstQuote = blockquoteNodes(fragment)[0];
    assert.ok(firstQuote, "the first reservation blockquote exists");
    addParagraphInside(firstQuote, "NOTA-PREVIA", socket);
    const reservationText = findTextNode(firstQuote, "Reserva A");
    assert.ok(reservationText, "the original reservation text node exists");
    reservationText.insert(reservationText.length, " editada");
    await rooms.invalidate("a1", MAIN_TAB_ID);
    const expected = [
      "# Brief",
      "",
      "> [!pending] Reserva A editada",
      "",
      "NOTA-PREVIA",
      "",
      "> [!pending] Reserva B",
      "",
      "cola humana",
    ].join("\n");
    assert.equal(textOf(seeded), expected, "the modified reservation and the note are separate when saving");
    const ledger = await ledgerOf(seeded);
    const noteRow = ledger.find((row) => row.deletedAt === null && row.line === 5);
    assert.equal(noteRow?.kind, "paragraph", "the note is not emitted as pending");
    const pending = ledger
      .filter((row) => row.deletedAt === null && row.kind === "pending")
      .sort((left, right) => left.ordinal - right.ordinal);
    assert.deepEqual(
      pending.map((row) => row.meta?.intent),
      ["Reserva A editada", "Reserva B"],
      "the reservation intent keeps only the reservation text",
    );
    const plan = pending.map((row) => row.blockId);
    const delivered = await deliver(
      seeded,
      artifactStore,
      plan,
      plan[0] as string,
      "Entrega A.",
      "doc-c-modified-before-save",
    );
    assert.equal(delivered.ok, true, delivered.ok ? "" : delivered.reason);
    await waitFor(() => textOf(seeded).includes("Entrega A."), "the delivery saves");
    assert.equal(countOf(textOf(seeded), "NOTA-PREVIA"), 1, "the note survives the delivery once");
    assert.equal(await storeText(seeded, artifactStore), textOf(seeded), "reopening confirms the note");
  } finally {
    detach();
    await rooms.closeAll();
  }
});

test("a second client edit during the save sync survives and the room converges without a save loop", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const { store: artifactStore } = memoryStore();
  const fixture = ["# Brief", "", "> [!pending] Reserva A", "", "> [!pending] Reserva B", "", "cola humana"].join("\n");
  seedDraft(seeded, fixture);
  await insertBlockRows(seeded, fixture);
  const rooms = createRooms({ store: seeded.store, artifactStore, debounceMs: 60_000, log: (): void => undefined });
  const detach = attachRoomsToDocumentWrites(rooms);
  const secondReplica = new Y.Doc();
  try {
    const first = await joined(rooms, "person-1");
    const secondSocket = client("person-2");
    const joinedSecond = await rooms.join({ artifactId: "a1", tabId: MAIN_TAB_ID, connection: secondSocket });
    assert.equal(joinedSecond.ok, true);
    const room = first.room;
    Y.applyUpdate(secondReplica, Y.encodeStateAsUpdate(room.doc), "initial-room");
    let replicaCursor = secondSocket.updates.length;
    const fragment = room.doc.getXmlFragment(COLLAB_MARKDOWN_FIELD);
    const firstQuote = blockquoteNodes(fragment)[0];
    assert.ok(firstQuote, "first reservation exists");
    addParagraphInside(firstQuote, "NOTA-SYNC", first.socket);
    replicaCursor = applyNewUpdates(secondReplica, secondSocket, replicaCursor);
    const release = seeded.holdCommitsOn();
    const saving = rooms.invalidate("a1", MAIN_TAB_ID);
    await waitFor(() => seeded.entered.size > 0, "the flush commit to be queued");
    const replicaTail = findTextNode(secondReplica.getXmlFragment(COLLAB_MARKDOWN_FIELD), "cola humana");
    assert.ok(replicaTail, "the second client tail node exists");
    replicaTail.insert(replicaTail.length, " desde cliente 2");
    const offlineUpdate = Y.encodeStateAsUpdate(secondReplica, Y.encodeStateVector(room.doc));
    Y.applyUpdate(room.doc, offlineUpdate, secondSocket);
    release();
    await saving;
    await rooms.invalidate("a1", MAIN_TAB_ID);
    await waitFor(
      () =>
        textOf(seeded).includes("> [!pending] Reserva A\n\nNOTA-SYNC") &&
        textOf(seeded).includes("cola humana desde cliente 2"),
      "both the split note and the second client edit reach the store",
    );
    await waitFor(() => room.lastFlushed.seq === seeded.drafts.get(draftKey("a1"))?.seq, "the room sequence converges");
    const operationsAfterConverge = seeded.operations.length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(seeded.operations.length, operationsAfterConverge, "no extra save loop runs after convergence");
    assert.deepEqual(
      (await ledgerOf(seeded))
        .filter((row) => row.deletedAt === null && row.kind === "pending")
        .sort((left, right) => left.ordinal - right.ordinal)
        .map((row) => row.meta?.intent),
      ["Reserva A", "Reserva B"],
      "both original reservations stay pending and clean",
    );
    assert.equal(
      textOf(seeded),
      [
        "# Brief",
        "",
        "> [!pending] Reserva A",
        "",
        "NOTA-SYNC",
        "",
        "> [!pending] Reserva B",
        "",
        "cola humana desde cliente 2",
      ].join("\n"),
      "the note is outside the reservation block and the second client edit survives",
    );
    replicaCursor = applyNewUpdates(secondReplica, secondSocket, replicaCursor);
    assert.equal(
      readMarkdownFromFragment(secondReplica.getXmlFragment(COLLAB_MARKDOWN_FIELD)),
      readMarkdownFromFragment(fragment),
      "both clients converge after the sync",
    );
    detach();
  } finally {
    detach();
    await rooms.closeAll();
    secondReplica.destroy();
  }
});
