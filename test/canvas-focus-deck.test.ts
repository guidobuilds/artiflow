import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";

import { focusPlanOf } from "../apps/dashboard/src/canvas/canvas-focus.ts";
import { sceneHandoffOf } from "../apps/dashboard/src/canvas/scene-surface.ts";
import { deckFrameFallsBack, deckSlideOf, deckStepOf } from "../apps/dashboard/src/deck/deck-slides.ts";
import { openSurfaceHref, ownArtifactOpenHref } from "../apps/dashboard/src/library-access.ts";
import { canvasSearch, deckSearch, parseCanvasSearch, parseDeckSearch } from "../apps/dashboard/src/route-search.ts";
import { editorHref } from "../apps/api/src/viewer/revisions.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const slides = [{ id: "one" }, { id: "two" }, { id: "three" }];

test("canvas search keeps focus beside present and falls back on a bad width", () => {
  assert.deepEqual(parseCanvasSearch({ present: "board-a", view: "focus", frame: "board-b", width: "390" }), {
    present: "board-a",
    view: "focus",
    frame: "board-b",
    width: 390,
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "board-b" }), {
    view: "focus",
    frame: "board-b",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "board-b", width: "999" }), {
    view: "focus",
    frame: "board-b",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "board-b", width: 1280 }), {
    view: "focus",
    frame: "board-b",
    width: 1280,
  });
  assert.deepEqual(parseCanvasSearch({ view: "play", frame: "board-b", present: "board-a" }), { present: "board-a" });
  assert.deepEqual(parseCanvasSearch({ view: "focus" }), {});
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "   " }), {});
  assert.deepEqual(canvasSearch("board-a"), { present: "board-a" });
  assert.deepEqual(canvasSearch(null), {});
  assert.deepEqual(canvasSearch({ present: "board-a", view: "focus", frame: "board-b", width: 390 }), {
    present: "board-a",
    view: "focus",
    frame: "board-b",
    width: 390,
  });
  assert.deepEqual(parseCanvasSearch(canvasSearch({ view: "focus", frame: "board-b", width: null })), {
    view: "focus",
    frame: "board-b",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(canvasSearch({ present: null, view: "focus", frame: "" }), {});
});

test("an unknown focus frame plans a return to the canvas, and a known one stays", () => {
  assert.deepEqual(focusPlanOf(slides, null), { kind: "canvas" });
  assert.deepEqual(focusPlanOf(slides, { frame: "missing", width: 390 }), { kind: "canvas" });
  assert.deepEqual(focusPlanOf(slides, { frame: "two", width: 390 }), {
    kind: "focus",
    frameId: "two",
    width: 390,
  });
});

test("deck search and stepping keep a known slide and fall back to the first", () => {
  assert.deepEqual(parseDeckSearch({ frame: " two " }), { frame: "two" });
  assert.deepEqual(parseDeckSearch({}), {});
  assert.deepEqual(parseDeckSearch({ frame: 3 }), {});
  assert.deepEqual(deckSearch("two"), { frame: "two" });
  assert.deepEqual(deckSearch(null), {});
  assert.deepEqual(parseDeckSearch(deckSearch("two")), { frame: "two" });
  assert.equal(deckSlideOf(slides, "two")?.id, "two");
  assert.equal(deckSlideOf(slides, "missing")?.id, "one");
  assert.equal(deckSlideOf(slides, null)?.id, "one");
  assert.equal(deckSlideOf([], "one"), null);
  assert.equal(deckStepOf(slides, "two", 1), "three");
  assert.equal(deckStepOf(slides, "two", -1), "one");
  assert.equal(deckStepOf(slides, "three", 1), null);
  assert.equal(deckStepOf(slides, "missing", 1), "two", "an unknown id steps from the first slide");
  assert.equal(deckFrameFallsBack(slides, "missing"), true);
  assert.equal(deckFrameFallsBack(slides, "two"), false);
  assert.equal(deckFrameFallsBack(slides, null), false);
  assert.equal(deckFrameFallsBack([], "missing"), false);
});

test("a deck on the canvas route and a canvas on the deck route hand off", () => {
  const id = "5f1d6f4b-1b2e-4d7a-9d3f-6a2b8c0e1f22";
  assert.equal(sceneHandoffOf("canvas", "deck", id), `/deck/${id}`);
  assert.equal(sceneHandoffOf("deck", "canvas", id), `/canvas/${id}`);
  assert.equal(sceneHandoffOf("canvas", "canvas", id), null);
  assert.equal(sceneHandoffOf("deck", "deck", id), null);
  assert.equal(sceneHandoffOf("canvas", "html", id), null);
  assert.equal(sceneHandoffOf("deck", "markdown", id), null);
  assert.equal(sceneHandoffOf("canvas", "deck", "a b"), "/deck/a%20b");
  const canvas = source("../apps/dashboard/src/canvas/CanvasEditorPage.tsx");
  const deck = source("../apps/dashboard/src/deck/DeckPage.tsx");
  assert.match(canvas, /sceneHandoffOf\("canvas", kind, artifactId\)/);
  assert.match(canvas, /to: "\/deck\/\$artifactId"/);
  assert.match(canvas, /replace: true/);
  assert.match(deck, /sceneHandoffOf\("deck", kind, artifactId\)/);
  assert.match(deck, /to: "\/canvas\/\$artifactId"/);
  assert.match(deck, /if \(handoff !== null\) return <DeckNotice text="Opening canvas…" busy \/>/);
});

test("a deck opens at /deck and is never sent to the canvas editor", () => {
  const id = "5f1d6f4b-1b2e-4d7a-9d3f-6a2b8c0e1f22";
  assert.equal(openSurfaceHref("deck", id), `/deck/${id}`);
  assert.equal(ownArtifactOpenHref("deck", id), `/deck/${id}`);
  assert.equal(editorHref(id, "deck"), null, "a deck has no editor href");
  assert.equal(editorHref(id, "canvas"), `/canvas/${id}`);
  assert.equal(editorHref(id, "markdown"), `/edit/${id}`);
  assert.equal(editorHref(id, "html"), null);
});

test("focus stays an overlay on the mounted stage, and the deck reuses the canvas renderers", () => {
  const workspace = source("../apps/dashboard/src/canvas/canvas-workspace.tsx");
  const focus = source("../apps/dashboard/src/canvas/stage/FocusMode.tsx");
  const stage = source("../apps/dashboard/src/deck/DeckStage.tsx");
  const page = source("../apps/dashboard/src/deck/DeckPage.tsx");
  const router = source("../apps/dashboard/src/router.tsx");
  const caddy = source("../docker/Caddyfile");
  const vite = source("../apps/dashboard/vite.config.ts");
  assert.match(workspace, /<CanvasStage/);
  assert.match(workspace, /<FocusMode/);
  assert.match(workspace, /replace: true/);
  assert.match(focus, /Back to canvas/);
  assert.match(focus, /ARTBOARD_VIEWPORT_WIDTHS/);
  assert.match(focus, /useDismissLayer\(open, onExit, DISMISS_LEVEL\.dialog\);/);
  assert.match(focus, /<ArtboardCard/);
  assert.match(focus, /\binteractive\b/);
  assert.equal(focus.includes('event.key === "Escape"'), false);
  assert.match(stage, /useNodeRenderers/);
  assert.match(stage, /<ArtboardCard/);
  assert.match(stage, /frameNodesOf\(frame\)/);
  assert.match(page, /This deck has no slides yet\./);
  assert.match(page, /This deck does not exist or is not shared with you\./);
  assert.match(page, /This artifact is not a deck, so it has no deck presentation\./);
  assert.match(page, /\{index \+ 1\} \/ \{total\}/);
  assert.match(page, /requestFullscreen/);
  assert.match(page, /deckSearch\(next\)/);
  assert.equal(page.includes("getScene("), false, "a deck never loads the editor draft");
  assert.match(router, /path: "\/deck\/\$artifactId"/);
  assert.match(router, /queryFn: \(\) => getPublishedScene\(params\.artifactId\)/);
  assert.match(caddy, /try_files \{path\} \/index\.html/);
  assert.equal(caddy.includes("/canvas"), false, "the edge does not special-case the canvas path");
  assert.equal(vite.includes('"/deck"'), false);
  assert.equal(vite.includes('"/canvas"'), false);
});
