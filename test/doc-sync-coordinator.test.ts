import assert from "node:assert/strict";
import { test } from "node:test";

import { deriveDocSyncView } from "../apps/dashboard/src/doc/doc-sync-state.ts";
import { DocLocalDraftStore } from "../apps/dashboard/src/doc/doc-draft-storage.ts";
import { DocSyncCoordinator, type DocCoordinatorTransport } from "../apps/dashboard/src/doc/doc-sync-coordinator.ts";
import { DocLocalOutbox, docOutboxKey } from "../apps/dashboard/src/doc/doc-local-storage.ts";
import type { DocSyncAck, DocSyncOutboxEntry } from "@artiflow/contracts/document-sync";
import { validateDocState, type DocState } from "@artiflow/domain/doc";
import type { DocYStateRead } from "@artiflow/domain/doc-sync";
import { editorJsonToDocState } from "@artiflow/domain/doc-editor";

const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
};

const stateOf = (text: string): DocState => {
  const result = editorJsonToDocState({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: "n_00000000000000000000000000000001" },
        content: [{ type: "text", text }],
      },
    ],
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("invalid state");
  return result.value;
};

test("sync view keeps a single coherent offline state and never announces Saving", () => {
  const offline = deriveDocSyncView({
    readOnly: false,
    browserOnline: false,
    connection: "online",
    localPending: true,
    queuedPending: true,
    hasConflict: false,
    rejected: false,
  });
  assert.equal(offline.connectionLabel, "Offline");
  assert.equal(offline.saveLabel, "Unsaved changes");
  assert.equal(offline.announcement, "Connection lost. Changes are kept locally.");

  const connecting = deriveDocSyncView({
    readOnly: false,
    browserOnline: true,
    connection: "connecting",
    localPending: true,
    queuedPending: false,
    hasConflict: false,
    rejected: false,
  });
  assert.equal(connecting.saveLabel, "Unsaved changes");
  assert.equal(connecting.announcement, null);

  const saving = deriveDocSyncView({
    readOnly: false,
    browserOnline: true,
    connection: "online",
    localPending: true,
    queuedPending: false,
    hasConflict: false,
    rejected: false,
  });
  assert.equal(saving.connectionLabel, "Connected");
  assert.equal(saving.saveLabel, "Saving…");
  assert.equal(saving.announcement, null);

  const conflict = deriveDocSyncView({
    readOnly: false,
    browserOnline: true,
    connection: "online",
    localPending: true,
    queuedPending: true,
    hasConflict: true,
    rejected: false,
  });
  assert.equal(conflict.saveLabel, "Conflict");
  assert.match(conflict.announcement ?? "", /Conflict/);

  const preparation = deriveDocSyncView({
    readOnly: false,
    browserOnline: true,
    connection: "online",
    localPending: true,
    queuedPending: false,
    hasConflict: false,
    rejected: false,
    preparationFailed: true,
  });
  assert.equal(preparation.saveLabel, "Error");
  assert.match(preparation.announcement ?? "", /could not be saved/);
});

test("coordinator exposes a preparation failure until a change can be prepared", async () => {
  const transport: DocCoordinatorTransport = {
    outbox: () => [],
    yState: () => ({ ok: false, reason: "y_state_missing" }),
    enqueueTabOperations: () => "queued",
    resolveConflict: () => null,
  };
  const coordinator = new DocSyncCoordinator({
    tabId: "main",
    transport,
    initial: stateOf("base"),
    initialSeq: 0,
    quietDelayMs: 1,
    onEditorState: () => {},
    onChange: () => {},
    onNotice: () => {},
  });
  const valid = stateOf("base");
  const invalid = {
    ...valid,
    doc: {
      ...valid.doc,
      content: [
        {
          type: "listItem",
          attrs: { nodeId: "n_00000000000000000000000000000009" },
          content: [{ type: "paragraph", attrs: { nodeId: "n_0000000000000000000000000000000a" }, content: [] }],
        },
      ],
    },
  } as unknown as DocState;
  coordinator.syncFromEditor(invalid);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const failed = coordinator.snapshot();
  assert.ok(failed.preparationError !== null);
  assert.equal(
    deriveDocSyncView({
      ...failed,
      readOnly: false,
      browserOnline: true,
      preparationFailed: failed.preparationError !== null,
    }).saveLabel,
    "Error",
  );
  coordinator.syncFromEditor(valid);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(coordinator.snapshot().preparationError, null);
  coordinator.dispose();
});

const stateWithParagraphContent = (content: unknown[]): DocState => {
  const result = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: "n_00000000000000000000000000000001" },
          content,
        },
      ],
    },
  });
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("invalid state");
  return result.value;
};

test("coordinator queues mention deletion without a preparation error and acknowledges it", () => {
  const remote: { state: DocState; seq: number } = {
    state: stateWithParagraphContent([
      { type: "text", text: "antes " },
      { type: "mention", attrs: { nodeId: "n_00000000000000000000000000000002", label: "María", userId: null } },
      { type: "text", text: " después" },
    ]),
    seq: 1,
  };
  const entries: DocSyncOutboxEntry[] = [];
  const sent: { key: string; operations: readonly unknown[]; baseSeq: number | undefined }[] = [];
  const coordinator = new DocSyncCoordinator({
    tabId: "main",
    transport: {
      outbox: () => entries,
      yState: () => ({ ok: true, value: { ...remote } }) as DocYStateRead,
      enqueueTabOperations: (operations, options) => {
        const key = `key-${sent.length + 1}`;
        sent.push({ key, operations, baseSeq: options?.baseSeq });
        entries.push({
          state: "pending",
          request: { requestKey: key, operations: [...operations] },
        } as unknown as DocSyncOutboxEntry);
        return key;
      },
      resolveConflict: (key) => {
        const index = entries.findIndex((entry) => entry.request.requestKey === key);
        if (index >= 0) entries.splice(index, 1);
        return null;
      },
    },
    initial: remote.state,
    initialSeq: remote.seq,
    quietDelayMs: 60_000,
    maxWaitMs: 60_000,
    onEditorState: () => {},
    onChange: () => {},
    onNotice: () => {},
  });
  const edited = stateWithParagraphContent([{ type: "text", text: "antes  después" }]);
  coordinator.syncFromEditor(edited);
  coordinator.flushNow();
  const prepared = coordinator.snapshot();
  assert.equal(prepared.preparationError, null, "deleting a mention prepares without range_hits_object");
  assert.equal(prepared.queuedPending, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.baseSeq, 1);
  assert.deepEqual(
    sent[0]?.operations.map((operation) => (operation as { op?: unknown }).op),
    ["delete_node"],
    "the queued batch deletes the mention instead of replacing a range across it",
  );

  entries.splice(0, entries.length);
  remote.state = edited;
  remote.seq = 2;
  coordinator.handleAck({
    status: "applied",
    requestKey: sent[0]?.key ?? "key-1",
    tabs: [{ tabId: "main", seq: 2, digest: "a".repeat(64) }],
  } as unknown as Extract<DocSyncAck, { status: "applied" }>);
  const acknowledged = coordinator.snapshot();
  assert.equal(acknowledged.preparationError, null);
  assert.equal(acknowledged.queuedPending, false);
  assert.equal(acknowledged.localPending, false);
  assert.equal(acknowledged.synced, true);
  coordinator.dispose();
});

test("draft storage is segregated and clears when the synced state matches", () => {
  const shared = memoryStorage();
  const a = new DocLocalDraftStore({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "main",
    local: shared,
  });
  const b = new DocLocalDraftStore({
    userId: "user-b",
    artifactId: "doc-1",
    tabId: "main",
    local: shared,
  });
  const snapshot = { baseState: stateOf("base"), localSyncState: stateOf("draft"), conflicts: [] };
  a.save(snapshot);
  assert.deepEqual(a.load(), snapshot);
  assert.equal(b.load(), null);
  a.clear();
  assert.equal(a.load(), null);
});

test("empty outbox is removed from local storage instead of persisting an empty array", () => {
  const shared = memoryStorage();
  const outbox = new DocLocalOutbox({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "main",
    local: shared,
  });
  outbox.save(JSON.stringify([{ pending: true }]));
  assert.equal(shared.data.has(docOutboxKey("user-a", "doc-1", "main")), true);
  outbox.save("[]");
  assert.equal(shared.data.has(docOutboxKey("user-a", "doc-1", "main")), false);
  assert.equal(outbox.load(), null);
});

const queueHarness = () => {
  const remote = { state: stateOf("base"), seq: 1 };
  const entries: DocSyncOutboxEntry[] = [];
  const sent: { key: string; baseSeq: number | undefined }[] = [];
  const coordinator = new DocSyncCoordinator({
    tabId: "main",
    transport: {
      outbox: () => entries,
      yState: () => ({ ok: true, value: { ...remote } }) as DocYStateRead,
      enqueueTabOperations: (_operations, options) => {
        const key = `key-${sent.length + 1}`;
        sent.push({ key, baseSeq: options?.baseSeq });
        entries.push({
          state: "pending",
          request: { requestKey: key, operations: [] },
        } as unknown as DocSyncOutboxEntry);
        return key;
      },
      resolveConflict: (key) => {
        const index = entries.findIndex((entry) => entry.request.requestKey === key);
        if (index >= 0) entries.splice(index, 1);
        return null;
      },
    },
    initial: remote.state,
    initialSeq: remote.seq,
    quietDelayMs: 60_000,
    maxWaitMs: 60_000,
    onEditorState: () => {},
    onChange: () => {},
    onNotice: () => {},
  });
  const conflict = (requestKey: string, currentSeq: number): void =>
    coordinator.handleConflict({ status: "conflict", requestKey, currentSeq } as unknown as Extract<
      DocSyncAck,
      { status: "conflict" }
    >);
  return { coordinator, remote, entries, sent, conflict };
};

test("a conflict against a revision the editor already holds sends the pending edit again", () => {
  const { coordinator, entries, sent, conflict } = queueHarness();
  coordinator.syncFromEditor(stateOf("base!"));
  coordinator.flushNow();
  assert.equal(sent.length, 1);
  conflict("key-1", 1);
  assert.equal(sent.length, 2, "the edit is queued again instead of waiting for another keystroke");
  assert.equal(entries.length, 1);
  coordinator.dispose();
});

test("an edit held by a conflict is sent when the awaited revision was already read", () => {
  const { coordinator, remote, sent, conflict } = queueHarness();
  coordinator.syncFromEditor(stateOf("base!"));
  coordinator.flushNow();
  conflict("key-1", 2);
  assert.equal(sent.length, 1, "nothing is sent before the awaited revision arrives");
  remote.seq = 2;
  coordinator.flushNow();
  coordinator.handleStateEvent({ ok: true, value: { ...remote } } as DocYStateRead);
  assert.deepEqual(sent[1], { key: "key-2", baseSeq: 2 });
  coordinator.dispose();
});

test("typing while an earlier edit is in flight never turns that edit into a conflict", () => {
  const { coordinator, remote, sent } = queueHarness();
  coordinator.syncFromEditor(stateOf("Abase"));
  coordinator.flushNow();
  coordinator.syncFromEditor(stateOf("Ab base"));
  coordinator.flushNow();
  assert.equal(sent.length, 2, "the newer text replaces the queued request");
  remote.state = stateOf("Abase");
  remote.seq = 2;
  coordinator.handleStateEvent({ ok: true, value: { ...remote } } as DocYStateRead);
  assert.equal(coordinator.snapshot().hasConflict, false);
  assert.deepEqual(coordinator.editorSnapshot(), stateOf("Ab base"));
  assert.deepEqual(sent[2], { key: "key-3", baseSeq: 2 }, "the rest of the text is sent on top of the landed edit");
  coordinator.dispose();
});

test("another person's edit to the same text is still a conflict", () => {
  const { coordinator, remote } = queueHarness();
  coordinator.syncFromEditor(stateOf("Abase"));
  coordinator.flushNow();
  remote.state = stateOf("Zbase");
  remote.seq = 2;
  coordinator.handleStateEvent({ ok: true, value: { ...remote } } as DocYStateRead);
  assert.equal(coordinator.snapshot().hasConflict, true);
  coordinator.dispose();
});

test("coordinator dismisses its sync error after a later successful queue", () => {
  let failQueue = true;
  const notices: { text: string; key: string | undefined }[] = [];
  const dismissed: string[] = [];
  const coordinator = new DocSyncCoordinator({
    tabId: "main",
    transport: {
      outbox: () => [],
      yState: () => ({ ok: true, value: { state: stateOf("base"), seq: 1 } }) as DocYStateRead,
      enqueueTabOperations: () => {
        if (failQueue) throw new Error("queue_down");
        return "queued";
      },
      resolveConflict: () => null,
    },
    initial: stateOf("base"),
    initialSeq: 1,
    quietDelayMs: 1,
    maxWaitMs: 1,
    onEditorState: () => {},
    onChange: () => {},
    onNotice: (text, options) => notices.push({ text, key: options?.key }),
    onDismiss: (key) => dismissed.push(key),
  });
  coordinator.syncFromEditor(stateOf("changed"));
  coordinator.flushNow();
  assert.equal(notices.length, 1);
  assert.match(notices[0]?.text ?? "", /could not be queued/);
  assert.equal(notices[0]?.key, "doc:sync");
  assert.deepEqual(dismissed, []);
  failQueue = false;
  coordinator.flushNow();
  assert.deepEqual(dismissed, ["doc:sync"]);
  coordinator.dispose();
});
