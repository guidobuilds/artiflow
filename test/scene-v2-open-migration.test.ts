import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, canonicalScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import {
  openDraft,
  type ArtifactDocumentState,
  type DocumentStore,
  type DraftRecord,
  type SceneUpgrade,
} from "../apps/api/src/domain/documents/service.ts";

const ARTIFACT = "22222222-2222-4222-8222-222222222222";
const OWNER = "11111111-1111-4111-8111-111111111111";
const SOURCE_A = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const SOURCE_B = "1e2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";
const REVISION_A = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const REVISION_B = "c1b2a3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const HTML_A = "<!doctype html>\n<html><body><h1>Caf\u00e9</h1></body></html>";
const HTML_B = "<!doctype html>\n<html><body><h1>Checkout</h1></body></html>";

const v1Scene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    frames: [
      {
        id: "a",
        name: "Proposal A",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        nodes: [],
        source: { artifactId: SOURCE_A, revisionId: REVISION_A, mode: "fluid" },
      },
      {
        id: "b",
        name: "Proposal B",
        x: 430,
        y: 0,
        w: 390,
        h: 640,
        nodes: [],
        source: { artifactId: SOURCE_B, revisionId: REVISION_B, mode: "fixed" },
      },
    ],
  }) as Scene;

const v2Scene = (): SceneV2 =>
  ({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      { id: "a", name: "Proposal A", x: 0, y: 0, w: 390, h: 640, html: HTML_A, mode: "fluid", page: "page-1" },
      { id: "b", name: "Proposal B", x: 430, y: 0, w: 390, h: 640, html: HTML_B, mode: "fixed", page: "page-1" },
    ],
  }) as SceneV2;

type World = { draft: DraftRecord | null; writes: number; committed: DraftRecord[] };

const storeOf = (world: World): DocumentStore => ({
  readArtifact: async (): Promise<ArtifactDocumentState> => ({
    artifactId: ARTIFACT,
    kind: "canvas",
    publishedSeq: 3,
    currentRevisionId: null,
    revisionCount: 0,
    latestSnapshot: null,
  }),
  readDraft: async () => world.draft,
  insertDraftIfAbsent: async (record) => {
    world.writes += 1;
    world.draft = world.draft ?? record;
    return world.draft;
  },
  readOperation: async () => null,
  readSnapshotAtOrBefore: async () => null,
  readAppliedOperations: async () => [],
  commitOperation: async (input) => {
    world.writes += 1;
    if (input.draft) {
      world.committed.push(input.draft);
      world.draft = input.draft;
    }
    return { committed: true };
  },
  commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
});

const worldOf = (scene: Scene | SceneV2): World => ({
  draft: {
    artifactId: ARTIFACT,
    seq: 3,
    formatVersion: scene.formatVersion,
    state: { formatVersion: scene.formatVersion, scene },
    updatedByUserId: null,
    updatedAt: new Date(0),
  },
  writes: 0,
  committed: [],
});

const upgradeOf = (outcome: "ok" | "refused"): SceneUpgrade => ({
  authorKind: "person",
  authorId: OWNER,
  migrate: async () =>
    outcome === "ok" ? { ok: true, scene: v2Scene() } : { ok: false, reason: "source_not_readable", frameId: "a" },
});

test("opening a v1 design leaves it alone, with its sources and its sequence", async () => {
  const world = worldOf(v1Scene());
  const opened = await openDraft({ store: storeOf(world), storage: null as never, artifactId: ARTIFACT });
  assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);
  if (!opened.ok) throw new Error("unreachable");
  assert.equal(opened.value.formatVersion, 1, "a read never migrates");
  assert.equal(opened.value.seq, 3, "a read never moves the sequence");
  assert.equal(world.writes, 0, "a read writes nothing");
  assert.equal(canonicalScene(opened.value.scene as Scene), canonicalScene(v1Scene()));
});

test("the explicit migration upgrades a v1 design once and keeps both artboards", async () => {
  const world = worldOf(v1Scene());
  const opened = await openDraft({
    store: storeOf(world),
    storage: null as never,
    artifactId: ARTIFACT,
    migrate: upgradeOf("ok"),
  });
  assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);
  if (!opened.ok) throw new Error("unreachable");
  assert.equal(opened.value.formatVersion, 2);
  assert.equal(opened.value.seq, 4, "the migration takes the same CAS step a save takes");
  assert.equal(world.committed.length, 1);
  assert.equal(world.committed[0]?.formatVersion, 2);
  assert.equal(canonicalScene(opened.value.scene as SceneV2), canonicalScene(v2Scene()));
  assert.equal(world.committed[0]?.state !== null, true);
});

test("an unreadable source refuses with a typed migration error and writes nothing", async () => {
  const world = worldOf(v1Scene());
  const opened = await openDraft({
    store: storeOf(world),
    storage: null as never,
    artifactId: ARTIFACT,
    migrate: upgradeOf("refused"),
  });
  assert.equal(opened.ok, false);
  if (opened.ok) throw new Error("unreachable");
  assert.equal(opened.kind, "migration");
  assert.equal(opened.reason, "source_not_readable");
  assert.equal(opened.frameId, "a");
  assert.equal(world.writes, 0);
});

test("an already v2 draft is not migrated a second time", async () => {
  const world = worldOf(v2Scene());
  const opened = await openDraft({
    store: storeOf(world),
    storage: null as never,
    artifactId: ARTIFACT,
    migrate: upgradeOf("ok"),
  });
  assert.equal(opened.ok, true);
  if (!opened.ok) throw new Error("unreachable");
  assert.equal(opened.value.seq, 3);
  assert.equal(canonicalScene(opened.value.scene as SceneV2), canonicalScene(v2Scene()));
  assert.equal(world.writes, 0);
});

test("a v1 draft with an unreadable source keeps opening until the explicit migration is asked", async () => {
  const world = worldOf(v1Scene());
  const opened = await openDraft({ store: storeOf(world), storage: null as never, artifactId: ARTIFACT });
  assert.equal(opened.ok, true, "the read is not blocked by a source it will not touch");
  if (!opened.ok) throw new Error("unreachable");
  assert.equal(opened.value.formatVersion, 1);
  assert.equal(world.writes, 0);
});
