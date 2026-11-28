import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  SCENE_FORMAT_VERSION,
  readEditorScene,
  validateScene,
  validateSceneV2,
  type SceneFrame,
  type SceneV2,
  type SceneV2Frame,
} from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";

import { editorSceneOf, editorTargetOf } from "../apps/api/src/viewer/editor-scene.ts";

const DESIGN = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const HTML = "<!doctype html><html><body><h1>Turno</h1></body></html>";
const DIGEST = sceneArtboardDigest(HTML);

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
  const projected = editorSceneOf(stored(), DESIGN);
  assert.equal(projected.formatVersion, SCENE_FORMAT_VERSION);
  const read = readEditorScene(projected);
  assert.equal(read.ok, true, read.ok ? "" : `${read.reason} ${read.path}`);
  const frame = read.value.frames.find((entry) => entry.id === "html-a") as SceneFrame;
  assert.equal(frame.source?.revisionId, DIGEST);
  assert.equal(frame.overrides?.sourceRevisionId, DIGEST);
  assert.deepEqual(frame.nodes, []);
  assert.equal((frame as unknown as { html?: string }).html, undefined);
  assert.deepEqual(read.value.pages, stored().pages);
  assert.deepEqual(read.value.guides, stored().guides);
  assert.equal(read.value.frames.find((entry) => entry.id === "node-b")?.source, undefined);
});

test("moving a projected artboard keeps its HTML and its digest identity", () => {
  const source = stored();
  const read = readEditorScene(editorSceneOf(source, DESIGN));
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
  const page = readFileSync(new URL("../apps/dashboard/src/CanvasEditorPage.tsx", import.meta.url), "utf8");
  const api = readFileSync(new URL("../apps/dashboard/src/scene-api.ts", import.meta.url), "utf8");
  assert.equal(page.includes("validateScene("), false, "the persisted v1 reader cannot judge an editor scene");
  assert.match(page, /readEditorScene\(next\)/);
  assert.match(api, /readEditorScene\(body\.scene\)/);
});
