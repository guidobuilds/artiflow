import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";

import { artboardPickPath } from "../apps/dashboard/src/canvas/artboard-source.ts";
import { artboardPreviewKeyOf } from "../apps/dashboard/src/canvas/artboard-preview.ts";
import { canvasAddressOf, frameCenterPan } from "../apps/dashboard/src/canvas/canvas-address.ts";
import {
  canvasSearch,
  parseCanvasSearch,
  parseDeckSearch,
  presentMigrationOf,
} from "../apps/dashboard/src/route-search.ts";
import {
  compareRevisionsAllowed,
  restoreRevisionAllowed,
  UNKNOWN_REVISION_NOTICE,
  viewingRevisionLabel,
} from "../apps/dashboard/src/revisions/revision-access.ts";
import { editorHref, editorLinkLabel } from "../apps/api/src/viewer/revisions.ts";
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

test("restore is offered to an editor looking at another revision, and never to a reader", () => {
  assert.equal(restoreRevisionAllowed({ canEdit: true, viewingId: "old", currentId: "new" }), true);
  assert.equal(restoreRevisionAllowed({ canEdit: false, viewingId: "old", currentId: "new" }), false);
  assert.equal(restoreRevisionAllowed({ canEdit: true, viewingId: "new", currentId: "new" }), false);
  assert.equal(restoreRevisionAllowed({ canEdit: true, viewingId: null, currentId: "new" }), false);
  assert.equal(viewingRevisionLabel(4), "Viewing revision 4");
  assert.equal(compareRevisionsAllowed("canvas"), true);
  assert.equal(compareRevisionsAllowed("deck"), true);
  assert.equal(compareRevisionsAllowed("html"), false);
  assert.equal(compareRevisionsAllowed("markdown"), false);
  assert.equal(compareRevisionsAllowed(undefined), false);
  assert.equal(UNKNOWN_REVISION_NOTICE, "This revision does not exist.");
  const chrome = source("../apps/dashboard/src/revisions/RevisionChrome.tsx");
  assert.match(chrome, /restoreRevisionAllowed\(/);
  assert.match(chrome, /restoreRevision\(/);
  assert.match(chrome, /viewingRevisionLabel\(pinned\.number\)/);
  assert.match(chrome, /aria-label="Revisions"/);
  assert.equal(chrome.includes("canEdit === true &&"), false, "the button is not gated by a second inline rule");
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

test("the old viewer sends a deck to /deck and labels that link as a deck", () => {
  const id = "5f1d6f4b-1b2e-4d7a-9d3f-6a2b8c0e1f22";
  assert.equal(editorHref(id, "deck"), `/deck/${id}`);
  assert.equal(editorHref(id, "canvas"), `/canvas/${id}`);
  assert.equal(editorHref(id, "markdown"), `/edit/${id}`);
  assert.equal(editorHref(id, "html"), `/view/${id}`);
  assert.equal(editorLinkLabel("deck"), "Open the deck");
  assert.equal(editorLinkLabel("canvas"), "Open the editor");
  assert.equal(editorLinkLabel("markdown"), "Open the editor");
  assert.equal(editorLinkLabel("html"), "Open in the app");
  const revisions = source("../apps/api/src/viewer/revisions.ts");
  assert.match(revisions, /editorLinkLabel\(input\.kind\)/);
});
