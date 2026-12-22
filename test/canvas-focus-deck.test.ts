import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";

import { sceneHandoffOf } from "../apps/dashboard/src/canvas/scene-surface.ts";
import { deckFrameFallsBack, deckSlideOf, deckStepOf } from "../apps/dashboard/src/deck/deck-slides.ts";
import { openSurfaceHref, ownArtifactOpenHref } from "../apps/dashboard/src/lib/library-access.ts";
import {
  canvasRouteOf,
  canvasSearch,
  deckSearch,
  parseCanvasSearch,
  parseDeckSearch,
  presentMigrationOf,
} from "../apps/dashboard/src/lib/route-search.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const slides = [{ id: "one" }, { id: "two" }, { id: "three" }];

test("canvas search reads a legacy focus link as Play, keeps page and revision, and falls back on a bad width", () => {
  assert.deepEqual(parseCanvasSearch({ present: "board-a", view: "focus", frame: "board-b", width: "390" }), {
    view: "play",
    frame: "board-b",
    width: 390,
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "board-b" }), {
    view: "play",
    frame: "board-b",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "board-b", width: "999" }), {
    view: "play",
    frame: "board-b",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "board-b", width: 1280 }), {
    view: "play",
    frame: "board-b",
    width: 1280,
  });
  assert.deepEqual(parseCanvasSearch({ view: "play", frame: "board-b", width: "390" }), {
    view: "play",
    frame: "board-b",
    width: 390,
  });
  assert.deepEqual(parseCanvasSearch({ view: "play", frame: "board-b", present: "board-a" }), {
    view: "play",
    frame: "board-b",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ present: "board-a" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ page: "review", frame: "board-b" }), { page: "review", frame: "board-b" });
  assert.deepEqual(parseCanvasSearch({ revision: "11111111-1111-4111-8111-111111111111" }), {
    revision: "11111111-1111-4111-8111-111111111111",
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus" }), {});
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "   " }), {});
  assert.deepEqual(parseCanvasSearch({ view: "play" }), {});
  assert.deepEqual(parseCanvasSearch({ frame: "f".repeat(201) }), {});
  assert.deepEqual(canvasSearch({ view: "play", frame: "board-a" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(canvasSearch({}), {});
  assert.deepEqual(canvasSearch({ view: "play", frame: "board-b", width: 390, page: "review" }), {
    view: "play",
    frame: "board-b",
    width: 390,
    page: "review",
  });
  assert.deepEqual(parseCanvasSearch(canvasSearch({ view: "play", frame: "board-b", width: null })), {
    view: "play",
    frame: "board-b",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(canvasSearch({ view: "play", frame: "" }), {});
  assert.deepEqual(canvasSearch({ frame: "board-b" }), { frame: "board-b" });
  assert.equal(JSON.stringify(canvasSearch({ view: "play", frame: "board-b" })).includes("focus"), false);
  assert.deepEqual(presentMigrationOf({ present: "board-a" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.equal(presentMigrationOf({ view: "focus", frame: "board-b" }), null);
  assert.deepEqual(presentMigrationOf({ present: "board-a", view: "focus", frame: "board-b", width: "390" }), {
    view: "play",
    frame: "board-b",
    width: 390,
  });
});

test("a legacy focus route opens Play on that frame and keeps the width", () => {
  assert.deepEqual(canvasRouteOf(parseCanvasSearch({ view: "focus", frame: "two", width: "390" })), {
    view: "play",
    frame: "two",
    page: null,
    width: 390,
    revision: null,
    compare: null,
    embed: null,
  });
  assert.deepEqual(canvasRouteOf(parseCanvasSearch({ view: "focus", embed: "1" })), {
    view: "canvas",
    frame: null,
    page: null,
    width: DEFAULT_ARTBOARD_VIEWPORT,
    revision: null,
    compare: null,
    embed: "1",
  });
});

test("deck search and stepping keep a known slide and fall back to the first", () => {
  assert.deepEqual(parseDeckSearch({ frame: " two " }), { frame: "two" });
  assert.deepEqual(parseDeckSearch({ frame: "two", revision: "rev-1" }), { frame: "two", revision: "rev-1" });
  assert.deepEqual(parseDeckSearch({ revision: "   " }), {});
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
});

test("the deck header is the shared artifact top bar with capability-gated actions", () => {
  const page = source("../apps/dashboard/src/deck/DeckPage.tsx");
  const deckBar = source("../apps/dashboard/src/deck/deck-bar.tsx");
  assert.match(page, /import \{ ArtifactTopBar \} from "@\/components\/chrome\/artifact-top-bar\.tsx";/);
  assert.match(page, /<ArtifactTopBar/);
  assert.match(page, /kind="deck"/);
  assert.match(page, /titleId="deck-title"/);
  assert.match(page, /labelledBy="deck-title"/);
  assert.match(page, /<VersionHistoryPanel/, "the deck history lives in the shared panel");
  assert.equal(page.includes("RevisionChrome"), false, "the revision strip is gone");
  assert.match(page, /panelNode =[\s\S]*?panel\.panel === "history"/);
  assert.match(page, /artifactControlsOf\(\{/);
  assert.match(page, /access: role,/);
  assert.match(page, /artifact: "deck"/);
  assert.match(page, /canDelete=\{canDelete\}/);
  assert.match(page, /capabilities\?\.delete === true/);
  assert.match(page, /published\.revisionNumber > 0 \? published\.revisionNumber : null/);
  assert.match(page, /onPlay=\{enterPlay\}/, "Play enters play mode");
  assert.equal(page.includes(">Present<"), false, "the stage Present button is gone");
  assert.match(deckBar, /onFullToggle/, "the play bar carries the full screen toggle");
  assert.match(page, /onExit=\{exitPlay\}/);
  assert.equal(page.includes("deck-stage-presented"), false, "the bespoke presented stage is gone");
  assert.equal(page.includes("<ShareModal"), false, "the shared bar owns Share");
  assert.equal(page.includes("<DeleteModal"), false, "the shared bar owns Delete");
  assert.equal(page.includes("setPanel"), false, "the local share and delete panels are gone");
  assert.match(page, /open: panel\.panel === "history"/, "history is open only while its panel is open");
  assert.match(
    page,
    /onToggle: \(\) => \{\s*closeSlides\(\);\s*panel\.toggle\("history"\);\s*\}/,
    "the history button closes the slide list and toggles always",
  );
  assert.equal(page.includes("canvas-topbar"), false, "the deck no longer draws the canvas bar");
  assert.equal(page.includes("getScene("), false, "a deck never loads the editor draft");
});

test("Play renders inside the canvas shell, and the deck reuses the canvas renderers", () => {
  const workspace = source("../apps/dashboard/src/canvas/canvas-workspace.tsx");
  const play = source("../apps/dashboard/src/canvas/stage/PlayMode.tsx");
  const stage = source("../apps/dashboard/src/deck/DeckStage.tsx");
  const page = source("../apps/dashboard/src/deck/DeckPage.tsx");
  const router = source("../apps/dashboard/src/router.tsx");
  const loaders = source("../apps/dashboard/src/access/artifact-loaders.ts");
  const caddy = source("../docker/Caddyfile");
  const vite = source("../apps/dashboard/vite.config.ts");
  assert.match(workspace, /<CanvasStage/);
  assert.match(workspace, /<PlayMode/);
  const playMode = source("../apps/dashboard/src/canvas/hooks/usePlayMode.ts");
  assert.match(playMode, /replace: true/);
  assert.match(play, /<ArtboardCard/);
  assert.match(play, /\binteractive\b/);
  assert.match(play, /textEditing=\{false\}/);
  assert.match(play, /<FrameScenePins frame=\{frame\} \/>/);
  assert.match(play, /useDismissLayer\(true, onExit, DISMISS_LEVEL\.play\);/);
  assert.equal(play.includes('event.key === "Escape"'), false);
  assert.match(stage, /useNodeRenderers/);
  assert.match(stage, /<ArtboardCard/);
  assert.match(stage, /frameNodesOf\(frame\)/);
  assert.equal(page.includes("This deck has no slides yet."), false, "the old empty paragraph is gone");
  assert.match(page, /<ArtifactEmpty/);
  assert.match(
    page,
    /return <AccessFailureScreen code=\{answer\.code\} version=\{revision !== null\} onRetry=\{retry\} \/>;/,
  );
  assert.match(page, /This artifact is not a deck, so it has no deck presentation\./);
  assert.match(page, /\$\{index \+ 1\} \/ \$\{total\}/);
  assert.match(page, /<DeckBar/);
  assert.match(page, /deckSearch\(\{\s*frame: next,\s*revision: nextRevision,\s*compare:/);
  assert.equal(page.includes("getScene("), false, "a deck never loads the editor draft");
  assert.match(router, /path: "\/deck\/\$artifactId"/);
  assert.match(loaders, /queryFn: \(\) => getPublishedScene\(params\.artifactId\)/);
  assert.match(caddy, /try_files \{path\} \/index\.html/);
  assert.equal(caddy.includes("/canvas"), false, "the edge does not special-case the canvas path");
  assert.equal(caddy.includes("/view"), false, "the edge does not special-case the app view path");
  assert.match(caddy, /try_files \{path\} \/index\.html/);
  assert.equal(vite.includes('"/deck"'), false);
  assert.equal(vite.includes('"/canvas"'), false);
  assert.equal(vite.includes('"/view"'), false, "the dev proxy does not send /view to the API");
});
