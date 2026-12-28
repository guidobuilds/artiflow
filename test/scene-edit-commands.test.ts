import assert from "node:assert/strict";
import { test } from "node:test";

import type { SceneV2 } from "@artiflow/domain/scene";
import { sceneArtboardDigest, sceneArtboardOf } from "@artiflow/domain/scene-artboard";

import { openDraft } from "../apps/api/src/application/documents/service.ts";
import { startGeneration } from "../apps/api/src/application/generation/service.ts";
import { editFrameHtml } from "../apps/api/src/application/scene/edit-frame-html.ts";
import { editScene } from "../apps/api/src/application/scene/edit-scene.ts";
import { deliverScene } from "../apps/api/src/application/scene/deliver.ts";
import { createWorld, OWNER, type World } from "./generation-fakes.ts";

const HTML = "<!doctype html><html><body><p>Before</p></body></html>";
const PERSON = "person-1";

const activeGeneration = async () => {
  const world = createWorld();
  const started = await startGeneration(world.ports, {
    ownerId: OWNER,
    idempotencyKey: "start-1",
    kind: "canvas",
    title: "Landing page",
    outline: [{ label: "Hero", placement: { x: 0, y: 0, w: 390, h: 640 } }],
  });
  assert.equal(started.ok, true, JSON.stringify(started));
  if (!started.ok) throw new Error("unreachable");
  const artifactId = started.value.artifactId;
  const revisionId = world.documents.artifacts.get(artifactId)?.currentRevisionId;
  assert.ok(revisionId, "the session starts from a stored revision");
  const now = new Date();
  await world.announcements.write({
    now,
    record: {
      announcementId: "announcement-1",
      ownerId: OWNER,
      artifactId,
      tabId: "main",
      kind: "canvas",
      target: { kind: "add-frame" },
      createdAt: now,
      expiresAt: new Date(now.getTime() + 30_000),
    },
  });
  return { world, artifactId, published: { revisionId, publishedSeq: 0 } };
};

const edits = (world: World) => ({ store: world.ports.documents, artifactStore: world.ports.artifactStore });

const generationState = (world: World): string =>
  JSON.stringify([
    [...world.store.sessions],
    [...world.store.keys],
    [...world.store.batches],
    [...world.announcements.rows],
  ]);

const draftOf = async (world: World, artifactId: string): Promise<{ seq: number; scene: SceneV2 }> => {
  const opened = await openDraft({ ...edits(world), artifactId });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  if (!opened.ok || opened.value.scene === null) throw new Error("unreachable");
  return { seq: opened.value.seq, scene: opened.value.scene as SceneV2 };
};

test("a person saves a scene and a frame while a generation is active and leaves the session alone", async () => {
  const { world, artifactId, published } = await activeGeneration();
  const before = generationState(world);
  const draft = await draftOf(world, artifactId);
  const page = draft.scene.pages[0]?.id;
  const saved = await editScene(edits(world), {
    artifactId,
    authorId: PERSON,
    published,
    scene: {
      ...draft.scene,
      frames: [
        ...draft.scene.frames,
        { id: "person-frame", name: "Mine", x: 900, y: 0, w: 390, h: 640, page, html: HTML, mode: "fixed" },
      ],
    },
    expectedSeq: draft.seq,
    requestId: "person-save-1",
  });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  if (!saved.ok) return;
  assert.deepEqual([saved.value.seq, saved.value.applied], [draft.seq + 1, 1]);

  const written = await editFrameHtml(edits(world), {
    artifactId,
    authorId: PERSON,
    publishedSeq: published.publishedSeq,
    frameId: "person-frame",
    ops: [{ kind: "tag", nodeId: "0/0/0", tag: "h1" }],
    htmlDigest: sceneArtboardDigest(HTML),
    expectedSeq: saved.value.seq,
    opId: "person-html-1",
  });
  assert.equal(written.ok, true, JSON.stringify(written));
  if (!written.ok) return;
  assert.deepEqual([written.value.seq, written.value.applied], [saved.value.seq + 1, 1]);
  const stored = await draftOf(world, artifactId);
  assert.match(sceneArtboardOf(stored.scene, "person-frame")?.html ?? "", /<h1>Before/);
  assert.equal(generationState(world), before, "no session, batch, key or announcement changed");

  const agent = await deliverScene(
    {
      documents: world.ports.documents,
      artifactStore: world.ports.artifactStore,
      generation: world.store,
      announcements: world.announcements,
      readRevision: async () => null,
      ownedArtifact: async () => ({ ok: true, value: { kind: "canvas", deletedAt: null } }),
      sharedSource: async () => null,
      currentSharedRevision: async () => null,
      storeAsset: async () => ({ ok: false, kind: "error", reason: "not_expected" }),
    },
    {
      artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: "agent-1",
      baseSeq: written.value.seq,
      idempotencyKey: "agent-plain-1",
      ops: [{ op: "update_frame", id: "person-frame", props: { x: 910 } }],
    },
  );
  assert.deepEqual(
    [agent.ok, agent.ok ? null : agent.kind],
    [false, "generation_session_required"],
    "the same session does stop an agent that ignores it",
  );
});
