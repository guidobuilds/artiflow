import assert from "node:assert/strict";
import { test } from "node:test";

import type { DocV2SyncRequest } from "@artiflow/contracts/document-sync";
import { validateDocV2State, type DocV2ParagraphNode, type DocV2State } from "@artiflow/domain/doc-v2";
import { docV2OperationBases, parseDocV2SyncOutbox } from "@artiflow/domain/doc-v2-sync";
import { buildAnchorMap, type DocV2Anchor, type DocV2DocumentOperation } from "@artiflow/domain/doc-v2-operations";

import { createDocV2SyncAuthority, type DocV2SyncTransport } from "../apps/api/src/collab/doc-v2-sync.ts";
import type {
  DocV2CommitInput,
  DocV2CommitOutcome,
  DocV2PersistenceStore,
  DocV2RequestRecord,
  DocV2StoredDraft,
} from "../apps/api/src/domain/documents/doc-v2-persistence.ts";

const ARTIFACT = "artifact-1";
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (nodeId: string, value: string): DocV2ParagraphNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: [{ type: "text", text: value }],
});

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const okState = (input: unknown): DocV2State => {
  const result = validateDocV2State(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const draftOf = (tabId: string, state: DocV2State, seq: number): DocV2StoredDraft => ({
  tabId,
  seq,
  formatVersion: 2,
  state,
  anchors: [] as DocV2Anchor[],
  anchorMap: buildAnchorMap([]),
});

const initialDraft = (): DocV2StoredDraft => draftOf("main", okState(rawState([paragraph(nodeIdOf(1), "base")])), 0);

const insertOperation = (baseSeq: number, nodeId: string, text: string, tabId = "main"): DocV2DocumentOperation => ({
  kind: "tab_batch",
  tabId,
  baseSeq,
  operations: [
    {
      op: "insert_nodes",
      parent: "doc",
      index: 1,
      nodes: [{ type: "paragraph", attrs: { nodeId }, content: [{ type: "text", text }] }],
    },
  ],
});

const basesFor = (operations: readonly DocV2DocumentOperation[]) => {
  const derived = docV2OperationBases(operations);
  assert.equal(derived.ok, true);
  if (!derived.ok) throw new Error("unreachable");
  return derived.bases;
};

type Access = { exists: boolean; canWrite: boolean };

function fakeStore(initial: DocV2StoredDraft[], access: Record<string, Access> = {}) {
  const state = {
    drafts: new Map<string, DocV2StoredDraft>(initial.map((draft) => [draft.tabId, draft] as const)),
    requests: new Map<string, DocV2RequestRecord>(),
    commits: [] as DocV2CommitInput[],
    access: new Map<string, Access>(Object.entries(access)),
  };
  const store: DocV2PersistenceStore = {
    async readDocV2Access({ authorId }) {
      return state.access.get(authorId) ?? { exists: true, canWrite: true };
    },
    async readDocV2Request(requestKey) {
      return state.requests.get(requestKey) ?? null;
    },
    async readDocV2Drafts() {
      return { tabIds: [...state.drafts.keys()], drafts: [...state.drafts.values()] };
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
}

const actor = {
  authorId: "user-1",
  authorKind: "person" as const,
  surface: "web" as const,
  sessionId: "session-1",
  incarnation: "incarnation-1",
};

const transport: DocV2SyncTransport = {
  userId: "user-1",
  authorKind: "person",
  surface: "web",
  sessionId: "session-1",
  incarnation: "incarnation-1",
};

const requestOf = (input: {
  requestKey: string;
  actor?: DocV2SyncRequest["actor"];
  operations: readonly DocV2DocumentOperation[];
  tabId?: string;
}): DocV2SyncRequest => ({
  type: "request",
  protocolVersion: 1,
  requestKey: input.requestKey,
  artifactId: ARTIFACT,
  tabId: input.tabId ?? "main",
  actor: input.actor ?? actor,
  bases: basesFor(input.operations),
  operations: [...input.operations],
});

test("doc v2 sync authority commits once, replays the durable ack and refuses a changed payload", async () => {
  const fake = fakeStore([initialDraft()]);
  const authority = createDocV2SyncAuthority({ store: fake.store, now: () => new Date("2026-12-20T10:00:00.000Z") });
  const operations = [insertOperation(0, nodeIdOf(2), "Nuevo")];
  const request = requestOf({ requestKey: "sync:one", operations });

  const first = await authority.applyRequest({ request, transport });
  assert.equal(first.status, "applied");
  if (first.status !== "applied") return;
  assert.equal(first.replayed, false);
  assert.equal(first.recovered, false);
  assert.equal(first.incarnationReplaced, false);
  assert.equal(first.tabs.find((tab) => tab.tabId === "main")?.seq, 1);
  assert.equal(fake.state.commits.length, 1);
  assert.equal(fake.state.drafts.get("main")?.seq, 1);

  const replay = await authority.applyRequest({ request, transport });
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") return;
  assert.equal(replay.replayed, true);
  assert.equal(replay.recovered, true);
  assert.equal(replay.incarnationReplaced, false);
  assert.equal(fake.state.commits.length, 1);
  assert.equal(fake.state.drafts.get("main")?.seq, 1);

  const changed = requestOf({
    requestKey: "sync:one",
    operations: [insertOperation(0, nodeIdOf(3), "Distinto")],
  });
  const mismatch = await authority.applyRequest({ request: changed, transport });
  assert.equal(mismatch.status, "rejected");
  if (mismatch.status === "rejected") assert.equal(mismatch.reason, "request_payload_mismatch");
  assert.equal(fake.state.commits.length, 1);
  assert.equal(fake.state.drafts.get("main")?.seq, 1);
});

test("doc v2 sync authority derives the actor from the channel and refuses spoofing or missing access", async () => {
  const fake = fakeStore([initialDraft()], { "user-1": { exists: true, canWrite: false } });
  const authority = createDocV2SyncAuthority({ store: fake.store });
  const operations = [insertOperation(0, nodeIdOf(2), "Nuevo")];
  const forged = requestOf({
    requestKey: "sync:forged",
    actor: { ...actor, authorId: "user-2" },
    operations,
  });
  const forgedResult = await authority.applyRequest({ request: forged, transport });
  assert.equal(forgedResult.status, "rejected");
  if (forgedResult.status === "rejected") assert.equal(forgedResult.reason, "actor_channel_mismatch");

  const wrongSurface = requestOf({
    requestKey: "sync:surface",
    actor: { ...actor, surface: "mcp", authorKind: "agent" },
    operations,
  });
  const surfaceResult = await authority.applyRequest({ request: wrongSurface, transport });
  assert.equal(surfaceResult.status, "rejected");
  if (surfaceResult.status === "rejected") assert.equal(surfaceResult.reason, "actor_channel_mismatch");

  const forbidden = await authority.applyRequest({
    request: requestOf({ requestKey: "sync:denied", operations }),
    transport,
  });
  assert.equal(forbidden.status, "rejected");
  if (forbidden.status === "rejected") assert.equal(forbidden.reason, "artifact_forbidden");
  assert.equal(fake.state.commits.length, 0);
  assert.equal(fake.state.drafts.get("main")?.seq, 0);
});

test("doc v2 sync authority validates bases against the operations without writing", async () => {
  const fake = fakeStore([initialDraft()]);
  const authority = createDocV2SyncAuthority({ store: fake.store });
  const request = requestOf({ requestKey: "sync:bases", operations: [insertOperation(0, nodeIdOf(2), "Nuevo")] });
  const wrongBases = { ...request, bases: [{ tabId: "main", seq: 4 }] };
  const result = await authority.applyRequest({ request: wrongBases, transport });
  assert.equal(result.status, "rejected");
  if (result.status === "rejected") assert.equal(result.reason, "bases_mismatch");
  assert.equal(fake.state.commits.length, 0);
});

test("doc v2 sync authority recovers applied work across a replaced incarnation only with current authorization", async () => {
  const fake = fakeStore([initialDraft()], { "user-1": { exists: true, canWrite: true } });
  const authority = createDocV2SyncAuthority({ store: fake.store });
  const operations = [insertOperation(0, nodeIdOf(2), "Nuevo")];
  const request = requestOf({ requestKey: "sync:applied", operations });
  const applied = await authority.applyRequest({ request, transport });
  assert.equal(applied.status, "applied");
  assert.equal(fake.state.drafts.get("main")?.seq, 1);

  const nextTransport: DocV2SyncTransport = { ...transport, incarnation: "incarnation-2" };
  const recovered = await authority.applyRequest({ request, transport: nextTransport });
  assert.equal(recovered.status, "applied");
  if (recovered.status !== "applied") return;
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.incarnationReplaced, true);
  assert.equal(fake.state.commits.length, 1);

  fake.state.access.set("user-1", { exists: true, canWrite: false });
  const revoked = await authority.applyRequest({ request, transport: nextTransport });
  assert.equal(revoked.status, "rejected");
  if (revoked.status === "rejected") assert.equal(revoked.reason, "artifact_forbidden");
  assert.equal(fake.state.commits.length, 1);
});

test("doc v2 sync authority returns a recoverable conflict for an unapplied replaced incarnation and never rekeys itself", async () => {
  const fake = fakeStore([initialDraft()]);
  const authority = createDocV2SyncAuthority({ store: fake.store });
  const operations = [insertOperation(0, nodeIdOf(2), "Offline")];
  const request = requestOf({ requestKey: "sync:offline", operations });
  const replacement: DocV2SyncTransport = { ...transport, incarnation: "incarnation-2" };
  const conflict = await authority.applyRequest({ request, transport: replacement });
  assert.equal(conflict.status, "conflict");
  if (conflict.status !== "conflict") return;
  assert.equal(conflict.recoverable, true);
  assert.equal(conflict.reason, "incarnation_replaced");
  assert.equal(fake.state.commits.length, 0);
  assert.equal(fake.state.drafts.get("main")?.seq, 0);

  const explicit = requestOf({
    requestKey: "sync:resolved",
    actor: { ...actor, incarnation: "incarnation-2" },
    operations: [insertOperation(0, nodeIdOf(2), "Offline")],
  });
  const applied = await authority.applyRequest({ request: explicit, transport: replacement });
  assert.equal(applied.status, "applied");
  assert.equal(fake.state.drafts.get("main")?.seq, 1);
  assert.equal(fake.state.commits.length, 1);

  const sessionReplacement: DocV2SyncTransport = { ...replacement, sessionId: "session-2" };
  const sessionConflict = await authority.applyRequest({
    request: requestOf({ requestKey: "sync:session", operations }),
    transport: sessionReplacement,
  });
  assert.equal(sessionConflict.status, "conflict");
  if (sessionConflict.status === "conflict") assert.equal(sessionConflict.reason, "session_replaced");
});

test("doc v2 sync authority serializes concurrent batches and exposes concurrent_edit as recoverable conflict", async () => {
  const fake = fakeStore([initialDraft()]);
  const authority = createDocV2SyncAuthority({ store: fake.store });
  const first = requestOf({ requestKey: "sync:a", operations: [insertOperation(0, nodeIdOf(2), "A")] });
  const second = requestOf({ requestKey: "sync:b", operations: [insertOperation(0, nodeIdOf(3), "B")] });
  const [left, right] = await Promise.all([
    authority.applyRequest({ request: first, transport }),
    authority.applyRequest({ request: second, transport }),
  ]);
  const statuses = [left, right].map((ack) => ack.status).sort();
  assert.deepEqual(statuses, ["applied", "conflict"]);
  const conflict = left.status === "conflict" ? left : right.status === "conflict" ? right : null;
  assert.ok(conflict);
  if (conflict?.status === "conflict") {
    assert.equal(conflict.recoverable, true);
    assert.equal(conflict.reason, "concurrent_edit");
    assert.equal(conflict.currentSeq, 1);
  }
  assert.equal(fake.state.commits.length, 1);
  assert.equal(fake.state.drafts.get("main")?.seq, 1);
});

test("doc v2 sync authority keeps individual authorship for grouped batches and external MCP writes", async () => {
  const fake = fakeStore([initialDraft()]);
  const authority = createDocV2SyncAuthority({ store: fake.store });
  const groupedOperations = [insertOperation(0, nodeIdOf(2), "Uno"), insertOperation(1, nodeIdOf(3), "Dos")];
  const grouped = requestOf({ requestKey: "sync:grouped", operations: groupedOperations });
  const person = await authority.applyRequest({ request: grouped, transport });
  assert.equal(person.status, "applied");
  assert.equal(fake.state.drafts.get("main")?.seq, 2);
  assert.deepEqual(
    fake.state.commits[0]?.logs.map((log) => [log.tabId, log.seq]),
    [
      ["main", 1],
      ["main", 2],
    ],
  );
  assert.equal(fake.state.commits[0]?.actor.authorId, "user-1");

  const mcpActor = {
    authorId: "user-1",
    authorKind: "agent" as const,
    surface: "mcp" as const,
    sessionId: "mcp-session",
    incarnation: "mcp-incarnation",
    scopes: ["artifacts:read", "artifacts:write"],
  };
  const externalOps = [insertOperation(2, nodeIdOf(4), "MCP")];
  const external = await authority.applyExternal({
    artifactId: ARTIFACT,
    tabId: "main",
    requestKey: "sync:mcp",
    actor: mcpActor,
    bases: basesFor(externalOps),
    operations: externalOps,
  });
  assert.equal(external.status, "applied");
  assert.equal(fake.state.drafts.get("main")?.seq, 3);
  assert.equal(fake.state.commits[1]?.actor.surface, "mcp");
  assert.equal(fake.state.commits[1]?.actor.authorKind, "agent");
  assert.equal(fake.state.commits[1]?.actor.authorId, "user-1");
});

test("doc v2 sync authority requires explicit transport scopes for token channels on fresh writes and replay", async () => {
  const fake = fakeStore([initialDraft()]);
  const authority = createDocV2SyncAuthority({ store: fake.store });
  const operations = [insertOperation(0, nodeIdOf(2), "MCP")];
  const baseActor = {
    authorId: "user-1",
    authorKind: "agent" as const,
    surface: "mcp" as const,
    sessionId: "mcp-session",
    incarnation: "mcp-incarnation",
  };
  for (const surface of ["mcp", "plugin", "api"] as const) {
    const missing = await authority.applyExternal({
      artifactId: ARTIFACT,
      tabId: "main",
      requestKey: `sync:missing-scopes-${surface}`,
      actor: { ...baseActor, surface },
      bases: basesFor(operations),
      operations,
    });
    assert.equal(missing.status, "rejected");
    if (missing.status === "rejected") assert.equal(missing.reason, "transport_scopes_required");
  }
  const readOnly = await authority.applyExternal({
    artifactId: ARTIFACT,
    tabId: "main",
    requestKey: "sync:read-only-scope",
    actor: { ...baseActor, scopes: ["artifacts:read"] },
    bases: basesFor(operations),
    operations,
  });
  assert.equal(readOnly.status, "rejected");
  if (readOnly.status === "rejected") {
    assert.equal(readOnly.kind, "forbidden");
    assert.equal(readOnly.reason, "insufficient_scope");
  }
  assert.equal(fake.state.commits.length, 0);
  assert.equal(fake.state.drafts.get("main")?.seq, 0);

  const writeRequest = requestOf({
    requestKey: "sync:scoped-write",
    actor: baseActor,
    operations,
  });
  const applied = await authority.applyExternal({
    artifactId: ARTIFACT,
    tabId: "main",
    requestKey: writeRequest.requestKey,
    actor: { ...baseActor, scopes: ["artifacts:read", "artifacts:write"] },
    bases: writeRequest.bases,
    operations: writeRequest.operations as readonly DocV2DocumentOperation[],
  });
  assert.equal(applied.status, "applied");
  assert.equal(fake.state.commits.length, 1);
  assert.equal(fake.state.drafts.get("main")?.seq, 1);

  const replayMissing = await authority.applyExternal({
    artifactId: ARTIFACT,
    tabId: "main",
    requestKey: writeRequest.requestKey,
    actor: baseActor,
    bases: writeRequest.bases,
    operations: writeRequest.operations as readonly DocV2DocumentOperation[],
  });
  assert.equal(replayMissing.status, "rejected");
  if (replayMissing.status === "rejected") assert.equal(replayMissing.reason, "transport_scopes_required");

  const replayReadOnly = await authority.applyExternal({
    artifactId: ARTIFACT,
    tabId: "main",
    requestKey: writeRequest.requestKey,
    actor: { ...baseActor, scopes: ["artifacts:read"] },
    bases: writeRequest.bases,
    operations: writeRequest.operations as readonly DocV2DocumentOperation[],
  });
  assert.equal(replayReadOnly.status, "rejected");
  if (replayReadOnly.status === "rejected") assert.equal(replayReadOnly.reason, "insufficient_scope");

  const replayWrite = await authority.applyExternal({
    artifactId: ARTIFACT,
    tabId: "main",
    requestKey: writeRequest.requestKey,
    actor: { ...baseActor, scopes: ["artifacts:read", "artifacts:write"] },
    bases: writeRequest.bases,
    operations: writeRequest.operations as readonly DocV2DocumentOperation[],
  });
  assert.equal(replayWrite.status, "applied");
  if (replayWrite.status === "applied") {
    assert.equal(replayWrite.replayed, true);
    assert.equal(replayWrite.recovered, true);
  }
  assert.equal(fake.state.commits.length, 1);
  assert.equal(fake.state.drafts.get("main")?.seq, 1);
});

test("doc v2 sync outbox parsing discards malformed payloads and keeps valid entries", () => {
  assert.deepEqual(parseDocV2SyncOutbox({ nope: true }), []);
  assert.deepEqual(parseDocV2SyncOutbox("broken"), []);
  const operations = [insertOperation(0, nodeIdOf(2), "Outbox")];
  const request = requestOf({ requestKey: "sync:outbox", operations });
  const entry = { request, createdAt: "2026-12-20T10:00:00.000Z", state: "pending" as const };
  assert.deepEqual(parseDocV2SyncOutbox([entry]), [entry]);
});
