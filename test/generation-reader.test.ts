import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import {
  AGENT_ID,
  DASHBOARD_ORIGIN,
  HUMAN_ID,
  MAIN,
  NOW,
  OWNER_ID,
  SEED_TEXT,
  createGenerationWorld,
  decodeUtf8,
  docRowOf,
  queuedDatabase,
  revisionRowOf,
  scenePortsOf,
  sceneTextsOf,
  seedSceneOf,
  sessionFor,
  type GenerationWorld,
} from "./generation-harness.ts";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
import { createSceneApp } from "../apps/api/src/routes/scene.ts";
import { createSuggestionsApp } from "../apps/api/src/routes/suggestions.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { createSceneUseCase } from "../apps/api/src/domain/scene/use-case.ts";
import {
  applyOperations,
  applyOperationsAndFreeze,
  openDraft,
  textAt,
  FREEZE_OPERATION_THRESHOLD,
  type ApplyOperationsAndFreezeInput,
} from "../apps/api/src/domain/documents/service.ts";
import { deliverGenerationDocument } from "../apps/api/src/domain/generation/delivery.ts";
import { startGeneration } from "../apps/api/src/domain/generation/service.ts";
import {
  createWorld as createDeliveryWorld,
  NOW as DELIVERY_NOW,
  OWNER as DELIVERY_OWNER,
} from "./generation-fakes.ts";
import type { SceneOperation } from "@artiflow/domain/scene-operations";

const humanWrite = {
  authorKind: "person",
  authorId: HUMAN_ID,
} as const;
const agentApplyOnCanvas = async (
  world: GenerationWorld,
  input: { baseSeq: number; idempotencyKey: string; ops: SceneOperation[] },
) => {
  const useCase = createSceneUseCase(scenePortsOf(world));
  return useCase.sceneApply({
    artifactId: world.artifactId,
    ownerId: world.ownerId,
    authorKind: "agent",
    authorId: AGENT_ID,
    baseSeq: input.baseSeq,
    idempotencyKey: input.idempotencyKey,
    ops: input.ops,
  });
};

const agentWrite = {
  authorKind: "agent",
  authorId: AGENT_ID,
} as const;

const agentApply = async (
  world: GenerationWorld,
  input: { baseSeq: number; idempotencyKey: string; ops: ApplyOperationsAndFreezeInput["ops"] },
) =>
  applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...agentWrite,
    baseSeq: input.baseSeq,
    idempotencyKey: input.idempotencyKey,
    ops: input.ops,
    now: NOW,
  });

const editingAppOf = (world: GenerationWorld, access = "owner", followUps: (() => unknown[])[] = []) =>
  createEditingApp({
    database: queuedDatabase(() => [[docRowOf(world, access)], ...followUps.map((build) => build())]),
    auth: sessionFor(world.ownerId),
    store: world.store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
  });

const sceneAppOf = (world: GenerationWorld, access = "owner", followUps: (() => unknown[])[] = []) =>
  createSceneApp({
    database: queuedDatabase(() => [[docRowOf(world, access)], ...followUps.map((build) => build())]),
    auth: sessionFor(world.ownerId),
    store: world.store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
  });

const suggestionsAppOf = (world: GenerationWorld, access = "owner") =>
  createSuggestionsApp({
    database: queuedDatabase(() => [[docRowOf(world, access)]]),
    auth: sessionFor(world.ownerId),
    store: world.store,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
  });

const requestDocument = async (
  world: GenerationWorld,
  app: ReturnType<typeof createEditingApp>,
  query: Record<string, string> = {},
) => {
  const response = await app.request(
    `/api/artifacts/${world.artifactId}/document${
      Object.keys(query).length === 0 ? "" : `?${new URLSearchParams(query)}`
    }`,
    { method: "GET", headers: { origin: DASHBOARD_ORIGIN } },
  );
  return { response, body: (await response.json()) as Record<string, unknown> };
};

test("a draftless markdown artifact keeps a stale reader on the published revision", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const response = await requestDocument(world, editingAppOf(world));
  assert.equal(response.response.status, 200);
  assert.deepEqual(Object.keys(response.body).sort(), [
    "artifactId",
    "kind",
    "publishedSeq",
    "revisionId",
    "revisionNumber",
    "seq",
    "text",
    "title",
  ]);
  assert.equal(response.body.text, SEED_TEXT);
  assert.equal(response.body.publishedSeq, 0);
  assert.equal(response.body.revisionId, world.revisions[0]?.id);
});

test("a human draft alone serves the draft text to everyone but never publishes", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const applied = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-draft",
    ops: [{ op: "replace_document", text: "# Plan\n\nredrafted by the human.\n" }],
    now: NOW,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  if (!applied.ok) return;
  assert.equal(applied.value.seq, 1);
  assert.equal(applied.value.published, false, "a person's op is never auto-published");
  assert.equal(applied.value.publish, "pending");
  for (const access of ["owner", "editor", "commenter", "reader"]) {
    const read = await requestDocument(world, editingAppOf(world, access));
    assert.equal(read.response.status, 200, `access ${access}`);
    assert.equal(read.body.seq, 1, `the ${access} read carries the draft sequence`);
    assert.equal(read.body.text, "# Plan\n\nredrafted by the human.\n", `the ${access} read carries the draft`);
  }
  assert.equal(world.artifact.publishedSeq, 0, "the published pointer never moved");
  assert.equal(world.revisions.length, 1, "no snapshot was frozen");
  const published = world.publishedBytes();
  assert.equal(decodeUtf8(published), SEED_TEXT, "the stored revision bytes stay the seeded document");
  const reader = await world.readerText(0);
  assert.equal(reader, SEED_TEXT, "the reader's pinned sequence still resolves to the seeded text");
});

test("an agent batch accepted after a human draft keeps the reader on the published revision until a freeze", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-draft",
    ops: [{ op: "replace_document", text: "# Plan\n\nhuman words.\n" }],
    now: NOW,
  });
  assert.equal(human.ok, true);
  const agent = await agentApply(world, {
    baseSeq: human.ok ? human.value.seq : 0,
    idempotencyKey: "agent-batch",
    ops: [{ op: "replace_document", text: "# Plan\n\nhuman words.\n\ngenerated appendix.\n" }],
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.seq, 2);
  assert.equal(agent.value.applied, 1);
  assert.equal(agent.value.replayed, false);
  assert.equal(agent.value.published, false, "the accepted agent batch stays pending on the document path");
  assert.equal(agent.value.publish, "pending");
  assert.equal(world.artifact.publishedSeq, 0, "the published pointer never moved");
  assert.equal(world.revisions.length, 1, "no snapshot is frozen by the agent batch");
  assert.equal(decodeUtf8(world.publishedBytes()), SEED_TEXT, "the reader still sees the seeded revision");
  let seq = agent.value.seq;
  for (let index = 1; index <= FREEZE_OPERATION_THRESHOLD - 3; index += 1) {
    const batch = await agentApply(world, {
      baseSeq: seq,
      idempotencyKey: `agent-filler-${index}`,
      ops: [{ op: "append_blocks", text: `Relleno ${index}.` }],
    });
    assert.equal(batch.ok, true, JSON.stringify(batch));
    if (!batch.ok) return;
    seq = batch.value.seq;
  }
  const crossing = await agentApply(world, {
    baseSeq: seq,
    idempotencyKey: "agent-batch-crossing",
    ops: [{ op: "append_blocks", text: "Cierre del lote." }],
  });
  assert.equal(crossing.ok, true, JSON.stringify(crossing));
  if (!crossing.ok) return;
  assert.equal(crossing.value.published, true, "the crossing batch freezes the draft");
  assert.equal(world.revisions.length, 2);
  const snapshotKey = world.revisions[1]?.storageKey;
  assert.ok(typeof snapshotKey === "string");
  const frozen = decodeUtf8(world.bytesOf(snapshotKey));
  assert.ok(frozen.includes("human words."), "the frozen revision carries the human's pending edit");
  assert.ok(frozen.includes("generated appendix."), "the frozen revision carries the agent batch");
  for (const [past, expected] of [
    [0, SEED_TEXT],
    [1, "# Plan\n\nhuman words.\n"],
    [FREEZE_OPERATION_THRESHOLD, frozen],
  ] as const) {
    const resolved = await textAt({
      store: world.documents,
      artifactStore: world.store,
      artifactId: world.artifactId,
      seq: past,
    });
    assert.equal(resolved.ok, true, `seq ${past} stays addressable`);
    if (resolved.ok) assert.equal(resolved.value.text, expected, `seq ${past} resolves to its own distinct content`);
  }
  assert.equal(decodeUtf8(world.publishedBytes()), frozen);
});

test("an agent batch with a stale base refuses and publishes nothing", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-draft",
    ops: [{ op: "replace_document", text: "# Plan\n\nhuman words.\n" }],
    now: NOW,
  });
  assert.equal(human.ok, true);
  assert.equal(world.artifact.publishedSeq, 0);
  const stale = await agentApply(world, {
    baseSeq: 0,
    idempotencyKey: "agent-batch-stale",
    ops: [{ op: "replace_document", text: "# Overwritten\n" }],
  });
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.kind, "concurrent_edit");
  assert.equal(stale.reason, "base_sequence_is_stale");
  assert.equal(stale.currentSeq, 1, "the refusal carries the draft sequence the agent must adopt");
  assert.equal(world.artifact.publishedSeq, 0, "nothing was published");
  assert.equal(world.revisions.length, 1, "no snapshot was frozen");
  assert.equal(decodeUtf8(world.publishedBytes()), SEED_TEXT, "the reader still sees the seeded revision");
  const draft = world.drafts.get(`${world.artifactId}\u0000${MAIN}`);
  assert.equal(draft === undefined ? null : (draft.state as { text?: string }).text, "# Plan\n\nhuman words.\n");
});

test("the agent's canvas use case publishes the accepted batch while the human stays unpublished", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const opened = await openDraft({ store: world.documents, artifactStore: world.store, artifactId: world.artifactId });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  if (!opened.ok) return;
  assert.equal(opened.value.seq, 0);
  assert.equal(opened.value.publishedSeq, 0);
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-drag",
    ops: [{ op: "move_node", id: "n1", x: 77, y: 88 }],
    now: NOW,
  });
  assert.equal(human.ok, true, JSON.stringify(human));
  if (!human.ok) return;
  assert.equal(human.value.published, false, "the human drag stays a pending draft");
  const agent = await agentApplyOnCanvas(world, {
    baseSeq: 1,
    idempotencyKey: "agent-canvas-batch",
    ops: [
      { op: "add_node", frameId: "f1", node: { id: "n3", type: "rect", x: 200, y: 40, w: 80, h: 40, fill: "#101010" } },
    ],
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.seq, 2);
  assert.equal(agent.value.published, true, "the canvas use case publishes the agent batch");
  assert.equal(agent.value.publish, "published");
  assert.equal(agent.value.publishedSeq, 2);
  assert.equal(world.artifact.publishedSeq, 2);
  assert.equal(world.revisions.length, 2);
  const snapshot = world.revisions[1];
  assert.ok(snapshot);
  assert.deepEqual([snapshot.seqFrom, snapshot.seqTo], [1, 2]);
  const frozen = JSON.parse(decodeUtf8(world.bytesOf(snapshot.storageKey))) as Scene;
  assert.equal(frozen.formatVersion, SCENE_FORMAT_VERSION);
  assert.deepEqual(sceneTextsOf(frozen), sceneTextsOf(seedSceneOf()), "the frozen scene keeps the seeded labels");
  const moved = frozen.frames[0]?.nodes.find((node) => node.id === "n1");
  assert.deepEqual([moved?.x, moved?.y], [77, 88], "the frozen scene carries the human's pending drag too");
  assert.ok(
    frozen.frames[0]?.nodes.some((node) => node.id === "n3"),
    "the frozen scene carries the agent's node",
  );
});

test("a canvas agent batch that races the human draft refuses and the reader keeps the published scene", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-drag",
    ops: [{ op: "move_node", id: "n1", x: 77, y: 88 }],
    now: NOW,
  });
  assert.equal(human.ok, true);
  const stale = await agentApplyOnCanvas(world, {
    baseSeq: 0,
    idempotencyKey: "agent-canvas-batch",
    ops: [{ op: "update_node", id: "n2", props: { text: "replaced" } }],
  });
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.kind, "concurrent_edit");
  assert.equal(stale.reason, "base_sequence_is_stale");
  assert.equal(stale.currentSeq, 1);
  assert.equal(world.artifact.publishedSeq, 0, "nothing was published");
  assert.equal(world.revisions.length, 1);
  const frozen = JSON.parse(decodeUtf8(world.publishedBytes())) as Scene;
  assert.equal(frozen.frames[0]?.nodes.find((node) => node.id === "n2")?.text, "original body");
});

test("a commenter's GET /document answers with the draft and marks the access it keeps", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-draft",
    ops: [{ op: "replace_document", text: "# Plan\n\nhuman words.\n" }],
    now: NOW,
  });
  assert.equal(human.ok, true);
  for (const access of ["commenter", "reader", "editor", "owner"]) {
    const read = await requestDocument(world, editingAppOf(world, access));
    assert.equal(read.response.status, 200, `access ${access}`);
    assert.equal(read.body.text, "# Plan\n\nhuman words.\n", `the ${access} read serves the pending draft`);
    assert.equal(read.body.seq, 1);
  }
});

test("a viewer on a canvas sees the published scene, not the pending draft", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-drag",
    ops: [{ op: "move_node", id: "n1", x: 77, y: 88 }],
    now: NOW,
  });
  assert.equal(human.ok, true);
  const owned = await sceneAppOf(world, "owner").request(`/api/artifacts/${world.artifactId}/scene`, {
    method: "GET",
    headers: { origin: DASHBOARD_ORIGIN },
  });
  assert.equal(owned.status, 200);
  const ownedBody = (await owned.json()) as Record<string, unknown>;
  const ownedScene = ownedBody.scene as Scene;
  assert.equal(
    ownedScene.frames[0]?.nodes.find((node) => node.id === "n1")?.x,
    77,
    "the owner reads the pending draft scene",
  );
  assert.equal(ownedBody.publishedSeq, 0, "the owner read still marks the published pointer");
  for (const access of ["commenter", "reader"]) {
    const read = await sceneAppOf(world, access).request(`/api/artifacts/${world.artifactId}/scene`, {
      method: "GET",
      headers: { origin: DASHBOARD_ORIGIN },
    });
    assert.equal(read.status, 403, `a ${access} scene read refuses with forbidden`);
    assert.deepEqual(((await read.json()) as Record<string, unknown>).error, "forbidden");
  }
  const published = await sceneAppOf(world, "commenter").request(`/api/artifacts/${world.artifactId}/published`, {
    method: "GET",
    headers: { origin: DASHBOARD_ORIGIN },
  });
  assert.equal(published.status, 200);
  const body = (await published.json()) as Record<string, unknown>;
  assert.equal(body.access, "comment", "a commenter reads the published scene through the comment lane");
  const scene = body.scene as Scene;
  assert.equal(scene.frames[0]?.nodes.find((node) => node.id === "n1")?.x, 10, "the published scene keeps the seed");
});

test("GET /document serves a query-pinned revision over the pending draft, even to a commenter", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-draft",
    ops: [{ op: "replace_document", text: "# Plan\n\nhuman words.\n" }],
    now: NOW,
  });
  assert.equal(human.ok, true);
  const pinned = await requestDocument(
    world,
    editingAppOf(world, "commenter", [() => [revisionRowOf(world, world.revisions[0]?.id ?? "")]]),
    {
      revision: world.revisions[0]?.id ?? "",
    },
  );
  assert.equal(pinned.response.status, 200);
  assert.equal(
    pinned.body.text,
    "# Plan\n\noriginal body.\n",
    "a pinned query serves the pinned revision bytes over the draft",
  );
  assert.equal(pinned.body.readOnly, true, "the pinned read is marked read-only");
  assert.equal(pinned.body.seq, undefined, "the pinned read carries no draft sequence");
});

test("a commenter pinned to a revision reads that revision's bytes, never the draft, after an agent generation", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const first = await agentApply(world, {
    baseSeq: 0,
    idempotencyKey: "agent-batch-1",
    ops: [{ op: "replace_document", text: "# Plan\n\ngenerated body.\n" }],
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  let seq = first.value.seq;
  for (let index = 1; index <= FREEZE_OPERATION_THRESHOLD - 1; index += 1) {
    const batch = await agentApply(world, {
      baseSeq: seq,
      idempotencyKey: `agent-filler-${index}`,
      ops: [{ op: "append_blocks", text: `Relleno ${index}.` }],
    });
    assert.equal(batch.ok, true, JSON.stringify(batch));
    if (!batch.ok) return;
    seq = batch.value.seq;
  }
  assert.equal(
    world.artifact.publishedSeq,
    FREEZE_OPERATION_THRESHOLD,
    "the crossing batch published the first revision",
  );
  const firstRevision = world.revisions[1];
  assert.ok(firstRevision);
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: seq,
    idempotencyKey: "human-draft",
    ops: [{ op: "replace_document", text: "# Plan\n\nhuman words.\n" }],
    now: NOW,
  });
  assert.equal(human.ok, true);
  assert.equal(world.artifact.publishedSeq, FREEZE_OPERATION_THRESHOLD, "the human edit stays unpublished");
  const row = revisionRowOf(world, firstRevision.id);
  assert.ok(row, "the pinned revision row resolves");
  const pinned = await requestDocument(
    world,
    editingAppOf(world, "commenter", [() => [revisionRowOf(world, firstRevision.id)]]),
    {
      revision: firstRevision.id,
    },
  );
  assert.equal(pinned.response.status, 200);
  assert.equal(typeof pinned.body.text, "string");
  assert.equal(
    (pinned.body.text as string).startsWith("# Plan\n\ngenerated body."),
    true,
    "a pinned reader sees the pinned revision bytes",
  );
  assert.equal(
    (pinned.body.text as string).includes("human words."),
    false,
    "a pinned reader never sees the later pending draft",
  );
  assert.equal(pinned.body.readOnly, true);
  assert.equal(pinned.body.seq, undefined, "the pinned read carries no draft sequence");
  const draft = await requestDocument(world, editingAppOf(world, "commenter"));
  assert.equal(draft.body.text, "# Plan\n\nhuman words.\n", "the unpinned read serves the pending draft");
});

test("GET /document-view answers a commenter with the pending draft blocks, not the published blocks", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-draft",
    ops: [{ op: "replace_document", text: "# Plan\n\nhuman words.\n" }],
    now: NOW,
  });
  assert.equal(human.ok, true, JSON.stringify(human));
  const view = await suggestionsAppOf(world, "commenter").request(`/api/artifacts/${world.artifactId}/document-view`, {
    method: "GET",
    headers: { origin: DASHBOARD_ORIGIN },
  });
  const body = (await view.json()) as { seq: number; blocks: { text: string }[] };
  assert.equal(view.status, 200, JSON.stringify(body));
  assert.equal(body.seq, 1, "the view carries the draft sequence");
  const joined = body.blocks.map((block) => block.text).join("\n");
  assert.ok(joined.includes("human words."), "the view blocks come from the pending draft");
  assert.ok(!joined.includes("original body."), "the view blocks do not come from the published snapshot");
});

test("GET /document-view serves the confirmed shareable to readers and the draft to editors when a generation session exists", async () => {
  const delivery = createDeliveryWorld();
  const started = await startGeneration(delivery.ports, {
    ownerId: DELIVERY_OWNER,
    idempotencyKey: "document-view-generation-start",
    kind: "markdown",
    title: "Documento privado",
    outline: [{ label: "A" }, { label: "B" }],
  });
  assert.equal(started.ok, true, started.ok ? "" : started.reason);
  if (!started.ok) return;
  const [a, b] = started.value.reservations;
  assert.ok(a && b);
  const human = await applyOperations({
    store: delivery.ports.documents,
    artifactStore: delivery.ports.artifactStore,
    artifactId: started.value.artifactId,
    tabId: "main",
    authorKind: "person",
    authorId: DELIVERY_OWNER,
    baseSeq: 0,
    idempotencyKey: "document-view-human-private",
    ops: [{ op: "append_blocks", text: "PRIVADO DOCUMENT A" }],
    now: DELIVERY_NOW,
  });
  assert.equal(human.ok, true, human.ok ? "" : human.reason);
  const delivered = await deliverGenerationDocument(
    {
      store: delivery.store,
      documents: delivery.ports.documents,
      artifactStore: delivery.ports.artifactStore,
      now: () => DELIVERY_NOW,
    },
    {
      artifactId: started.value.artifactId,
      tabId: "main",
      ownerId: DELIVERY_OWNER,
      authorKind: "agent",
      authorId: DELIVERY_OWNER,
      baseSeq: 1,
      idempotencyKey: "document-view-deliver-b",
      ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B entregado." }],
      generation: { sessionId: started.value.sessionId },
    },
  );
  assert.equal("ok" in delivered && delivered.ok, true, JSON.stringify(delivered));
  const artifact = delivery.documents.artifacts.get(started.value.artifactId);
  assert.ok(artifact);
  const revision = delivery.documents.revisions.find((row) => row.id === artifact.currentRevisionId);
  assert.ok(revision);
  const session = delivery.store.sessions.get(started.value.sessionId);
  assert.ok(session && "text" in session.shareable);
  const baseStore = delivery.ports.documents;
  const viewStore = { ...baseStore, readSuggestions: async () => [] };
  const docRow = (access: string) => ({
    id: started.value.artifactId,
    ownerId: DELIVERY_OWNER,
    kind: "markdown",
    title: "Documento privado",
    revisionId: revision.id,
    revisionNumber: revision.revision,
    storageKey: revision.storageKey,
    sha256: revision.sha256,
    publishedSeq: artifact.publishedSeq,
    access,
  });
  const viewFor = async (access: string) => {
    const database = queuedDatabase(() => [
      [docRow(access)],
      [
        {
          id: started.value.sessionId,
          artifactId: started.value.artifactId,
          tabId: "main",
          ownerId: DELIVERY_OWNER,
        },
      ],
    ]);
    const app = createSuggestionsApp({
      database,
      auth: sessionFor(DELIVERY_OWNER),
      store: delivery.ports.artifactStore,
      publicOrigin: DASHBOARD_ORIGIN,
      documentStore: viewStore,
      generationPorts: delivery.ports,
    });
    const response = await app.request(`/api/artifacts/${started.value.artifactId}/document-view?tabId=main`, {
      method: "GET",
      headers: { origin: DASHBOARD_ORIGIN },
    });
    return { response, body: (await response.json()) as Record<string, unknown> };
  };
  for (const access of ["reader", "commenter"]) {
    const { response, body } = await viewFor(access);
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.artifactId, started.value.artifactId);
    assert.equal(body.seq, artifact.publishedSeq, "the reader view does not reveal the draft sequence");
    assert.equal(body.kind, "markdown");
    const blocks = body.blocks as {
      id: string;
      kind: string;
      line: number;
      endLine: number;
      hash: string;
      rev: number;
      text: string;
      intent?: string;
    }[];
    const joined = blocks.map((block) => block.text).join("\n");
    assert.equal(joined.includes("PRIVADO DOCUMENT A"), false);
    assert.equal(joined.includes("Contenido B entregado."), true);
    assert.equal(JSON.stringify(body).includes("PRIVADO DOCUMENT A"), false);
    assert.deepEqual(
      blocks.map((block) => block.id),
      session.shareable.blocks.map((block) => block.blockId),
    );
    const pending: { id: string; kind: string; text: string; intent?: string } | undefined = blocks.find(
      (block) => block.id === a.id,
    );
    assert.ok(pending);
    assert.equal(pending.kind, "pending");
    assert.equal(pending.intent, "A");
    const deliveredBlock: { id: string; kind: string; text: string; intent?: string } | undefined = blocks.find(
      (block) => block.id === b.id,
    );
    assert.ok(deliveredBlock);
    assert.equal(deliveredBlock.kind, "paragraph");
    assert.equal(deliveredBlock.text, "Contenido B entregado.");
    assert.equal(deliveredBlock.intent, undefined);
  }
  for (const access of ["owner", "editor"]) {
    const { response, body } = await viewFor(access);
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.seq, 2);
    const blocks = body.blocks as { text: string; intent?: string }[];
    const joined = blocks.map((block) => block.text).join("\n");
    assert.equal(joined.includes("PRIVADO DOCUMENT A"), true);
    assert.equal(joined.includes("Contenido B entregado."), true);
    assert.equal(
      blocks.some((block) => block.intent === "A"),
      true,
    );
  }
  const outsiderDatabase = queuedDatabase(() => [[]]);
  const outsiderApp = createSuggestionsApp({
    database: outsiderDatabase,
    auth: sessionFor(DELIVERY_OWNER),
    store: delivery.ports.artifactStore,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: viewStore,
    generationPorts: delivery.ports,
  });
  const outsider = await outsiderApp.request(`/api/artifacts/${started.value.artifactId}/document-view?tabId=main`, {
    method: "GET",
    headers: { origin: DASHBOARD_ORIGIN },
  });
  assert.equal(outsider.status, 404);
});

test("GET /published serves a commenter the frozen scene after the agent delivers on top of a human draft", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-drag",
    ops: [{ op: "move_node", id: "n1", x: 77, y: 88 }],
    now: NOW,
  });
  assert.equal(human.ok, true, JSON.stringify(human));
  const before = await sceneAppOf(world, "commenter").request(`/api/artifacts/${world.artifactId}/published`, {
    method: "GET",
    headers: { origin: DASHBOARD_ORIGIN },
  });
  assert.equal(before.status, 200);
  const beforeBody = (await before.json()) as { scene: Scene };
  assert.equal(
    beforeBody.scene.frames[0]?.nodes.find((node) => node.id === "n1")?.x,
    10,
    "the reader still sees the seed",
  );
  const agent = await agentApplyOnCanvas(world, {
    baseSeq: 1,
    idempotencyKey: "agent-canvas-batch",
    ops: [
      { op: "add_node", frameId: "f1", node: { id: "n3", type: "rect", x: 200, y: 40, w: 80, h: 40, fill: "#101010" } },
    ],
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.published, true, "the canvas use case publishes the accepted batch");
  const after = await sceneAppOf(world, "commenter").request(`/api/artifacts/${world.artifactId}/published`, {
    method: "GET",
    headers: { origin: DASHBOARD_ORIGIN },
  });
  assert.equal(after.status, 200);
  const afterBody = (await after.json()) as { scene: Scene; revisionId: string; revisionNumber: number };
  assert.equal(afterBody.revisionNumber, 2);
  assert.equal(afterBody.revisionId, world.artifact.currentRevisionId);
  assert.equal(
    afterBody.scene.frames[0]?.nodes.find((node) => node.id === "n1")?.x,
    77,
    "the frozen scene carries the human's pending drag",
  );
  assert.ok(
    afterBody.scene.frames[0]?.nodes.some((node) => node.id === "n3"),
    "the frozen scene carries the agent's node",
  );
});

test("GET /published keeps serving the pinned revision to a commenter after an agent generation", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const seedRevision = world.revisions[0];
  assert.ok(seedRevision);
  const agent = await agentApplyOnCanvas(world, {
    baseSeq: 0,
    idempotencyKey: "agent-canvas-batch",
    ops: [
      { op: "add_node", frameId: "f1", node: { id: "n3", type: "rect", x: 200, y: 40, w: 80, h: 40, fill: "#101010" } },
    ],
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(world.artifact.publishedSeq, 1, "the agent generation moves the published pointer");
  const pinned = await sceneAppOf(world, "commenter", [() => [revisionRowOf(world, seedRevision.id)]]).request(
    `/api/artifacts/${world.artifactId}/published?revision=${seedRevision.id}`,
    { method: "GET", headers: { origin: DASHBOARD_ORIGIN } },
  );
  assert.equal(pinned.status, 200);
  const body = (await pinned.json()) as { scene: Scene; revisionId: string };
  assert.equal(body.revisionId, seedRevision.id, "the pinned read names the pinned revision");
  assert.ok(
    !body.scene.frames[0]?.nodes.some((node) => node.id === "n3"),
    "the pinned scene never shows the agent's node",
  );
});

const sharingAppOf = (rows: unknown[][]) =>
  createSharingApp({
    database: queuedDatabase(() => rows),
    auth: sessionFor(OWNER_ID),
    publicOrigin: DASHBOARD_ORIGIN,
  });

const viewerAppOf = (world: GenerationWorld, rows: unknown[][]) =>
  createShareViewerApp({ database: queuedDatabase(() => rows), store: world.store });

const publicRowOf = (world: GenerationWorld, pinnedRevisionId: string | null = null) => {
  const current = world.revisions.find((revision) => revision.id === world.artifact.currentRevisionId);
  assert.ok(current, "the artifact has a current revision");
  return {
    artifactId: world.artifactId,
    ownerId: world.ownerId,
    title: "Generated",
    showComments: false,
    pinnedRevisionId,
    storageKey: current.storageKey,
    sha256: current.sha256,
    revisionNumber: current.revision,
    revisionId: current.id,
    sizeBytes: current.sizeBytes,
    kind: world.kind,
    formatVersion: current.formatVersion,
  };
};

const LINK_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const linkInsertRowFn = (pinnedRevisionId: string | null) => ({
  id: LINK_ID,
  createdAt: NOW,
  showComments: false,
  pinnedRevisionId,
});

const createLink = async (world: GenerationWorld, rows: unknown[][], pinnedRevisionId?: string) =>
  sharingAppOf(rows).request(`/api/artifacts/${world.artifactId}/links`, {
    method: "POST",
    headers: { origin: DASHBOARD_ORIGIN, "content-type": "application/json" },
    ...(pinnedRevisionId === undefined ? {} : { body: JSON.stringify({ pinnedRevisionId }) }),
  });

const publishedLink = async (world: GenerationWorld, token: string, rows: unknown[][]) =>
  viewerAppOf(world, rows).request(`/api/share/${token}/published`, {
    method: "GET",
  });

test("an invalid public link token serves no content on the share routes", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const published = await publishedLink(world, "short-token", [[publicRowOf(world)]]);
  assert.equal(published.status, 404);
  const meta = await viewerAppOf(world, [[publicRowOf(world)]]).request(`/share/short-token?meta=1`, {
    method: "GET",
  });
  assert.equal(meta.status, 404);
  assert.equal((await meta.text()).length > 0, true, "the refusal is the not-found page, never content");
});

test("a public link serves the published scene and keeps the pending human draft private", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-drag",
    ops: [{ op: "move_node", id: "n1", x: 77, y: 88 }],
    now: NOW,
  });
  assert.equal(human.ok, true, JSON.stringify(human));
  assert.equal(world.artifact.publishedSeq, 0, "the human drag stays unpublished");
  const created = await createLink(world, [[{ id: world.artifactId }], [linkInsertRowFn(null)]]);
  const reveal = (await created.json()) as { token: string; url: string; pinnedRevisionId: string | null };
  assert.equal(created.status, 201, JSON.stringify(reveal));
  assert.equal(reveal.token.length, 43, "the token matches the share link format");
  assert.equal(reveal.pinnedRevisionId, null);
  const before = await publishedLink(world, reveal.token, [[publicRowOf(world)]]);
  assert.equal(before.status, 200);
  const beforeBody = (await before.json()) as { scene: Scene; access: string; revisionId: string };
  assert.equal(beforeBody.access, "view", "the public reader is a viewer");
  assert.equal(beforeBody.revisionId, world.revisions[0]?.id);
  assert.equal(
    beforeBody.scene.frames[0]?.nodes.find((node) => node.id === "n1")?.x,
    10,
    "the public scene is the seed",
  );
  assert.equal(
    beforeBody.scene.frames[0]?.nodes.find((node) => node.id === "n1")?.x === 77,
    false,
    "the public route never serves the pending draft scene",
  );
  const agent = await agentApplyOnCanvas(world, {
    baseSeq: 1,
    idempotencyKey: "agent-canvas-batch",
    ops: [
      { op: "add_node", frameId: "f1", node: { id: "n3", type: "rect", x: 200, y: 40, w: 80, h: 40, fill: "#101010" } },
    ],
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.published, true);
  const after = await publishedLink(world, reveal.token, [[publicRowOf(world)]]);
  assert.equal(after.status, 200);
  const afterBody = (await after.json()) as { scene: Scene; revisionId: string };
  assert.equal(
    afterBody.revisionId,
    world.artifact.currentRevisionId,
    "the public route follows the published pointer",
  );
  assert.equal(
    afterBody.scene.frames[0]?.nodes.find((node) => node.id === "n1")?.x,
    77,
    "the public scene carries the frozen human drag",
  );
  assert.ok(
    afterBody.scene.frames[0]?.nodes.some((node) => node.id === "n3"),
    "the public scene carries the agent node",
  );
});

test("a public link meta for a markdown document exposes revision metadata and never the draft text", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...humanWrite,
    baseSeq: 0,
    idempotencyKey: "human-draft",
    ops: [{ op: "replace_document", text: "# Plan\n\nhuman words.\n" }],
    now: NOW,
  });
  assert.equal(human.ok, true, JSON.stringify(human));
  const created = await createLink(world, [[{ id: world.artifactId }], [linkInsertRowFn(null)]]);
  assert.equal(created.status, 201);
  const reveal = (await created.json()) as { token: string };
  const meta = await viewerAppOf(world, [[publicRowOf(world)]]).request(`/share/${reveal.token}?meta=1`, {
    method: "GET",
  });
  assert.equal(meta.status, 200);
  const body = (await meta.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["comments", "kind", "revisionNumber", "sha256", "sizeBytes"]);
  assert.equal(body.kind, "markdown");
  assert.equal(body.sha256, world.revisions[0]?.sha256, "the meta names the published revision digest");
  assert.equal("text" in body, false, "the public meta never carries document text");
  assert.equal(
    JSON.stringify(body).includes("human words."),
    false,
    "the pending draft text is absent from the public meta",
  );
});

test("a revoked public link serves no content after the real revoke route", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const created = await createLink(world, [[{ id: world.artifactId }], [linkInsertRowFn(null)]]);
  assert.equal(created.status, 201);
  const reveal = (await created.json()) as { token: string };
  const revoked = await sharingAppOf([[{ id: world.artifactId }], [{ id: LINK_ID }]]).request(
    `/api/artifacts/${world.artifactId}/links/${LINK_ID}`,
    { method: "DELETE", headers: { origin: DASHBOARD_ORIGIN, "content-type": "application/json" } },
  );
  assert.equal(revoked.status, 200, JSON.stringify(await revoked.json()));
  const refused = await publishedLink(world, reveal.token, [[]]);
  assert.equal(refused.status, 404, "a revoked link resolves to no row and serves no content");
  assert.deepEqual(((await refused.json()) as Record<string, unknown>).error, "not_found");
});

test("a pinned public link keeps serving the pinned revision after the agent publishes", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const seedRevision = world.revisions[0];
  assert.ok(seedRevision);
  const created = await createLink(
    world,
    [[{ id: world.artifactId }], [revisionRowOf(world, seedRevision.id)], [linkInsertRowFn(seedRevision.id)]],
    seedRevision.id,
  );
  assert.equal(created.status, 201, "the pinned link is created");
  const reveal = (await created.json()) as { token: string; pinnedRevisionId: string | null };
  assert.equal(reveal.pinnedRevisionId, seedRevision.id);
  const agent = await agentApplyOnCanvas(world, {
    baseSeq: 0,
    idempotencyKey: "agent-canvas-batch",
    ops: [
      { op: "add_node", frameId: "f1", node: { id: "n3", type: "rect", x: 200, y: 40, w: 80, h: 40, fill: "#101010" } },
    ],
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.published, true);
  assert.notEqual(world.artifact.currentRevisionId, seedRevision.id);
  const pinned = await publishedLink(world, reveal.token, [
    [publicRowOf(world, seedRevision.id)],
    [revisionRowOf(world, seedRevision.id)],
  ]);
  assert.equal(pinned.status, 200);
  const body = (await pinned.json()) as { scene: Scene; revisionId: string };
  assert.equal(body.revisionId, seedRevision.id, "the public route serves the pinned revision");
  assert.ok(
    !body.scene.frames[0]?.nodes.some((node) => node.id === "n3"),
    "the pinned scene never shows the agent node",
  );
});
