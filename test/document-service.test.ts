import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { DOCUMENT_FORMAT_VERSION } from "@artiflow/domain/document-operations";
import { SCENE_FORMAT_VERSION, canonicalScene, sceneBlockIndex, sceneBytes, type Scene } from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import {
  FREEZE_INTERVAL_MS,
  FREEZE_OPERATION_THRESHOLD,
  TAB_NAME_MAX,
  applyOperations,
  applyOperationsAndFreeze,
  createTab,
  decideSuggestion,
  deleteTab,
  ensureBlocks,
  freezeIfDue,
  isTabId,
  listSuggestions,
  openDraft,
  publish,
  renameTab,
  reorderTabs,
  restoreDocument,
  suggestOperations,
  textAt,
  type ArtifactDocumentState,
  type BlockRecord,
  type DocumentStore,
  type DraftRecord,
  type InsertTabInput,
  type ListedSuggestion,
  type OperationRecord,
  type SnapshotRecord,
  type SuggestionOpRecord,
  type SuggestionRecord,
  type SuggestionStatus,
  type TabRecord,
} from "../apps/api/src/domain/documents/service.ts";
import type { ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import { fail } from "../apps/api/src/adapters/storage/driver.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";

type Storage = { store: ArtifactStore; driver: MemoryDriver };

const NOW = new Date("2026-11-21T12:00:00.000Z");
const PUBLISHED = "# Published\n\nbody";
const CANVAS_SCENE: Scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: "f1",
      name: "Home",
      x: 100,
      y: 50,
      w: 200,
      h: 100,
      nodes: [{ id: "n1", type: "rect", x: 10, y: 20, w: 30, h: 40, fill: "#ffffff" }],
    },
  ],
};
const digitOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type FakeRevision = SnapshotRecord & { id: string; revision: number };
type FakeOperation = OperationRecord & { id: string };

const MAIN = "main";
const keyOf = (artifactId: string, tabId: string): string => `${artifactId}\u0000${tabId}`;

function fakeStore(
  seed: {
    artifactId: string;
    publishedSeq?: number;
    snapshotText?: string;
    kind?: string;
    tabs?: readonly string[];
  } = { artifactId: "a1" },
) {
  const artifacts = new Map<string, { publishedSeq: number; currentRevisionId: string | null; kind: string }>();
  const tabs = new Map<string, TabRecord>();
  const drafts = new Map<string, DraftRecord>();
  const operations: FakeOperation[] = [];
  const revisions: FakeRevision[] = [];
  const blocks = new Map<string, BlockRecord>();
  const suggestions = new Map<string, SuggestionRecord>();
  const suggestionOps = new Map<string, SuggestionOpRecord[]>();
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
      return [...tabs.values()]
        .filter((row) => row.artifactId === artifactId)
        .sort((left, right) => left.position - right.position || left.tabId.localeCompare(right.tabId));
    },
    async insertTab({ tab }: InsertTabInput): Promise<{ inserted: boolean }> {
      const key = keyOf(tab.artifactId, tab.tabId);
      if (tabs.has(key) || !artifacts.has(tab.artifactId)) return { inserted: false };
      tabs.set(key, tab);
      return { inserted: true };
    },
    async renameTab({ artifactId, tabId, name }: { artifactId: string; tabId: string; name: string }) {
      const key = keyOf(artifactId, tabId);
      const tab = tabs.get(key);
      if (tab === undefined) return false;
      tabs.set(key, { ...tab, name });
      return true;
    },
    reorderTabs: ({
      artifactId,
      tabs: positions,
    }: {
      artifactId: string;
      tabs: readonly { tabId: string; position: number }[];
    }) =>
      serial(async () => {
        const mine = [...tabs.values()].filter((row) => row.artifactId === artifactId);
        if (mine.length !== positions.length) return false;
        if (positions.some((entry) => !mine.some((row) => row.tabId === entry.tabId))) return false;
        for (const entry of positions) {
          const key = keyOf(artifactId, entry.tabId);
          const tab = tabs.get(key) as TabRecord;
          tabs.set(key, { ...tab, position: entry.position });
        }
        return true;
      }),
    deleteTab: ({ artifactId, tabId }: { artifactId: string; tabId: string }) =>
      serial(async () => {
        const key = keyOf(artifactId, tabId);
        if (!tabs.has(key)) return { deleted: false, storageKeys: [] };
        const storageKeys = revisions
          .filter((row) => row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId)
          .map((row) => row.storageKey);
        tabs.delete(key);
        drafts.delete(key);
        for (const [rowKey, row] of blocks)
          if (row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId) blocks.delete(rowKey);
        for (let index = operations.length - 1; index >= 0; index -= 1) {
          const row = operations[index] as FakeOperation;
          if (row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId) operations.splice(index, 1);
        }
        for (let index = revisions.length - 1; index >= 0; index -= 1) {
          const row = revisions[index] as FakeRevision;
          if (row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId) revisions.splice(index, 1);
        }
        for (const [id, row] of suggestions)
          if (row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId) {
            suggestions.delete(id);
            suggestionOps.delete(id);
          }
        return { deleted: true, storageKeys };
      }),
    async readDraft(artifactId: string, tabId = MAIN): Promise<DraftRecord | null> {
      return drafts.get(keyOf(artifactId, tabId)) ?? null;
    },
    async insertDraftIfAbsent(record: DraftRecord): Promise<DraftRecord> {
      const key = keyOf(record.artifactId, record.tabId ?? MAIN);
      if (!drafts.has(key)) drafts.set(key, record);
      return drafts.get(key) as DraftRecord;
    },
    async readBlocks(artifactId: string, tabId = MAIN): Promise<BlockRecord[]> {
      return [...blocks.values()].filter((row) => row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId);
    },
    async readOperation(artifactId: string, idempotencyKey: string): Promise<OperationRecord | null> {
      return operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null;
    },
    async readSnapshotAtOrBefore(artifactId: string, seq: number, tabId = MAIN) {
      const candidates = revisions
        .filter((row) => row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId && row.seqTo <= seq)
        .sort((left, right) => right.seqTo - left.seqTo || right.revision - left.revision);
      const row = candidates[0];
      return row
        ? {
            seqTo: row.seqTo,
            storageKey: row.storageKey,
            sha256: row.sha256,
            formatVersion: row.formatVersion,
            createdAt: row.createdAt,
          }
        : null;
    },
    async readAppliedOperations(
      artifactId: string,
      afterSeq: number,
      toSeq: number,
      tabId = MAIN,
    ): Promise<OperationRecord[]> {
      return operations
        .filter((row) => row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId && row.result === "applied")
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((left, right) => left.seq - right.seq);
    },
    commitOperation: (input) =>
      serial(async () => {
        const tabId = input.operation.tabId ?? MAIN;
        if (operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey))
          return { committed: false };
        if (
          input.draft &&
          operations.some(
            (row) =>
              row.artifactId === input.operation.artifactId &&
              (row.tabId ?? MAIN) === tabId &&
              row.result === "applied" &&
              row.seq === input.operation.seq,
          )
        )
          return { committed: false };
        operations.push({ ...input.operation, tabId, id: `op-${operations.length + 1}` });
        if (input.draft) drafts.set(keyOf(input.draft.artifactId, tabId), { ...input.draft, tabId });
        for (const block of input.blocks ?? []) {
          const blockTab = block.tabId ?? tabId;
          for (const [key, row] of blocks)
            if (key.startsWith(`${block.artifactId}\u0000${blockTab}\u0000`) && row.blockId === block.blockId)
              blocks.delete(key);
          blocks.set(`${block.artifactId}\u0000${blockTab}\u0000${block.blockId}`, { ...block, tabId: blockTab });
        }
        return { committed: true };
      }),
    commitSnapshot: (input) =>
      serial(async () => {
        const tabId = input.revision.tabId ?? MAIN;
        const artifact = artifacts.get(input.revision.artifactId);
        if (!artifact) return { committed: false, revisionId: null, revisionNumber: null };
        const tabKey = keyOf(input.revision.artifactId, tabId);
        const tab = tabs.get(tabKey);
        const publishedSeq = tabId === MAIN ? artifact.publishedSeq : (tab?.publishedSeq ?? 0);
        if (
          publishedSeq !== input.expectedPublishedSeq ||
          (drafts.get(tabKey)?.seq ?? publishedSeq) !== input.expectedDraftSeq
        )
          return { committed: false, revisionId: null, revisionNumber: null };
        if (input.operation) {
          if (operations.some((row) => row.idempotencyKey === input.operation?.idempotencyKey))
            return { committed: false, revisionId: null, revisionNumber: null };
          operations.push({ ...input.operation, tabId, id: `op-${operations.length + 1}` });
        }
        const revisionNumber =
          revisions.filter((row) => row.artifactId === input.revision.artifactId && (row.tabId ?? MAIN) === tabId)
            .length + 1;
        const id = `revision-${revisions.length + 1}`;
        revisions.push({ ...input.revision, tabId, id, revision: revisionNumber });
        if (tab) tabs.set(tabKey, { ...tab, publishedSeq: input.revision.seqTo, currentRevisionId: id });
        if (tabId === MAIN) {
          artifact.publishedSeq = input.revision.seqTo;
          artifact.currentRevisionId = id;
        }
        if (input.draft) drafts.set(keyOf(input.draft.artifactId, tabId), { ...input.draft, tabId });
        return { committed: true, revisionId: id, revisionNumber };
      }),
    async readSuggestions(artifactId: string, status?: string, tabId = MAIN): Promise<ListedSuggestion[]> {
      return [...suggestions.values()]
        .filter((row) => row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId)
        .filter((row) => status === undefined || row.status === status)
        .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id))
        .map((row) => ({ ...row, ops: suggestionOps.get(row.id) ?? [] }));
    },
    async readSuggestion(suggestionId: string): Promise<ListedSuggestion | null> {
      const row = suggestions.get(suggestionId);
      return row ? { ...row, ops: suggestionOps.get(row.id) ?? [] } : null;
    },
    async insertSuggestion({ suggestion, ops }: { suggestion: SuggestionRecord; ops: readonly SuggestionOpRecord[] }) {
      if (suggestions.has(suggestion.id)) return { inserted: false };
      suggestions.set(suggestion.id, { ...suggestion, tabId: suggestion.tabId ?? MAIN });
      suggestionOps.set(suggestion.id, [...ops]);
      return { inserted: true };
    },
    async decideSuggestion({
      suggestionId,
      status,
      decidedBy,
      decidedAt,
    }: {
      suggestionId: string;
      status: SuggestionStatus;
      decidedBy: string;
      decidedAt: Date;
    }) {
      const row = suggestions.get(suggestionId);
      if (row === undefined || row.status !== "open") return false;
      suggestions.set(suggestionId, { ...row, status, decidedBy, decidedAt });
      return true;
    },
  };
  artifacts.set(seed.artifactId, {
    publishedSeq: seed.publishedSeq ?? 0,
    currentRevisionId: null,
    kind: seed.kind ?? "markdown",
  });
  const seedTab = (seedTabInput: { tabId: string; publishedSeq?: number; currentRevisionId?: string | null }): void => {
    tabs.set(keyOf(seed.artifactId, seedTabInput.tabId), {
      artifactId: seed.artifactId,
      tabId: seedTabInput.tabId,
      name: seedTabInput.tabId === MAIN ? "Main" : seedTabInput.tabId,
      position: seedTabInput.tabId === MAIN ? 0 : tabs.size + 1,
      publishedSeq: seedTabInput.publishedSeq ?? 0,
      currentRevisionId: seedTabInput.currentRevisionId ?? null,
    });
  };
  return {
    store,
    artifacts,
    tabs,
    drafts,
    blocks,
    operations,
    revisions,
    suggestions,
    seedTab,
    seedSnapshot: (
      driver: MemoryDriver,
      text: string,
      createdAt = NOW,
      tabId = MAIN,
      formatVersion = DOCUMENT_FORMAT_VERSION,
    ): void => {
      const artifactId = seed.artifactId;
      const bytes = new TextEncoder().encode(text);
      const storageKey = `artifacts/revision-${revisions.length + 1}`;
      driver.seed(storageKey, bytes);
      const artifact = artifacts.get(artifactId) as {
        publishedSeq: number;
        currentRevisionId: string | null;
        kind: string;
      };
      const tabKey = keyOf(artifactId, tabId);
      const publishedSeq = tabs.get(tabKey)?.publishedSeq ?? artifact.publishedSeq;
      const id = `revision-${revisions.length + 1}`;
      revisions.push({
        id,
        revision: revisions.filter((row) => row.artifactId === artifactId && (row.tabId ?? MAIN) === tabId).length + 1,
        artifactId,
        tabId,
        formatVersion,
        seqFrom: 0,
        seqTo: publishedSeq,
        sizeBytes: bytes.length,
        sha256: digitOf(bytes),
        storageKey,
        blockIndex: null,
        createdAt,
      });
      const tab = tabs.get(tabKey);
      if (tab) tabs.set(tabKey, { ...tab, currentRevisionId: id });
      else artifact.currentRevisionId = id;
      if (tabId === MAIN) artifact.currentRevisionId = id;
    },
  };
}

const draftOf = (store: ReturnType<typeof fakeStore>, artifactId = "a1", tabId = MAIN): DraftRecord => {
  const draft = store.drafts.get(keyOf(artifactId, tabId));
  assert.ok(draft, `the ${tabId} draft exists`);
  return draft;
};
const textOf = (store: ReturnType<typeof fakeStore>, artifactId = "a1", tabId = MAIN): string =>
  (draftOf(store, artifactId, tabId).state as { text: string }).text;

test("openDraft materialises a draft from the current snapshot at the published sequence", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 3 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  const opened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  assert.deepEqual(opened.value, {
    artifactId: "a1",
    seq: 3,
    publishedSeq: 3,
    formatVersion: 1,
    kind: "markdown",
    text: PUBLISHED,
    scene: null,
  });
  assert.equal(draftOf(seeded).seq, 3, "the draft starts at the published sequence");
  const reopened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(reopened.ok && reopened.value.text, PUBLISHED);
  assert.equal(seeded.drafts.size, 1, "the draft is materialised once");
});

test("openDraft on a document with no snapshot starts empty at sequence zero and refuses an unknown artifact", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const opened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1" });
  assert.deepEqual(opened, {
    ok: true,
    value: { artifactId: "a1", seq: 0, publishedSeq: 0, formatVersion: 1, kind: "markdown", text: "", scene: null },
  });
  const missing = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "nope" });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.equal(missing.kind, "not_found");
});

test("applyOperations appends exactly one operation row and advances the draft with the applied count", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "key-1",
    ops: [{ op: "append_blocks", text: "# First" }],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  const { blocks, deletedBlocks, notices, ...fixed } = applied.value;
  assert.deepEqual(fixed, {
    artifactId: "a1",
    seq: 1,
    applied: 1,
    replayed: false,
    boxes: [],
    violations: [],
    frames: [],
  });
  assert.deepEqual(notices, [], "appending a block ends no pending block");
  assert.equal(blocks.length >= 1, true, "the appended block is reported as minted");
  for (const block of blocks) {
    assert.match(block.id, /^b_[0-9a-f]{8}$/, "every reported block carries a minted id");
    assert.match(block.hash, /^[0-9a-f]{16}$/);
  }
  assert.deepEqual(deletedBlocks, [], "a pure append retires no block");
  assert.equal(seeded.operations.length, 1, "one row per accepted write");
  const row = seeded.operations[0] as FakeOperation;
  assert.deepEqual(
    [row.seq, row.baseSeq, row.result, row.authorKind, row.authorId, row.idempotencyKey],
    [1, 0, "applied", "agent", "agent-1", "key-1"],
  );
  assert.deepEqual(row.ops, [{ op: "append_blocks", text: "# First" }], "the typed operations are stored as sent");
  assert.equal(textOf(seeded), "# First");
  assert.equal(draftOf(seeded).seq, 1);
});

test("applyOperations with a stale baseSeq refuses and reports the current sequence", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person" as const,
    authorId: "u1",
    now: NOW,
  };
  await applyOperations({ ...base, baseSeq: 0, idempotencyKey: "key-1", ops: [{ op: "append_blocks", text: "one" }] });
  const stale = await applyOperations({
    ...base,
    baseSeq: 0,
    idempotencyKey: "key-2",
    ops: [{ op: "append_blocks", text: "two" }],
  });
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.kind, "concurrent_edit");
  assert.equal(stale.currentSeq, 1, "the refusal carries the current sequence");
  assert.equal(seeded.operations.length, 1, "a refused write appends no row");
  assert.equal(textOf(seeded), "one");
});

test("the block index persists across applies, survives a reopen and soft-deletes what it loses", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent" as const,
    authorId: "agent-1",
    now: NOW,
  };
  const opened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(opened.ok && opened.value.publishedSeq, 0, "no revision exists yet");
  const first = await applyOperations({
    ...base,
    baseSeq: 0,
    idempotencyKey: "blocks-1",
    ops: [{ op: "append_blocks", text: "# Title\n\nalpha beta gamma delta\n\nsecond paragraph stays" }],
  });
  assert.equal(first.ok, true, first.ok ? "" : first.reason);
  const initial = [...seeded.blocks.values()].sort((left, right) => left.ordinal - right.ordinal);
  assert.deepEqual(
    initial.map((row) => row.kind),
    ["heading", "paragraph", "paragraph"],
  );
  for (const row of initial) assert.match(row.blockId, /^b_[0-9a-f]{8}$/);
  assert.deepEqual(
    initial.map((row) => row.seq),
    [1, 1, 1],
  );
  assert.deepEqual(
    initial.map((row) => row.rev),
    [1, 1, 1],
    "with no published revision a block records its own sequence",
  );
  assert.deepEqual(
    initial.map((row) => row.line),
    [1, 3, 5],
  );
  const [heading, edited, dropped] = initial as [BlockRecord, BlockRecord, BlockRecord];

  const second = await applyOperations({
    ...base,
    baseSeq: 1,
    idempotencyKey: "blocks-2",
    ops: [{ op: "replace_text", find: "alpha beta gamma delta", replace: "alpha beta gamma delta epsilon" }],
  });
  assert.equal(second.ok, true, second.ok ? "" : second.reason);
  const across = [...seeded.blocks.values()].sort((left, right) => left.ordinal - right.ordinal);
  assert.deepEqual(
    across.map((row) => row.blockId),
    initial.map((row) => row.blockId),
    "the second apply keeps every id it already had",
  );
  assert.deepEqual(
    across.map((row) => row.seq),
    [1, 2, 1],
    "only the changed block records the new batch",
  );
  assert.notEqual(across[1]?.hash, edited.hash, "the edited block carries the new hash");

  const reopened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(reopened.ok && reopened.value.seq, 2, "the draft reopens where the applies left it");
  const third = await applyOperations({
    ...base,
    baseSeq: 2,
    idempotencyKey: "blocks-3",
    ops: [{ op: "replace_text", find: "second paragraph stays", replace: "" }],
  });
  assert.equal(third.ok, true, third.ok ? "" : third.reason);
  const persisted = await seeded.store.readBlocks?.("a1");
  assert.equal(persisted?.length, 3, "a lost block stays in the index");
  const soft = persisted?.find((row) => row.blockId === dropped.blockId);
  assert.ok(soft?.deletedAt instanceof Date, "the deleted block is marked, not forgotten");
  assert.deepEqual(
    persisted?.filter((row) => row.deletedAt === null).map((row) => row.blockId),
    [heading.blockId, edited.blockId],
    "the survivors are the ones the reopened index already held",
  );

  const fourth = await applyOperations({
    ...base,
    baseSeq: 3,
    idempotencyKey: "blocks-4",
    ops: [{ op: "append_blocks", text: "brand new paragraph" }],
  });
  assert.equal(fourth.ok, true, fourth.ok ? "" : fourth.reason);
  const final = [...seeded.blocks.values()].sort((left, right) => left.ordinal - right.ordinal);
  assert.deepEqual(
    final.filter((row) => row.deletedAt === null).map((row) => row.ordinal),
    [0, 1, 2],
    "the live index is renumbered after the deletion",
  );
  assert.deepEqual(
    final
      .filter((row) => row.deletedAt === null)
      .map((row) => row.blockId)
      .slice(0, 2),
    [heading.blockId, edited.blockId],
  );
});

test("an artifact whose draft predates the index is backfilled on its next apply", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seeded.store.insertDraftIfAbsent({
    artifactId: "a1",
    seq: 0,
    formatVersion: 1,
    state: { text: "# Legacy\n\nold body paragraph" },
    updatedByUserId: null,
    updatedAt: NOW,
  });
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 0,
    idempotencyKey: "backfill-1",
    ops: [{ op: "append_blocks", text: "appended paragraph" }],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  const rows = [...seeded.blocks.values()].sort((left, right) => left.ordinal - right.ordinal);
  assert.deepEqual(
    rows.map((row) => row.ordinal),
    [0, 1, 2],
    "every block of the resulting text is indexed",
  );
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["heading", "paragraph", "paragraph"],
  );
  for (const row of rows) {
    assert.match(row.blockId, /^b_[0-9a-f]{8}$/);
    assert.match(row.hash, /^[0-9a-f]{16}$/);
    assert.equal(row.deletedAt, null);
  }
});

test("a block written after a publish records the revision it changed under", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 3 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 3,
    idempotencyKey: "rev-1",
    ops: [{ op: "append_blocks", text: "a paragraph after the publish" }],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  const rows = [...seeded.blocks.values()].sort((left, right) => left.ordinal - right.ordinal);
  assert.equal(rows.length, 3, "the published blocks and the new one are all indexed");
  assert.deepEqual(
    rows.map((row) => row.seq),
    [4, 4, 4],
  );
  assert.deepEqual(
    rows.map((row) => row.rev),
    [3, 3, 3],
    "the published revision the batch changed under",
  );
});

test("replaying the same idempotencyKey applies once and appends one row", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const input = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent" as const,
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "same-key",
    ops: [{ op: "append_blocks" as const, text: "# Once" }],
    now: NOW,
  };
  const first = await applyOperations(input);
  const replay = await applyOperations(input);
  assert.equal(first.ok && first.value.replayed, false);
  assert.equal(replay.ok, true, replay.ok ? "" : replay.reason);
  if (!replay.ok || !first.ok) return;
  assert.deepEqual(replay.value, {
    artifactId: "a1",
    seq: 1,
    applied: 1,
    replayed: true,
    boxes: [],
    violations: [],
    frames: [],
    blocks: [],
    deletedBlocks: [],
    notices: [],
  });
  assert.equal(seeded.operations.length, 1, "the replay adds no row");
  assert.equal(textOf(seeded), "# Once", "the text is applied exactly once");
});

test("a rejected batch appends a rejected row and changes nothing else", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const before = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "key-1",
    ops: [{ op: "append_blocks", text: "kept" }],
    now: NOW,
  });
  assert.equal(before.ok, true);
  const rejected = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "key-2",
    ops: [
      { op: "replace_text", find: "kept", replace: "changed" },
      { op: "replace_text", find: "absent", replace: "nothing" },
    ],
    now: NOW,
  });
  assert.equal(rejected.ok, false);
  if (rejected.ok) return;
  assert.equal(rejected.kind, "operation_rejected");
  assert.equal(rejected.reason, "text_not_found");
  assert.equal(rejected.opIndex, 1);
  assert.equal(seeded.operations.length, 2);
  assert.equal(seeded.operations[1]?.result, "rejected");
  assert.equal(draftOf(seeded).seq, 1, "the rejected batch does not advance the sequence");
  assert.equal(textOf(seeded), "kept", "the rejected batch does not change the text");
  const emptied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "key-3",
    ops: [{ op: "replace_document", text: "" }],
    now: NOW,
  });
  assert.equal(emptied.ok, false);
  if (emptied.ok) return;
  assert.equal(emptied.kind, "operation_rejected");
  assert.equal(emptied.reason, "empty_document");
  assert.equal(seeded.operations.length, 3);
  assert.equal(seeded.operations[2]?.result, "rejected");
  assert.equal(draftOf(seeded).seq, 1, "the emptied batch does not advance the sequence");
  assert.equal(textOf(seeded), "kept", "the emptied batch does not change the text");
  assert.equal(storage.driver.objects.size, 0, "an empty document never reaches storage");
});

test("a lost commit race refuses with the current sequence and leaves the winner's draft alone", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const base = {
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person" as const,
    authorId: "u1",
    now: NOW,
  };
  const winner = await applyOperations({
    ...base,
    store: seeded.store,
    baseSeq: 0,
    idempotencyKey: "winner",
    ops: [{ op: "append_blocks", text: "# Winner" }],
  });
  assert.equal(winner.ok, true);
  let reads = 0;
  const racy: DocumentStore = {
    ...seeded.store,
    commitOperation: async () => ({ committed: false }),
    readOperation: async (artifactId, idempotencyKey) => {
      reads += 1;
      return reads === 1 ? null : seeded.store.readOperation(artifactId, idempotencyKey);
    },
  };
  const lost = await applyOperations({
    ...base,
    store: racy,
    baseSeq: 1,
    idempotencyKey: "loser",
    ops: [{ op: "append_blocks", text: "# Loser" }],
  });
  assert.equal(lost.ok, false);
  if (lost.ok) return;
  assert.equal(lost.kind, "concurrent_edit");
  assert.equal(lost.reason, "sequence_taken");
  assert.equal(lost.currentSeq, 1, "the refusal names the sequence the winner reached");
  assert.equal(seeded.operations.length, 1, "the loser appends no row");
  assert.equal(textOf(seeded), "# Winner", "the winner's draft text is untouched");
});

test("restoreDocument records the pinned text as one operation and one snapshot", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const pinned = "# Restored\n\noriginal bytes";
  seeded.seedSnapshot(storage.driver, pinned);
  const restored = await restoreDocument({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    idempotencyKey: "restore-1",
    text: pinned,
    now: NOW,
  });
  assert.equal(restored.ok, true, restored.ok ? "" : restored.reason);
  if (!restored.ok) return;
  assert.deepEqual(
    [restored.value.seq, restored.value.publishedSeq, restored.value.seqFrom, restored.value.seqTo],
    [1, 1, 1, 1],
    "the restore is one operation published at once",
  );
  assert.equal(restored.value.revisionNumber, 2);
  assert.equal(seeded.operations.length, 1, "the restore appends one operation row");
  const operation = seeded.operations[0] as FakeOperation;
  assert.deepEqual([operation.seq, operation.baseSeq, operation.result], [1, 0, "applied"]);
  assert.deepEqual(operation.ops, [{ op: "replace_document", text: pinned }]);
  const revision = seeded.revisions[1] as FakeRevision;
  assert.equal(restored.value.revisionId, revision.id);
  assert.equal(revision.sha256, digitOf(new TextEncoder().encode(pinned)));
  assert.equal(revision.sha256, (seeded.revisions[0] as FakeRevision).sha256, "the pinned digest is preserved");
  assert.equal(
    new TextDecoder().decode(storage.driver.objects.get(revision.storageKey)?.bytes),
    pinned,
    "the published object is the restored markdown",
  );
  assert.deepEqual(
    [seeded.artifacts.get("a1")?.publishedSeq, seeded.artifacts.get("a1")?.currentRevisionId],
    [1, revision.id],
  );
  assert.equal(textOf(seeded), pinned, "the draft moved with the snapshot");
  assert.equal(draftOf(seeded).seq, 1);
});

test("restoreDocument refuses an unpublished draft and names the sequence it would have destroyed", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  const pending = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "someone-else",
    baseSeq: 0,
    idempotencyKey: "pending-1",
    ops: [{ op: "append_blocks", text: "their edit" }],
    now: NOW,
  });
  assert.equal(pending.ok, true);
  const text = textOf(seeded);
  const refused = await restoreDocument({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    idempotencyKey: "restore-1",
    text: PUBLISHED,
    now: NOW,
  });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.kind, "concurrent_edit");
  assert.equal(refused.reason, "pending_changes");
  assert.equal(refused.currentSeq, 1);
  assert.equal(seeded.operations.length, 1, "the refusal appends no operation row");
  assert.equal(seeded.revisions.length, 1, "the refusal writes no snapshot");
  assert.equal(storage.driver.objects.size, 1, "the refusal stores no object");
  assert.equal(textOf(seeded), text, "the unpublished edit survives");
});

test("a restore that loses the snapshot race moves no row, pointer or draft", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  const pinned = seeded.revisions[0] as FakeRevision;
  const refusing: DocumentStore = {
    ...seeded.store,
    commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
  };
  const lost = await restoreDocument({
    store: refusing,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    idempotencyKey: "restore-lost",
    text: "# Competing",
    now: NOW,
  });
  assert.equal(lost.ok, false);
  if (lost.ok) return;
  assert.equal(lost.kind, "concurrent_edit");
  assert.equal(lost.reason, "snapshot_raced");
  assert.equal(lost.currentSeq, 0, "the refusal names the sequence the draft is still at");
  assert.equal(seeded.operations.length, 0, "no operation row without the snapshot");
  assert.equal(seeded.drafts.size, 0, "no draft row without the snapshot");
  assert.equal(seeded.revisions.length, 1, "no snapshot without the operation");
  assert.deepEqual(
    [seeded.artifacts.get("a1")?.publishedSeq, seeded.artifacts.get("a1")?.currentRevisionId],
    [0, pinned.id],
    "both pointers stayed on the pinned revision",
  );
  assert.equal(storage.driver.objects.size, 2, "only the object bytes are orphaned for the sweep to collect");
});

test("freezeIfDue waits below both thresholds", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "key-1",
    ops: [{ op: "append_blocks", text: "# One" }],
    now: NOW,
  });
  const early = await freezeIfDue({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(early.ok, true, early.ok ? "" : early.reason);
  if (!early.ok) return;
  assert.equal(early.value.frozen, false);
  assert.equal(seeded.revisions.length, 0);
  assert.equal(storage.driver.objects.size, 0, "nothing is written before a snapshot is due");
});

test("freezeIfDue snapshots at the operation threshold and moves both pointers in one step", async () => {
  assert.equal(FREEZE_OPERATION_THRESHOLD, 100);
  assert.equal(FREEZE_INTERVAL_MS, 600_000);
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  for (let index = 1; index <= 99; index += 1) {
    const applied = await applyOperations({
      store: seeded.store,
      artifactStore: storage.store,
      artifactId: "a1",
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: index - 1,
      idempotencyKey: `key-${index}`,
      ops: [{ op: "append_blocks", text: `line ${index}` }],
      now: NOW,
    });
    assert.equal(applied.ok, true);
  }
  const below = await freezeIfDue({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(below.ok && below.value.frozen, false, "99 operations are below the threshold");
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 99,
    idempotencyKey: "key-100",
    ops: [{ op: "append_blocks", text: "line 100" }],
    now: NOW,
  });
  assert.equal(applied.ok, true);
  const frozen = await freezeIfDue({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  assert.equal(frozen.value.frozen, true);
  assert.equal(frozen.value.revisionNumber, 1);
  assert.equal(seeded.revisions.length, 1);
  const revision = seeded.revisions[0] as FakeRevision;
  assert.deepEqual([revision.seqFrom, revision.seqTo, revision.formatVersion], [1, 100, 1]);
  assert.equal(Object.keys(revision.blockIndex as Record<string, unknown>).length > 0, true, "the block index travels");
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 100, "publishedSeq moves with the snapshot");
  assert.equal(seeded.artifacts.get("a1")?.currentRevisionId, revision.id, "the pointer moves in the same step");
  const stored = storage.driver.objects.get(revision.storageKey)?.bytes;
  assert.ok(stored, "the canonical text reaches storage");
  assert.equal(digitOf(stored), revision.sha256);
  assert.equal(new TextDecoder().decode(stored), textOf(seeded), "the stored object is the canonical markdown");
});

test("freezeIfDue is idempotent under two concurrent calls", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  for (let index = 1; index <= 100; index += 1) {
    await applyOperations({
      store: seeded.store,
      artifactStore: storage.store,
      artifactId: "a1",
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: index - 1,
      idempotencyKey: `key-${index}`,
      ops: [{ op: "append_blocks", text: `line ${index}` }],
      now: NOW,
    });
  }
  const [first, second] = await Promise.all([
    freezeIfDue({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW }),
    freezeIfDue({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW }),
  ]);
  assert.deepEqual([first.ok, second.ok], [true, true]);
  if (!first.ok || !second.ok) return;
  assert.deepEqual(
    [first.value.publish, second.value.publish],
    ["published", "published"],
    "both calls report the draft as published once a snapshot covers it",
  );
  assert.equal(seeded.revisions.length, 1, "two concurrent calls produce one snapshot");
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 100);
  assert.equal(storage.driver.objects.size, 1, "the losing snapshot leaves no unreferenced bytes");
});

test("freezeIfDue snapshots after the ten minute window since the last snapshot", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 1 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED, new Date(NOW.getTime() - FREEZE_INTERVAL_MS - 1));
  await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "key-1",
    ops: [{ op: "append_blocks", text: "# One" }],
    now: NOW,
  });
  const frozen = await freezeIfDue({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(frozen.ok && frozen.value.frozen, true, "the elapsed window is enough");
});

test("publish freezes below the threshold", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "key-1",
    ops: [{ op: "append_blocks", text: "# Published now" }],
    now: NOW,
  });
  const frozen = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  assert.equal(frozen.value.frozen, true);
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 1);
  const opened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(opened.ok && opened.value.seq, 1, "the draft sequence survives the freeze");
});

test("a duplicate idempotency key refused by the store is replayed, never applied twice", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const input = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent" as const,
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "racy-key",
    ops: [{ op: "append_blocks" as const, text: "# Racy" }],
    now: NOW,
  };
  const [first, second] = await Promise.all([applyOperations(input), applyOperations(input)]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(seeded.operations.length, 1, "only one row is appended");
  assert.deepEqual([first.ok, second.ok], [true, true]);
});

test("textAt resolves the published sequence, an intermediate one and the live draft", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 3 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  for (const index of [4, 5]) {
    const applied = await applyOperations({
      store: seeded.store,
      artifactStore: storage.store,
      artifactId: "a1",
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: index - 1,
      idempotencyKey: `key-${index}`,
      ops: [{ op: "append_blocks", text: `line ${index}` }],
      now: NOW,
    });
    assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  }
  const atPublished = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 3 });
  assert.deepEqual(atPublished, {
    ok: true,
    value: {
      artifactId: "a1",
      seq: 3,
      publishedSeq: 3,
      formatVersion: 1,
      kind: "markdown",
      text: PUBLISHED,
      scene: null,
    },
  });
  const atFour = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 4 });
  assert.equal(atFour.ok, true);
  if (atFour.ok) assert.equal(atFour.value.text, `${PUBLISHED}\n\nline 4`);
  const atDraft = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 5 });
  assert.equal(atDraft.ok && atDraft.value.text, textOf(seeded), "the live draft is the current sequence");
  const ahead = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 6 });
  assert.equal(ahead.ok, false);
  if (ahead.ok) return;
  assert.equal(ahead.kind, "validation");
  assert.equal(ahead.reason, "sequence_ahead_of_the_draft");
  assert.equal(ahead.currentSeq, 5);
});

test("textAt replays from the nearest snapshot instead of rescanning the whole log", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent" as const,
    authorId: "agent-1",
  };
  for (const index of [1, 2, 3]) {
    await applyOperations({
      ...base,
      baseSeq: index - 1,
      idempotencyKey: `key-${index}`,
      ops: [{ op: "append_blocks", text: `line ${index}` }],
      now: NOW,
    });
  }
  const frozen = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(frozen.ok && frozen.value.frozen, true, "the snapshot covers the first three operations");
  await applyOperations({
    ...base,
    baseSeq: 3,
    idempotencyKey: "key-4",
    ops: [{ op: "replace_text", find: "line 1", replace: "line one" }],
    now: NOW,
  });
  const afterFreeze = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 4 });
  assert.equal(
    afterFreeze.ok && afterFreeze.value.text,
    "line one\n\nline 2\n\nline 3",
    "the replay starts at the snapshot",
  );
  const atSnapshot = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 3 });
  assert.equal(atSnapshot.ok && atSnapshot.value.text, "line 1\n\nline 2\n\nline 3");
  assert.equal(seeded.revisions.length, 1, "resolving history writes no snapshot");
});

test("publish refuses with nothing_to_publish when the draft has no pending operations", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 1 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  const empty = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.equal(empty.kind, "nothing_to_publish");
  assert.equal(empty.reason, "no_pending_operations");
  assert.equal(seeded.revisions.length, 1, "a refused publish writes no snapshot");
  assert.equal(storage.driver.objects.size, 1, "a refused publish writes no object");
  await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "key-1",
    ops: [{ op: "append_blocks", text: "pending" }],
    now: NOW,
  });
  const frozen = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  assert.deepEqual([frozen.value.frozen, frozen.value.seqFrom, frozen.value.publishedSeq], [true, 2, 2]);
  const again = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(again.ok, false);
  if (again.ok) return;
  assert.equal(again.kind, "nothing_to_publish");
  assert.equal(seeded.revisions.length, 2, "the second publish writes no snapshot");
  assert.equal(storage.driver.objects.size, 2, "the second publish writes no object");
});

test("a replace_document restore lands and publishes even with nothing pending", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const restored = "# Restored\n\noriginal bytes";
  seeded.seedSnapshot(storage.driver, restored);
  const opened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(opened.ok && opened.value.text, restored, "the draft starts on the revision being restored");
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 0,
    idempotencyKey: "restore-1",
    ops: [{ op: "replace_document", text: restored }],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  assert.deepEqual([applied.value.seq, applied.value.applied], [1, 1], "the whole-text replacement lands");
  const frozen = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(frozen.ok && frozen.value.frozen, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  const revision = seeded.revisions[1] as FakeRevision;
  assert.deepEqual([revision.seqFrom, revision.seqTo], [1, 1]);
  assert.equal(revision.sha256, digitOf(new TextEncoder().encode(restored)), "the snapshot is the restored text");
  assert.equal(revision.sha256, (seeded.revisions[0] as FakeRevision).sha256, "the bytes are the pinned revision's");
  assert.equal(
    new TextDecoder().decode(storage.driver.objects.get(revision.storageKey)?.bytes),
    restored,
    "the published object is the restored markdown",
  );
  assert.deepEqual([seeded.artifacts.get("a1")?.publishedSeq, frozen.value.publishedSeq], [1, 1]);
});

test("applyOperationsAndFreeze publishes on the operation that crosses the threshold", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent" as const,
    authorId: "agent-1",
    now: NOW,
  };
  const published: boolean[] = [];
  for (let index = 1; index <= 100; index += 1) {
    const applied = await applyOperationsAndFreeze({
      ...base,
      baseSeq: index - 1,
      idempotencyKey: `key-${index}`,
      ops: [{ op: "append_blocks", text: `line ${index}` }],
    });
    assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
    if (!applied.ok) return;
    assert.equal(applied.value.seq, index);
    published.push(applied.value.published);
    if (!applied.value.published) assert.equal(applied.value.revisionId, null);
  }
  assert.deepEqual([...new Set(published.slice(0, 99))], [false], "nothing freezes below the threshold");
  assert.equal(published[99], true, "the hundredth operation freezes");
  assert.equal(seeded.revisions.length, 1, "one snapshot covers the hundred operations");
  assert.equal(seeded.operations.length, 100, "one row per operation and no extra write");
  assert.equal(storage.driver.objects.size, 1, "one snapshot object");
  const revision = seeded.revisions[0] as FakeRevision;
  assert.deepEqual([revision.seqFrom, revision.seqTo], [1, 100]);
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 100);
  assert.equal(seeded.artifacts.get("a1")?.currentRevisionId, revision.id);
});

const publishableStore = () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 1 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  return { seeded, storage };
};

const applyOnce = (
  seeded: ReturnType<typeof fakeStore>,
  storage: Storage,
  extra: { authorKind: "agent" | "person"; publishNow?: boolean },
) =>
  applyOperationsAndFreeze({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: extra.authorKind,
    authorId: extra.authorKind === "agent" ? "agent-1" : "u1",
    baseSeq: 1,
    idempotencyKey: "save-1",
    ops: [{ op: "append_blocks", text: "live at once" }],
    now: NOW,
    ...(extra.publishNow === undefined ? {} : { publishNow: extra.publishNow }),
  });

test("a batch that publishes at once freezes its own snapshot and moves both pointers", async () => {
  const { seeded, storage } = publishableStore();
  const applied = await applyOnce(seeded, storage, { authorKind: "agent", publishNow: true });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  const revision = seeded.revisions[1] as FakeRevision;
  assert.deepEqual(
    [applied.value.seq, applied.value.publishedSeq, applied.value.publish, applied.value.published],
    [2, 2, "published", true],
    "the batch is stored and published in one answer",
  );
  assert.equal(applied.value.revisionId, revision.id, "the answer names the revision it froze");
  assert.equal(applied.value.publishFailure, null);
  assert.deepEqual([revision.seqFrom, revision.seqTo], [2, 2], "the revision covers exactly this batch");
  assert.equal(seeded.revisions.length, 2, "one snapshot for the batch above the seeded one");
  assert.equal(storage.driver.objects.size, 2, "and its object");
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 2);
  assert.equal(seeded.artifacts.get("a1")?.currentRevisionId, revision.id);
});

test("a batch without publishNow leaves the snapshot to the schedule", async () => {
  const { seeded, storage } = publishableStore();
  const applied = await applyOnce(seeded, storage, { authorKind: "person" });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  assert.deepEqual(
    [applied.value.seq, applied.value.publishedSeq, applied.value.publish, applied.value.published],
    [2, 1, "pending", false],
    "a person's save still waits for the threshold or the window",
  );
  assert.equal(applied.value.revisionId, null);
  assert.equal(seeded.revisions.length, 1, "no snapshot below the schedule");
  assert.equal(storage.driver.objects.size, 1);
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 1, "the published pointer stays behind the draft");
});

test("a replayed batch answers the revision it already published and writes nothing", async () => {
  const { seeded, storage } = publishableStore();
  const first = await applyOnce(seeded, storage, { authorKind: "agent", publishNow: true });
  assert.equal(first.ok, true, first.ok ? "" : first.reason);
  if (!first.ok) return;
  const again = await applyOnce(seeded, storage, { authorKind: "agent", publishNow: true });
  assert.equal(again.ok, true, again.ok ? "" : again.reason);
  if (!again.ok) return;
  assert.deepEqual(
    [again.value.applied, again.value.replayed, again.value.seq, again.value.publishedSeq],
    [1, true, 2, 2],
    "the replay reports the batch it stored once, applied again nowhere",
  );
  assert.equal(again.value.publish, "published", "nothing is pending, so the stored batch is live");
  assert.equal(again.value.revisionId, first.value.revisionId, "and it names the revision that batch froze");
  assert.equal(again.value.published, false, "a replay freezes nothing itself");
  assert.equal(again.value.publishFailure, null);
  assert.equal(seeded.revisions.length, 2, "the replay writes no snapshot");
  assert.equal(seeded.operations.length, 1, "and no operation row");
});

test("a replay never publishes a person's edits that were still waiting", async () => {
  const { seeded, storage } = publishableStore();
  const first = await applyOnce(seeded, storage, { authorKind: "agent", publishNow: true });
  assert.equal(first.ok, true, first.ok ? "" : first.reason);
  if (!first.ok) return;
  const person = await applyOperationsAndFreeze({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 2,
    idempotencyKey: "person-1",
    ops: [{ op: "append_blocks", text: "the person's own line" }],
    now: NOW,
  });
  assert.equal(person.ok, true, person.ok ? "" : person.reason);
  if (!person.ok) return;
  assert.equal(person.value.publish, "pending", "a person's line still waits for the schedule");
  const again = await applyOnce(seeded, storage, { authorKind: "agent", publishNow: true });
  assert.equal(again.ok, true, again.ok ? "" : again.reason);
  if (!again.ok) return;
  assert.deepEqual(
    [again.value.replayed, again.value.publish, again.value.publishedSeq, again.value.published],
    [true, "published", 2, false],
    "the replay answers the live revision and freezes nothing",
  );
  assert.equal(again.value.revisionId, first.value.revisionId, "and names the revision that batch froze");
  assert.equal(seeded.revisions.length, 2, "the person's line stays unpublished");
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 2, "and the published pointer stays where it was");
});

test("a batch that cannot write its snapshot at once keeps the draft and reports the failure", async () => {
  const { seeded, storage } = publishableStore();
  const puts = withFailingPuts(storage);
  const applied = await applyOnce(seeded, storage, { authorKind: "agent", publishNow: true });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  assert.deepEqual(
    [applied.value.seq, applied.value.publishedSeq, applied.value.publish, applied.value.published],
    [2, 1, "failed", false],
    "the batch is stored and the publish alone fails",
  );
  assert.equal(applied.value.publishFailure, "storage_request_failed");
  assert.equal(applied.value.revisionId, null);
  assert.equal(draftOf(seeded).seq, 2, "the person's change is not lost");
  assert.equal(seeded.revisions.length, 1, "no revision describes a snapshot that was not written");
  puts.heal();
});

const canvasSceneOf = (store: ReturnType<typeof fakeStore>, artifactId = "c1"): Scene => {
  const state = draftOf(store, artifactId).state as { scene: Scene };
  return state.scene;
};

test("a canvas draft opens from the published scene snapshot at the published sequence", async () => {
  const seeded = fakeStore({ artifactId: "c1", publishedSeq: 3, kind: "canvas" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, canonicalScene(CANVAS_SCENE), undefined, MAIN, SCENE_FORMAT_VERSION);
  const opened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "c1" });
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  assert.deepEqual(
    [opened.value.seq, opened.value.kind, opened.value.formatVersion],
    [3, "canvas", SCENE_FORMAT_VERSION],
  );
  assert.deepEqual(opened.value.scene, CANVAS_SCENE, "the draft carries the scene, not the bytes");
  assert.equal(opened.value.text, canonicalScene(CANVAS_SCENE), "the draft text is the canonical scene text");
  assert.deepEqual(draftOf(seeded, "c1").state, { formatVersion: SCENE_FORMAT_VERSION, scene: CANVAS_SCENE });
  const again = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "c1" });
  assert.deepEqual(again.ok && again.value.scene, CANVAS_SCENE, "the draft is materialised once");
});

test("a canvas draft with no snapshot starts from an empty scene", async () => {
  const seeded = fakeStore({ artifactId: "c1", kind: "canvas" });
  const storage = memoryStore();
  const opened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "c1" });
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  assert.deepEqual(opened.value.scene, {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [],
  });
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 0,
    idempotencyKey: "canvas-1",
    ops: [
      {
        op: "add_frame",
        frame: {
          id: "f1",
          name: "Home",
          x: 0,
          y: 0,
          w: 200,
          h: 100,
          nodes: [{ id: "n1", type: "rect", x: 10, y: 20, w: 30, h: 40, fill: "#ffffff" }],
        },
      },
    ],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  assert.deepEqual(applied.value.boxes, [{ id: "n1", frameId: "f1", x: 10, y: 20, w: 30, h: 40 }]);
  assert.deepEqual(
    canvasSceneOf(seeded).frames.map((frame) => frame.id),
    ["f1"],
  );
});

test("one canvas batch appends one operation row and returns the touched boxes and violations", async () => {
  const seeded = fakeStore({ artifactId: "c1", publishedSeq: 3, kind: "canvas" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, canonicalScene(CANVAS_SCENE), undefined, MAIN, SCENE_FORMAT_VERSION);
  const ops = [
    { op: "add_node", frameId: "f1", node: { id: "n2", type: "rect", x: 5, y: 6, w: 7, h: 8, fill: "#0af" } },
  ] as const;
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 3,
    idempotencyKey: "canvas-1",
    ops: [...ops],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  assert.deepEqual(applied.value, {
    artifactId: "c1",
    seq: 4,
    applied: 1,
    replayed: false,
    boxes: [{ id: "n2", frameId: "f1", x: 105, y: 56, w: 7, h: 8 }],
    violations: [],
    frames: [],
    blocks: [],
    deletedBlocks: [],
    notices: [],
  });
  assert.equal(seeded.operations.length, 1, "one row per accepted write");
  assert.deepEqual(seeded.operations[0]?.ops, [...ops], "the typed operations are stored as sent");
  assert.deepEqual(
    canvasSceneOf(seeded).frames[0]?.nodes.map((node) => node.id),
    ["n1", "n2"],
  );
  assert.equal(draftOf(seeded, "c1").seq, 4);
});

test("a stale canvas base refuses with the current sequence and appends no row", async () => {
  const seeded = fakeStore({ artifactId: "c1", publishedSeq: 3, kind: "canvas" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, canonicalScene(CANVAS_SCENE), undefined, MAIN, SCENE_FORMAT_VERSION);
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "person" as const,
    authorId: "u1",
    now: NOW,
  };
  const first = await applyOperations({
    ...base,
    baseSeq: 3,
    idempotencyKey: "canvas-1",
    ops: [{ op: "move_node", id: "n1", x: 40, y: 30 }],
  });
  assert.equal(first.ok, true, first.ok ? "" : first.reason);
  const before = canonicalScene(canvasSceneOf(seeded));
  const stale = await applyOperations({
    ...base,
    baseSeq: 3,
    idempotencyKey: "canvas-2",
    ops: [{ op: "move_node", id: "n1", x: 0, y: 0 }],
  });
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.kind, "concurrent_edit");
  assert.equal(stale.reason, "base_sequence_is_stale");
  assert.equal(stale.currentSeq, 4);
  assert.equal(seeded.operations.length, 1, "a refused write appends no row");
  assert.equal(canonicalScene(canvasSceneOf(seeded)), before, "the draft scene is untouched");
});

test("a canvas idempotency replay applies once and appends one row", async () => {
  const seeded = fakeStore({ artifactId: "c1", publishedSeq: 3, kind: "canvas" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, canonicalScene(CANVAS_SCENE), undefined, MAIN, SCENE_FORMAT_VERSION);
  const input = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "agent" as const,
    authorId: "agent-1",
    baseSeq: 3,
    idempotencyKey: "canvas-same",
    ops: [{ op: "move_node" as const, id: "n1", x: 40, y: 30 }],
    now: NOW,
  };
  const first = await applyOperations(input);
  const replay = await applyOperations(input);
  assert.equal(first.ok, true, first.ok ? "" : first.reason);
  assert.equal(replay.ok, true, replay.ok ? "" : replay.reason);
  if (!first.ok || !replay.ok) return;
  assert.equal(first.value.replayed, false);
  assert.deepEqual(replay.value, {
    artifactId: "c1",
    seq: 4,
    applied: 1,
    replayed: true,
    boxes: [],
    violations: [],
    frames: [],
    blocks: [],
    deletedBlocks: [],
    notices: [],
  });
  assert.equal(seeded.operations.length, 1, "the replay adds no row");
  assert.deepEqual(
    canvasSceneOf(seeded).frames[0]?.nodes[0],
    { id: "n1", type: "rect", x: 40, y: 30, w: 30, h: 40, fill: "#ffffff" },
    "the scene is applied exactly once",
  );
});

test("a rejected canvas batch names the failing index and leaves the scene byte-identical", async () => {
  const seeded = fakeStore({ artifactId: "c1", publishedSeq: 3, kind: "canvas" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, canonicalScene(CANVAS_SCENE), undefined, MAIN, SCENE_FORMAT_VERSION);
  const opened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "c1" });
  assert.equal(opened.ok, true);
  const before = canonicalScene(canvasSceneOf(seeded));
  const rejected = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 3,
    idempotencyKey: "canvas-rejected",
    ops: [
      { op: "move_node", id: "n1", x: 40, y: 30 },
      { op: "update_node", id: "n1", props: { w: 0 } },
    ],
    now: NOW,
  });
  assert.equal(rejected.ok, false);
  if (rejected.ok) return;
  assert.equal(rejected.kind, "operation_rejected");
  assert.equal(rejected.reason, "non_positive_size");
  assert.equal(rejected.opIndex, 1);
  assert.equal(rejected.currentSeq, 3);
  assert.equal(seeded.operations.length, 1, "the refused batch is logged");
  assert.equal(seeded.operations[0]?.result, "rejected");
  assert.equal(draftOf(seeded, "c1").seq, 3, "the rejected batch does not advance the sequence");
  assert.equal(canonicalScene(canvasSceneOf(seeded)), before, "the rejected batch does not touch the scene");
  assert.equal(seeded.revisions.length, 1, "the rejected batch writes no snapshot");
  assert.equal(storage.driver.objects.size, 1, "the rejected batch stores no object");
});

test("publishing a canvas writes the canonical scene bytes with the scene index as the block index", async () => {
  const seeded = fakeStore({ artifactId: "c1", publishedSeq: 3, kind: "canvas" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, canonicalScene(CANVAS_SCENE), undefined, MAIN, SCENE_FORMAT_VERSION);
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 3,
    idempotencyKey: "canvas-1",
    ops: [{ op: "add_node", frameId: "f1", node: { id: "n2", type: "text", x: 5, y: 6, w: 20, h: 10, text: "hi" } }],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  const frozen = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "c1", now: NOW });
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  const scene = canvasSceneOf(seeded);
  const revision = seeded.revisions[1] as FakeRevision;
  assert.deepEqual([revision.seqFrom, revision.seqTo], [4, 4]);
  assert.equal(frozen.value.sha256, digitOf(sceneBytes(scene)), "the snapshot is the canonical scene");
  assert.equal(
    new TextDecoder().decode(storage.driver.objects.get(revision.storageKey)?.bytes),
    canonicalScene(scene),
    "the published object is the scene JSON, not markdown",
  );
  assert.deepEqual(revision.blockIndex, sceneBlockIndex(scene), "the block index is the scene index");
  assert.deepEqual(Object.keys(revision.blockIndex as Record<string, unknown>).sort(), ["f1", "n1", "n2"]);
  assert.deepEqual(
    [seeded.artifacts.get("c1")?.publishedSeq, seeded.artifacts.get("c1")?.currentRevisionId],
    [4, revision.id],
  );
  const reopened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "c1" });
  assert.deepEqual(reopened.ok && reopened.value.scene, scene, "the published snapshot describes the same scene");
});

test("restoring a canvas applies one replace_scene and publishes the pinned scene bytes", async () => {
  const seeded = fakeStore({ artifactId: "c1", kind: "canvas" });
  const storage = memoryStore();
  const pinned = canonicalScene(CANVAS_SCENE);
  seeded.seedSnapshot(storage.driver, pinned);
  const pinnedRevision = seeded.revisions[0] as FakeRevision;
  const edited = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 0,
    idempotencyKey: "canvas-edit",
    ops: [{ op: "move_node", id: "n1", x: 40, y: 30 }],
    now: NOW,
  });
  assert.equal(edited.ok, true, edited.ok ? "" : edited.reason);
  const published = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "c1", now: NOW });
  assert.equal(published.ok && published.value.frozen, true, published.ok ? "" : published.reason);
  const rewound = await restoreDocument({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "person",
    authorId: "u1",
    idempotencyKey: "canvas-restore",
    scene: CANVAS_SCENE,
    now: NOW,
  });
  assert.equal(rewound.ok, true, rewound.ok ? "" : rewound.reason);
  if (!rewound.ok) return;
  assert.deepEqual(
    [rewound.value.seq, rewound.value.publishedSeq, rewound.value.seqFrom, rewound.value.seqTo],
    [2, 2, 2, 2],
    "the restore is one operation published at once",
  );
  assert.equal(rewound.value.revisionNumber, 3);
  const operation = seeded.operations[1] as FakeOperation;
  assert.deepEqual([operation.seq, operation.baseSeq, operation.result], [2, 1, "applied"]);
  assert.deepEqual(operation.ops, [{ op: "replace_scene", scene: CANVAS_SCENE }], "one replace_scene lands");
  const revision = seeded.revisions[2] as FakeRevision;
  assert.equal(rewound.value.revisionId, revision.id);
  assert.equal(revision.sha256, pinnedRevision.sha256, "the restored bytes keep the pinned scene's digest");
  assert.equal(
    new TextDecoder().decode(storage.driver.objects.get(revision.storageKey)?.bytes),
    pinned,
    "the published object is the pinned revision's scene",
  );
  assert.deepEqual(revision.blockIndex, sceneBlockIndex(CANVAS_SCENE), "the block index is the restored scene");
  assert.deepEqual(
    draftOf(seeded, "c1").state,
    { formatVersion: SCENE_FORMAT_VERSION, scene: CANVAS_SCENE },
    "the draft carries the restored scene, not bytes",
  );
  assert.equal(draftOf(seeded, "c1").seq, 2);
  assert.deepEqual(
    [seeded.artifacts.get("c1")?.publishedSeq, seeded.artifacts.get("c1")?.currentRevisionId],
    [2, revision.id],
  );
  const reopened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "c1" });
  assert.deepEqual(reopened.ok && reopened.value.scene, CANVAS_SCENE, "the applier opens the restored draft");
});

test("a canvas restore refuses a text restore instead of writing a text draft", async () => {
  const seeded = fakeStore({ artifactId: "c1", kind: "canvas" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, canonicalScene(CANVAS_SCENE), undefined, MAIN, SCENE_FORMAT_VERSION);
  const refusedRestore = await restoreDocument({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "person",
    authorId: "u1",
    idempotencyKey: "canvas-restore",
    text: PUBLISHED,
    now: NOW,
  });
  assert.equal(refusedRestore.ok, false);
  if (refusedRestore.ok) return;
  assert.equal(refusedRestore.kind, "validation");
  assert.equal(refusedRestore.reason, "scene_required");
  assert.equal(seeded.operations.length, 0, "the refusal appends no operation row");
  assert.equal(seeded.revisions.length, 1, "the refusal writes no snapshot");
  assert.equal(seeded.drafts.size, 0, "the refusal writes no text draft the applier would reject");
  assert.equal(storage.driver.objects.size, 1, "the refusal stores no object");
});

test("a canvas restore refuses an unpublished draft and leaves its scene alone", async () => {
  const seeded = fakeStore({ artifactId: "c1", kind: "canvas" });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, canonicalScene(CANVAS_SCENE), undefined, MAIN, SCENE_FORMAT_VERSION);
  const edited = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "person",
    authorId: "someone-else",
    baseSeq: 0,
    idempotencyKey: "canvas-edit",
    ops: [{ op: "move_node", id: "n1", x: 40, y: 30 }],
    now: NOW,
  });
  assert.equal(edited.ok, true, edited.ok ? "" : edited.reason);
  const scene = canonicalScene(canvasSceneOf(seeded));
  const refusedRestore = await restoreDocument({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "c1",
    authorKind: "person",
    authorId: "u1",
    idempotencyKey: "canvas-restore",
    scene: CANVAS_SCENE,
    now: NOW,
  });
  assert.equal(refusedRestore.ok, false);
  if (refusedRestore.ok) return;
  assert.equal(refusedRestore.kind, "concurrent_edit");
  assert.equal(refusedRestore.reason, "pending_changes");
  assert.equal(refusedRestore.currentSeq, 1);
  assert.equal(seeded.operations.length, 1, "the refusal appends no operation row");
  assert.equal(seeded.revisions.length, 1, "the refusal writes no snapshot");
  assert.equal(canonicalScene(canvasSceneOf(seeded)), scene, "the unpublished scene survives");
});

const withFailingPuts = (storage: Storage) => {
  const original = storage.driver.put.bind(storage.driver);
  const state = { failing: true };
  storage.driver.put = async (key, bytes, contentType) =>
    state.failing ? fail("conflict", "storage_request_failed") : original(key, bytes, contentType);
  return { heal: () => (state.failing = false) };
};

const agedStore = () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 1 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED, new Date(NOW.getTime() - FREEZE_INTERVAL_MS - 1));
  return { seeded, storage };
};

test("a storage failure between the draft commit and the snapshot keeps the draft and reports a failed publish", async () => {
  const { seeded, storage } = agedStore();
  const objectsBefore = storage.driver.objects.size;
  const puts = withFailingPuts(storage);
  const applied = await applyOperationsAndFreeze({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "save-1",
    ops: [{ op: "append_blocks", text: "line" }],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  assert.deepEqual(
    [applied.value.seq, applied.value.publishedSeq, applied.value.publish, applied.value.published],
    [2, 1, "failed", false],
    "the draft sequence is confirmed and only the publish failed",
  );
  assert.equal(applied.value.publishFailure, "storage_request_failed");
  assert.equal(applied.value.revisionId, null);
  assert.equal(draftOf(seeded).seq, 2, "the draft is stored");
  assert.equal(seeded.revisions.length, 1, "no revision describes the failed publish");
  assert.equal(storage.driver.objects.size, objectsBefore, "no bytes are left without a revision");
  puts.heal();
});

test("a retry with the same identity republishes the pending draft without duplicating the operation", async () => {
  const { seeded, storage } = agedStore();
  const puts = withFailingPuts(storage);
  const first = await applyOperationsAndFreeze({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "save-1",
    ops: [{ op: "append_blocks", text: "line" }],
    now: NOW,
  });
  assert.equal(first.ok && first.value.publish, "failed");
  puts.heal();
  const retried = await applyOperationsAndFreeze({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "save-1",
    ops: [{ op: "append_blocks", text: "line" }],
    now: NOW,
  });
  assert.equal(retried.ok, true, retried.ok ? "" : retried.reason);
  if (!retried.ok) return;
  assert.deepEqual(
    [retried.value.replayed, retried.value.seq, retried.value.publish, retried.value.publishedSeq],
    [true, 2, "published", 2],
    "the same identity replays and publishes what was already stored",
  );
  assert.equal(seeded.operations.length, 1, "the retry appends no second operation");
  assert.equal(seeded.revisions.length, 2, "the retry lands the snapshot");
});

test("a retry with a new identity and a stale sequence stays a real conflict", async () => {
  const { seeded, storage } = agedStore();
  const puts = withFailingPuts(storage);
  await applyOperationsAndFreeze({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "save-1",
    ops: [{ op: "append_blocks", text: "line" }],
    now: NOW,
  });
  puts.heal();
  const fresh = await applyOperationsAndFreeze({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "save-2",
    ops: [{ op: "append_blocks", text: "line" }],
    now: NOW,
  });
  assert.equal(fresh.ok, false);
  if (fresh.ok) return;
  assert.deepEqual([fresh.kind, fresh.reason, fresh.currentSeq], ["concurrent_edit", "base_sequence_is_stale", 2]);
});

test("a snapshot that loses the commit race reports a failed publish and leaves no unreferenced bytes", async () => {
  const { seeded, storage } = agedStore();
  const objectsBefore = storage.driver.objects.size;
  const store = {
    ...seeded.store,
    commitSnapshot: async () => ({ committed: false as const, revisionId: null, revisionNumber: null }),
  };
  const applied = await applyOperationsAndFreeze({
    store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "save-1",
    ops: [{ op: "append_blocks", text: "line" }],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  assert.deepEqual([applied.value.publish, applied.value.publishedSeq], ["failed", 1]);
  assert.equal(applied.value.publishFailure, "snapshot_not_committed");
  assert.equal(storage.driver.objects.size, objectsBefore, "the written bytes are dropped");
  assert.equal(seeded.revisions.length, 1);
});

test("a snapshot that loses the race to a writer that published the same draft reports published", async () => {
  const { seeded, storage } = agedStore();
  const store = {
    ...seeded.store,
    commitSnapshot: async () => {
      const artifact = seeded.artifacts.get("a1");
      if (artifact) {
        artifact.publishedSeq = 2;
        artifact.currentRevisionId = "revision-external";
      }
      return { committed: false as const, revisionId: null, revisionNumber: null };
    },
  };
  const applied = await applyOperationsAndFreeze({
    store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "save-1",
    ops: [{ op: "append_blocks", text: "line" }],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  assert.deepEqual(
    [applied.value.publish, applied.value.publishedSeq, applied.value.revisionId],
    ["published", 2, "revision-external"],
    "another writer's snapshot covers this draft",
  );
});

test("the same identity with a different batch refuses with a typed error and writes nothing", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person" as const,
    authorId: "u1",
    now: NOW,
  };
  const first = await applyOperations({
    ...base,
    baseSeq: 0,
    idempotencyKey: "save-1",
    ops: [{ op: "append_blocks", text: "one" }],
  });
  assert.equal(first.ok, true);
  const replay = await applyOperations({
    ...base,
    baseSeq: 0,
    idempotencyKey: "save-1",
    ops: [{ op: "append_blocks", text: "other" }],
  });
  assert.equal(replay.ok, false, "a different payload under the same identity is not a replay");
  if (replay.ok) return;
  assert.deepEqual([replay.kind, replay.reason], ["operation_rejected", "request_payload_mismatch"]);
  assert.equal(
    replay.currentSeq,
    1,
    "the refusal reports the live draft sequence, not the base the first batch was sent with",
  );
  assert.equal(seeded.operations.length, 1, "the refused batch appends no operation");
  assert.equal(draftOf(seeded, "a1").seq, 1, "the draft stays where the accepted batch left it");
});

const at = (rows: readonly BlockRecord[], index: number): BlockRecord => {
  const row = rows[index];
  assert.ok(row, `block ${index} exists`);
  return row;
};

const BLOCK_SEED = "# Title\n\nfirst paragraph\n\nsecond paragraph\n";

const liveRows = async (seeded: ReturnType<typeof fakeStore>, artifactId = "a1"): Promise<BlockRecord[]> => {
  const ensured = await ensureBlocks({ store: seeded.store, artifactId });
  assert.equal(ensured.ok, true, ensured.ok ? "" : ensured.reason);
  if (!ensured.ok) return [];
  return ensured.value.filter((row) => row.deletedAt === null).sort((left, right) => left.ordinal - right.ordinal);
};

const seedDocument = async (
  seeded: ReturnType<typeof fakeStore>,
  storage: Storage,
  text = BLOCK_SEED,
): Promise<void> => {
  const seededOnce = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "block-seed",
    ops: [{ op: "replace_document", text }],
    now: NOW,
  });
  assert.equal(seededOnce.ok, true, seededOnce.ok ? "" : seededOnce.reason);
};

test("replace_block rewrites one block in place, keeps its id and reports the batch as applied", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage);
  const before = await liveRows(seeded);
  const target = at(before, 1);
  assert.equal(target?.kind, "paragraph");

  const replaced = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "replace-block",
    ops: [{ op: "replace_block", blockId: target.blockId, markdown: "First paragraph, rewritten." }],
    now: NOW,
  });
  assert.equal(replaced.ok, true, replaced.ok ? "" : replaced.reason);
  assert.equal(textOf(seeded), "# Title\n\nFirst paragraph, rewritten.\n\nsecond paragraph\n");
  const after = await liveRows(seeded);
  assert.deepEqual(
    after.map((row) => row.blockId),
    before.map((row) => row.blockId),
    "a forced replacement mints nothing and drops nothing",
  );
  assert.notEqual(at(after, 1).hash, target.hash, "the block carries the hash of its new text");
  assert.equal(at(after, 1).rev, 2, "the touched block records the batch it changed at");
  assert.equal(at(after, 0).rev, 1, "an untouched block keeps the revision it already had");
});

test("insert_blocks writes new blocks before or after the anchor and leaves the anchor alone", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage);
  const before = await liveRows(seeded);
  const anchor = at(before, 2);
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent" as const,
    authorId: "agent-1",
    now: NOW,
  };

  const after = await applyOperations({
    ...base,
    baseSeq: 1,
    idempotencyKey: "insert-after",
    ops: [{ op: "insert_blocks", afterBlockId: anchor.blockId, markdown: "inserted after" }],
  });
  assert.equal(after.ok, true, after.ok ? "" : after.reason);
  assert.equal(textOf(seeded), "# Title\n\nfirst paragraph\n\nsecond paragraph\n\ninserted after\n");

  const insertedAfter = await liveRows(seeded);
  assert.equal(insertedAfter.length, 4, "the anchor gained one sibling");
  assert.equal(at(insertedAfter, 2).blockId, anchor.blockId, "the anchor keeps its position and id");

  const beforeBatch = await applyOperations({
    ...base,
    baseSeq: 2,
    idempotencyKey: "insert-before",
    ops: [{ op: "insert_blocks", beforeBlockId: anchor.blockId, markdown: "inserted before" }],
  });
  assert.equal(beforeBatch.ok, true, beforeBatch.ok ? "" : beforeBatch.reason);
  assert.equal(textOf(seeded), "# Title\n\nfirst paragraph\n\ninserted before\n\nsecond paragraph\n\ninserted after\n");
  const insertedBefore = await liveRows(seeded);
  assert.equal(at(insertedBefore, 3).blockId, anchor.blockId, "inserting before the anchor moves it, not replaces it");
  assert.equal(at(insertedBefore, 2).kind, "paragraph", "the inserted block is a paragraph of its own");
  assert.equal(insertedBefore.length, 5);
});

test("delete_block removes the block, retires its id and refuses anything else", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage);
  const before = await liveRows(seeded);
  const target = at(before, 1);
  const deleted = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "delete-block",
    ops: [{ op: "delete_block", blockId: target.blockId }],
  });
  assert.equal(deleted.ok, true, deleted.ok ? "" : deleted.reason);
  assert.equal(textOf(seeded), "# Title\n\nsecond paragraph\n");
  const after = await liveRows(seeded);
  assert.deepEqual(
    after.map((row) => row.blockId),
    [at(before, 0).blockId, at(before, 2).blockId],
    "the deleted block is gone from the live index and nothing is renumbered",
  );

  const reused = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 2,
    idempotencyKey: "delete-again",
    ops: [{ op: "delete_block", blockId: target.blockId }],
  });
  assert.equal(reused.ok, false);
  if (reused.ok) return;
  assert.equal(reused.reason, "unknown_block", "a retired id is not addressable again");
  assert.equal(reused.opIndex, 0);
  assert.deepEqual(
    reused.nearest?.map((row) => row.blockId).slice(0, 1),
    [at(before, 0).blockId],
    "the nearest live block is the one the batch would have started from",
  );
});

test("move_block moves one block to the start, to the end and between two blocks, keeping its id", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage);
  const before = await liveRows(seeded);
  const heading = at(before, 0);
  const first = at(before, 1);
  const second = at(before, 2);
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent" as const,
    authorId: "agent-1",
    now: NOW,
  };

  const toStart = await applyOperations({
    ...base,
    baseSeq: 1,
    idempotencyKey: "move-start",
    ops: [{ op: "move_block", blockId: second.blockId, beforeBlockId: heading.blockId }],
  });
  assert.equal(toStart.ok, true, toStart.ok ? "" : toStart.reason);
  assert.equal(textOf(seeded), "second paragraph\n\n# Title\n\nfirst paragraph\n");
  const moved = await liveRows(seeded);
  assert.equal(at(moved, 0).blockId, second.blockId, "the moved block keeps its id at the new position");
  assert.equal(at(moved, 0).kind, "paragraph");

  const toEnd = await applyOperations({
    ...base,
    baseSeq: 2,
    idempotencyKey: "move-end",
    ops: [{ op: "move_block", blockId: second.blockId, afterBlockId: first.blockId }],
  });
  assert.equal(toEnd.ok, true, toEnd.ok ? "" : toEnd.reason);
  assert.equal(textOf(seeded), "# Title\n\nfirst paragraph\n\nsecond paragraph\n");

  const between = await applyOperations({
    ...base,
    baseSeq: 3,
    idempotencyKey: "move-between",
    ops: [{ op: "move_block", blockId: heading.blockId, afterBlockId: first.blockId }],
  });
  assert.equal(between.ok, true, between.ok ? "" : between.reason);
  assert.equal(textOf(seeded), "first paragraph\n\n# Title\n\nsecond paragraph\n");
  const reordered = await liveRows(seeded);
  assert.deepEqual(
    reordered.map((row) => row.blockId),
    [first.blockId, heading.blockId, second.blockId],
    "the id travels with the block and the others stay put",
  );
});

test("move_block keeps the identity of the moved block when two blocks share their text", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage, "alpha\n\nsame\n\nsame\n\nlast\n");
  const before = await liveRows(seeded);
  const firstSame = at(before, 1);
  const secondSame = at(before, 2);
  const last = at(before, 3);
  const moved = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "move-identical",
    ops: [{ op: "move_block", blockId: firstSame.blockId, afterBlockId: last.blockId }],
    now: NOW,
  });
  assert.equal(moved.ok, true, moved.ok ? "" : moved.reason);
  assert.equal(textOf(seeded), "alpha\n\nsame\n\nlast\n\nsame\n");
  const after = await liveRows(seeded);
  assert.equal(at(after, 1).blockId, secondSame.blockId, "the block that stayed keeps its id");
  assert.equal(at(after, 3).blockId, firstSame.blockId, "the moved block keeps its own id");
});

test("a batch moves a block and replaces it by id in the same call", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage, "alpha\n\nbeta\n\ngamma\n");
  const before = await liveRows(seeded);
  const alpha = at(before, 0);
  const beta = at(before, 1);
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "move-then-replace",
    ops: [
      { op: "move_block", blockId: alpha.blockId, afterBlockId: beta.blockId },
      { op: "replace_block", blockId: alpha.blockId, markdown: "alpha two" },
    ],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  assert.equal(textOf(seeded), "beta\n\nalpha two\n\ngamma\n");
  const after = await liveRows(seeded);
  assert.equal(at(after, 1).blockId, alpha.blockId, "the moved and replaced block keeps its id");
});

test("move_block honours its own guard and refuses a stale one", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage, "alpha\n\nbeta\n\ngamma\n");
  const before = await liveRows(seeded);
  const alpha = at(before, 0);
  const beta = at(before, 1);
  const refused = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "move-stale",
    ops: [
      {
        op: "move_block",
        blockId: alpha.blockId,
        afterBlockId: beta.blockId,
        ifHash: "0000000000000000",
      },
    ],
    now: NOW,
  });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.kind, "operation_rejected");
  assert.equal(refused.reason, "stale_block");
  assert.equal(textOf(seeded), "alpha\n\nbeta\n\ngamma\n", "nothing was written");
});

test("a stale ifHash or ifRev refuses the whole batch, names the live block and writes nothing", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage);
  const original = at(await liveRows(seeded), 1);
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent" as const,
    authorId: "agent-1",
    now: NOW,
  };
  const edited = await applyOperations({
    ...base,
    baseSeq: 1,
    idempotencyKey: "drift",
    ops: [{ op: "replace_block", blockId: original.blockId, markdown: "the first paragraph" }],
  });
  assert.equal(edited.ok, true, edited.ok ? "" : edited.reason);
  const drifted = textOf(seeded);

  const staleHash = await applyOperations({
    ...base,
    baseSeq: 2,
    idempotencyKey: "stale-hash",
    ops: [
      { op: "append_blocks", text: "never written" },
      { op: "replace_block", blockId: original.blockId, markdown: "rewritten", ifHash: original.hash },
    ],
  });
  assert.equal(staleHash.ok, false);
  if (staleHash.ok) return;
  assert.deepEqual(
    [staleHash.kind, staleHash.reason, staleHash.opIndex],
    ["operation_rejected", "stale_block", 1],
    "the guard refuses the batch at the stale operation",
  );
  assert.equal(staleHash.blockId, original.blockId);
  assert.notEqual(staleHash.currentHash, original.hash, "the reply carries the live hash");
  assert.equal(staleHash.currentRev, 2, "the reply carries the live revision");
  assert.equal(textOf(seeded), drifted, "a refused batch writes nothing at all");

  const live = at(await liveRows(seeded), 1);
  const staleRev = await applyOperations({
    ...base,
    baseSeq: 2,
    idempotencyKey: "stale-rev",
    ops: [{ op: "delete_block", blockId: live.blockId, ifRev: original.rev }],
  });
  assert.equal(staleRev.ok, false);
  if (staleRev.ok) return;
  assert.deepEqual([staleRev.reason, staleRev.currentRev], ["stale_block", 2]);
  assert.equal(textOf(seeded), drifted, "a stale revision never deletes");

  const guarded = await applyOperations({
    ...base,
    baseSeq: 2,
    idempotencyKey: "fresh-guards",
    ops: [{ op: "replace_block", blockId: live.blockId, markdown: "guarded", ifHash: live.hash, ifRev: live.rev }],
  });
  assert.equal(guarded.ok, true, guarded.ok ? "" : guarded.reason);
  assert.equal(textOf(seeded), "# Title\n\nguarded\n\nsecond paragraph\n");
});

test("an unknown blockId refuses the batch and reports up to three nearest live blocks", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage);
  const before = await liveRows(seeded);
  const unknown = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "unknown-block",
    ops: [{ op: "delete_block", blockId: "b_ffffffff" }],
  });
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.deepEqual([unknown.kind, unknown.reason, unknown.opIndex], ["operation_rejected", "unknown_block", 0]);
  assert.equal(unknown.blockId, "b_ffffffff");
  assert.equal(unknown.nearest?.length, 3, "every live block is nearer than nothing");
  assert.deepEqual(
    unknown.nearest?.map((row) => row.blockId),
    before.map((row) => row.blockId),
    "the nearest blocks are reported in line order",
  );
  assert.deepEqual(Object.keys(unknown.nearest?.[0] ?? {}).sort(), ["blockId", "hash", "line", "rev"]);
  assert.equal(textOf(seeded), BLOCK_SEED, "nothing was written");
});

test("a batch mixing text operations and block operations applies both in order", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage);
  const before = await liveRows(seeded);
  const mixed = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 1,
    idempotencyKey: "mixed",
    ops: [
      { op: "replace_text", find: "Title", replace: "Titles" },
      { op: "insert_blocks", afterBlockId: at(before, 2).blockId, markdown: "tail" },
      { op: "insert_blocks", beforeBlockId: at(before, 1).blockId, markdown: "inserted" },
      { op: "replace_block", blockId: at(before, 1).blockId, markdown: "rewritten first" },
    ],
    now: NOW,
  });
  assert.equal(mixed.ok, true, mixed.ok ? "" : mixed.reason);
  assert.equal(
    textOf(seeded),
    "# Titles\n\ninserted\n\nrewritten first\n\nsecond paragraph\n\ntail\n",
    "both insertions land beside their anchor and the rewrite lands on the block it names",
  );
  const after = await liveRows(seeded);
  assert.deepEqual(
    after.map((row) => row.blockId),
    [at(before, 0).blockId, at(after, 1).blockId, at(before, 1).blockId, at(before, 2).blockId, at(after, 4).blockId],
    "the shifted text never moves an anchor onto another block",
  );
  assert.equal(at(after, 2).kind, "paragraph", "the rewritten block is still the paragraph the batch named");
  assert.equal(at(after, 0).kind, "heading");
});

test("block operations refuse a malformed anchor instead of guessing one", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  await seedDocument(seeded, storage);
  const before = await liveRows(seeded);
  const base = {
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent" as const,
    authorId: "agent-1",
    baseSeq: 1,
    now: NOW,
  };
  const both = await applyOperations({
    ...base,
    idempotencyKey: "both-anchors",
    ops: [
      {
        op: "insert_blocks",
        beforeBlockId: at(before, 1).blockId,
        afterBlockId: at(before, 2).blockId,
        markdown: "ambiguous",
      },
    ],
  });
  assert.equal(both.ok, false);
  if (both.ok) return;
  assert.deepEqual([both.reason, both.opIndex], ["invalid_arguments", 0]);

  const neither = await applyOperations({
    ...base,
    idempotencyKey: "no-anchor",
    ops: [{ op: "move_block", blockId: at(before, 1).blockId }],
  });
  assert.equal(neither.ok, false);
  if (neither.ok) return;
  assert.equal(neither.reason, "invalid_arguments");

  const itself = await applyOperations({
    ...base,
    idempotencyKey: "self-move",
    ops: [{ op: "move_block", blockId: at(before, 1).blockId, afterBlockId: at(before, 1).blockId }],
  });
  assert.equal(itself.ok, false);
  if (itself.ok) return;
  assert.equal(itself.reason, "invalid_arguments");
  assert.equal(textOf(seeded), BLOCK_SEED, "no rejected batch touched the draft");
});

test("the five text operations keep their semantics inside one batch", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const applied = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "agent",
    authorId: "agent-1",
    baseSeq: 0,
    idempotencyKey: "text-only",
    ops: [
      { op: "replace_document", text: "# Title\n\nbody text\n" },
      { op: "replace_text", find: "body", replace: "live" },
      { op: "insert_text", text: "!\n", at: { line: 3, column: 5 } },
      { op: "delete_range", start: { line: 1, column: 1 }, end: { line: 1, column: 3 } },
      { op: "append_blocks", text: "- last" },
    ],
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
  if (!applied.ok) return;
  assert.equal(applied.value.applied, 5);
  assert.equal(textOf(seeded), "Title\n\nlive!\n text\n\n- last");
});

test("isTabId accepts the schema's tab grammar and refuses anything else", () => {
  assert.deepEqual(["main", "b", "chapter-2", "part_1", "2b", "a".repeat(32)].map(isTabId), [
    true,
    true,
    true,
    true,
    true,
    true,
  ]);
  assert.deepEqual(["", "Main", "-b", "a b", "a".repeat(33), "b!", "_b", "b/c"].map(isTabId), [
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
});

test("two tabs keep their own draft, sequence, operations, blocks and published sequence", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 3 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  seeded.seedTab({ tabId: "b" });
  const written = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "b",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 0,
    idempotencyKey: "key-b1",
    ops: [{ op: "append_blocks", text: "B body" }],
    now: NOW,
  });
  assert.equal(written.ok, true, written.ok ? "" : written.reason);
  if (!written.ok) return;
  assert.equal(written.value.seq, 1, "tab b advances from its own published sequence");
  assert.equal(textOf(seeded, "a1", "b"), "B body");
  assert.equal(seeded.operations[0]?.tabId, "b", "the operation row names its tab");
  const mainDraft = await seeded.store.readDraft("a1", "main");
  assert.equal(mainDraft, null, "writing tab b materialises no main draft");
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 3, "tab b takes no publication from main");
  const mainText = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 3 });
  assert.equal(mainText.ok && mainText.value.text, PUBLISHED, "main still reads its own published snapshot");
  const tabText = await textAt({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    seq: 1,
    tabId: "b",
  });
  assert.equal(tabText.ok && tabText.value.text, "B body", "tab b replays only its own operations");
  assert.equal(tabText.ok && tabText.value.publishedSeq, 0);
  const mainOpened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(mainOpened.ok && mainOpened.value.text, PUBLISHED, "the main draft still starts from its snapshot");
  const mainAppend = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 3,
    idempotencyKey: "key-m1",
    ops: [{ op: "append_blocks", text: "Main block" }],
    now: NOW,
  });
  assert.equal(mainAppend.ok, true, mainAppend.ok ? "" : mainAppend.reason);
  if (!mainAppend.ok) return;
  const readLedger = (tabId: string): Promise<BlockRecord[]> =>
    seeded.store.readBlocks?.("a1", tabId) ?? Promise.resolve([]);
  const mainLedger = await readLedger("main");
  const tabLedger = await readLedger("b");
  assert.equal(mainLedger.length, 3, "main indexes its own three blocks");
  assert.deepEqual([...new Set(mainLedger.map((row) => row.seq))], [4], "main indexes them at its own sequence");
  assert.equal(tabLedger.length, 1, "tab b indexes only the block it minted");
  assert.deepEqual([...new Set(tabLedger.map((row) => row.seq))], [1], "tab b indexes its block at its own sequence");
  const mainIds = new Set(mainLedger.map((row) => row.blockId));
  assert.equal(
    tabLedger.some((row) => mainIds.has(row.blockId)),
    false,
    "the two tabs mint unrelated block identities",
  );
});

test("publishing tab b writes a tab-scoped revision and leaves the artifact columns on main", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 1 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  seeded.seedTab({ tabId: "b" });
  const written = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "b",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 0,
    idempotencyKey: "key-b1",
    ops: [{ op: "append_blocks", text: "B body" }],
    now: NOW,
  });
  assert.equal(written.ok, true, written.ok ? "" : written.reason);
  const frozen = await publish({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "b",
    now: NOW,
  });
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  assert.deepEqual([frozen.value.frozen, frozen.value.publishedSeq], [true, 1]);
  const revision = seeded.revisions.find((row) => row.tabId === "b");
  assert.ok(revision, "the snapshot names tab b");
  assert.equal(revision.revision, 1, "tab b numbers its revisions from one");
  assert.equal(seeded.tabs.get(keyOf("a1", "b"))?.publishedSeq, 1, "tab b publishes its own sequence");
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 1, "the artifact columns stay on main");
  assert.equal(seeded.artifacts.get("a1")?.currentRevisionId, "revision-1", "main keeps its own head revision");
  const mainAgain = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "key-main2",
    ops: [{ op: "append_blocks", text: "Main again" }],
    now: NOW,
  });
  assert.equal(mainAgain.ok, true, mainAgain.ok ? "" : mainAgain.reason);
  const mainFrozen = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(mainFrozen.ok, true, mainFrozen.ok ? "" : mainFrozen.reason);
  if (!mainFrozen.ok) return;
  assert.equal(mainFrozen.value.publishedSeq, 2);
  const mainRevision = seeded.revisions.find((row) => (row.tabId ?? "main") === "main" && row.revision === 2);
  assert.ok(mainRevision, "main numbers its own revisions");
  assert.equal(mainRevision.seqTo, 2);
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 2, "publishing main still advances the artifact columns");
  assert.equal(seeded.tabs.get(keyOf("a1", "main"))?.publishedSeq, 2, "the main tab row mirrors the artifact");
  assert.equal(seeded.tabs.get(keyOf("a1", "b"))?.publishedSeq, 1, "publishing main leaves tab b alone");
});

test("a tab that does not exist refuses with unknown_tab and a malformed tab id refuses with tab_id_invalid", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  const missing = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", tabId: "b" });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.deepEqual([missing.kind, missing.reason], ["validation", "unknown_tab"]);
  const malformed = await openDraft({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "B tab",
  });
  assert.equal(malformed.ok, false);
  if (malformed.ok) return;
  assert.deepEqual([malformed.kind, malformed.reason], ["validation", "tab_id_invalid"]);
  const unreadable = await textAt({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    seq: 0,
    tabId: "b",
  });
  assert.equal(unreadable.ok, false);
  if (unreadable.ok) return;
  assert.deepEqual([unreadable.kind, unreadable.reason], ["validation", "unknown_tab"]);
  const unfreezable = await publish({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "b",
    now: NOW,
  });
  assert.equal(unfreezable.ok, false);
  if (unfreezable.ok) return;
  assert.deepEqual([unfreezable.kind, unfreezable.reason], ["validation", "unknown_tab"]);
  assert.equal(seeded.revisions.length, 0, "a refused tab writes no revision");
});

test("a restore on one tab rewinds only that tab", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 1 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  seeded.seedTab({ tabId: "b" });
  const mainWrite = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "key-main1",
    ops: [{ op: "append_blocks", text: "Main only" }],
    now: NOW,
  });
  assert.equal(mainWrite.ok, true, mainWrite.ok ? "" : mainWrite.reason);
  const rewound = await restoreDocument({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "b",
    authorKind: "person",
    authorId: "u1",
    idempotencyKey: "restore-b",
    text: "# B restored",
    now: NOW,
  });
  assert.equal(rewound.ok, true, rewound.ok ? "" : rewound.reason);
  if (!rewound.ok) return;
  assert.equal(rewound.value.publishedSeq, 1, "tab b publishes the restored text at its own sequence");
  assert.equal(textOf(seeded, "a1", "b"), "# B restored");
  assert.equal(textOf(seeded, "a1", "main"), `${PUBLISHED}\n\nMain only`, "the main draft is untouched");
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 1, "the artifact columns stay on main");
  assert.equal(seeded.tabs.get(keyOf("a1", "b"))?.publishedSeq, 1);
});

const tabIds = async (seeded: ReturnType<typeof fakeStore>, artifactId = "a1"): Promise<string[]> =>
  ((await seeded.store.readTabs?.(artifactId)) ?? []).map((row) => row.tabId);

test("createTab appends an empty draft tab after the live tabs and leaves main untouched", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 2 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  seeded.seedTab({ tabId: MAIN, publishedSeq: 2 });
  const created = await createTab({
    store: seeded.store,
    artifactId: "a1",
    tabId: "chapter-2",
    name: "  Chapter 2  ",
    now: NOW,
  });
  assert.equal(created.ok, true, created.ok ? "" : created.reason);
  if (!created.ok) return;
  assert.deepEqual(created.value, {
    artifactId: "a1",
    tabId: "chapter-2",
    name: "Chapter 2",
    position: 1,
    publishedSeq: 0,
    currentRevisionId: null,
  });
  assert.deepEqual(await tabIds(seeded), [MAIN, "chapter-2"], "the new tab follows the tabs already there");
  const draft = draftOf(seeded, "a1", "chapter-2");
  assert.deepEqual([draft.seq, draft.formatVersion, draft.state], [0, 1, { formatVersion: 1, text: "" }]);
  assert.equal(seeded.drafts.has(keyOf("a1", MAIN)), false, "creating a tab writes no main draft");
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 2, "the artifact columns stay on main");
  const opened = await openDraft({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "chapter-2",
    now: NOW,
  });
  assert.deepEqual(
    opened.ok && [opened.value.text, opened.value.seq, opened.value.publishedSeq],
    ["", 0, 0],
    "the new tab starts empty at its own zero",
  );
  const mainOpened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(mainOpened.ok && mainOpened.value.text, PUBLISHED, "main still reads its published text");
});

test("createTab refuses a repeated id, a malformed id, a blank name, a negative position and a non-markdown artifact", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  seeded.seedTab({ tabId: MAIN });
  const base = { store: seeded.store, artifactId: "a1", tabId: "b", name: "B", now: NOW };
  const created = await createTab(base);
  assert.equal(created.ok, true, created.ok ? "" : created.reason);
  const cases: readonly [Parameters<typeof createTab>[0], string, string][] = [
    [base, "validation", "tab_exists"],
    [{ ...base, tabId: "B", name: "Upper" }, "validation", "tab_id_invalid"],
    [{ ...base, tabId: "c", name: "   " }, "validation", "tab_name_invalid"],
    [{ ...base, tabId: "c", name: "a".repeat(TAB_NAME_MAX + 1) }, "validation", "tab_name_invalid"],
    [{ ...base, tabId: "c", name: "C", position: -1 }, "validation", "tab_position_invalid"],
  ];
  for (const [input, kind, reason] of cases) {
    const refused = await createTab(input);
    assert.equal(refused.ok, false, `${reason} refuses`);
    if (refused.ok) continue;
    assert.deepEqual([refused.kind, refused.reason], [kind, reason]);
  }
  const html = fakeStore({ artifactId: "h1", kind: "html" });
  const wrongKind = await createTab({
    store: html.store,
    artifactId: "h1",
    tabId: "b",
    name: "B",
    now: NOW,
  });
  assert.equal(wrongKind.ok, false, "tabs belong to documents, not to pages");
  if (wrongKind.ok) return;
  assert.deepEqual([wrongKind.kind, wrongKind.reason], ["validation", "wrong_kind"]);
  assert.deepEqual(await tabIds(seeded), [MAIN, "b"], "a refused creation adds no tab");
  assert.equal(seeded.drafts.has(keyOf("a1", "c")), false, "a refused creation writes no draft");
  const missing = await createTab({ store: seeded.store, artifactId: "nope", tabId: "b", name: "B", now: NOW });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.equal(missing.kind, "not_found");
  assert.equal(storage.driver.objects.size, 0);
});

test("renameTab persists a new name and reorderTabs reassigns every position in the given order", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  seeded.seedTab({ tabId: MAIN });
  seeded.seedTab({ tabId: "b" });
  seeded.seedTab({ tabId: "c" });
  const renamed = await renameTab({ store: seeded.store, artifactId: "a1", tabId: "b", name: "Chapter two" });
  assert.equal(renamed.ok, true, renamed.ok ? "" : renamed.reason);
  if (!renamed.ok) return;
  assert.deepEqual([renamed.value.name, renamed.value.position, renamed.value.tabId], ["Chapter two", 2, "b"]);
  assert.deepEqual(
    (await seeded.store.readTabs?.("a1"))?.map((row) => [row.tabId, row.name, row.position]),
    [
      [MAIN, "Main", 0],
      ["b", "Chapter two", 2],
      ["c", "c", 3],
    ],
    "renaming moves nothing",
  );
  const reordered = await reorderTabs({ store: seeded.store, artifactId: "a1", tabIds: ["c", MAIN, "b"] });
  assert.equal(reordered.ok, true, reordered.ok ? "" : reordered.reason);
  if (!reordered.ok) return;
  assert.deepEqual(
    reordered.value.map((row) => [row.tabId, row.position]),
    [
      ["c", 0],
      [MAIN, 1],
      ["b", 2],
    ],
  );
  assert.deepEqual(await tabIds(seeded), ["c", MAIN, "b"], "the stored order is the order asked for");
  const contested: readonly (readonly string[])[] = [
    ["c", MAIN],
    ["c", MAIN, "b", "d"],
    ["c", MAIN, "b", "b"],
    ["c", MAIN, "nope"],
  ];
  for (const tabIdsGiven of contested) {
    const refused = await reorderTabs({ store: seeded.store, artifactId: "a1", tabIds: tabIdsGiven });
    assert.equal(refused.ok, false, `${tabIdsGiven.join("/")} is not the live tab list`);
    if (refused.ok) continue;
    assert.deepEqual([refused.kind, refused.reason], ["validation", "tab_list_mismatch"]);
  }
  assert.deepEqual(await tabIds(seeded), ["c", MAIN, "b"], "a refused reorder leaves the order alone");
  const unknown = await renameTab({ store: seeded.store, artifactId: "a1", tabId: "nope", name: "Nope" });
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.deepEqual([unknown.kind, unknown.reason], ["validation", "unknown_tab"]);
  const blank = await renameTab({ store: seeded.store, artifactId: "a1", tabId: "b", name: " " });
  assert.equal(blank.ok, false);
  if (blank.ok) return;
  assert.deepEqual([blank.kind, blank.reason], ["validation", "tab_name_invalid"]);
});

test("deleteTab refuses main and the last tab, then drops a second tab's rows and bytes without touching main", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 1 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  seeded.seedTab({ tabId: MAIN, publishedSeq: 1 });
  seeded.seedTab({ tabId: "b" });
  const written = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "b",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 0,
    idempotencyKey: "key-b1",
    ops: [{ op: "append_blocks", text: "B body" }],
    now: NOW,
  });
  assert.equal(written.ok, true, written.ok ? "" : written.reason);
  const frozen = await publish({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "b",
    now: NOW,
  });
  assert.equal(frozen.ok, true, frozen.ok ? "" : frozen.reason);
  if (!frozen.ok) return;
  const tabRevisionKeys = seeded.revisions.filter((row) => (row.tabId ?? MAIN) === "b").map((row) => row.storageKey);
  assert.deepEqual([tabRevisionKeys.length, storage.driver.objects.has(tabRevisionKeys[0] as string)], [1, true]);
  const fixed = await deleteTab({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", tabId: MAIN });
  assert.equal(fixed.ok, false, "the main tab is part of the document's identity");
  if (fixed.ok) return;
  assert.deepEqual([fixed.kind, fixed.reason], ["validation", "main_tab_is_fixed"]);
  const deleted = await deleteTab({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", tabId: "b" });
  assert.equal(deleted.ok, true, deleted.ok ? "" : deleted.reason);
  if (!deleted.ok) return;
  assert.deepEqual(deleted.value, { artifactId: "a1", tabId: "b", droppedRevisions: tabRevisionKeys });
  assert.equal(storage.driver.objects.has(tabRevisionKeys[0] as string), false, "the dropped revision bytes are gone");
  assert.deepEqual(await tabIds(seeded), [MAIN], "only main is left");
  assert.equal(seeded.drafts.has(keyOf("a1", "b")), false, "the tab draft is gone");
  assert.equal(
    seeded.operations.some((row) => (row.tabId ?? MAIN) === "b"),
    false,
    "the tab operation log is gone",
  );
  assert.equal(seeded.blocks.size, 0, "the tab block index is gone");
  assert.equal(
    seeded.revisions.some((row) => (row.tabId ?? MAIN) === "b"),
    false,
    "the tab revisions are gone",
  );
  assert.equal(seeded.artifacts.get("a1")?.publishedSeq, 1, "main keeps the artifact sequence");
  assert.equal(seeded.artifacts.get("a1")?.currentRevisionId, "revision-1", "main keeps its head revision");
  const mainOpened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", now: NOW });
  assert.equal(mainOpened.ok && mainOpened.value.text, PUBLISHED, "main still opens its published text");
  const missing = await deleteTab({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", tabId: "b" });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.deepEqual([missing.kind, missing.reason], ["validation", "unknown_tab"]);
  const only = fakeStore({ artifactId: "a1" });
  only.seedTab({ tabId: "b" });
  const last = await deleteTab({ store: only.store, artifactStore: storage.store, artifactId: "a1", tabId: "b" });
  assert.equal(last.ok, false, "a document keeps one tab");
  if (last.ok) return;
  assert.deepEqual([last.kind, last.reason], ["validation", "last_tab_is_fixed"]);
});

test("a suggestion names its tab, accepting it edits only that tab, and a foreign block is refused", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 1 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, PUBLISHED);
  seeded.seedTab({ tabId: MAIN, publishedSeq: 1 });
  seeded.seedTab({ tabId: "b" });
  const mainWrite = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 1,
    idempotencyKey: "key-main1",
    ops: [{ op: "append_blocks", text: "Main body" }],
    now: NOW,
  });
  assert.equal(mainWrite.ok, true, mainWrite.ok ? "" : mainWrite.reason);
  const tabWrite = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "b",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 0,
    idempotencyKey: "key-b1",
    ops: [{ op: "append_blocks", text: "B body" }],
    now: NOW,
  });
  assert.equal(tabWrite.ok, true, tabWrite.ok ? "" : tabWrite.reason);
  const tabBlocks = (await seeded.store.readBlocks?.("a1", "b")) ?? [];
  const mainBlocks = (await seeded.store.readBlocks?.("a1", MAIN)) ?? [];
  const target = tabBlocks[0];
  assert.ok(target, "tab b indexes its own block");
  const suggested = await suggestOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    tabId: "b",
    authorKind: "agent",
    authorId: "agent-1",
    ops: [{ op: "replace_block", blockId: target.blockId, markdown: "B better", ifHash: target.hash }],
    now: NOW,
  });
  assert.equal(suggested.ok, true, suggested.ok ? "" : suggested.reason);
  if (!suggested.ok) return;
  assert.equal(seeded.suggestions.get(suggested.value.suggestionId)?.tabId, "b", "the suggestion names tab b");
  const onTab = await listSuggestions({ store: seeded.store, artifactId: "a1", tabId: "b", status: "open" });
  assert.deepEqual(onTab.ok && onTab.value.map((row) => row.id), [suggested.value.suggestionId], "tab b lists it");
  const onMain = await listSuggestions({ store: seeded.store, artifactId: "a1", status: "open" });
  assert.deepEqual(onMain.ok && onMain.value, [], "main lists no suggestion of tab b");
  const decided = await decideSuggestion({
    store: seeded.store,
    artifactStore: storage.store,
    suggestionId: suggested.value.suggestionId,
    verdict: "accept",
    authorKind: "person",
    authorId: "u1",
    now: NOW,
  });
  assert.equal(decided.ok, true, decided.ok ? "" : decided.reason);
  if (!decided.ok) return;
  assert.deepEqual([decided.value.status, decided.value.applied?.seq], ["accepted", 2]);
  assert.equal(textOf(seeded, "a1", "b"), "B better", "the accepted edit lands on tab b");
  assert.equal(textOf(seeded, "a1", MAIN), `${PUBLISHED}\n\nMain body`, "main is untouched");
  assert.equal(seeded.operations.filter((row) => (row.tabId ?? MAIN) === "b").length, 2, "tab b logs both writes");
  const foreign = mainBlocks[0];
  assert.ok(foreign, "main indexes its own block");
  const stray = await seeded.store.insertSuggestion?.({
    suggestion: {
      id: "sg_000000000001",
      artifactId: "a1",
      tabId: "b",
      baseSeq: 2,
      baseRev: 0,
      authorKind: "agent",
      authorId: "agent-1",
      status: "open",
      asOf: "0".repeat(64),
      createdAt: NOW,
      decidedAt: null,
      decidedBy: null,
    },
    ops: [
      {
        suggestionId: "sg_000000000001",
        opIndex: 0,
        blockId: foreign.blockId,
        ifHash: foreign.hash,
        op: { op: "replace_block", blockId: foreign.blockId, markdown: "hijacked" },
      },
    ],
  });
  assert.equal(stray?.inserted, true, "the store keeps a misaddressed suggestion");
  const refused = await decideSuggestion({
    store: seeded.store,
    artifactStore: storage.store,
    suggestionId: "sg_000000000001",
    verdict: "accept",
    authorKind: "person",
    authorId: "u1",
    now: NOW,
  });
  assert.equal(refused.ok, false, "a suggestion cannot edit a block of another tab");
  if (refused.ok) return;
  assert.deepEqual(
    [refused.kind, refused.reason, refused.blockId],
    ["validation", "suggestion_block_is_in_another_tab", foreign.blockId],
  );
  assert.equal(textOf(seeded, "a1", MAIN), `${PUBLISHED}\n\nMain body`, "the refused edit changes nothing");
  const tabOnly = await listSuggestions({ store: seeded.store, artifactId: "a1", tabId: "b", status: "open" });
  assert.deepEqual(tabOnly.ok && tabOnly.value.map((row) => row.id), ["sg_000000000001"]);
  const badTab = await listSuggestions({ store: seeded.store, artifactId: "a1", tabId: "B" });
  assert.equal(badTab.ok, false);
  if (badTab.ok) return;
  assert.deepEqual([badTab.kind, badTab.reason], ["validation", "tab_id_invalid"]);
});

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

test("a v2 draft is read structured and every legacy write is refused without touching bytes", async () => {
  const seeded = fakeStore({ artifactId: "a1", publishedSeq: 4 });
  const storage = memoryStore();
  seeded.seedSnapshot(storage.driver, JSON.stringify(V2_DOC_STATE), NOW, MAIN, 2);
  const beforeBytes = Buffer.from(storage.driver.objects.get("artifacts/revision-1")?.bytes ?? new Uint8Array());
  const opened = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);
  if (!opened.ok) return;
  assert.equal("doc" in opened.value, true);
  if (!("doc" in opened.value)) return;
  assert.equal(opened.value.formatVersion, 2);
  assert.equal(opened.value.seq, 4);
  assert.equal("text" in opened.value, false, "no projected text is faked on the v2 branch");
  assert.equal(opened.value.doc.kind, "doc");
  assert.equal(opened.value.doc.doc.content?.length, 2);
  assert.equal(seeded.drafts.size, 1, "reading materialises the v2 draft only");

  const write = await applyOperations({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    baseSeq: 4,
    idempotencyKey: "legacy-on-v2",
    ops: [{ op: "replace_document", text: "# overwritten" }],
    now: NOW,
  });
  assert.equal(write.ok, false);
  if (!write.ok) {
    assert.equal(write.kind, "operation_rejected");
    assert.equal(write.reason, "version_mismatch");
    assert.deepEqual([write.expectedFormatVersion, write.actualFormatVersion, write.currentSeq], [1, 2, 4]);
  }
  const ensured = await ensureBlocks({ store: seeded.store, artifactId: "a1" });
  assert.equal(ensured.ok, false);
  if (!ensured.ok) assert.deepEqual([ensured.kind, ensured.reason], ["validation", "version_mismatch"]);
  const restoredV1 = await restoreDocument({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    idempotencyKey: "restore-v1-on-v2",
    formatVersion: 1,
    text: "# restored v1",
    now: NOW,
  });
  assert.equal(restoredV1.ok, false);
  if (!restoredV1.ok) {
    assert.equal(restoredV1.kind, "operation_rejected");
    assert.equal(restoredV1.reason, "version_mismatch");
  }
  const restoredUnknown = await restoreDocument({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    authorKind: "person",
    authorId: "u1",
    idempotencyKey: "restore-v3",
    formatVersion: 3,
    text: "# restored v3",
    now: NOW,
  });
  assert.equal(restoredUnknown.ok, false);
  if (!restoredUnknown.ok) {
    assert.deepEqual([restoredUnknown.kind, restoredUnknown.reason, restoredUnknown.formatVersion], [
      "validation",
      "unsupported_document_version",
      3,
    ]);
  }
  const draftRecord = draftOf(seeded);
  draftRecord.seq = 5;
  const draftBeforePublish = JSON.stringify(draftRecord.state);
  const published = await publish({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", force: true });
  assert.equal(published.ok, false);
  if (!published.ok) assert.deepEqual([published.kind, published.reason], ["validation", "version_mismatch"]);

  assert.equal(seeded.operations.length, 0, "no legacy operation row is written");
  assert.equal(seeded.revisions.length, 1, "no v2 snapshot is frozen by the refusal");
  assert.equal(JSON.stringify(draftOf(seeded).state), draftBeforePublish);
  assert.equal(draftRecord.seq, 5, "the refusal leaves the stored sequence alone");
  assert.deepEqual(Buffer.from(storage.driver.objects.get("artifacts/revision-1")?.bytes ?? new Uint8Array()), beforeBytes);
  const at = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 4 });
  assert.equal(at.ok, true);
  if (at.ok) assert.equal("doc" in at.value, true, "textAt returns the discriminated v2 branch");
});

test("textAt crosses the v1 to v2 snapshot boundary and dispatches the operation log grammar", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  seeded.seedTab({ tabId: MAIN, publishedSeq: 3 });
  seeded.seedSnapshot(storage.driver, "# Documento v1\n\nTexto previo.", NOW, MAIN, 1);
  seeded.seedTab({ tabId: MAIN, publishedSeq: 4 });
  seeded.seedSnapshot(storage.driver, JSON.stringify(V2_DOC_STATE), NOW, MAIN, 2);
  (seeded.artifacts.get("a1") as { publishedSeq: number }).publishedSeq = 5;

  const before = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 3 });
  assert.equal(before.ok, true, before.ok ? "" : `${before.kind}/${before.reason}`);
  if (before.ok) {
    assert.equal(before.value.formatVersion, 1);
    assert.equal("text" in before.value && before.value.text, "# Documento v1\n\nTexto previo.");
  }
  const boundary = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 4 });
  assert.equal(boundary.ok, true);
  if (boundary.ok) {
    assert.equal("doc" in boundary.value, true, "the boundary snapshot serves the structured v2 state");
    if ("doc" in boundary.value) assert.equal(boundary.value.doc.formatVersion, 2);
  }

  seeded.operations.push({
    id: "op-5",
    artifactId: "a1",
    tabId: MAIN,
    seq: 5,
    baseSeq: 4,
    authorKind: "agent",
    authorId: "agent-1",
    ops: { opFormat: "doc-v2", schemaVersion: 1, ops: [{ op: "insert_blocks", markdown: "Después." }] },
    result: "applied",
    idempotencyKey: "boundary-op-5",
    createdAt: NOW,
  });
  const withoutApplier = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 5 });
  assert.equal(withoutApplier.ok, false);
  if (!withoutApplier.ok) assert.equal(withoutApplier.reason, "doc_v2_operation_applier_unavailable");
  let calls = 0;
  const replayed = await textAt({
    store: seeded.store,
    artifactStore: storage.store,
    artifactId: "a1",
    seq: 5,
    applyDocV2Operations: (input) => {
      calls += 1;
      assert.equal(input.seq, 5);
      assert.equal(input.state.formatVersion, 2);
      assert.equal(input.ops.length, 1);
      return { ok: true, state: input.state };
    },
  });
  assert.equal(replayed.ok, true, replayed.ok ? "" : replayed.reason);
  assert.equal(calls, 1, "the v2 applier is called only for post-boundary v2 operations");
  if (replayed.ok) assert.equal("doc" in replayed.value, true);
});

test("textAt refuses mixed operation grammars and unknown log versions instead of degrading", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  const storage = memoryStore();
  seeded.seedTab({ tabId: MAIN, publishedSeq: 3 });
  seeded.seedSnapshot(storage.driver, "# v1", NOW, MAIN, 1);
  seeded.seedTab({ tabId: MAIN, publishedSeq: 4 });
  (seeded.artifacts.get("a1") as { publishedSeq: number }).publishedSeq = 4;
  seeded.operations.push({
    id: "op-4",
    artifactId: "a1",
    tabId: MAIN,
    seq: 4,
    baseSeq: 3,
    authorKind: "agent",
    authorId: "agent-1",
    ops: { opFormat: "doc-v2", schemaVersion: 1, ops: [] },
    result: "applied",
    idempotencyKey: "mixed-v2-after-v1",
    createdAt: NOW,
  });
  const mixed = await textAt({ store: seeded.store, artifactStore: storage.store, artifactId: "a1", seq: 4 });
  assert.equal(mixed.ok, false);
  if (!mixed.ok) {
    assert.equal(mixed.kind, "error");
    assert.equal(mixed.reason, "recorded_operation_version_mismatch");
    assert.deepEqual([mixed.expectedFormatVersion, mixed.actualFormatVersion], [1, 2]);
  }

  const reversed = fakeStore({ artifactId: "a1" });
  const reversedStorage = memoryStore();
  reversed.seedTab({ tabId: MAIN, publishedSeq: 4 });
  reversed.seedSnapshot(reversedStorage.driver, JSON.stringify(V2_DOC_STATE), NOW, MAIN, 2);
  (reversed.artifacts.get("a1") as { publishedSeq: number }).publishedSeq = 5;
  reversed.operations.push({
    id: "op-5",
    artifactId: "a1",
    tabId: MAIN,
    seq: 5,
    baseSeq: 4,
    authorKind: "agent",
    authorId: "agent-1",
    ops: [{ op: "replace_document", text: "# legacy" }],
    result: "applied",
    idempotencyKey: "mixed-v1-after-v2",
    createdAt: NOW,
  });
  const back = await textAt({ store: reversed.store, artifactStore: reversedStorage.store, artifactId: "a1", seq: 5 });
  assert.equal(back.ok, false);
  if (!back.ok) {
    assert.equal(back.reason, "recorded_operation_version_mismatch");
    assert.deepEqual([back.expectedFormatVersion, back.actualFormatVersion], [2, 1]);
  }

  const unknownLog = fakeStore({ artifactId: "a1" });
  const unknownStorage = memoryStore();
  unknownLog.seedTab({ tabId: MAIN, publishedSeq: 4 });
  unknownLog.seedSnapshot(unknownStorage.driver, JSON.stringify(V2_DOC_STATE), NOW, MAIN, 2);
  (unknownLog.artifacts.get("a1") as { publishedSeq: number }).publishedSeq = 5;
  unknownLog.operations.push({
    id: "op-5",
    artifactId: "a1",
    tabId: MAIN,
    seq: 5,
    baseSeq: 4,
    authorKind: "agent",
    authorId: "agent-1",
    ops: { opFormat: "doc-v9", schemaVersion: 1, ops: [] },
    result: "applied",
    idempotencyKey: "unknown-op-format",
    createdAt: NOW,
  });
  const refused = await textAt({ store: unknownLog.store, artifactStore: unknownStorage.store, artifactId: "a1", seq: 5 });
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.reason, "unsupported_document_version");
    assert.equal(refused.formatVersion, "doc-v9");
  }
});

test("unknown draft and snapshot versions reject typed and v1 revision bytes stay intact", async () => {
  const seeded = fakeStore({ artifactId: "a1" });
  seeded.drafts.set(keyOf("a1", MAIN), {
    artifactId: "a1",
    tabId: MAIN,
    seq: 1,
    formatVersion: 3,
    state: { formatVersion: 3, text: "future" },
    updatedByUserId: null,
    updatedAt: NOW,
  });
  const storage = memoryStore();
  const draft = await openDraft({ store: seeded.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(draft.ok, false);
  if (!draft.ok) assert.deepEqual([draft.kind, draft.reason, draft.formatVersion], [
    "error",
    "unsupported_document_version",
    3,
  ]);

  const snapshots = fakeStore({ artifactId: "a1" });
  snapshots.seedSnapshot(storage.driver, "# v1 intacto\n\nCuerpo.", NOW, MAIN, 1);
  const raw = storage.driver.objects.get("artifacts/revision-1")?.bytes as Uint8Array;
  const before = Buffer.from(raw);
  const opened = await openDraft({ store: snapshots.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(opened.ok, true);
  if (opened.ok) assert.equal(opened.value.formatVersion, 1);
  const at = await textAt({ store: snapshots.store, artifactStore: storage.store, artifactId: "a1", seq: 0 });
  assert.equal(at.ok, true);
  assert.deepEqual(Buffer.from(storage.driver.objects.get("artifacts/revision-1")?.bytes as Uint8Array), before);

  const future = fakeStore({ artifactId: "a1" });
  future.seedSnapshot(storage.driver, JSON.stringify(V2_DOC_STATE), NOW, MAIN, 3);
  const refusedDraft = await openDraft({ store: future.store, artifactStore: storage.store, artifactId: "a1" });
  assert.equal(refusedDraft.ok, false);
  if (!refusedDraft.ok) assert.deepEqual([refusedDraft.reason, refusedDraft.formatVersion], [
    "unsupported_document_version",
    3,
  ]);
  const refusedAt = await textAt({ store: future.store, artifactStore: storage.store, artifactId: "a1", seq: 0 });
  assert.equal(refusedAt.ok, false);
  if (!refusedAt.ok) assert.deepEqual([refusedAt.reason, refusedAt.formatVersion], [
    "unsupported_document_version",
    3,
  ]);
});
