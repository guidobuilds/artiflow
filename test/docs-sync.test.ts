import assert from "node:assert/strict";
import { test } from "node:test";

import type { DocSyncRequest } from "@artiflow/contracts/document-sync";
import { validateDocState, type DocParagraphNode, type DocState } from "@artiflow/domain/doc";
import { docOperationBases, parseDocSyncOutbox } from "@artiflow/domain/doc-sync";
import { buildAnchorMap, type DocAnchor, type DocDocumentOperation } from "@artiflow/domain/doc-operations";

import { createDocSyncAuthority, type DocSyncTransport } from "../apps/api/src/collab/doc-sync.ts";
import type {
  DocCommitInput,
  DocCommitOutcome,
  DocPersistenceStore,
  DocRequestRecord,
  DocStoredDraft,
} from "../apps/api/src/domain/documents/doc-persistence.ts";

const ARTIFACT = "artifact-1";
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (nodeId: string, value: string): DocParagraphNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: [{ type: "text", text: value }],
});

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const okState = (input: unknown): DocState => {
  const result = validateDocState(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const draftOf = (tabId: string, state: DocState, seq: number): DocStoredDraft => ({
  tabId,
  seq,
  formatVersion: 2,
  state,
  anchors: [] as DocAnchor[],
  anchorMap: buildAnchorMap([]),
});

const initialDraft = (): DocStoredDraft => draftOf("main", okState(rawState([paragraph(nodeIdOf(1), "base")])), 0);

const insertOperation = (baseSeq: number, nodeId: string, text: string, tabId = "main"): DocDocumentOperation => ({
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

const basesFor = (operations: readonly DocDocumentOperation[]) => {
  const derived = docOperationBases(operations);
  assert.equal(derived.ok, true);
  if (!derived.ok) throw new Error("unreachable");
  return derived.bases;
};

type Access = { exists: boolean; canWrite: boolean };

function fakeStore(initial: DocStoredDraft[], access: Record<string, Access> = {}) {
  const state = {
    drafts: new Map<string, DocStoredDraft>(initial.map((draft) => [draft.tabId, draft] as const)),
    requests: new Map<string, DocRequestRecord>(),
    commits: [] as DocCommitInput[],
    access: new Map<string, Access>(Object.entries(access)),
  };
  const store: DocPersistenceStore = {
    async readDocAccess({ authorId }) {
      return state.access.get(authorId) ?? { exists: true, canWrite: true };
    },
    async readDocRequest(requestKey) {
      return state.requests.get(requestKey) ?? null;
    },
    async readDocDrafts() {
      return { tabIds: [...state.drafts.keys()], drafts: [...state.drafts.values()] };
    },
    async commitDocBatch(input): Promise<DocCommitOutcome> {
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

const transport: DocSyncTransport = {
  userId: "user-1",
  authorKind: "person",
  surface: "web",
  sessionId: "session-1",
  incarnation: "incarnation-1",
};

const requestOf = (input: {
  requestKey: string;
  actor?: DocSyncRequest["actor"];
  operations: readonly DocDocumentOperation[];
  tabId?: string;
}): DocSyncRequest => ({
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
  const authority = createDocSyncAuthority({ store: fake.store, now: () => new Date("2026-12-20T10:00:00.000Z") });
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
  const authority = createDocSyncAuthority({ store: fake.store });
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
  const authority = createDocSyncAuthority({ store: fake.store });
  const request = requestOf({ requestKey: "sync:bases", operations: [insertOperation(0, nodeIdOf(2), "Nuevo")] });
  const wrongBases = { ...request, bases: [{ tabId: "main", seq: 4 }] };
  const result = await authority.applyRequest({ request: wrongBases, transport });
  assert.equal(result.status, "rejected");
  if (result.status === "rejected") assert.equal(result.reason, "bases_mismatch");
  assert.equal(fake.state.commits.length, 0);
});

test("doc v2 sync authority recovers applied work across a replaced incarnation only with current authorization", async () => {
  const fake = fakeStore([initialDraft()], { "user-1": { exists: true, canWrite: true } });
  const authority = createDocSyncAuthority({ store: fake.store });
  const operations = [insertOperation(0, nodeIdOf(2), "Nuevo")];
  const request = requestOf({ requestKey: "sync:applied", operations });
  const applied = await authority.applyRequest({ request, transport });
  assert.equal(applied.status, "applied");
  assert.equal(fake.state.drafts.get("main")?.seq, 1);

  const nextTransport: DocSyncTransport = { ...transport, incarnation: "incarnation-2" };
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
  const authority = createDocSyncAuthority({ store: fake.store });
  const operations = [insertOperation(0, nodeIdOf(2), "Offline")];
  const request = requestOf({ requestKey: "sync:offline", operations });
  const replacement: DocSyncTransport = { ...transport, incarnation: "incarnation-2" };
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

  const sessionReplacement: DocSyncTransport = { ...replacement, sessionId: "session-2" };
  const sessionConflict = await authority.applyRequest({
    request: requestOf({ requestKey: "sync:session", operations }),
    transport: sessionReplacement,
  });
  assert.equal(sessionConflict.status, "conflict");
  if (sessionConflict.status === "conflict") assert.equal(sessionConflict.reason, "session_replaced");
});

test("doc v2 sync authority serializes concurrent batches and exposes concurrent_edit as recoverable conflict", async () => {
  const fake = fakeStore([initialDraft()]);
  const authority = createDocSyncAuthority({ store: fake.store });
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
  const authority = createDocSyncAuthority({ store: fake.store });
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
  const authority = createDocSyncAuthority({ store: fake.store });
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
    operations: writeRequest.operations as readonly DocDocumentOperation[],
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
    operations: writeRequest.operations as readonly DocDocumentOperation[],
  });
  assert.equal(replayMissing.status, "rejected");
  if (replayMissing.status === "rejected") assert.equal(replayMissing.reason, "transport_scopes_required");

  const replayReadOnly = await authority.applyExternal({
    artifactId: ARTIFACT,
    tabId: "main",
    requestKey: writeRequest.requestKey,
    actor: { ...baseActor, scopes: ["artifacts:read"] },
    bases: writeRequest.bases,
    operations: writeRequest.operations as readonly DocDocumentOperation[],
  });
  assert.equal(replayReadOnly.status, "rejected");
  if (replayReadOnly.status === "rejected") assert.equal(replayReadOnly.reason, "insufficient_scope");

  const replayWrite = await authority.applyExternal({
    artifactId: ARTIFACT,
    tabId: "main",
    requestKey: writeRequest.requestKey,
    actor: { ...baseActor, scopes: ["artifacts:read", "artifacts:write"] },
    bases: writeRequest.bases,
    operations: writeRequest.operations as readonly DocDocumentOperation[],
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
  assert.deepEqual(parseDocSyncOutbox({ nope: true }), []);
  assert.deepEqual(parseDocSyncOutbox("broken"), []);
  const operations = [insertOperation(0, nodeIdOf(2), "Outbox")];
  const request = requestOf({ requestKey: "sync:outbox", operations });
  const entry = { request, createdAt: "2026-12-20T10:00:00.000Z", state: "pending" as const };
  assert.deepEqual(parseDocSyncOutbox([entry]), [entry]);
});
