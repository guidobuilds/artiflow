import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap, type DocTabOperation } from "@artiflow/domain/doc-operations";
import { createDocSyncAuthority } from "../apps/api/src/collab/doc-sync.ts";
import {
  createDocWriteTransport,
  wrapDocPersistenceMetadata,
} from "../apps/api/src/domain/documents/doc-tool-transport.ts";
import {
  persistDocDocumentBatch,
  type DocCommitInput,
  type DocCommitOutcome,
  type DocPersistenceStore,
  type DocRequestRecord,
  type DocStoredDraft,
} from "../apps/api/src/domain/documents/doc-persistence.ts";
import type { DocumentStore, TabRecord } from "../apps/api/src/domain/documents/service.ts";
import {
  readGeneration,
  startGeneration,
  updateGeneration,
  type GenerationDocSupport,
} from "../apps/api/src/domain/generation/service.ts";
import { applyDocWithGeneration } from "../apps/api/src/domain/generation/doc-delivery.ts";
import { subtreeDigestOf } from "../apps/api/src/domain/generation/doc.ts";
import { generationFailure } from "../apps/api/src/domain/generation/model.ts";
import { readGenerationLiveSnapshot } from "../apps/api/src/domain/generation/live.ts";
import { MemoryGenerationStore, NOW, OWNER, createWorld } from "./generation-fakes.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
const writer = { userId: OWNER, scopes: ["artifacts:read", "artifacts:write"] };

type Access = { exists: boolean; canWrite: boolean; canRead: boolean; role: string; active: boolean };

function createDocWorld() {
  const artifacts = new Map<
    string,
    { ownerId: string; title: string; revisionCount: number; publishedSeq: number; currentRevisionId: string | null }
  >();
  const tabs = new Map<string, TabRecord[]>();
  const drafts = new Map<string, DocStoredDraft>();
  const requests = new Map<string, DocRequestRecord>();
  const logs: {
    artifactId: string;
    tabId: string;
    seq: number;
    baseSeq: number;
    authorId: string;
    authorKind: "person" | "agent";
    surface: "web" | "mcp" | "plugin" | "api";
    transactionId: string;
    sessionId: string;
    incarnation: string;
    payloadDigest: string;
    idempotencyKey: string;
    ops: unknown;
    result: string;
    createdAt: Date;
  }[] = [];
  const access = new Map<string, Access>([
    [OWNER, { exists: true, canWrite: true, canRead: true, role: "owner", active: true }],
  ]);
  const draftKey = (artifactId: string, tabId: string) => `${artifactId}\u0000${tabId}`;

  const store: DocPersistenceStore = {
    async readDocAccess({ artifactId, authorId }) {
      if (!artifacts.has(artifactId)) return { exists: false, canWrite: false, canRead: false };
      return access.get(authorId) ?? { exists: false, canWrite: false, canRead: false };
    },
    async readDocRequest(requestKey) {
      return requests.get(requestKey) ?? null;
    },
    async readDocDrafts({ artifactId }) {
      const list = [...drafts.entries()]
        .filter(([key]) => key.startsWith(`${artifactId}\u0000`))
        .map(([, value]) => value);
      return { tabIds: list.map((draft) => draft.tabId), drafts: list };
    },
    async commitDocBatch(input: DocCommitInput): Promise<DocCommitOutcome> {
      const existing = requests.get(input.requestKey);
      if (existing !== undefined) {
        return existing.artifactId === input.artifactId && existing.requestDigest === input.requestDigest
          ? { status: "replayed", record: existing }
          : { status: "payload_mismatch", record: existing };
      }
      const currentSeqs: Record<string, number> = {};
      for (const expected of input.expectedTabs) {
        const row = drafts.get(draftKey(input.artifactId, expected.tabId));
        if (row === undefined) return { status: "not_found" };
        currentSeqs[expected.tabId] = row.seq;
        if (row.seq !== expected.seq || row.formatVersion !== 2) return { status: "concurrent_edit", currentSeqs };
      }
      for (const entry of input.logs) {
        logs.push({
          artifactId: input.artifactId,
          tabId: entry.tabId,
          seq: entry.seq,
          baseSeq: entry.baseSeq,
          authorId: input.actor.authorId,
          authorKind: input.actor.authorKind,
          surface: input.actor.surface,
          transactionId: entry.transactionId,
          sessionId: input.actor.sessionId,
          incarnation: input.actor.incarnation,
          payloadDigest: entry.payloadDigest,
          idempotencyKey: entry.idempotencyKey,
          ops: entry.payload,
          result: "applied",
          createdAt: input.now,
        });
      }
      for (const tab of input.affectedTabs) {
        drafts.set(draftKey(input.artifactId, tab.tabId), {
          tabId: tab.tabId,
          seq: tab.seq,
          formatVersion: 2,
          state: tab.state,
          anchors: tab.anchors,
          anchorMap: tab.anchorMap,
          protectedNodes: [...(tab.protectedNodes ?? [])],
        });
      }
      const summary = input.summary;
      requests.set(input.requestKey, {
        requestKey: input.requestKey,
        artifactId: input.artifactId,
        requestDigest: input.requestDigest,
        authorId: input.actor.authorId,
        authorKind: input.actor.authorKind,
        surface: input.actor.surface,
        sessionId: input.actor.sessionId,
        incarnation: input.actor.incarnation,
        transactionIds: summary.transactionIds,
        result: summary,
        createdAt: input.now,
      });
      return { status: "committed" };
    },
    async readDocLog({ artifactId, tabId }) {
      return logs.filter((entry) => entry.artifactId === artifactId && (tabId === undefined || entry.tabId === tabId));
    },
  };
  const documents = {
    readArtifact: async (artifactId: string) => {
      const artifact = artifacts.get(artifactId);
      if (artifact === undefined) return null;
      return {
        artifactId,
        kind: "doc",
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.currentRevisionId,
        revisionCount: artifact.revisionCount,
        latestSnapshot: null,
      };
    },
    readTabs: async (artifactId: string) => tabs.get(artifactId) ?? [],
    readDraft: async (artifactId: string, tabId = "main") => {
      const draft = drafts.get(draftKey(artifactId, tabId));
      if (draft === undefined) return null;
      return {
        artifactId,
        tabId,
        seq: draft.seq,
        formatVersion: draft.formatVersion,
        state: draft.state,
        updatedByUserId: null,
        updatedAt: NOW,
      };
    },
  };
  const authority = createDocSyncAuthority({
    store: wrapDocPersistenceMetadata(store),
    now: () => NOW,
    log: () => undefined,
  });
  const transport = createDocWriteTransport({
    store,
    documents: documents as never,
    surface: "mcp",
    applyExternal: (external) => authority.applyExternal(external),
  });
  const artifactStore = memoryStore().store;
  const generationStore = new MemoryGenerationStore();
  const createArtifact: GenerationDocSupport["createArtifact"] = async (input) => {
    if (artifacts.has(input.artifactId)) return { ok: false, kind: "conflict", reason: "artifact_already_exists" };
    artifacts.set(input.artifactId, {
      ownerId: input.ownerId,
      title: input.title,
      revisionCount: 1,
      publishedSeq: 0,
      currentRevisionId: "rev-1",
    });
    tabs.set(input.artifactId, [
      {
        artifactId: input.artifactId,
        tabId: input.tabId,
        name: "Main",
        position: 0,
        publishedSeq: 0,
        currentRevisionId: "rev-1",
      },
    ]);
    drafts.set(draftKey(input.artifactId, input.tabId), {
      tabId: input.tabId,
      seq: 0,
      formatVersion: 2,
      state: input.state,
      anchors: [],
      anchorMap: buildAnchorMap([]),
      protectedNodes: [],
    });
    return { ok: true, value: { revisionId: "rev-1", revisionNumber: 1, storageKey: "fake/key", sizeBytes: 1 } };
  };
  const doc: GenerationDocSupport = { createArtifact, writeTransport: transport };
  const ports = {
    store: generationStore,
    documents: documents as unknown as DocumentStore,
    artifactStore,
    artifacts: {
      create: async () => ({ ok: false as const, kind: "error", reason: "unused" }),
      discard: async () => undefined,
    },
    doc,
    now: () => NOW,
    newId: () => randomUUID(),
  };
  const deliver = (input: {
    artifactId: string;
    baseSeq: number;
    idempotencyKey: string;
    ops: readonly unknown[];
    generation?: { sessionId: string; nextIntent?: { label: string; reservationId?: string } | null; close?: boolean };
    caller?: { userId: string; scopes: readonly string[] };
    transportOverride?: typeof transport;
  }) =>
    applyDocWithGeneration(
      { store: generationStore, documents, transport: input.transportOverride ?? transport, now: () => NOW },
      {
        artifactId: input.artifactId,
        tabId: "main",
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        ...(input.generation === undefined ? {} : { generation: input.generation }),
        caller: input.caller ?? writer,
      },
    );
  const live = (artifactId: string, publicView = false) =>
    readGenerationLiveSnapshot(ports as never, {
      artifactOwnerId: OWNER,
      artifactId,
      tabId: "main",
      publicView,
    });
  const humanApply = async (artifactId: string, operations: DocTabOperation[], key: string) => {
    const draft = drafts.get(draftKey(artifactId, "main"));
    assert.ok(draft, "draft exists");
    const applied = await persistDocDocumentBatch({
      store: wrapDocPersistenceMetadata(store),
      artifactId,
      requestKey: key,
      actor: {
        authorId: OWNER,
        authorKind: "person",
        surface: "web",
        sessionId: "web-session-1",
        incarnation: "web-incarnation-1",
        scopes: ["artifacts:read", "artifacts:write"],
      },
      operations: [{ kind: "tab_batch", tabId: "main", baseSeq: draft.seq, operations }],
      now: NOW,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
  };
  const draftOf = (artifactId: string): DocState => {
    const draft = drafts.get(draftKey(artifactId, "main"));
    assert.ok(draft, "draft exists");
    const validated = validateDocState(draft.state);
    assert.equal(validated.ok, true);
    if (!validated.ok) throw new Error("invalid draft");
    return validated.value;
  };
  const draftSeq = (artifactId: string): number => drafts.get(draftKey(artifactId, "main"))?.seq ?? -1;
  return {
    store,
    documents,
    authority,
    transport,
    generationStore,
    ports,
    artifacts,
    drafts,
    logs,
    access,
    deliver,
    live,
    humanApply,
    draftOf,
    draftSeq,
  };
}

const start = async (
  world: ReturnType<typeof createDocWorld>,
  outline: { label: string; type?: string; level?: number }[],
  key = "start-v2",
) => {
  const result = await startGeneration(world.ports as never, {
    ownerId: OWNER,
    idempotencyKey: key,
    kind: "doc",
    title: "Propuesta",
    outline,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("start failed");
  return result.value;
};

const ok = <T>(outcome: { ok: true; value: T } | { ok: false; refusal: unknown }): T => {
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) throw new Error("unreachable");
  return outcome.value;
};

test("v2 progressive start under the flag creates a real Doc with typed editable reservations and no pending in the shareable", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [
    { label: "Resumen" },
    { label: "Cronograma", type: "heading", level: 2 },
    { label: "Costos", type: "table" },
  ]);
  assert.equal(snapshot.formatVersion, 2);
  assert.equal(snapshot.kind, "doc");
  assert.equal(snapshot.reservations.length, 3);
  assert.equal(snapshot.reservations[0]?.type, undefined);
  assert.equal(snapshot.reservations[1]?.type, "heading");
  assert.equal(snapshot.reservations[1]?.level, 2);
  assert.equal(snapshot.reservations[2]?.type, "table");
  for (const reservation of snapshot.reservations) {
    assert.match(reservation.id, /^n_[0-9a-f]{32}$/);
    assert.match(reservation.guard ?? "", /^[0-9a-f]{64}$/);
  }
  const draft = world.draftOf(snapshot.artifactId);
  assert.equal(draft.formatVersion, 2);
  assert.equal(draft.doc.content.length, 4);
  assert.equal(draft.doc.content[0]?.type, "heading");
  assert.equal(draft.doc.content[1]?.type, "paragraph");
  assert.equal(draft.doc.content[2]?.type, "heading");
  assert.equal(draft.doc.content[3]?.type, "table");
  const shareable = await world.live(snapshot.artifactId);
  assert.equal(shareable.ok, true);
  if (!shareable.ok) return;
  assert.equal(shareable.value.shareable?.kind, "doc");
  const live = shareable.value.shareable;
  assert.ok(live !== null && live.kind === "doc" && live.formatVersion === 2 && "doc" in live);
  if (!live || live.kind !== "doc" || !("doc" in live)) return;
  assert.equal(
    live.doc.content.length,
    1,
    "the confirmed shareable carries only the title, never pending placeholders",
  );
  assert.equal(live.text.includes("[!pending]"), false);
  assert.equal(live.text.includes("Resumen"), false);
  assert.equal(world.artifacts.get(snapshot.artifactId)?.revisionCount, 1, "no revision was published");
});

test("v2 grouped deliveries advance the tree once per batch, keep order and never publish", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }]);
  const [a, b, c, d] = snapshot.reservations;
  assert.ok(a && b && c && d);
  const first = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 0,
      idempotencyKey: "deliver-a",
      ops: [{ op: "replace_markdown", node: { nodeId: a.id }, markdown: "Contenido A.\n" }],
      generation: { sessionId: snapshot.sessionId, nextIntent: { label: "Escribiendo B y C", reservationId: b.id } },
    }),
  );
  assert.equal(first.replayed, false);
  assert.equal(first.stored, true);
  assert.equal(first.seq, 1);
  assert.deepEqual(first.generation?.completedReservationIds, [a.id]);
  assert.deepEqual(first.generation?.remaining, [b.id, c.id, d.id]);
  const second = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: first.seq,
      idempotencyKey: "deliver-bc",
      ops: [
        { op: "replace_markdown", node: { nodeId: b.id }, markdown: "Contenido B.\n" },
        { op: "replace_markdown", node: { nodeId: c.id }, markdown: "Contenido C.\n" },
      ],
      generation: { sessionId: snapshot.sessionId, nextIntent: null },
    }),
  );
  assert.equal(second.seq, 2);
  assert.deepEqual(second.generation?.completedReservationIds, [b.id, c.id]);
  assert.deepEqual(second.generation?.remaining, [d.id]);
  const third = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: second.seq,
      idempotencyKey: "deliver-d-close",
      ops: [{ op: "replace_markdown", node: { nodeId: d.id }, markdown: "Contenido D.\n" }],
      generation: { sessionId: snapshot.sessionId, close: true },
    }),
  );
  assert.equal(third.seq, 3);
  assert.equal(third.generation?.status, "completed");
  assert.deepEqual(third.generation?.remaining, []);
  const draft = world.draftOf(snapshot.artifactId);
  const texts = draft.doc.content
    .map((node) => (node.type === "paragraph" ? (node.content?.[0] as { text?: string })?.text : ""))
    .filter((value): value is string => typeof value === "string" && value.length > 0);
  assert.deepEqual(texts, ["Contenido A.", "Contenido B.", "Contenido C.", "Contenido D."]);
  const before = world.artifacts.get(snapshot.artifactId);
  assert.equal(before?.revisionCount, 1);
  assert.equal(before?.publishedSeq, 0);
  const live = await world.live(snapshot.artifactId);
  assert.equal(live.ok, true);
  if (!live.ok) return;
  const shareable = live.value.shareable;
  assert.ok(shareable !== null && shareable.kind === "doc" && shareable.formatVersion === 2 && "doc" in shareable);
  if (!shareable || shareable.kind !== "doc" || !("doc" in shareable)) return;
  assert.equal(
    shareable.doc.content.some((node) => node.type === "heading" && node.attrs.level === 1),
    true,
  );
  assert.deepEqual(
    shareable.doc.content.map((node) => node.type),
    ["heading", "paragraph", "paragraph", "paragraph", "paragraph"],
  );
  assert.equal(shareable.text.includes("Contenido D."), true);
  assert.equal(shareable.text.includes("[!pending]"), false);
});

test("v2 typed reservations refuse a mismatched root type without writing", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "Sección", type: "heading", level: 2 }]);
  const section = snapshot.reservations[0];
  assert.ok(section);
  const refused = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 0,
    idempotencyKey: "wrong-type",
    ops: [{ op: "replace_markdown", node: { nodeId: section.id }, markdown: "Texto plano.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.refusal.error, "invalid_operation");
  assert.equal(refused.refusal.message, "reservation_type_mismatch");
  assert.equal(world.draftSeq(snapshot.artifactId), 0);
  const applied = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 0,
      idempotencyKey: "right-type",
      ops: [{ op: "replace_markdown", node: { nodeId: section.id }, markdown: "## Sección entregada\n" }],
      generation: { sessionId: snapshot.sessionId, close: true },
    }),
  );
  assert.equal(applied.seq, 1);
  assert.equal(world.draftOf(snapshot.artifactId).doc.content[1]?.type, "heading");
});

test("v2 withdrawal removes only the untouched placeholder and a late delivery is refused", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }, { label: "B" }]);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const withdrawn = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "withdraw-b",
    callerScopes: writer.scopes,
    mutation: { kind: "withdraw", reservationIds: [b.id] },
  });
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  if (!withdrawn.ok) return;
  assert.deepEqual(withdrawn.value.reservationsWithdrawn, [b.id]);
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  assert.equal(world.draftOf(snapshot.artifactId).doc.content.length, 2, "title and A remain");
  const late = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 1,
    idempotencyKey: "late-b",
    ops: [{ op: "replace_markdown", node: { nodeId: b.id }, markdown: "Tarde.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(late.ok, false);
  if (late.ok) return;
  assert.equal(late.refusal.error, "invalid_operation");
  assert.match(String(late.refusal.message), /reservation_withdrawn|reservation_unavailable|node_not_found/);
});

test("v2 human edits are preserved through reconciliation and late delivery conflicts", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "Resumen" }, { label: "Riesgos" }]);
  const [summary, risks] = snapshot.reservations;
  assert.ok(summary && risks);
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: summary.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: summary.id },
          content: [{ type: "text", text: "Escrito por la persona." }],
        },
      },
    ],
    "human-summary",
  );
  const reconciled = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(reconciled.ok, true, JSON.stringify(reconciled));
  if (!reconciled.ok) return;
  assert.equal(reconciled.value.reservations.find((entry) => entry.id === summary.id)?.state, "withdrawn");
  const late = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 1,
    idempotencyKey: "late-summary",
    ops: [{ op: "replace_markdown", node: { nodeId: summary.id }, markdown: "Sobrescritura.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(late.ok, false);
  if (late.ok) return;
  assert.equal(late.refusal.error, "invalid_operation");
  assert.deepEqual(late.refusal.unavailable, [{ reservationId: summary.id, reason: "withdrawn" }]);
  const draft = world.draftOf(snapshot.artifactId);
  const text = JSON.stringify(draft);
  assert.equal(text.includes("Escrito por la persona."), true);
  assert.equal(text.includes("Sobrescritura."), false);
  const deliveredRisk = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 1,
      idempotencyKey: "deliver-risks",
      ops: [{ op: "replace_markdown", node: { nodeId: risks.id }, markdown: "Riesgo entregado.\n" }],
      generation: { sessionId: snapshot.sessionId, close: true },
    }),
  );
  assert.equal(deliveredRisk.seq, 2);
  const live = await world.live(snapshot.artifactId);
  assert.equal(live.ok, true);
  if (!live.ok) return;
  const shareable = live.value.shareable;
  assert.ok(shareable !== null && shareable.kind === "doc" && shareable.formatVersion === 2);
  if (shareable === null || shareable.kind !== "doc") return;
  assert.equal(shareable.text.includes("Escrito por la persona."), true);
  assert.equal(shareable.text.includes("Riesgo entregado."), true);
});

test("v2 undo restored placeholder revives a withdrawn reservation and never revives a completed one", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "Resumen" }, { label: "Riesgos" }], "start-revive");
  const [summary, risks] = snapshot.reservations;
  assert.ok(summary && risks);
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: summary.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: summary.id },
          content: [{ type: "text", text: "Escrito por la persona." }],
        },
      },
    ],
    "human-edit-summary",
  );
  const withdrawn = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  if (!withdrawn.ok) return;
  assert.equal(withdrawn.value.reservations.find((entry) => entry.id === summary.id)?.state, "withdrawn");
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: summary.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: summary.id },
          content: [
            { type: "text", text: "[!pending] Res" },
            { type: "text", text: "umen" },
          ],
        },
      },
    ],
    "human-undo-summary",
  );
  const revived = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(revived.ok, true, JSON.stringify(revived));
  if (!revived.ok) return;
  assert.equal(revived.value.reservations.find((entry) => entry.id === summary.id)?.state, "pending");
  assert.equal(revived.value.progressSeq, withdrawn.value.progressSeq + 1);
  const live = await world.live(snapshot.artifactId);
  assert.equal(live.ok, true);
  if (!live.ok) return;
  const shareable = live.value.shareable;
  assert.ok(shareable !== null && shareable.kind === "doc" && shareable.formatVersion === 2);
  if (shareable === null || shareable.kind !== "doc") return;
  assert.equal(
    JSON.stringify(shareable).includes("Resumen"),
    false,
    "revived placeholder stays out of the reader view",
  );
  const late = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: world.draftSeq(snapshot.artifactId),
      idempotencyKey: "deliver-revived",
      ops: [{ op: "replace_markdown", node: { nodeId: summary.id }, markdown: "Entrega tardia.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.notEqual(late, undefined);
  assert.equal(JSON.stringify(world.draftOf(snapshot.artifactId)).includes("Entrega tardia."), true);
  const completedRead = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(completedRead.ok, true, JSON.stringify(completedRead));
  if (!completedRead.ok) return;
  assert.equal(completedRead.value.reservations.find((entry) => entry.id === summary.id)?.state, "completed");
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: summary.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: summary.id },
          content: [{ type: "text", text: "[!pending] Resumen" }],
        },
      },
    ],
    "human-rewrite-completed",
  );
  const afterRewrite = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(afterRewrite.ok, true, JSON.stringify(afterRewrite));
  if (!afterRewrite.ok) return;
  assert.equal(afterRewrite.value.reservations.find((entry) => entry.id === summary.id)?.state, "completed");
  assert.equal(afterRewrite.value.progressSeq, completedRead.value.progressSeq);
});

test("v2 immediate delivery reconciles an undo-restored placeholder without a session read", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "Resumen" }, { label: "Riesgos" }], "start-immediate");
  const [summary, risks] = snapshot.reservations;
  assert.ok(summary && risks);
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: summary.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: summary.id },
          content: [{ type: "text", text: "Escrito por la persona." }],
        },
      },
    ],
    "human-edit-immediate",
  );
  const withdrawn = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  if (!withdrawn.ok) return;
  assert.equal(withdrawn.value.reservations.find((entry) => entry.id === summary.id)?.state, "withdrawn");
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: summary.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: summary.id },
          content: [
            { type: "text", text: "[!pending] Res" },
            { type: "text", text: "umen" },
          ],
        },
      },
    ],
    "human-undo-immediate",
  );
  assert.equal(subtreeDigestOf(world.draftOf(snapshot.artifactId), summary.id), summary.guard);
  const delivered = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: world.draftSeq(snapshot.artifactId),
      idempotencyKey: "deliver-immediate",
      ops: [{ op: "replace_markdown", node: { nodeId: summary.id }, markdown: "Entrega inmediata.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.equal(delivered.replayed, false);
  const generation = delivered.generation as unknown as {
    progressSeq: number;
    reservations: readonly { id: string; label: string; state: string; guard?: string }[];
    remaining: readonly string[];
  };
  assert.equal(generation.progressSeq, withdrawn.value.progressSeq + 2);
  const deliveredRow = generation.reservations.find((entry) => entry.id === summary.id);
  assert.equal(deliveredRow?.state, "completed");
  assert.equal(deliveredRow?.label, summary.label);
  assert.equal(deliveredRow?.guard, summary.guard);
  assert.deepEqual(generation.remaining, [risks.id]);
  const draft = world.draftOf(snapshot.artifactId);
  assert.equal(JSON.stringify(draft).includes("Entrega inmediata."), true);
  assert.equal(JSON.stringify(draft).includes("[!pending] Resumen"), false);
  assert.equal(JSON.stringify(draft).includes("Escrito por la persona."), false);
  const live = await world.live(snapshot.artifactId);
  assert.equal(live.ok, true, JSON.stringify(live));
  if (!live.ok) return;
  assert.equal(JSON.stringify(live.value.shareable).includes("Entrega inmediata."), true);
  assert.equal(JSON.stringify(live.value.shareable).includes("[!pending]"), false);
  assert.equal(JSON.stringify(live.value.shareable).includes("Resumen"), false);
  const replay = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: world.draftSeq(snapshot.artifactId),
      idempotencyKey: "deliver-immediate",
      ops: [{ op: "replace_markdown", node: { nodeId: summary.id }, markdown: "Entrega inmediata.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, delivered.seq);
  assert.equal((replay.generation as { progressSeq: number }).progressSeq, generation.progressSeq);
  const deliveredSeq = delivered.seq as number;
  assert.equal(world.draftSeq(snapshot.artifactId), deliveredSeq);
  const repeated = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: deliveredSeq,
    idempotencyKey: "deliver-immediate-again",
    ops: [{ op: "replace_markdown", node: { nodeId: summary.id }, markdown: "Otra entrega.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(repeated.ok, false);
  if (repeated.ok) return;
  assert.equal(repeated.refusal.error, "invalid_operation");
  assert.deepEqual(repeated.refusal.unavailable, [{ reservationId: summary.id, reason: "already_delivered" }]);
  assert.equal(JSON.stringify(world.draftOf(snapshot.artifactId)).includes("Otra entrega."), false);
});

test("v2 delivery reconciliation keeps explicit withdrawal, completed content and human edits protected", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }, { label: "B" }, { label: "C" }], "start-protected");
  const [a, b, c] = snapshot.reservations;
  assert.ok(a && b && c);
  const explicit = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "withdraw-explicit-b",
    callerScopes: writer.scopes,
    mutation: { kind: "withdraw", reservationIds: [b.id] },
  });
  assert.equal(explicit.ok, true, JSON.stringify(explicit));
  if (!explicit.ok) return;
  const restoredExplicit = {
    type: "paragraph" as const,
    attrs: { nodeId: b.id },
    content: [{ type: "text" as const, text: "[!pending] B" }],
  };
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "insert_nodes",
        parent: "doc",
        index: world.draftOf(snapshot.artifactId).doc.content.length,
        nodes: [restoredExplicit],
      },
    ],
    "human-restore-explicit-b",
  );
  assert.equal(subtreeDigestOf(world.draftOf(snapshot.artifactId), b.id), b.guard);
  const explicitRead = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(explicitRead.ok, true, JSON.stringify(explicitRead));
  if (!explicitRead.ok) return;
  assert.equal(explicitRead.value.reservations.find((entry) => entry.id === b.id)?.state, "withdrawn");
  assert.equal(explicitRead.value.progressSeq, explicit.value.snapshot.progressSeq);
  const explicitDelivery = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: world.draftSeq(snapshot.artifactId),
    idempotencyKey: "deliver-explicit-b",
    ops: [{ op: "replace_markdown", node: { nodeId: b.id }, markdown: "No debe entrar.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(explicitDelivery.ok, false);
  if (explicitDelivery.ok) return;
  assert.deepEqual(explicitDelivery.refusal.unavailable, [{ reservationId: b.id, reason: "withdrawn" }]);
  assert.equal(JSON.stringify(world.draftOf(snapshot.artifactId)).includes("No debe entrar."), false);
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: c.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: c.id },
          content: [{ type: "text", text: "Humano C." }],
        },
      },
    ],
    "human-edit-c",
  );
  const progressBeforeC = explicitRead.value.progressSeq;
  const humanDelivery = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: world.draftSeq(snapshot.artifactId),
    idempotencyKey: "deliver-human-c",
    ops: [{ op: "replace_markdown", node: { nodeId: c.id }, markdown: "Sobrescribe C.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(humanDelivery.ok, false);
  if (humanDelivery.ok) return;
  assert.equal(humanDelivery.refusal.error, "invalid_operation");
  assert.deepEqual(humanDelivery.refusal.unavailable, [{ reservationId: c.id, reason: "withdrawn" }]);
  assert.equal((humanDelivery.refusal.generation as { progressSeq: number }).progressSeq, progressBeforeC + 1);
  assert.equal(JSON.stringify(world.draftOf(snapshot.artifactId)).includes("Humano C."), true);
  assert.equal(JSON.stringify(world.draftOf(snapshot.artifactId)).includes("Sobrescribe C."), false);
  const deliveredA = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: world.draftSeq(snapshot.artifactId),
      idempotencyKey: "deliver-a-protected",
      ops: [{ op: "replace_markdown", node: { nodeId: a.id }, markdown: "Entrega A.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  const progressAfterA = (deliveredA.generation as { progressSeq: number }).progressSeq;
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: a.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: a.id },
          content: [{ type: "text", text: "[!pending] A" }],
        },
      },
    ],
    "human-rewrite-completed-a",
  );
  assert.equal(subtreeDigestOf(world.draftOf(snapshot.artifactId), a.id), a.guard);
  const completedDelivery = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: world.draftSeq(snapshot.artifactId),
    idempotencyKey: "deliver-completed-a",
    ops: [{ op: "replace_markdown", node: { nodeId: a.id }, markdown: "No revive A.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(completedDelivery.ok, false);
  if (completedDelivery.ok) return;
  assert.deepEqual(completedDelivery.refusal.unavailable, [{ reservationId: a.id, reason: "already_delivered" }]);
  assert.equal(JSON.stringify(world.draftOf(snapshot.artifactId)).includes("No revive A."), false);
  assert.equal(JSON.stringify(world.draftOf(snapshot.artifactId)).includes("[!pending] A"), true);
  const completedRead = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(completedRead.ok, true, JSON.stringify(completedRead));
  if (!completedRead.ok) return;
  assert.equal(completedRead.value.reservations.find((entry) => entry.id === a.id)?.state, "completed");
  assert.equal(completedRead.value.progressSeq, progressAfterA);
});

test("v2 delivery reconciliation retries a progress race, keeps authorization and replays without side effects", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "Resumen" }], "start-race");
  const reservation = snapshot.reservations[0];
  assert.ok(reservation);
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: reservation.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: reservation.id },
          content: [{ type: "text", text: "Humano." }],
        },
      },
    ],
    "human-edit-race",
  );
  const withdrawn = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  if (!withdrawn.ok) return;
  await world.humanApply(
    snapshot.artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: reservation.id },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: reservation.id },
          content: [
            { type: "text", text: "[!pending] Res" },
            { type: "text", text: "umen" },
          ],
        },
      },
    ],
    "human-undo-race",
  );
  const noScope = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: world.draftSeq(snapshot.artifactId),
    idempotencyKey: "no-scope-race",
    ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "Sin permiso.\n" }],
    generation: { sessionId: snapshot.sessionId },
    caller: { userId: OWNER, scopes: ["artifacts:read"] },
  });
  assert.equal(noScope.ok, false);
  if (noScope.ok) return;
  assert.equal(noScope.refusal.error, "forbidden");
  const unchanged = await world.generationStore.readSession({
    lookup: { sessionId: snapshot.sessionId },
    ownerId: OWNER,
  });
  assert.equal(unchanged?.reservations.find((entry) => entry.id === reservation.id)?.state, "withdrawn");
  assert.equal(unchanged?.progressSeq, withdrawn.value.progressSeq);
  const original = world.generationStore.mutateSession.bind(world.generationStore);
  let injected = 0;
  world.generationStore.mutateSession = async (input) => {
    if (injected === 0 && input.expectedProgressSeq !== undefined) {
      injected += 1;
      const advanced = await original({
        sessionId: input.sessionId,
        ownerId: input.ownerId,
        mutate: (current) => ({
          kind: "write" as const,
          session: {
            ...current,
            activity: "idle" as const,
            progressSeq: current.progressSeq + 1,
            updatedAt: NOW,
          },
        }),
      });
      assert.equal(advanced.outcome, "written");
      return {
        outcome: "refused",
        failure: generationFailure("conflict", "progress_seq_mismatch", {
          retryable: true,
          currentProgressSeq: advanced.session.progressSeq,
        }),
      };
    }
    return original(input);
  };
  const raceBaseSeq = world.draftSeq(snapshot.artifactId);
  const raceDelivery = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: raceBaseSeq,
      idempotencyKey: "deliver-race",
      ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "Entrega tras carrera.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.equal(injected, 1);
  assert.equal((raceDelivery.generation as { progressSeq: number }).progressSeq, withdrawn.value.progressSeq + 3);
  assert.equal(world.draftSeq(snapshot.artifactId), raceBaseSeq + 1);
  const replay = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: world.draftSeq(snapshot.artifactId),
      idempotencyKey: "deliver-race",
      ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "Entrega tras carrera.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.equal(replay.replayed, true);
  assert.equal(injected, 1);
  assert.equal(
    (replay.generation as { progressSeq: number }).progressSeq,
    (raceDelivery.generation as { progressSeq: number }).progressSeq,
  );
  assert.equal(world.draftSeq(snapshot.artifactId), raceBaseSeq + 1);
});

test("v2 delivery conflict refuses atomically and replay is idempotent with payload mismatch detection", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }]);
  const reservation = snapshot.reservations[0];
  assert.ok(reservation);
  const stale = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 1,
    idempotencyKey: "stale-1",
    ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "A.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.refusal.error, "concurrent_edit");
  assert.equal(stale.refusal.currentSeq, 0);
  assert.equal(world.draftSeq(snapshot.artifactId), 0);
  const applied = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 0,
      idempotencyKey: "deliver-once",
      ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "Una vez.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.equal(applied.replayed, false);
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  const replay = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 0,
      idempotencyKey: "deliver-once",
      ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "Una vez.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.equal(replay.replayed, true);
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  const mismatch = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 0,
    idempotencyKey: "deliver-once",
    ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "Otra cosa.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(mismatch.ok, false);
  if (mismatch.ok) return;
  assert.equal(mismatch.refusal.error, "invalid_operation");
  assert.equal(mismatch.refusal.message, "request_payload_mismatch");
  const duplicate = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 1,
    idempotencyKey: "duplicate-op",
    ops: [
      { op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "Dos.\n" },
      { op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "Dos.\n" },
    ],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(duplicate.ok, false);
  if (duplicate.ok) return;
  assert.equal(duplicate.refusal.message, "duplicate_reservation");
});

test("v2 delivery recovers after a crash between document commit and projection without duplicating content", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }, { label: "B" }]);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  world.generationStore.failRecordBatch = new Error("crash before projection record");
  const crashed = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 0,
    idempotencyKey: "recover-a",
    ops: [{ op: "replace_markdown", node: { nodeId: a.id }, markdown: "Contenido A.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(crashed.ok, false);
  if (crashed.ok) return;
  assert.equal(crashed.refusal.message, "batch_recovery_in_progress");
  assert.equal(world.draftSeq(snapshot.artifactId), 1, "the document committed before the crash");
  const recovered = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 0,
      idempotencyKey: "recover-a",
      ops: [{ op: "replace_markdown", node: { nodeId: a.id }, markdown: "Contenido A.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.seq, 1, "the retry replayed the document commit instead of adding a second sequence");
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  const contentMatches = JSON.stringify(world.draftOf(snapshot.artifactId)).match(/Contenido A\./g) ?? [];
  assert.equal(contentMatches.length, 1);
  const session = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
  });
  assert.equal(session.ok, true);
  if (!session.ok) return;
  assert.equal(session.value.reservations.find((entry) => entry.id === a.id)?.state, "completed");
  assert.equal(session.value.reservations.find((entry) => entry.id === b.id)?.state, "pending");
});

test("v2 delivery recovers after a crash between content record and session projection", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }]);
  const reservation = snapshot.reservations[0];
  assert.ok(reservation);
  world.generationStore.failMutateSession = new Error("crash before session update");
  const crashed = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 0,
    idempotencyKey: "recover-mutate",
    ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "A recuperada.\n" }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal(crashed.ok, false);
  if (crashed.ok) return;
  assert.equal(crashed.refusal.message, "generation_session_persist_failed");
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  const recovered = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 0,
      idempotencyKey: "recover-mutate",
      ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "A recuperada.\n" }],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.seq, 1);
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  assert.equal((JSON.stringify(world.draftOf(snapshot.artifactId)).match(/A recuperada\./g) ?? []).length, 1);
});

test("v2 close withdraws pending reservations and never leaks pending labels or private notes publicly", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "SECRETO-PENDIENTE-UNO" }, { label: "SECRETO-PENDIENTE-DOS" }]);
  const [first, second] = snapshot.reservations;
  assert.ok(first && second);
  const updated = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "intent-secret",
    callerScopes: writer.scopes,
    mutation: { kind: "intent", intent: { label: "NOTA-PRIVADA-ACTIVA", reservationId: second.id } },
  });
  assert.equal(updated.ok, true);
  const closed = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 0,
      idempotencyKey: "close-with-pending",
      ops: [{ op: "replace_markdown", node: { nodeId: first.id }, markdown: "Entregado.\n" }],
      generation: { sessionId: snapshot.sessionId, close: true },
    }),
  );
  assert.equal(closed.generation?.status, "completed");
  assert.equal(closed.generation?.currentIntent, null);
  assert.deepEqual(closed.generation?.remaining, []);
  const reservations = closed.generation?.reservations as { id: string; state: string }[];
  assert.equal(reservations.find((entry) => entry.id === first.id)?.state, "completed");
  assert.equal(reservations.find((entry) => entry.id === second.id)?.state, "withdrawn");
  const draftText = JSON.stringify(world.draftOf(snapshot.artifactId));
  assert.equal(draftText.includes("Entregado."), true);
  assert.equal(draftText.includes("SECRETO-PENDIENTE-DOS"), false, "pending placeholder was cleaned on close");
  const ownerSnapshot = await world.live(snapshot.artifactId, false);
  assert.equal(ownerSnapshot.ok, true);
  if (!ownerSnapshot.ok) return;
  const ownerPublicJson = JSON.stringify(ownerSnapshot.value.shareable);
  assert.equal(ownerPublicJson.includes("SECRETO-PENDIENTE"), false);
  assert.equal(ownerPublicJson.includes("NOTA-PRIVADA"), false);
  const publicSnapshot = await world.live(snapshot.artifactId, true);
  assert.equal(publicSnapshot.ok, true);
  if (!publicSnapshot.ok) return;
  const publicJson = JSON.stringify(publicSnapshot.value);
  assert.equal(publicJson.includes("SECRETO-PENDIENTE"), false);
  assert.equal(publicJson.includes("NOTA-PRIVADA"), false);
  assert.equal(publicSnapshot.value.generation?.currentIntent, null);
  assert.deepEqual(publicSnapshot.value.generation?.reservations, []);
});

test("v2 append grows typed reservations through the authorized transport and replays idempotently", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }]);
  const appended1 = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "append-1",
    callerScopes: writer.scopes,
    mutation: { kind: "append", reservations: [{ label: "B", type: "heading", level: 2 }, { label: "C" }] },
  });
  assert.equal(appended1.ok, true, JSON.stringify(appended1));
  if (!appended1.ok) return;
  assert.equal(appended1.value.reservationsAdded.length, 2);
  assert.equal(appended1.value.replayed, false);
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  assert.equal(world.draftOf(snapshot.artifactId).doc.content.length, 4);
  const replay = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "append-1",
    callerScopes: writer.scopes,
    mutation: { kind: "append", reservations: [{ label: "B", type: "heading", level: 2 }, { label: "C" }] },
  });
  assert.equal(replay.ok, true, JSON.stringify(replay));
  if (!replay.ok) return;
  assert.equal(replay.value.replayed, true);
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  assert.equal(world.draftOf(snapshot.artifactId).doc.content.length, 4);
  const delivered = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 1,
      idempotencyKey: "deliver-appended",
      ops: [
        {
          op: "replace_markdown",
          node: { nodeId: appended1.value.reservationsAdded[0]!.id },
          markdown: "## B entregada\n",
        },
      ],
      generation: { sessionId: snapshot.sessionId },
    }),
  );
  assert.equal(delivered.seq, 2);
});

test("v2 delivery enforces B6 permissions and scopes without opening another write path", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }]);
  const reservation = snapshot.reservations[0];
  assert.ok(reservation);
  const ops = [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "A.\n" }];
  const noScope = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 0,
    idempotencyKey: "no-scope",
    ops,
    generation: { sessionId: snapshot.sessionId },
    caller: { userId: OWNER, scopes: ["artifacts:read"] },
  });
  assert.equal(noScope.ok, false);
  if (noScope.ok) return;
  assert.equal(noScope.refusal.error, "forbidden");
  assert.equal(world.draftSeq(snapshot.artifactId), 0);
  world.access.set("editor-1", { exists: true, canWrite: true, canRead: true, role: "editor", active: true });
  world.access.set("reader-1", { exists: true, canWrite: false, canRead: true, role: "reader", active: true });
  const reader = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 0,
    idempotencyKey: "reader-write",
    ops,
    generation: { sessionId: snapshot.sessionId },
    caller: { userId: "reader-1", scopes: ["artifacts:read", "artifacts:write"] },
  });
  assert.equal(reader.ok, false);
  if (reader.ok) return;
  assert.equal(reader.refusal.error, "forbidden");
  const editor = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 0,
    idempotencyKey: "editor-write",
    ops,
    generation: { sessionId: snapshot.sessionId },
    caller: { userId: "editor-1", scopes: ["artifacts:read", "artifacts:write"] },
  });
  assert.equal(editor.ok, true, JSON.stringify(editor));
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
});

test("v2 document_apply without generation block refuses while a session is active and works after close", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }]);
  const reservation = snapshot.reservations[0];
  assert.ok(reservation);
  const missing = await world.deliver({
    artifactId: snapshot.artifactId,
    baseSeq: 0,
    idempotencyKey: "no-generation-block",
    ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "A.\n" }],
  });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.equal(missing.refusal.error, "generation_session_required");
  const closed = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: 0,
      idempotencyKey: "close-it",
      ops: [{ op: "replace_markdown", node: { nodeId: reservation.id }, markdown: "A.\n" }],
      generation: { sessionId: snapshot.sessionId, close: true },
    }),
  );
  const historical = ok(
    await world.deliver({
      artifactId: snapshot.artifactId,
      baseSeq: closed.seq ?? closed.tabs[0]?.seq ?? 0,
      idempotencyKey: "historical-edit",
      ops: [
        {
          op: "replace_node",
          node: { nodeId: reservation.id },
          replacement: {
            type: "paragraph",
            attrs: { nodeId: reservation.id },
            content: [{ type: "text", text: "Editado después." }],
          },
        },
      ],
    }),
  );
  assert.equal(historical.replayed, false);
  assert.equal(historical.tabs[0]?.seq, 2);
  assert.equal(JSON.stringify(world.draftOf(snapshot.artifactId)).includes("Editado después."), true);
});

test("v2 explicit complete withdraws pending placeholders, cleans the draft and replays idempotently", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "PENDIENTE-UNO" }, { label: "PENDIENTE-DOS" }]);
  const completed = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "complete-v2",
    callerScopes: writer.scopes,
    mutation: { kind: "complete" },
  });
  assert.equal(completed.ok, true, JSON.stringify(completed));
  if (!completed.ok) return;
  assert.equal(completed.value.snapshot.status, "completed");
  assert.equal(
    completed.value.snapshot.reservations.every((entry) => entry.state === "withdrawn"),
    true,
  );
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  const draftText = JSON.stringify(world.draftOf(snapshot.artifactId));
  assert.equal(draftText.includes("PENDIENTE-UNO"), false);
  assert.equal(draftText.includes("PENDIENTE-DOS"), false);
  const replay = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "complete-v2",
    callerScopes: writer.scopes,
    mutation: { kind: "complete" },
  });
  assert.equal(replay.ok, true, JSON.stringify(replay));
  if (!replay.ok) return;
  assert.equal(replay.value.replayed, true);
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  const live = await world.live(snapshot.artifactId, true);
  assert.equal(live.ok, true);
  if (!live.ok) return;
  assert.equal(JSON.stringify(live.value).includes("PENDIENTE"), false);
});

test("v2 append recovers after a crash between the placeholder commit and the session projection", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "A" }]);
  world.generationStore.failMutateSession = new Error("crash after append placeholder commit");
  const crashed = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "append-recover",
    callerScopes: writer.scopes,
    mutation: { kind: "append", reservations: [{ label: "B", type: "heading", level: 2 }] },
  });
  assert.equal(crashed.ok, false);
  assert.equal(world.draftSeq(snapshot.artifactId), 1);
  assert.equal(world.draftOf(snapshot.artifactId).doc.content.length, 3);
  const recovered = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "append-recover",
    callerScopes: writer.scopes,
    mutation: { kind: "append", reservations: [{ label: "B", type: "heading", level: 2 }] },
  });
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  if (!recovered.ok) return;
  assert.equal(recovered.value.reservationsAdded.length, 1);
  assert.equal(world.draftSeq(snapshot.artifactId), 1, "the retry did not append a duplicate placeholder");
  assert.equal(world.draftOf(snapshot.artifactId).doc.content.length, 3);
  assert.equal((JSON.stringify(world.draftOf(snapshot.artifactId)).match(/B/g)?.length ?? 0) >= 1, true);
});


test("starting without kind defaults to a structured Doc and omitting outline keeps the title", async () => {
  const world = createDocWorld();
  const started = await startGeneration(world.ports as never, {
    ownerId: OWNER,
    idempotencyKey: "default-kind",
    title: "Default Doc",
  });
  assert.equal(started.ok, true, JSON.stringify(started));
  if (!started.ok) return;
  assert.equal(started.value.kind, "doc");
  assert.equal(started.value.reservations.length, 0);
  const draft = world.draftOf(started.value.artifactId);
  assert.equal(draft.formatVersion, 2);
  const heading = draft.doc.content.find((node) => node.type === "heading");
  assert.ok(heading, "the default Doc starts from its title heading");
});

test("session lifecycle updates stay idempotent, validate intent targets and refuse closed transitions", async () => {
  const world = createDocWorld();
  const snapshot = await start(world, [{ label: "Uno" }]);
  const reservation = snapshot.reservations[0];
  assert.ok(reservation);
  const first = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "activity-1",
    callerScopes: writer.scopes,
    mutation: { kind: "activity", activity: "working" },
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  const replay = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "activity-1",
    callerScopes: writer.scopes,
    mutation: { kind: "activity", activity: "working" },
  });
  assert.equal(replay.ok, true);
  if (replay.ok) assert.equal(replay.value.replayed, true);
  const badIntent = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "intent-bad",
    callerScopes: writer.scopes,
    mutation: { kind: "intent", intent: { label: "x", reservationId: "n_" + "0".repeat(32) } },
  });
  assert.equal(badIntent.ok, false);
  const intent = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { artifactId: snapshot.artifactId },
    idempotencyKey: "intent-ok",
    callerScopes: writer.scopes,
    mutation: { kind: "intent", intent: { label: "Escribiendo", reservationId: reservation.id } },
  });
  assert.equal(intent.ok, true, JSON.stringify(intent));
  if (intent.ok) assert.equal(intent.value.snapshot.currentIntent?.reservationId, reservation.id);
  const cancelled = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "cancel-1",
    callerScopes: writer.scopes,
    mutation: { kind: "cancel" },
  });
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  if (cancelled.ok) assert.equal(cancelled.value.snapshot.status, "cancelled");
  const afterClose = await updateGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "resume-closed",
    callerScopes: writer.scopes,
    mutation: { kind: "resume" },
  });
  assert.equal(afterClose.ok, false);
  const missing = await readGeneration(world.ports as never, {
    ownerId: OWNER,
    target: { sessionId: "missing-session" },
  });
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok ? missing.kind : null, "not_found");
});
