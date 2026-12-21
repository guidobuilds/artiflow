import assert from "node:assert/strict";
import { test } from "node:test";

import { deriveDocV2SyncView } from "../apps/dashboard/src/doc-v2/doc-v2-sync-state.ts";
import { DocV2LocalDraftStore } from "../apps/dashboard/src/doc-v2/doc-v2-draft-storage.ts";
import {
  DocV2SyncCoordinator,
  type DocV2CoordinatorTransport,
} from "../apps/dashboard/src/doc-v2/doc-v2-sync-coordinator.ts";
import { DocV2LocalOutbox, docV2OutboxKey } from "../apps/dashboard/src/doc-v2/doc-v2-local-storage.ts";
import type { DocV2State } from "@artiflow/domain/doc-v2";
import { editorJsonToDocV2State } from "@artiflow/domain/doc-v2-editor";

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

const stateOf = (text: string): DocV2State => {
  const result = editorJsonToDocV2State({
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
  const offline = deriveDocV2SyncView({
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

  const connecting = deriveDocV2SyncView({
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

  const saving = deriveDocV2SyncView({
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

  const conflict = deriveDocV2SyncView({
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

  const preparation = deriveDocV2SyncView({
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
  const transport: DocV2CoordinatorTransport = {
    outbox: () => [],
    yState: () => ({ ok: false, reason: "y_state_missing" }),
    enqueueTabOperations: () => "queued",
    resolveConflict: () => null,
  };
  const coordinator = new DocV2SyncCoordinator({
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
  } as unknown as DocV2State;
  coordinator.syncFromEditor(invalid);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const failed = coordinator.snapshot();
  assert.ok(failed.preparationError !== null);
  assert.equal(
    deriveDocV2SyncView({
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

test("draft storage is segregated and clears when the synced state matches", () => {
  const shared = memoryStorage();
  const a = new DocV2LocalDraftStore({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "main",
    local: shared,
  });
  const b = new DocV2LocalDraftStore({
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
  const outbox = new DocV2LocalOutbox({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "main",
    local: shared,
  });
  outbox.save(JSON.stringify([{ pending: true }]));
  assert.equal(shared.data.has(docV2OutboxKey("user-a", "doc-1", "main")), true);
  outbox.save("[]");
  assert.equal(shared.data.has(docV2OutboxKey("user-a", "doc-1", "main")), false);
  assert.equal(outbox.load(), null);
});
