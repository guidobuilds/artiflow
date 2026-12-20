import assert from "node:assert/strict";
import { test } from "node:test";

import { docV2Digest, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import {
  applyDocV2DocumentBatch,
  applyDocV2Operations,
  buildAnchorMap,
  type DocV2Anchor,
  type DocV2DocumentOperation,
} from "@artiflow/domain/doc-v2-operations";

import {
  createDocV2OperationApplier,
  persistDocV2DocumentBatch,
  type DocV2CommitInput,
  type DocV2CommitOutcome,
  type DocV2PersistenceStore,
  type DocV2RequestRecord,
  type DocV2StoredDraft,
} from "../apps/api/src/domain/documents/doc-v2-persistence.ts";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const rawState = (content: unknown[], formatVersion = 2): Record<string, unknown> => ({
  formatVersion,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const paragraph = (nodeId: string, value: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: [{ type: "text", text: value }],
});

const okState = (input: unknown): DocV2State => {
  const result = validateDocV2State(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const nodeAnchor = (id: string, tabId: string, nodeId: string): DocV2Anchor => ({
  id,
  type: "comment",
  tabId,
  target: { kind: "node", nodeId },
});

const actor = {
  authorId: "user-1",
  authorKind: "agent" as const,
  surface: "mcp" as const,
  sessionId: "session-1",
  incarnation: "incarnation-1",
  scopes: ["artifacts:read", "artifacts:write"],
};

const draftOf = (tabId: string, state: DocV2State, seq: number, anchors: DocV2Anchor[] = []): DocV2StoredDraft => ({
  tabId,
  seq,
  formatVersion: 2,
  state,
  anchors,
  anchorMap: buildAnchorMap(anchors),
});

const fakeStore = (drafts: DocV2StoredDraft[], options: { canWrite?: boolean; exists?: boolean } = {}) => {
  const state = {
    tabIds: drafts.map((draft) => draft.tabId),
    drafts: new Map(drafts.map((draft) => [draft.tabId, draft] as const)),
    requests: new Map<string, DocV2RequestRecord>(),
    commits: [] as DocV2CommitInput[],
    access: { exists: options.exists ?? true, canWrite: options.canWrite ?? true },
  };
  const store: DocV2PersistenceStore = {
    async readDocV2Access() {
      return state.access;
    },
    async readDocV2Request(requestKey) {
      return state.requests.get(requestKey) ?? null;
    },
    async readDocV2Drafts() {
      return { tabIds: [...state.tabIds], drafts: [...state.drafts.values()] };
    },
    async commitDocV2Batch(input): Promise<DocV2CommitOutcome> {
      state.commits.push(input);
      const existing = state.requests.get(input.requestKey);
      if (existing !== undefined) {
        return existing.artifactId === input.artifactId && existing.requestDigest === input.requestDigest
          ? { status: "replayed", record: existing }
          : { status: "payload_mismatch", record: existing };
      }
      const currentSeqs: Record<string, number> = {};
      for (const expected of input.expectedTabs) {
        const row = state.drafts.get(expected.tabId);
        if (row === undefined) return { status: "not_found" };
        currentSeqs[expected.tabId] = row.seq;
        if (row.seq !== expected.seq || row.formatVersion !== 2) return { status: "concurrent_edit", currentSeqs };
      }
      for (const tab of input.affectedTabs) {
        state.drafts.set(tab.tabId, {
          tabId: tab.tabId,
          seq: tab.seq,
          formatVersion: 2,
          state: tab.state,
          anchors: tab.anchors,
          anchorMap: tab.anchorMap,
        });
      }
      state.requests.set(input.requestKey, {
        requestKey: input.requestKey,
        artifactId: input.artifactId,
        requestDigest: input.requestDigest,
        authorId: input.actor.authorId,
        authorKind: input.actor.authorKind,
        surface: input.actor.surface,
        sessionId: input.actor.sessionId,
        incarnation: input.actor.incarnation,
        transactionIds: input.summary.transactionIds,
        result: input.summary,
        createdAt: input.now,
      });
      return { status: "committed" };
    },
  };
  return { store, state };
};

const moveInput = (sourceBase: number, targetBase: number, nodeId: string) => ({
  artifactId: "artifact-1",
  requestKey: "request-move-1",
  actor,
  operations: [
    {
      kind: "move_between_tabs",
      source: { tabId: "main", baseSeq: sourceBase },
      target: { tabId: "t2", baseSeq: targetBase, destination: { parent: "doc", index: 0 } },
      nodes: [{ nodeId }],
    },
  ] as readonly DocV2DocumentOperation[],
});

test("doc v2 persistence moves both tabs, keeps provenance and replays durably", async () => {
  const mainId = nodeIdOf(1);
  const movedId = nodeIdOf(2);
  const targetId = nodeIdOf(50);
  const mainState = okState(rawState([paragraph(mainId, "Uno"), paragraph(movedId, "Mover")]));
  const targetState = okState(rawState([paragraph(targetId, "Destino")]));
  const mainAnchors = [nodeAnchor("moved-anchor", "main", movedId), nodeAnchor("stay-anchor", "main", mainId)];
  const targetAnchors = [nodeAnchor("target-anchor", "t2", targetId)];
  const fake = fakeStore([draftOf("main", mainState, 7, mainAnchors), draftOf("t2", targetState, 3, targetAnchors)]);

  const result = await persistDocV2DocumentBatch({
    store: fake.store,
    ...moveInput(7, 3, movedId),
    now: new Date("2026-12-20T12:00:00.000Z"),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.replayed, false);
  assert.equal(result.value.logs.length, 2);
  assert.equal(result.value.logs[0]?.transactionId, result.value.logs[1]?.transactionId);
  assert.notEqual(result.value.logs[0]?.idempotencyKey, result.value.logs[1]?.idempotencyKey);
  assert.deepEqual(result.value.affectedTabIds, ["main", "t2"]);
  assert.equal(fake.state.commits.length, 1);
  const commit = fake.state.commits[0];
  assert.equal(commit?.actor.surface, "mcp");
  assert.equal(commit?.actor.sessionId, "session-1");
  assert.equal(commit?.actor.incarnation, "incarnation-1");
  assert.deepEqual(commit?.logs.map((log) => log.role).sort(), ["source", "target"]);
  assert.equal(fake.state.drafts.get("main")?.seq, 8);
  assert.equal(fake.state.drafts.get("t2")?.seq, 4);
  assert.deepEqual(fake.state.drafts.get("main")?.anchors, [nodeAnchor("stay-anchor", "main", mainId)]);
  assert.deepEqual(
    fake.state.drafts
      .get("t2")
      ?.anchors.map((anchor) => anchor.id)
      .sort(),
    ["moved-anchor", "target-anchor"],
  );

  const replay = await persistDocV2DocumentBatch({
    store: fake.store,
    ...moveInput(7, 3, movedId),
    now: new Date("2026-12-20T12:01:00.000Z"),
  });
  assert.equal(replay.ok, true);
  if (!replay.ok) return;
  assert.equal(replay.value.replayed, true);
  assert.equal(fake.state.commits.length, 1);
  assert.deepEqual({ ...replay.value, replayed: false }, result.value);

  const mismatch = await persistDocV2DocumentBatch({
    store: fake.store,
    requestKey: "request-move-1",
    artifactId: "artifact-1",
    actor: { ...actor, surface: "web" },
    operations: moveInput(7, 3, movedId).operations,
  });
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) {
    assert.equal(mismatch.kind, "operation_rejected");
    assert.equal(mismatch.reason, "request_payload_mismatch");
  }
  assert.equal(fake.state.commits.length, 1);
  assert.equal(fake.state.drafts.get("main")?.seq, 8);
});

test("doc v2 persistence copies only into the destination and isolates versions", async () => {
  const sourceId = nodeIdOf(10);
  const copiedId = nodeIdOf(20);
  const targetId = nodeIdOf(30);
  const sourceState = okState(rawState([paragraph(sourceId, "Origen")]));
  const targetState = okState(rawState([paragraph(targetId, "Destino")]));
  const fake = fakeStore([draftOf("main", sourceState, 5), draftOf("t2", targetState, 2)]);
  const copyOp: DocV2DocumentOperation = {
    kind: "copy_between_tabs",
    source: { tabId: "main", baseSeq: 5, node: { nodeId: sourceId } },
    target: { tabId: "t2", baseSeq: 2, destination: { parent: "doc", index: 1 } },
    idMap: { [sourceId]: copiedId },
  };
  const result = await persistDocV2DocumentBatch({
    store: fake.store,
    artifactId: "artifact-1",
    requestKey: "request-copy-1",
    actor: { ...actor, authorKind: "person", surface: "plugin" },
    operations: [copyOp],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.affectedTabIds, ["t2"]);
  assert.equal(result.value.logs.length, 1);
  assert.equal(result.value.logs[0]?.tabId, "t2");
  const commit = fake.state.commits[0];
  assert.deepEqual(
    commit?.affectedTabs.map((tab) => tab.tabId),
    ["t2"],
  );
  assert.equal(fake.state.drafts.get("main")?.seq, 5);
  assert.equal(fake.state.drafts.get("main")?.state, sourceState);
  assert.equal(fake.state.drafts.get("main")?.anchors.length, 0);
  assert.equal(fake.state.drafts.get("t2")?.seq, 3);

  const v1 = fakeStore([
    {
      tabId: "main",
      seq: 1,
      formatVersion: 1,
      state: rawState([paragraph(sourceId, "V1")]),
      anchors: [],
      anchorMap: {},
    },
  ]);
  const refused = await persistDocV2DocumentBatch({
    store: v1.store,
    artifactId: "artifact-1",
    requestKey: "request-v1",
    actor,
    operations: [copyOp],
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.kind, "operation_rejected");
    assert.equal(refused.reason, "version_mismatch");
    assert.equal(refused.expectedFormatVersion, 2);
    assert.equal(refused.actualFormatVersion, 1);
  }
  assert.equal(v1.state.commits.length, 0);
});

test("doc v2 persistence refuses client limits and types invalid server limits", async () => {
  const nodeId = nodeIdOf(1);
  const state = okState(rawState([paragraph(nodeId, "Uno")]));
  const fake = fakeStore([draftOf("main", state, 1)]);
  const batch: DocV2DocumentOperation = {
    kind: "tab_batch",
    tabId: "main",
    baseSeq: 1,
    operations: [{ op: "set_attrs", node: { nodeId }, attrs: {} }],
  };
  const clientLimits = await persistDocV2DocumentBatch({
    store: fake.store,
    artifactId: "artifact-1",
    requestKey: "request-limits",
    actor,
    operations: [batch],
    limits: { maxOpsPerBatch: 999 },
  } as never);
  assert.equal(clientLimits.ok, false);
  if (!clientLimits.ok) {
    assert.equal(clientLimits.kind, "validation");
    assert.equal(clientLimits.reason, "client_limits_not_allowed");
  }
  assert.equal(fake.state.commits.length, 0);

  const invalidServerLimits = await persistDocV2DocumentBatch(
    {
      store: fake.store,
      artifactId: "artifact-1",
      requestKey: "request-server-limits",
      actor,
      operations: [batch],
    },
    { serverLimits: { maxOpsPerBatch: 0 } },
  );
  assert.equal(invalidServerLimits.ok, false);
  if (!invalidServerLimits.ok) {
    assert.equal(invalidServerLimits.kind, "error");
    assert.equal(invalidServerLimits.reason, "doc_v2_limits_invalid");
  }
  assert.equal(fake.state.commits.length, 0);

  const invalidActor = await persistDocV2DocumentBatch({
    store: fake.store,
    artifactId: "artifact-1",
    requestKey: "request-actor",
    actor: { ...actor, incarnation: "" },
    operations: [batch],
  });
  assert.equal(invalidActor.ok, false);
  if (!invalidActor.ok) assert.equal(invalidActor.reason, "incarnation_required");

  const forbidden = await persistDocV2DocumentBatch({
    store: fakeStore([draftOf("main", state, 1)], { canWrite: false }).store,
    artifactId: "artifact-1",
    requestKey: "request-forbidden",
    actor,
    operations: [batch],
  });
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) {
    assert.equal(forbidden.kind, "forbidden");
    assert.equal(forbidden.reason, "artifact_forbidden");
  }
});

test("the default doc v2 applier replays operations and keeps limits server-side", () => {
  const nodeId = nodeIdOf(1);
  const headingId = nodeIdOf(2);
  const state = okState(
    rawState([
      { type: "heading", attrs: { nodeId: headingId, level: 1 }, content: [{ type: "text", text: "Título" }] },
      paragraph(nodeId, "Uno"),
    ]),
  );
  const operations = [{ op: "set_attrs" as const, node: { nodeId: headingId }, attrs: { level: 2 } }];
  const applied = applyDocV2Operations(state, operations);
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  const applier = createDocV2OperationApplier();
  const replayed = applier({ state, ops: operations, seq: 2, tabId: "main" });
  assert.equal(replayed.ok, true);
  if (replayed.ok) assert.equal(docV2Digest(replayed.state), docV2Digest(applied.value.state));

  const withoutLimits = applyDocV2DocumentBatch({
    artifactId: "artifact-1",
    tabs: [{ tabId: "main", state, seq: 1 }],
    operations: [{ kind: "tab_batch", tabId: "main", baseSeq: 1, operations }],
  });
  assert.equal(withoutLimits.ok, true);
});

test("doc v2 persistence accepts multiple sequential tab batches with their own log rows", async () => {
  const firstId = nodeIdOf(70);
  const secondId = nodeIdOf(71);
  const insertedId = nodeIdOf(72);
  const state = okState(rawState([paragraph(firstId, "Uno")]));
  const fake = fakeStore([draftOf("main", state, 1)]);
  const insertOperation = (baseSeq: number, index: number, nodeId: string, text: string): DocV2DocumentOperation => ({
    kind: "tab_batch",
    tabId: "main",
    baseSeq,
    operations: [
      {
        op: "insert_nodes",
        parent: "doc",
        index,
        nodes: [{ type: "paragraph", attrs: { nodeId }, content: [{ type: "text", text }] }],
      },
    ],
  });
  const result = await persistDocV2DocumentBatch({
    store: fake.store,
    artifactId: "artifact-1",
    requestKey: "request-sequential",
    actor,
    operations: [insertOperation(1, 1, secondId, "Dos"), insertOperation(2, 2, insertedId, "Tres")],
  });
  assert.equal(result.ok, true, result.ok ? "" : `${result.kind}/${result.reason}`);
  if (!result.ok) return;
  assert.equal(result.value.logs.length, 2);
  assert.deepEqual(
    result.value.logs.map((entry) => entry.seq),
    [2, 3],
  );
  assert.equal(fake.state.drafts.get("main")?.seq, 3);
  assert.equal(fake.state.commits.length, 1);

  const unknownServerLimit = await persistDocV2DocumentBatch(
    {
      store: fake.store,
      artifactId: "artifact-1",
      requestKey: "request-unknown-limit",
      actor,
      operations: [insertOperation(1, 1, secondId, "Dos")],
    },
    { serverLimits: { unknownLimit: 1 } as never },
  );
  assert.equal(unknownServerLimit.ok, false);
  if (!unknownServerLimit.ok) assert.equal(unknownServerLimit.reason, "doc_v2_limits_invalid");
});
