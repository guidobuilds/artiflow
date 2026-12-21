import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOC_OUTBOX_MAX_CHARS,
  DocLocalOutbox,
  docOutboxKey,
  loadDocSyncIdentity,
  type BrowserStorageLike,
} from "../apps/dashboard/src/document/doc-local-storage.ts";

const memoryStorage = (): BrowserStorageLike & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
};

const pendingEntry = (sessionId: string, incarnation: string) => [
  {
    request: {
      type: "request",
      protocolVersion: 1,
      requestKey: "sync:one",
      artifactId: "artifact-one",
      tabId: "main",
      actor: {
        authorId: "user-one",
        authorKind: "person",
        surface: "web",
        sessionId,
        incarnation,
      },
      bases: [{ tabId: "main", seq: 0 }],
      operations: [
        {
          kind: "tab_batch",
          tabId: "main",
          baseSeq: 0,
          operations: [{ op: "delete_node", node: { nodeId: "n_00000000000000000000000000000001" } }],
        },
      ],
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    state: "pending",
  },
];

test("outbox storage is segregated per account, document and tab and never writes tokens", () => {
  const shared = memoryStorage();
  const first = new DocLocalOutbox({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "main",
    local: shared,
  });
  const second = new DocLocalOutbox({
    userId: "user-b",
    artifactId: "doc-1",
    tabId: "main",
    local: shared,
  });
  const otherTab = new DocLocalOutbox({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "notas",
    local: shared,
  });
  first.save(JSON.stringify(pendingEntry("s_1", "i_1")));
  assert.equal(second.load(), null);
  assert.equal(otherTab.load(), null);
  assert.notEqual(docOutboxKey("user-a", "doc-1", "main"), docOutboxKey("user-b", "doc-1", "main"));
  assert.equal(JSON.stringify([...shared.data.keys()]).includes("session"), false);
  assert.equal(JSON.stringify([...shared.data.values()]).includes("token"), false);
});

test("outbox storage bounds persisted bytes and keeps an in-memory fallback", () => {
  const shared = memoryStorage();
  const outbox = new DocLocalOutbox({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "main",
    local: shared,
    maxChars: 32,
  });
  outbox.save("x".repeat(DOC_OUTBOX_MAX_CHARS));
  assert.equal(shared.data.size, 0);
  assert.equal(outbox.sizeLimited, true);
  assert.equal(outbox.load(), "x".repeat(DOC_OUTBOX_MAX_CHARS));
  outbox.save("small");
  assert.equal(outbox.sizeLimited, false);
  assert.equal(shared.data.get(outbox.key), "small");
});

test("sync identity reuses the actor of pending outbox entries and otherwise stays per session", () => {
  const session = memoryStorage();
  const raw = JSON.stringify(pendingEntry("s_pending", "i_pending"));
  const identity = loadDocSyncIdentity({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "main",
    outboxRaw: raw,
    session,
  });
  assert.deepEqual(identity, { sessionId: "s_pending", incarnation: "i_pending" });
  const freshSession = memoryStorage();
  const fresh = loadDocSyncIdentity({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "main",
    outboxRaw: null,
    session: freshSession,
    randomId: () => "fixed",
  });
  assert.deepEqual(fresh, { sessionId: "s_fixed", incarnation: "i_fixed" });
  const again = loadDocSyncIdentity({
    userId: "user-a",
    artifactId: "doc-1",
    tabId: "main",
    outboxRaw: "[]",
    session: freshSession,
    randomId: () => "different",
  });
  assert.deepEqual(again, { sessionId: "s_fixed", incarnation: "i_fixed" });
  const otherAccount = loadDocSyncIdentity({
    userId: "user-b",
    artifactId: "doc-1",
    tabId: "main",
    outboxRaw: null,
    session: freshSession,
    randomId: () => "other",
  });
  assert.deepEqual(otherAccount, { sessionId: "s_other", incarnation: "i_other" });
});
