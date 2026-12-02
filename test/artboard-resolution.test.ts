import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, SCENE_MAX_ARTBOARD_HTML_BYTES, validateScene, type Scene } from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import { resolveSceneArtboards, type ArtboardReadDeps } from "../apps/api/src/viewer/artboards.ts";

const HTML_A = "<!doctype html><html><body><h1>Pinned</h1></body></html>";
const HTML_B = "<!doctype html><html><body><h1>Other</h1></body></html>";

const scene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [
      { id: "a", name: "A", x: 0, y: 0, w: 390, h: 640, html: HTML_A, mode: "fluid", page: FIXTURE_PAGE.id },
      { id: "b", name: "B", x: 430, y: 0, w: 390, h: 640, html: HTML_B, mode: "fixed", page: FIXTURE_PAGE.id },
      { id: "c", name: "C", x: 860, y: 0, w: 390, h: 640, nodes: [], page: FIXTURE_PAGE.id },
    ],
  }) as unknown as Scene;

const emptyArtboardScene = (): Scene =>
  ({
    ...scene(),
    frames: [{ id: "a", name: "A", x: 0, y: 0, w: 390, h: 640, html: "", mode: "fluid", page: FIXTURE_PAGE.id }],
  }) as unknown as Scene;

const throwingDeps = (seen: string[] = []): ArtboardReadDeps => ({
  origin: "https://artiflow.test",
  maxBytes: 1024,
  sourceOf: async (artifactId, revisionId) => {
    seen.push(`${artifactId}:${revisionId}`);
    throw new Error("an inline artboard never reads a stored source");
  },
  bytesOf: async () => {
    throw new Error("an inline artboard never reads stored bytes");
  },
});

test("an inline artboard resolves from the scene and never reads a stored source", async () => {
  const seen: string[] = [];
  const artboards = await resolveSceneArtboards(scene(), "user-1", throwingDeps(seen));
  const a = artboards.a;
  assert.equal(a?.kind, "ready");
  assert.equal(a !== undefined && a.kind === "ready" ? a.html : null, HTML_A);
  assert.equal(a !== undefined && a.kind === "ready" ? a.origin : null, "https://artiflow.test");
  const b = artboards.b;
  assert.equal(b !== undefined && b.kind === "ready" ? b.html : null, HTML_B);
  assert.deepEqual(seen, [], "no source row is looked up");
});

test("an anonymous viewer reads the inline artboards the design already carries", async () => {
  const artboards = await resolveSceneArtboards(scene(), null, throwingDeps());
  assert.equal(artboards.a?.kind, "ready");
  assert.equal(artboards.b?.kind, "ready");
});

test("a frame without html resolves no artboard", async () => {
  const artboards = await resolveSceneArtboards(scene(), "user-1", throwingDeps());
  assert.equal(artboards.c, undefined);
});

test("an artboard without html is reported by name instead of embedded", async () => {
  const artboards = await resolveSceneArtboards(emptyArtboardScene(), "user-1", throwingDeps());
  assert.deepEqual(artboards.a, { kind: "unavailable", reason: "invalid" });
  assert.equal(artboards.a !== undefined && "html" in artboards.a, false, "no document is carried for it");
});

test("the inline budget is enforced when the scene is written, never when it is read", () => {
  const oversized = validateScene({
    ...scene(),
    frames: [
      {
        id: "a",
        name: "A",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        html: "x".repeat(SCENE_MAX_ARTBOARD_HTML_BYTES + 1),
        mode: "fluid",
        page: FIXTURE_PAGE.id,
      },
    ],
  });
  assert.equal(oversized.ok, false, "an artboard above the inline budget cannot be stored");
  assert.equal(oversized.ok === false ? oversized.reason : "", "artboard_html_too_large");
  assert.equal(oversized.ok === false ? oversized.path : "", "frames[0].html");
});
