import assert from "node:assert/strict";
import { test } from "node:test";

import { deriveDocSyncView } from "../apps/dashboard/src/doc/doc-sync-state.ts";
import { DocSyncCoordinator, type DocCoordinatorTransport } from "../apps/dashboard/src/doc/doc-sync-coordinator.ts";
import type { DocSyncAck, DocSyncOutboxEntry } from "@artiflow/contracts/document-sync";
import type { DocState } from "@artiflow/domain/doc";
import type { DocYStateRead } from "@artiflow/domain/doc-sync";
import { editorJsonToDocState } from "@artiflow/domain/doc-editor";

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

const saveLabelHarness = (options: { quietDelayMs?: number; maxWaitMs?: number } = {}) => {
  const remote = { state: stateOf(""), seq: 1 };
  const entries: DocSyncOutboxEntry[] = [];
  const sent: { key: string; baseSeq: number | undefined; state: DocState }[] = [];
  const labels: string[] = [];
  let latestState = remote.state;
  let nextSeq = remote.seq;
  let lastLabel = "";
  let coordinator!: DocSyncCoordinator;

  const view = () => {
    const snap = coordinator.snapshot();
    return deriveDocSyncView({
      readOnly: false,
      browserOnline: true,
      connection: snap.connection,
      localPending: snap.localPending,
      queuedPending: snap.queuedPending,
      quietPending: snap.quietPending,
      hasConflict: snap.hasConflict,
      rejected: snap.rejected,
      preparationFailed: snap.preparationError !== null,
    });
  };

  const record = () => {
    const label = view().saveLabel;
    if (label === lastLabel) return;
    lastLabel = label;
    labels.push(label);
  };

  const transport: DocCoordinatorTransport = {
    outbox: () => entries,
    yState: () => ({ ok: true, value: remote }) as DocYStateRead,
    enqueueTabOperations: (_operations, tabOptions) => {
      const key = `key-${sent.length + 1}`;
      sent.push({ key, baseSeq: tabOptions?.baseSeq, state: latestState });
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
  };

  coordinator = new DocSyncCoordinator({
    tabId: "main",
    transport,
    initial: remote.state,
    initialSeq: remote.seq,
    quietDelayMs: options.quietDelayMs ?? 320,
    maxWaitMs: options.maxWaitMs ?? 4000,
    onEditorState: () => {},
    onChange: record,
    onNotice: () => {},
  });
  lastLabel = view().saveLabel;
  coordinator.handleConnection("online");

  const edit = (text: string) => {
    const state = stateOf(text);
    latestState = state;
    coordinator.syncFromEditor(state);
  };

  const ackAll = () => {
    while (entries.length > 0) {
      const entry = entries[0];
      if (entry === undefined) break;
      const key = entry.request.requestKey;
      const match = sent.find((item) => item.key === key);
      if (match === undefined) break;
      entries.shift();
      const ackSeq = ++nextSeq;
      remote.state = match.state;
      remote.seq = ackSeq;
      coordinator.handleAck({
        status: "applied",
        requestKey: key,
        tabs: [{ tabId: "main", seq: ackSeq }],
      } as unknown as DocSyncAck);
    }
  };

  return { coordinator, remote, entries, sent, labels, edit, ackAll };
};

test("rapid typing keeps Saving through forced sends and acknowledgements", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = saveLabelHarness();
  let text = "";
  for (let index = 0; index < 130; index += 1) {
    if (index > 0) t.mock.timers.tick(100);
    harness.ackAll();
    text += "x";
    harness.edit(text);
  }
  assert.equal(harness.sent.length, 3, "forced saves still fire every four seconds while typing");
  assert.equal(harness.labels.includes("Saved"), false, `no Saved while typing: ${JSON.stringify(harness.labels)}`);
  assert.deepEqual(harness.labels, ["Saving…"]);

  t.mock.timers.tick(320);
  harness.ackAll();
  assert.deepEqual(harness.labels, ["Saving…", "Saved"]);
  harness.coordinator.dispose();
});

test("an acknowledgement before quiet expiry does not shorten Saving and quiet expiry publishes Saved", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = saveLabelHarness({ quietDelayMs: 300, maxWaitMs: 100 });
  harness.edit("a");
  t.mock.timers.tick(100);
  assert.equal(harness.sent.length, 1, "the forced save is not delayed");
  harness.ackAll();
  assert.equal(harness.labels.at(-1), "Saving…", "an acknowledged edit still waits for its quiet period");
  t.mock.timers.tick(199);
  assert.equal(harness.labels.at(-1), "Saving…");
  t.mock.timers.tick(1);
  assert.equal(harness.labels.at(-1), "Saved", "quiet expiry publishes Saved without another edit");
  assert.deepEqual(harness.labels, ["Saving…", "Saved"]);
  assert.equal(harness.sent.length, 1, "no duplicate send happens while the quiet period settles");
  harness.coordinator.dispose();
});

test("each edit restarts the quiet period and acknowledgements neither restart nor shorten it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = saveLabelHarness({ quietDelayMs: 100, maxWaitMs: 50 });
  harness.edit("a");
  t.mock.timers.tick(50);
  harness.ackAll();
  assert.equal(harness.labels.at(-1), "Saving…");
  t.mock.timers.tick(10);
  harness.ackAll();
  harness.edit("ab");
  t.mock.timers.tick(50);
  harness.ackAll();
  assert.equal(harness.labels.at(-1), "Saving…", "a new edit restarts the quiet period");
  t.mock.timers.tick(49);
  assert.equal(harness.labels.at(-1), "Saving…");
  t.mock.timers.tick(1);
  assert.equal(harness.labels.at(-1), "Saved");
  harness.coordinator.dispose();
});

test("quiet expiry before the last acknowledgement keeps Saving until the acknowledgement", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = saveLabelHarness({ quietDelayMs: 100, maxWaitMs: 4000 });
  harness.edit("a");
  t.mock.timers.tick(100);
  assert.equal(harness.sent.length, 1);
  assert.equal(harness.labels.at(-1), "Saving…", "the acknowledged wait outlives the quiet period");
  t.mock.timers.tick(1000);
  assert.equal(harness.labels.at(-1), "Saving…");
  assert.equal(harness.sent.length, 1, "quiet expiry does not enqueue the same edit twice");
  harness.ackAll();
  assert.deepEqual(harness.labels, ["Saving…", "Saved"]);
  assert.equal(harness.sent.length, 1);
  harness.coordinator.dispose();
});

test("manual flush settles without waiting for the quiet period", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = saveLabelHarness({ quietDelayMs: 10_000, maxWaitMs: 60_000 });
  harness.edit("a");
  harness.coordinator.flushNow(true);
  assert.equal(harness.sent.length, 1);
  assert.equal(harness.labels.at(-1), "Saving…");
  harness.ackAll();
  assert.equal(harness.labels.at(-1), "Saved");
  const count = harness.labels.length;
  t.mock.timers.tick(10_000);
  assert.equal(harness.labels.length, count, "the cancelled quiet timer does not fire after a manual flush");
  harness.coordinator.dispose();
});

test("manual flush clears an acknowledged quiet wait and publishes Saved immediately", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = saveLabelHarness({ quietDelayMs: 1000, maxWaitMs: 100 });
  harness.edit("a");
  t.mock.timers.tick(100);
  harness.ackAll();
  assert.equal(harness.labels.at(-1), "Saving…");
  harness.coordinator.flushNow(true);
  assert.equal(harness.labels.at(-1), "Saved", "a manual flush does not wait for the cosmetic quiet timer");
  assert.equal(harness.sent.length, 1, "a manual flush after acknowledgement sends nothing new");
  t.mock.timers.tick(1000);
  assert.deepEqual(harness.labels, ["Saving…", "Saved"]);
  harness.coordinator.dispose();
});

test("dispose cancels a pending quiet period so no callback fires after teardown", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = saveLabelHarness({ quietDelayMs: 300, maxWaitMs: 100 });
  harness.edit("a");
  t.mock.timers.tick(100);
  harness.ackAll();
  assert.equal(harness.labels.at(-1), "Saving…");
  const count = harness.labels.length;
  harness.coordinator.dispose();
  t.mock.timers.tick(300);
  assert.equal(harness.labels.length, count, "a disposed coordinator publishes no late label transition");
});

test("save view keeps read-only, offline, connecting, conflict and error precedence with a quiet edit", () => {
  const base = {
    readOnly: false,
    browserOnline: true,
    connection: "online" as const,
    localPending: false,
    queuedPending: false,
    quietPending: true,
    hasConflict: false,
    rejected: false,
  };
  const saving = deriveDocSyncView(base);
  assert.equal(saving.saveLabel, "Saving…");
  assert.equal(saving.tone, "warn");
  assert.equal(saving.announcement, null);

  assert.equal(deriveDocSyncView({ ...base, readOnly: true }).saveLabel, "Saved");
  assert.equal(deriveDocSyncView({ ...base, browserOnline: false }).saveLabel, "Saved");
  assert.equal(deriveDocSyncView({ ...base, browserOnline: false, localPending: true }).saveLabel, "Unsaved changes");
  assert.equal(deriveDocSyncView({ ...base, connection: "connecting" }).saveLabel, "Saved");
  assert.equal(
    deriveDocSyncView({ ...base, connection: "connecting", localPending: true }).saveLabel,
    "Unsaved changes",
  );
  assert.equal(deriveDocSyncView({ ...base, localPending: true }).saveLabel, "Saving…");
  assert.equal(deriveDocSyncView({ ...base, queuedPending: true }).saveLabel, "Saving…");
  assert.equal(deriveDocSyncView({ ...base, hasConflict: true }).saveLabel, "Conflict");
  assert.equal(deriveDocSyncView({ ...base, rejected: true }).saveLabel, "Error");
  assert.equal(deriveDocSyncView({ ...base, preparationFailed: true }).saveLabel, "Error");
  assert.equal(deriveDocSyncView({ ...base, quietPending: false }).saveLabel, "Saved");
});
