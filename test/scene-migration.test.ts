import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  SCENE_FORMAT_VERSION,
  canonicalScene,
  validateSceneV2,
  type Scene,
  type SceneArtboardFrame,
  type SceneFrame,
  type SceneResult,
  type SceneV2Frame,
  type SceneV2NodeFrame,
} from "@artiflow/domain/scene";
import { migrateScene, type SceneMigrationPort } from "@artiflow/domain/scene-migration";

const SOURCE_ARTIFACT = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const REVISION = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";

const HTML = '<!doctype html>\n<html lang="en"><body><h1>Caf\u00e9 \u2615</h1></body></html>\n';
const HOME_HTML = "<!doctype html>\n<html><body><h1>Home</h1></body></html>";

type Calls = { reads: number; digests: number };

const digestOf = (html: string): string => createHash("sha256").update(html, "utf8").digest("hex");

const portOf = (
  html: string | null,
  calls: Calls = { reads: 0, digests: 0 },
): { port: SceneMigrationPort; calls: Calls } => ({
  port: {
    readArtboardHtml: () => {
      calls.reads += 1;
      return html;
    },
    htmlDigest: (value) => {
      calls.digests += 1;
      return digestOf(value);
    },
  },
  calls,
});

const must = <T>(result: SceneResult<T>): T => {
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at ${result.path}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const legacyScene = (): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  frames: [
    {
      id: "artboard-a",
      name: "Proposal A",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      nodes: [],
      source: { artifactId: SOURCE_ARTIFACT, revisionId: REVISION, mode: "fluid" },
      overrides: { sourceRevisionId: REVISION, entries: [], variant: "compact" },
      delivery: "approved",
    },
    {
      id: "frame-b",
      name: "Proposal B",
      x: 430,
      y: 0,
      w: 390,
      h: 640,
      nodes: [{ id: "b1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" }],
    },
  ],
  nodes: [
    { id: "note-1", type: "text", x: 0, y: -40, w: 200, h: 20, text: "Exploration", annotation: { kind: "note" } },
  ],
});

const artboardOf = (frames: SceneV2Frame[], index: number): SceneArtboardFrame => frames[index] as SceneArtboardFrame;
const nodeFrameOf = (frames: SceneV2Frame[], index: number): SceneV2NodeFrame => frames[index] as SceneV2NodeFrame;

test("a v1 scene migrates to v2 with one deterministic default page", () => {
  const migrated = must(migrateScene(legacyScene(), portOf(HTML).port));
  assert.equal(migrated.formatVersion, 2);
  assert.deepEqual(migrated.pages, [{ id: "page-1", name: "Page 1" }]);
  assert.equal(artboardOf(migrated.frames, 0).page, "page-1");
  assert.equal(nodeFrameOf(migrated.frames, 1).page, "page-1");
  assert.equal(migrated.nodes?.[0]?.page, "page-1");
  assert.equal(validateSceneV2(migrated).ok, true);
});

test("the pinned revision html is copied verbatim and source is gone", () => {
  const migrated = must(migrateScene(legacyScene(), portOf(HTML).port));
  const artboard = artboardOf(migrated.frames, 0);
  assert.equal(artboard.html, HTML);
  assert.equal(artboard.mode, "fluid");
  assert.equal("source" in artboard, false);
  assert.equal("nodes" in artboard, false);
  assert.equal(artboard.delivery, "approved");
});

test("overrides move from sourceRevisionId to the html digest", () => {
  const migrated = must(migrateScene(legacyScene(), portOf(HTML).port));
  const overrides = artboardOf(migrated.frames, 0).overrides;
  assert.equal(overrides?.htmlDigest, digestOf(HTML));
  assert.equal(overrides?.variant, "compact");
  assert.deepEqual(overrides?.entries, []);
  assert.equal("sourceRevisionId" in (overrides ?? {}), false);
});

test("frames with nodes stay node frames, untouched", () => {
  const scene = legacyScene();
  const migrated = must(migrateScene(scene, portOf(HTML).port));
  const frame = nodeFrameOf(migrated.frames, 1);
  assert.deepEqual(frame.nodes, (scene.frames[1] as SceneFrame).nodes);
  assert.equal("html" in frame, false);
  assert.equal("mode" in frame, false);
});

test("migrating a migrated scene is idempotent and reads no source again", () => {
  const { port, calls } = portOf(HTML);
  const once = must(migrateScene(legacyScene(), port));
  const twice = must(migrateScene(once, port));
  assert.equal(canonicalScene(twice), canonicalScene(once));
  assert.equal(calls.reads, 1);
  assert.equal(calls.digests, 1);
});

test("an unreadable source refuses without touching the scene", () => {
  const scene = legacyScene();
  const before = canonicalScene(scene);
  const result = migrateScene(scene, portOf(null).port);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "unreadable_artboard_source");
  assert.equal(canonicalScene(scene), before);
});

test("an artboard whose revision html is empty refuses as invalid artboard html", () => {
  const result = migrateScene(legacyScene(), portOf("").port);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "invalid_artboard_html");
});

test("existing pages are kept and every unassigned frame joins the first one", () => {
  const pages = [
    { id: "page-explore", name: "Exploration" },
    { id: "page-checkout", name: "Checkout" },
  ];
  const migrated = must(migrateScene({ ...legacyScene(), pages }, portOf(HTML).port));
  assert.deepEqual(migrated.pages, pages);
  assert.equal(artboardOf(migrated.frames, 0).page, "page-explore");
  assert.equal(nodeFrameOf(migrated.frames, 1).page, "page-explore");
  assert.equal(migrated.nodes?.[0]?.page, "page-explore");
});

test("the default page id avoids an id already used by a frame", () => {
  const migrated = must(
    migrateScene(
      {
        formatVersion: SCENE_FORMAT_VERSION,
        frames: [{ id: "page-1", name: "Legacy", x: 0, y: 0, w: 10, h: 10, nodes: [] }],
      },
      portOf(HOME_HTML).port,
    ),
  );
  assert.deepEqual(migrated.pages, [{ id: "page-2", name: "Page 1" }]);
  assert.equal(nodeFrameOf(migrated.frames, 0).page, "page-2");
});
