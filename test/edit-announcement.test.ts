import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { sceneBytes, validateSceneV2, type Scene } from "@artiflow/domain/scene";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { announcementVisibleTo } from "../apps/api/src/routes/generation-live.ts";
import type { McpBackend } from "@artiflow/mcp-server/ports";
import { openDraft } from "../apps/api/src/application/documents/service.ts";
import {
  announceArtifactEdit,
  clearEditAnnouncement,
  EDIT_UNANNOUNCED_NOTICE,
  readActiveEditAnnouncement,
} from "../apps/api/src/application/generation/announcements.ts";
import { readGenerationLiveSnapshot } from "../apps/api/src/application/generation/live.ts";
import { EDIT_ANNOUNCEMENT_TTL_MS } from "../apps/api/src/application/generation/model.ts";
import { startGeneration } from "../apps/api/src/application/generation/service.ts";
import { createSceneUseCase } from "../apps/api/src/application/scene/use-case.ts";
import { createWorld, MemoryAnnouncementStore, NOW, OWNER, OTHER } from "./generation-fakes.ts";
import { createGenerationWorld, scenePortsOf, seedSceneOf } from "./generation-harness.ts";

const NODE_A = "n_00000000000000000000000000000001";
const NODE_B = "n_00000000000000000000000000000002";
const NODE_C = "n_00000000000000000000000000000003";
const DOC_BYTES = new TextEncoder().encode(
  JSON.stringify({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        { type: "heading", attrs: { nodeId: NODE_A, level: 1 }, content: [{ type: "text", text: "Doc" }] },
        { type: "paragraph", attrs: { nodeId: NODE_B }, content: [{ type: "text", text: "First paragraph." }] },
        { type: "paragraph", attrs: { nodeId: NODE_C }, content: [{ type: "text", text: "Second paragraph." }] },
      ],
    },
  }),
);
const CAPS = { maxArtifactBytes: 16_777_216, maxChunkBytes: 1_048_576, maxCommentBody: 2000, maxCommentQuote: 500 };

const valueOf = <T>(result: { ok: true; value: T } | { ok: false; reason: string }, label: string): T => {
  assert.equal(result.ok, true, `${label}: ${result.ok ? "" : result.reason}`);
  if (!result.ok) assert.fail("unreachable");
  return result.value;
};

const createMarkdownArtifact = async (world: ReturnType<typeof createWorld>): Promise<string> => {
  const artifactId = randomUUID();
  const created = await world.ports.artifacts.create({
    ownerId: OWNER,
    artifactId,
    title: "Doc",
    kind: "doc",
    bytes: DOC_BYTES,
  });
  assert.equal(created.ok, true);
  const opened = await openDraft({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId,
    now: NOW,
  });
  assert.equal(opened.ok, true, opened.ok ? "" : `${opened.kind}/${opened.reason}`);
  return artifactId;
};

const createCanvasArtifact = async (world: ReturnType<typeof createWorld>): Promise<string> => {
  const artifactId = randomUUID();
  const scene = seedSceneOf();
  const checked = validateSceneV2(scene);
  assert.equal(checked.ok, true);
  const created = await world.ports.artifacts.create({
    ownerId: OWNER,
    artifactId,
    title: "Design",
    kind: "canvas",
    bytes: sceneBytes(checked.value),
  });
  assert.equal(created.ok, true);
  const opened = await openDraft({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId,
    now: NOW,
  });
  assert.equal(opened.ok, true, opened.ok ? "" : `${opened.kind}/${opened.reason}`);
  return artifactId;
};

const editPortsOf = (world: ReturnType<typeof createWorld>) => ({
  announcements: world.announcements,
  documents: world.ports.documents,
  artifactStore: world.ports.artifactStore,
  ...(world.ports.now === undefined ? {} : { now: world.ports.now }),
});

const liveOf = async (
  world: ReturnType<typeof createWorld>,
  artifactId: string,
  options: { includeAnnouncement?: boolean; ownerId?: string } = {},
) =>
  readGenerationLiveSnapshot(world.ports, {
    artifactOwnerId: options.ownerId ?? OWNER,
    artifactId,
    tabId: "main",
    ...(options.includeAnnouncement === undefined ? {} : { includeAnnouncement: options.includeAnnouncement }),
  });

test("an edit announcement on an existing document serves the live snapshot with no session, expires in thirty seconds and a newer one replaces it", async () => {
  const world = createWorld();
  const artifactId = await createMarkdownArtifact(world);
  const firstBlock = { blockId: NODE_B };
  const secondBlock = { blockId: NODE_C };

  const announced = valueOf(
    await announceArtifactEdit(editPortsOf(world), {
      ownerId: OWNER,
      artifactId,
      kind: "doc",
      target: { kind: "replace-block", blockId: secondBlock.blockId },
    }),
    "announce replace-block",
  );
  assert.match(announced.announcementId, /^ann_[0-9a-f]+$/);
  assert.equal(announced.kind, "doc");
  assert.equal(announced.tabId, "main");
  assert.deepEqual(announced.target, { kind: "replace-block", blockId: secondBlock.blockId });
  assert.equal(announced.expiresAt.getTime() - announced.createdAt.getTime(), EDIT_ANNOUNCEMENT_TTL_MS);

  const live = valueOf(await liveOf(world, artifactId, { includeAnnouncement: true }), "live snapshot");
  assert.equal(live.generation, null);
  assert.equal(live.shareable, null);
  assert.equal(live.announcement?.announcementId, announced.announcementId);
  assert.equal(live.announcement?.expiresAt, announced.expiresAt.toISOString());

  const hidden = await liveOf(world, artifactId, { includeAnnouncement: false });
  assert.equal(hidden.ok, false);
  if (!hidden.ok) assert.equal(hidden.reason, "generation_not_found");
  const otherOwner = await liveOf(world, artifactId, { includeAnnouncement: true, ownerId: OTHER });
  assert.equal(otherOwner.ok, false, "another owner never sees the announcement");

  world.advance(5_000);
  const renewal = valueOf(
    await announceArtifactEdit(editPortsOf(world), {
      ownerId: OWNER,
      artifactId,
      kind: "doc",
      target: { kind: "insert-block", afterBlockId: firstBlock.blockId },
    }),
    "renew announcement",
  );
  assert.notEqual(renewal.announcementId, announced.announcementId);
  assert.equal(renewal.expiresAt.getTime(), NOW.getTime() + 5_000 + EDIT_ANNOUNCEMENT_TTL_MS);
  assert.equal(world.announcements.rows.size, 1);
  const renewed = valueOf(await liveOf(world, artifactId, { includeAnnouncement: true }), "renewed live");
  assert.equal(renewed.announcement?.announcementId, renewal.announcementId);

  world.advance(EDIT_ANNOUNCEMENT_TTL_MS + 1);
  const expired = await liveOf(world, artifactId, { includeAnnouncement: true });
  assert.equal(expired.ok, false, "an expired announcement is not served");
  if (!expired.ok) assert.equal(expired.reason, "generation_not_found");
  assert.equal(world.announcements.rows.size, 0, "the expired announcement is cleared");
});

test("an edit announcement validates kind compatibility and target ids with typed failures", async () => {
  const world = createWorld();
  const documentId = await createMarkdownArtifact(world);
  const canvasId = await createCanvasArtifact(world);

  const wrongKindBlock = await announceArtifactEdit(editPortsOf(world), {
    ownerId: OWNER,
    artifactId: canvasId,
    kind: "canvas",
    target: { kind: "replace-block", blockId: NODE_A },
  });
  assert.equal(wrongKindBlock.ok, false);
  if (!wrongKindBlock.ok) {
    assert.equal(wrongKindBlock.kind, "wrong_kind");
    assert.equal(wrongKindBlock.reason, "artifact_kind_cannot_announce_block_edit");
  }

  const wrongKindFrame = await announceArtifactEdit(editPortsOf(world), {
    ownerId: OWNER,
    artifactId: documentId,
    kind: "doc",
    target: { kind: "edit-frame", frameId: "f1" },
  });
  assert.equal(wrongKindFrame.ok, false);
  if (!wrongKindFrame.ok) {
    assert.equal(wrongKindFrame.kind, "wrong_kind");
    assert.equal(wrongKindFrame.reason, "artifact_kind_cannot_announce_frame_edit");
  }

  const badBlockFormat = await announceArtifactEdit(editPortsOf(world), {
    ownerId: OWNER,
    artifactId: documentId,
    kind: "doc",
    target: { kind: "replace-block", blockId: "not-a-block" },
  });
  assert.equal(badBlockFormat.ok, false);
  if (!badBlockFormat.ok) assert.equal(badBlockFormat.reason, "edit_announcement_block_id_invalid");

  const unknownBlock = await announceArtifactEdit(editPortsOf(world), {
    ownerId: OWNER,
    artifactId: documentId,
    kind: "doc",
    target: { kind: "replace-block", blockId: "n_deadbeefdeadbeefdeadbeefdeadbeef" },
  });
  assert.equal(unknownBlock.ok, false);
  if (!unknownBlock.ok) {
    assert.equal(unknownBlock.kind, "not_found");
    assert.equal(unknownBlock.reason, "unknown_block");
  }

  const unknownFrame = await announceArtifactEdit(editPortsOf(world), {
    ownerId: OWNER,
    artifactId: canvasId,
    kind: "canvas",
    target: { kind: "edit-frame", frameId: "frame-404" },
  });
  assert.equal(unknownFrame.ok, false);
  if (!unknownFrame.ok) {
    assert.equal(unknownFrame.kind, "not_found");
    assert.equal(unknownFrame.reason, "unknown_frame");
  }

  const unknownPage = await announceArtifactEdit(editPortsOf(world), {
    ownerId: OWNER,
    artifactId: canvasId,
    kind: "canvas",
    target: { kind: "add-frame", pageId: "page-404" },
  });
  assert.equal(unknownPage.ok, false);
  if (!unknownPage.ok) {
    assert.equal(unknownPage.kind, "not_found");
    assert.equal(unknownPage.reason, "unknown_page");
  }

  const move = valueOf(
    await announceArtifactEdit(editPortsOf(world), {
      ownerId: OWNER,
      artifactId: canvasId,
      kind: "canvas",
      target: { kind: "move-frame", frameId: "f1" },
    }),
    "announce move-frame",
  );
  assert.deepEqual(move.target, { kind: "move-frame", frameId: "f1" });

  const added = valueOf(
    await announceArtifactEdit(editPortsOf(world), {
      ownerId: OWNER,
      artifactId: canvasId,
      kind: "canvas",
      target: { kind: "add-frame", pageId: "page-1", placement: { x: 400, y: 0, w: 300, h: 200 } },
    }),
    "announce add-frame",
  );
  assert.deepEqual(added.target, {
    kind: "add-frame",
    pageId: "page-1",
    placement: { x: 400, y: 0, w: 300, h: 200 },
  });
  assert.equal(world.announcements.rows.size, 1, "a new announcement replaces the previous one");
});

test("an announcement coexists with a progressive session snapshot and clears on demand", async () => {
  const world = createWorld();
  const started = valueOf(
    await startGeneration(world.ports, {
      ownerId: OWNER,
      idempotencyKey: "announce-with-session",
      kind: "doc",
      title: "Live",
      outline: [{ label: "A" }],
    }),
    "start",
  );
  const reservation = started.reservations[0];
  assert.ok(reservation);
  const announced = valueOf(
    await announceArtifactEdit(editPortsOf(world), {
      ownerId: OWNER,
      artifactId: started.artifactId,
      kind: "doc",
      target: { kind: "replace-block", blockId: reservation.id },
    }),
    "announce during session",
  );
  const live = valueOf(await liveOf(world, started.artifactId, { includeAnnouncement: true }), "live with session");
  assert.equal(live.generation?.sessionId, started.sessionId);
  assert.equal(live.shareable?.kind, "doc");
  assert.equal(live.announcement?.announcementId, announced.announcementId);
  const publicView = valueOf(await liveOf(world, started.artifactId, { includeAnnouncement: false }), "public live");
  assert.equal(publicView.announcement, null);
  assert.equal(publicView.generation?.sessionId, started.sessionId);

  await clearEditAnnouncement(world.announcements, { ownerId: OWNER, artifactId: started.artifactId, tabId: "main" });
  const cleared = await readActiveEditAnnouncement(world.announcements, {
    ownerId: OWNER,
    artifactId: started.artifactId,
    tabId: "main",
    now: NOW,
  });
  assert.equal(cleared, null);
});

test("scene_apply announces edit_unannounced softly and clears the announcement when the batch lands", async () => {
  const scene = seedSceneOf() as Scene;
  const canvas = createGenerationWorld({ kind: "canvas", scene });
  const realNow = new Date();
  const announcements = new MemoryAnnouncementStore();
  const useCase = createSceneUseCase({
    ...scenePortsOf(canvas),
    announcements,
  });
  const announced = await announcements.write({
    record: {
      announcementId: "ann_scene_apply",
      artifactId: canvas.artifactId,
      ownerId: canvas.ownerId,
      tabId: "main",
      kind: "canvas",
      target: { kind: "move-frame", frameId: "f1" },
      createdAt: realNow,
      expiresAt: new Date(realNow.getTime() + EDIT_ANNOUNCEMENT_TTL_MS),
    },
    now: realNow,
  });
  assert.equal(announced.announcementId, "ann_scene_apply");

  const first = await useCase.deliverScene({
    artifactId: canvas.artifactId,
    ownerId: canvas.ownerId,
    authorKind: "agent",
    authorId: canvas.ownerId,
    baseSeq: 0,
    idempotencyKey: "announced-move",
    ops: [{ op: "move_node", id: "n1", x: 20, y: 20 }],
  });
  assert.equal(first.ok, true, JSON.stringify(first.ok ? "" : first));
  if (!first.ok) return;
  assert.equal(first.value.notices, undefined, "an announced batch earns no unannounced notice");
  assert.equal(
    await readActiveEditAnnouncement(announcements, {
      ownerId: canvas.ownerId,
      artifactId: canvas.artifactId,
      tabId: "main",
      now: new Date(),
    }),
    null,
    "the successful batch clears the announcement",
  );

  const unannounced = await useCase.deliverScene({
    artifactId: canvas.artifactId,
    ownerId: canvas.ownerId,
    authorKind: "agent",
    authorId: canvas.ownerId,
    baseSeq: first.value.seq,
    idempotencyKey: "unannounced-move",
    ops: [{ op: "move_node", id: "n1", x: 30, y: 30 }],
  });
  assert.equal(unannounced.ok, true, "a write without an announcement still applies");
  if (!unannounced.ok) return;
  assert.deepEqual(unannounced.value.notices, [EDIT_UNANNOUNCED_NOTICE]);

  const replay = await useCase.deliverScene({
    artifactId: canvas.artifactId,
    ownerId: canvas.ownerId,
    authorKind: "agent",
    authorId: canvas.ownerId,
    baseSeq: first.value.seq,
    idempotencyKey: "unannounced-move",
    ops: [{ op: "move_node", id: "n1", x: 30, y: 30 }],
  });
  assert.equal(replay.ok, true);
  if (replay.ok) assert.equal(replay.value.replayed, true);
  if (replay.ok) assert.equal(replay.value.notices, undefined, "a replay writes nothing and reports no new notice");

  await announcements.write({
    record: {
      announcementId: "ann_refused_batch",
      artifactId: canvas.artifactId,
      ownerId: canvas.ownerId,
      tabId: "main",
      kind: "canvas",
      target: { kind: "edit-frame", frameId: "f1" },
      createdAt: realNow,
      expiresAt: new Date(realNow.getTime() + EDIT_ANNOUNCEMENT_TTL_MS),
    },
    now: realNow,
  });
  const refused = await useCase.deliverScene({
    artifactId: canvas.artifactId,
    ownerId: canvas.ownerId,
    authorKind: "agent",
    authorId: canvas.ownerId,
    baseSeq: 99,
    idempotencyKey: "stale-move",
    ops: [{ op: "move_node", id: "n1", x: 40, y: 40 }],
  });
  assert.equal(refused.ok, false);
  const kept = await readActiveEditAnnouncement(announcements, {
    ownerId: canvas.ownerId,
    artifactId: canvas.artifactId,
    tabId: "main",
    now: new Date(),
  });
  assert.equal(kept?.announcementId, "ann_refused_batch", "a refused batch leaves the announcement for its retry");
  await clearEditAnnouncement(announcements, {
    ownerId: canvas.ownerId,
    artifactId: canvas.artifactId,
    tabId: "main",
  });
});

const connectTools = async (backend: McpBackend, scopes: string[] = ["artifacts:write", "artifacts:read"]) => {
  const server = createArtifactTools({ backend, publicOrigin: "https://artifacts.example.com" })({
    userId: "user-1",
    scopes,
  });
  const client = new Client({ name: "edit-announce-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  return {
    call: (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args }) as Promise<{
        isError?: boolean;
        content: { text?: string }[];
      }>,
  };
};

const payloadOf = (result: { content: { text?: string }[] }): Record<string, unknown> =>
  JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;

test("the artifact_edit_announce MCP tool relays the announcement, refuses a wrong kind and requires the write scope", async () => {
  const calls: { ownerId: string; artifactId: string; target: unknown; tabId?: string }[] = [];
  const backend = {
    caps: CAPS,
    selectReadRevision: async () => undefined,
    documentVersion: async () => ({ ok: true, value: { draftSeq: 0, publishedSeq: 0, revisionId: null } }),
    editAnnounce: async (input: { ownerId: string; artifactId: string; tabId?: string; target: unknown }) => {
      calls.push(input);
      if (input.artifactId === "wrong-kind") {
        return { ok: false as const, kind: "wrong_kind", reason: "artifact_kind_cannot_announce_block_edit" };
      }
      return {
        ok: true as const,
        value: {
          announcementId: "ann_abc123",
          artifactId: input.artifactId,
          tabId: input.tabId ?? "main",
          kind: "doc" as const,
          target: { kind: "replace-block" as const, blockId: NODE_A },
          createdAt: NOW.toISOString(),
          expiresAt: new Date(NOW.getTime() + EDIT_ANNOUNCEMENT_TTL_MS).toISOString(),
        },
      };
    },
  } as unknown as McpBackend;

  const { call } = await connectTools(backend);
  const answered = await call("artifact_edit_announce", {
    artifactId: "artifact-1",
    target: { kind: "replace-block", blockId: NODE_A },
  });
  assert.equal(answered.isError ?? false, false);
  const body = payloadOf(answered);
  assert.equal(body.announcementId, "ann_abc123");
  assert.equal(body.kind, "doc");
  assert.equal(body.expiresAt, new Date(NOW.getTime() + EDIT_ANNOUNCEMENT_TTL_MS).toISOString());
  assert.deepEqual(calls[0], {
    ownerId: "user-1",
    artifactId: "artifact-1",
    target: { kind: "replace-block", blockId: NODE_A },
  });

  const refused = await call("artifact_edit_announce", {
    artifactId: "wrong-kind",
    target: { kind: "replace-block", blockId: NODE_A },
  });
  assert.equal(refused.isError, true);
  const refusalBody = payloadOf(refused);
  assert.equal(refusalBody.error, "wrong_kind");
  assert.equal(refusalBody.guide, "refusal.wrong_kind");

  const readOnly = await connectTools(backend, ["artifacts:read"]);
  const denied = await readOnly.call("artifact_edit_announce", {
    artifactId: "artifact-1",
    target: { kind: "replace-block", blockId: NODE_A },
  });
  assert.equal(denied.isError, true);
  assert.equal(payloadOf(denied).error, "insufficient_scope");
});

test("the artifact_edit_announce MCP tool refuses unavailable when the backend cannot announce", async () => {
  const backend = {
    caps: CAPS,
    selectReadRevision: async () => undefined,
    documentVersion: async () => ({ ok: true, value: { draftSeq: 0, publishedSeq: 0, revisionId: null } }),
  } as unknown as McpBackend;
  const { call } = await connectTools(backend);
  const refused = await call("artifact_edit_announce", {
    artifactId: "artifact-1",
    target: { kind: "replace-block", blockId: NODE_A },
  });
  assert.equal(refused.isError, true);
  assert.equal(payloadOf(refused).error, "unavailable");
});

test("announcement visibility is owner-only, never for readers or anonymous public links", () => {
  assert.equal(announcementVisibleTo(OWNER, OWNER), true);
  assert.equal(announcementVisibleTo(OTHER, OWNER), false, "a shared reader is not the owner");
  assert.equal(announcementVisibleTo(null, OWNER), false, "an anonymous public link never sees announcements");
  assert.equal(announcementVisibleTo(null, null), false);
});
