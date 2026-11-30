import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  SCENE_FORMAT_VERSION,
  canonicalScene,
  readEditorScene,
  validateScene,
  validateSceneV2,
  type Scene,
  type SceneFrame,
  type SceneV2,
  type SceneV2Frame,
} from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { applySceneOperations, diffSceneOperations } from "@artiflow/domain/scene-operations";

import { editorSceneOf, editorTargetOf } from "../apps/api/src/viewer/editor-scene.ts";
import { canvasEditorSource } from "./helpers/canvas-source.ts";

const DESIGN = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const HTML = "<!doctype html><html><body><h1>Turno</h1></body></html>";
const DIGEST = sceneArtboardDigest(HTML);
const REVISION = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";

const stored = (): SceneV2 => {
  const checked = validateSceneV2({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page" }],
    guides: { kind: "columns", count: 4, gutter: 24, margin: 32 },
    frames: [
      {
        id: "html-a",
        name: "Home",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        html: HTML,
        mode: "fluid",
        page: "page-1",
        overrides: {
          htmlDigest: DIGEST,
          entries: [{ key: "node:#hero", selector: "#hero", textHint: "", text: "Start free" }],
        },
      },
      { id: "node-b", name: "Notes", x: 420, y: 0, w: 200, h: 120, nodes: [], page: "page-1" },
    ],
  });
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.reason} ${checked.path}`);
  return checked.value;
};

test("a persisted v1 scene still refuses a digest as its artboard reference", () => {
  const v1 = {
    formatVersion: SCENE_FORMAT_VERSION,
    frames: [
      {
        id: "frame-1",
        name: "Home",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        nodes: [],
        source: { artifactId: DESIGN, revisionId: DIGEST, mode: "fluid" },
      },
    ],
  };
  const strict = validateScene(v1);
  assert.equal(strict.ok, false, "the stored v1 scene keeps requiring a revision id");
  assert.equal(readEditorScene(v1).ok, true, "the editor document carries the html digest");
});

test("the editor projection is a document the client accepts", () => {
  const projected = editorSceneOf(stored(), DESIGN, REVISION);
  assert.equal(projected.formatVersion, SCENE_FORMAT_VERSION);
  const read = readEditorScene(projected);
  assert.equal(read.ok, true, read.ok ? "" : `${read.reason} ${read.path}`);
  const frame = read.value.frames.find((entry) => entry.id === "html-a") as SceneFrame;
  assert.equal(frame.source?.revisionId, REVISION, "the revision slot keeps a real revision id");
  assert.equal(frame.overrides?.sourceRevisionId, REVISION);
  assert.equal(
    (frame as unknown as { htmlDigest?: string }).htmlDigest,
    DIGEST,
    "the content digest travels under its own name",
  );
  assert.deepEqual(frame.nodes, []);
  assert.equal((frame as unknown as { html?: string }).html, undefined);
  assert.deepEqual(read.value.pages, stored().pages);
  assert.deepEqual(read.value.guides, stored().guides);
  assert.equal(read.value.frames.find((entry) => entry.id === "node-b")?.source, undefined);
});

test("moving a projected artboard keeps its HTML and its digest identity", () => {
  const source = stored();
  const read = readEditorScene(editorSceneOf(source, DESIGN, REVISION));
  assert.equal(read.ok, true);
  const moved = {
    ...read.value,
    frames: read.value.frames.map((frame) => (frame.id === "html-a" ? { ...frame, x: 64, y: 32 } : frame)),
  };
  const target = editorTargetOf(moved, source);
  const checked = validateSceneV2(target);
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.reason} ${checked.path}`);
  const frame = checked.value.frames.find((entry) => entry.id === "html-a") as SceneV2Frame & { html: string };
  assert.equal(frame.html, HTML);
  assert.equal(frame.x, 64);
  assert.equal(frame.y, 32);
  const overrides = frame.overrides as { htmlDigest?: string } | undefined;
  assert.equal(overrides?.htmlDigest, DIGEST);
  assert.equal("source" in frame, false);
});

test("the canvas page reads and checks its own scenes with the editor reader", () => {
  const page = canvasEditorSource();
  const api = readFileSync(new URL("../apps/dashboard/src/canvas/scene-api.ts", import.meta.url), "utf8");
  assert.equal(page.includes("validateScene("), false, "the persisted v1 reader cannot judge an editor scene");
  assert.match(page, /readEditorScene\(next\)/);
  assert.match(api, /readEditorScene\(body\.scene\)/);
});

test("a frame that is not an object is handed to the validator instead of breaking the projector", () => {
  const source = stored();
  const target = editorTargetOf(
    { formatVersion: 1, pages: [{ id: "page-1", name: "Page" }], frames: [null] } as unknown as Scene,
    source,
  );
  assert.deepEqual((target as unknown as { frames: unknown[] }).frames, [null], "the projector leaves the frame alone");
  const checked = validateSceneV2(target);
  assert.equal(checked.ok, false, "the validator is the one that judges it");
  if (checked.ok) return;
  assert.deepEqual([checked.reason, checked.path], ["malformed_scene", "frames[0]"]);
  const scalar = editorTargetOf(
    { formatVersion: 1, pages: [{ id: "page-1", name: "Page" }], frames: ["nope"] } as unknown as Scene,
    source,
  );
  const refused = validateSceneV2(scalar);
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.deepEqual([refused.reason, refused.path], ["malformed_scene", "frames[0]"]);
});

const artboardWith = (extra: Record<string, unknown>): SceneV2 => {
  const checked = validateSceneV2({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page" }],
    frames: [
      {
        id: "html-a",
        name: "Home",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        html: HTML,
        mode: "fluid",
        page: "page-1",
        overrides: { htmlDigest: DIGEST, entries: [] },
        ...extra,
      },
    ],
  });
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.reason} ${checked.path}`);
  return checked.value;
};

test("a move keeps isInteractive and every field the change does not touch", () => {
  const source = artboardWith({ isInteractive: true, locked: false, delivery: "approved", future: { tag: "keep" } });
  const read = readEditorScene(editorSceneOf(source, DESIGN, REVISION));
  assert.equal(read.ok, true, read.ok ? "" : `${read.reason} ${read.path}`);
  const projected = read.value.frames[0] as SceneFrame & Record<string, unknown>;
  assert.deepEqual(
    [projected.isInteractive, projected.locked, projected.delivery, projected.page],
    [true, false, "approved", "page-1"],
    "the projection carries the flags the editor must not drop",
  );
  assert.deepEqual(projected.future, { tag: "keep" }, "a field this version does not know survives too");
  const moved = { ...read.value, frames: [{ ...projected, x: 64 }] };
  const target = editorTargetOf(moved as unknown as Scene, source);
  const checked = validateSceneV2(target);
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.reason} ${checked.path}`);
  const frame = checked.value.frames[0] as SceneV2Frame & Record<string, unknown>;
  assert.deepEqual(
    [frame.isInteractive, frame.locked, frame.delivery, frame.page, frame.x],
    [true, false, "approved", "page-1", 64],
    "the move keeps them",
  );
  assert.deepEqual(frame.future, { tag: "keep" });
  assert.equal((frame.overrides as { htmlDigest?: string }).htmlDigest, DIGEST);
  const operations = diffSceneOperations(source as never, checked.value as never);
  assert.deepEqual(
    operations.map((op: { op: string }) => op.op),
    ["update_frame"],
    "a move is a move, never a whole-scene replacement",
  );
  const replay = applySceneOperations(source, operations);
  assert.equal(replay.ok, true);
  if (!replay.ok) return;
  assert.equal(canonicalScene(replay.value.scene), canonicalScene(checked.value), "the operations reproduce the move");
});

test("reading and sending back a stale overrides digest repairs nothing", () => {
  const stale = "0".repeat(64);
  const source = artboardWith({ overrides: { htmlDigest: stale, entries: [] } });
  const projected = editorSceneOf(source, DESIGN, REVISION);
  const target = editorTargetOf(projected, source);
  const checked = validateSceneV2(target);
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.reason} ${checked.path}`);
  const overrides = (checked.value.frames[0] as SceneV2Frame & { overrides?: { htmlDigest?: string } }).overrides;
  assert.equal(overrides?.htmlDigest, stale, "the stored digest survives the roundtrip");
  assert.deepEqual(
    diffSceneOperations(source as never, checked.value as never),
    [],
    "an unchanged send-back is a no-op",
  );
});

test("an html change does rebind the overrides to the new digest", () => {
  const source = artboardWith({});
  const read = readEditorScene(editorSceneOf(source, DESIGN, REVISION));
  assert.equal(read.ok, true);
  const retitled = read.value.frames.map((frame) => ({ ...frame, name: "Home 2" }));
  const withNewHtml = editorTargetOf({ ...read.value, frames: retitled } as unknown as Scene, source);
  const checked = validateSceneV2(withNewHtml);
  assert.equal(checked.ok, true);
  const overrides = (checked.value.frames[0] as { overrides?: { htmlDigest?: string } }).overrides;
  assert.equal(overrides?.htmlDigest, DIGEST, "the digest still describes the stored html");
});
