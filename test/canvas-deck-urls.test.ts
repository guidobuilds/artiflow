import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";

import { artboardPickPath } from "../apps/dashboard/src/canvas/artboard-source.ts";
import { artboardPreviewKeyOf } from "../apps/dashboard/src/canvas/artboard-preview.ts";
import { canvasAddressOf, frameCenterPan } from "../apps/dashboard/src/canvas/canvas-address.ts";
import {
  canvasSearch,
  deckSearch,
  parseCanvasSearch,
  parseDeckSearch,
  presentMigrationOf,
} from "../apps/dashboard/src/route-search.ts";
import type { SceneFrame } from "@artiflow/domain/scene";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const scene = {
  pages: [
    { id: "home", name: "Home" },
    { id: "review", name: "Review" },
  ],
  frames: [
    { id: "board-a", page: "home" },
    { id: "board-b", page: "review" },
  ],
};

test("canvas and deck search share the viewer names and drop what they cannot use", () => {
  assert.deepEqual(parseCanvasSearch({ view: "play", frame: "board-a", width: "390", page: "review" }), {
    view: "play",
    frame: "board-a",
    width: 390,
    page: "review",
  });
  assert.deepEqual(parseCanvasSearch({ frame: "board-a", page: "review" }), { frame: "board-a", page: "review" });
  assert.deepEqual(parseCanvasSearch({ view: "canvas", frame: "board-a" }), { frame: "board-a" });
  assert.deepEqual(parseCanvasSearch({ view: "play", frame: "nope", page: "missing" }), {
    view: "play",
    frame: "nope",
    width: DEFAULT_ARTBOARD_VIEWPORT,
    page: "missing",
  });
  assert.deepEqual(parseCanvasSearch({ frame: "\u0001" }), {});
  assert.deepEqual(parseCanvasSearch({ page: "p".repeat(201) }), {});
  assert.deepEqual(canvasSearch({ view: "play", frame: "board-a", width: 390, revision: "rev-1" }), {
    view: "play",
    frame: "board-a",
    width: 390,
    revision: "rev-1",
  });
  assert.deepEqual(parseCanvasSearch({ revision: "rev-1", compare: "rev-2" }), {
    revision: "rev-1",
    compare: "rev-2",
  });
  assert.deepEqual(parseCanvasSearch({ compare: "rev-2" }), {}, "compare is ignored without revision");
  assert.deepEqual(parseCanvasSearch({ revision: "rev-1", compare: "bad\u0001" }), { revision: "rev-1" });
  assert.deepEqual(canvasSearch({ revision: "rev-1", compare: "rev-2" }), { revision: "rev-1", compare: "rev-2" });
  assert.deepEqual(parseDeckSearch({ revision: "rev-1", compare: "rev-2" }), {
    revision: "rev-1",
    compare: "rev-2",
  });
  assert.deepEqual(parseDeckSearch({ compare: "rev-2" }), {});
  assert.deepEqual(deckSearch({ revision: "rev-1", compare: "rev-2" }), { revision: "rev-1", compare: "rev-2" });
  assert.deepEqual(presentMigrationOf({ present: "board-a", page: "review" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
    page: "review",
  });
  assert.deepEqual(parseDeckSearch({ frame: "slide-2", revision: "rev-9", view: "play" }), {
    frame: "slide-2",
    revision: "rev-9",
  });
  assert.deepEqual(parseDeckSearch({ frame: "missing" }), { frame: "missing" });
});

test("an unknown page or frame falls back without inventing a target", () => {
  assert.deepEqual(canvasAddressOf(scene, { frame: "board-b", page: "home" }), {
    pageId: "review",
    frameId: "board-b",
  });
  assert.deepEqual(canvasAddressOf(scene, { frame: null, page: "review" }), { pageId: "review", frameId: null });
  assert.deepEqual(canvasAddressOf(scene, { frame: "gone", page: "gone" }), { pageId: null, frameId: null });
  assert.deepEqual(canvasAddressOf(scene, { frame: null, page: null }), { pageId: null, frameId: null });
  assert.deepEqual(
    frameCenterPan({ viewport: { w: 800, h: 600 }, scale: 1, placement: { x: 100, y: 40 }, frame: { w: 200, h: 100 } }),
    {
      x: 200,
      y: 210,
    },
  );
});

test("the compare route carries both revision ids and is dropped without revision", () => {
  assert.equal(parseCanvasSearch({ revision: "old", compare: "other" }).compare, "other");
  assert.equal("compare" in parseCanvasSearch({ compare: "other" }), false);
  assert.equal("compare" in parseDeckSearch({ compare: "other" }), false);
});

test("a pinned revision is part of the published pick URL and the preview cache key", () => {
  const id = "5f1d6f4b-1b2e-4d7a-9d3f-6a2b8c0e1f22";
  const revision = "11111111-1111-4111-8111-111111111111";
  assert.equal(
    artboardPickPath(id, "home", true, revision),
    `/api/artifacts/${id}/published/frames/home/pick?revision=${revision}`,
  );
  assert.equal(artboardPickPath(id, "home", true), `/api/artifacts/${id}/published/frames/home/pick`);
  assert.equal(artboardPickPath(id, "home", true, null), `/api/artifacts/${id}/published/frames/home/pick`);
  assert.equal(
    artboardPickPath(id, "home", false, revision),
    `/api/artifacts/${id}/frames/home/pick`,
    "an editor draft pick never pins a revision",
  );
  const frame = { id: "home", name: "Home", x: 0, y: 0, w: 10, h: 10, nodes: [], html: "<p>Home</p>" } as SceneFrame;
  const current = artboardPreviewKeyOf(id, frame, "system");
  const pinned = artboardPreviewKeyOf(id, frame, "system", revision);
  assert.notEqual(current, pinned);
  assert.equal(artboardPreviewKeyOf(id, frame, "system", null), current);
  const card = source("../apps/dashboard/src/canvas/artboard-frame.tsx");
  const deck = source("../apps/dashboard/src/deck/DeckStage.tsx");
  const focus = source("../apps/dashboard/src/canvas/stage/FocusMode.tsx");
  const play = source("../apps/dashboard/src/canvas/stage/PresentMode.tsx");
  assert.match(card, /publishedRevision/);
  assert.match(deck, /publishedRevision=\{publishedRevision\}/);
  assert.match(focus, /publishedRevision=\{publishedRevision\}/);
  assert.match(play, /publishedRevision=\{publishedRevision\}/);
});
