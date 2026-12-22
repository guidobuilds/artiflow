import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { memoryStore } from "./helpers/storage-fakes.ts";
import {
  MAIN_TAB_ID,
  createTab,
  deleteTab,
  duplicateTab,
  listDeletedTabs,
  openDraft,
  recoverTab,
  renameTab,
  reorderTabs,
  type ArtifactDocumentState,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type TabRecord,
  type TabTrashRecord,
} from "../apps/api/src/application/documents/service.ts";

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const stateOf = (texts: string[]): DocState => {
  const checked = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: texts.map((text, index) => ({
        type: "paragraph",
        attrs: { nodeId: nodeId(index + 1) },
        content: [{ type: "text", text }],
      })),
    },
  });
  assert.equal(checked.ok, true, checked.ok ? "" : checked.error.reason);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const world = (kind = "doc", initial: DocState = stateOf(["Main body"])) => {
  const artifactId = "artifact-1";
  const artifact: ArtifactDocumentState = {
    artifactId,
    kind,
    publishedSeq: 0,
    currentRevisionId: null,
    revisionCount: 1,
    latestSnapshot: null,
  };
  const tabs = new Map<string, TabRecord>([
    [
      MAIN_TAB_ID,
      { artifactId, tabId: MAIN_TAB_ID, name: "Main", position: 0, publishedSeq: 0, currentRevisionId: null },
    ],
  ]);
  const drafts = new Map<string, DraftRecord>([
    [
      MAIN_TAB_ID,
      {
        artifactId,
        tabId: MAIN_TAB_ID,
        seq: 0,
        formatVersion: 2,
        state: initial,
        updatedByUserId: null,
        updatedAt: new Date(0),
      },
    ],
  ]);
  const trash: TabTrashRecord[] = [];
  const operations: OperationRecord[] = [];
  const store: DocumentStore = {
    readArtifact: async (id) => (id === artifactId ? artifact : null),
    readTabs: async (id) => (id === artifactId ? [...tabs.values()] : []),
    insertTab: async ({ tab }) => {
      if (tabs.has(tab.tabId)) return { inserted: false };
      tabs.set(tab.tabId, tab);
      return { inserted: true };
    },
    renameTab: async ({ artifactId: id, tabId, name }) => {
      const tab = tabs.get(tabId);
      if (tab === undefined || tab.artifactId !== id) return false;
      tabs.set(tabId, { ...tab, name });
      return true;
    },
    reorderTabs: async ({ artifactId: id, tabs: positions }) => {
      if (positions.some((entry) => tabs.get(entry.tabId)?.artifactId !== id)) return false;
      for (const entry of positions) {
        const tab = tabs.get(entry.tabId);
        if (tab !== undefined) tabs.set(entry.tabId, { ...tab, position: entry.position });
      }
      return true;
    },
    deleteTab: async ({ artifactId: id, tabId }) => {
      const tab = tabs.get(tabId);
      if (tab === undefined || tab.artifactId !== id) return { deleted: false, storageKeys: [] };
      tabs.delete(tabId);
      const draft = drafts.get(tabId);
      drafts.delete(tabId);
      trash.push({
        id: `trash-${tabId}`,
        artifactId: id,
        tabId,
        name: tab.name,
        position: tab.position,
        formatVersion: draft?.formatVersion ?? 2,
        seq: draft?.seq ?? 0,
        deletedAt: new Date(),
      });
      return { deleted: true, storageKeys: [`artifacts/${tabId}`] };
    },
    insertTabWithDraft: async ({ tab, draft }) => {
      if (tabs.has(tab.tabId)) return { inserted: false };
      tabs.set(tab.tabId, tab);
      drafts.set(tab.tabId, {
        artifactId: tab.artifactId,
        tabId: tab.tabId,
        seq: draft.seq,
        formatVersion: draft.formatVersion,
        state: draft.state,
        updatedByUserId: null,
        updatedAt: new Date(0),
      });
      return { inserted: true };
    },
    listTabTrash: async (id) => trash.filter((entry) => entry.artifactId === id),
    restoreTabFromTrash: async ({ artifactId: id, trashId, tab }) => {
      const index = trash.findIndex((entry) => entry.id === trashId && entry.artifactId === id);
      if (index === -1) return { restored: false, reason: "trash_missing" };
      if (tabs.has(tab.tabId)) return { restored: false, reason: "tab_exists" };
      const [entry] = trash.splice(index, 1);
      assert.ok(entry);
      tabs.set(tab.tabId, tab);
      drafts.set(tab.tabId, {
        artifactId: id,
        tabId: tab.tabId,
        seq: 0,
        formatVersion: entry.formatVersion,
        state: stateOf(["Restored body"]),
        updatedByUserId: null,
        updatedAt: new Date(0),
      });
      return { restored: true };
    },
    readDraft: async (_id, tabId = MAIN_TAB_ID) => drafts.get(tabId) ?? null,
    insertDraftIfAbsent: async (record) => {
      const tabId = record.tabId ?? MAIN_TAB_ID;
      if (!drafts.has(tabId)) drafts.set(tabId, record);
      return drafts.get(tabId) as DraftRecord;
    },
    readOperation: async () => null,
    readSnapshotAtOrBefore: async () => null,
    readAppliedOperations: async () => [],
    commitOperation: async ({ operation }) => {
      operations.push(operation);
      return { committed: true };
    },
    commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
  };
  const { store: artifactStore } = memoryStore();
  return { artifactId, artifact, tabs, drafts, trash, store, artifactStore };
};

test("tab CRUD keeps the main tab fixed, orders positions and rejects duplicate ids", async () => {
  const w = world();
  assert.equal(
    (await createTab({ store: w.store, artifactId: w.artifactId, tabId: MAIN_TAB_ID, name: "Other" })).ok,
    false,
  );
  const created = await createTab({ store: w.store, artifactId: w.artifactId, tabId: "notes", name: "Notes" });
  assert.equal(created.ok, true, created.ok ? "" : created.reason);
  const duplicate = await createTab({ store: w.store, artifactId: w.artifactId, tabId: "notes", name: "Again" });
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.equal(duplicate.reason, "tab_exists");
  const renamed = await renameTab({ store: w.store, artifactId: w.artifactId, tabId: "notes", name: "  Renamed  " });
  assert.equal(renamed.ok, true);
  if (renamed.ok) assert.equal(renamed.value.name, "Renamed");
  const reordered = await reorderTabs({ store: w.store, artifactId: w.artifactId, tabIds: ["notes", MAIN_TAB_ID] });
  assert.equal(reordered.ok, true);
  if (reordered.ok)
    assert.deepEqual(
      reordered.value.map((tab) => [tab.tabId, tab.position]),
      [
        ["notes", 0],
        [MAIN_TAB_ID, 1],
      ],
    );

  const opened = await openDraft({
    store: w.store,
    artifactStore: w.artifactStore,
    artifactId: w.artifactId,
    tabId: "notes",
  });
  assert.equal(opened.ok, true);
  if (opened.ok) {
    assert.equal("doc" in opened.value, true);
    if ("doc" in opened.value) assert.equal(opened.value.doc.formatVersion, 2);
  }
});

test("duplicateTab clones structured content with fresh node ids and delete/recover round-trips through trash", async () => {
  const w = world();
  const duplicated = await duplicateTab({
    store: w.store,
    artifactId: w.artifactId,
    sourceTabId: MAIN_TAB_ID,
    tabId: "copy",
    name: "Copy",
  });
  assert.equal(duplicated.ok, true, duplicated.ok ? "" : duplicated.reason);
  const source = w.drafts.get(MAIN_TAB_ID)?.state as DocState;
  const copy = w.drafts.get("copy")?.state as DocState;
  assert.equal(copy.formatVersion, 2);
  assert.equal(copy.doc.content.length, source.doc.content.length);
  const copyNode = copy.doc.content[0];
  const sourceNode = source.doc.content[0];
  assert.ok(copyNode && sourceNode);
  assert.notEqual(
    (copyNode.attrs as { nodeId?: string }).nodeId,
    (sourceNode.attrs as { nodeId?: string }).nodeId,
    "the duplicated tree mints fresh node ids",
  );
  const refusedMain = await deleteTab({
    store: w.store,
    artifactStore: w.artifactStore,
    artifactId: w.artifactId,
    tabId: MAIN_TAB_ID,
  });
  assert.equal(refusedMain.ok, false);
  const deleted = await deleteTab({
    store: w.store,
    artifactStore: w.artifactStore,
    artifactId: w.artifactId,
    tabId: "copy",
  });
  assert.equal(deleted.ok, true);
  if (deleted.ok) assert.deepEqual(deleted.value.droppedRevisions, ["artifacts/copy"]);
  const listed = await listDeletedTabs({ store: w.store, artifactId: w.artifactId });
  assert.equal(listed.ok, true);
  if (listed.ok)
    assert.deepEqual(
      listed.value.map((entry) => entry.tabId),
      ["copy"],
    );
  const recovered = await recoverTab({
    store: w.store,
    artifactId: w.artifactId,
    trashId: "trash-copy",
    tabId: "copy",
    name: "Recovered",
  });
  assert.equal(recovered.ok, true, recovered.ok ? "" : recovered.reason);
  assert.equal(w.tabs.has("copy"), true);
  assert.equal(w.tabs.get("copy")?.name, "Recovered");
});

test("tab operations refuse obsolete artifact kinds instead of treating them as Docs", async () => {
  const w = world("markdown");
  const created = await createTab({ store: w.store, artifactId: w.artifactId, tabId: "notes", name: "Notes" });
  assert.equal(created.ok, false);
  if (!created.ok) {
    assert.equal(created.kind, "validation");
    assert.equal(created.reason, "wrong_kind");
  }
  const duplicated = await duplicateTab({
    store: w.store,
    artifactId: w.artifactId,
    sourceTabId: MAIN_TAB_ID,
    tabId: "copy",
    name: "Copy",
  });
  assert.equal(duplicated.ok, false);
  if (!duplicated.ok) assert.equal(duplicated.reason, "wrong_kind");
});

test("openDraft refuses a format 1 draft with a typed version mismatch and leaves the row", async () => {
  const w = world();
  w.drafts.set(MAIN_TAB_ID, {
    artifactId: w.artifactId,
    tabId: MAIN_TAB_ID,
    seq: 3,
    formatVersion: 1,
    state: { formatVersion: 1, text: "# Old\n" },
    updatedByUserId: null,
    updatedAt: new Date(0),
  });
  const opened = await openDraft({ store: w.store, artifactStore: w.artifactStore, artifactId: w.artifactId });
  assert.equal(opened.ok, false);
  if (!opened.ok) {
    assert.equal(opened.reason, "version_mismatch");
    assert.equal(opened.expectedFormatVersion, 2);
    assert.equal(opened.actualFormatVersion, 1);
  }
  assert.equal(w.drafts.get(MAIN_TAB_ID)?.seq, 3);
});
