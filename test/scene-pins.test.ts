import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import {
  artboardPinsOf,
  elementPinOffset,
  sceneCommentPermission,
  sceneNodeAnchorAt,
  sceneOrphanLine,
  scenePinViewportOffset,
  sceneThreadPlacement,
  SCENE_ORPHAN_TITLE,
} from "@artiflow/domain/scene-thread-placement";

import { renderSceneDocument, type SceneArtboards } from "../apps/api/src/viewer/scene.ts";
import { sceneThreadPlacement as viewerPlacement } from "../apps/api/src/viewer/comments-data.ts";

const scene = (frames: Scene["frames"], nodes?: Scene["nodes"]): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    frames,
    ...(nodes === undefined ? {} : { nodes }),
  }) as Scene;

const pinMarkup = (html: string): string[] => html.match(/<span class="scene-pin"[^>]*>[^<]*<\/span>/g) ?? [];

const board = {
  kind: "board-point" as const,
  boardId: "home",
  nodeId: "node-1",
  x: 0.25,
  y: 0.5,
};

const slide = {
  kind: "slide-point" as const,
  slideId: "home",
  nodeId: "card",
  x: 0.25,
  y: 0.5,
};

test("board pins share the old viewer's frame-local position and number", () => {
  const design = scene([
    {
      id: "home",
      name: "Home",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      nodes: [{ id: "node-1", type: "rect", x: 40, y: 20, w: 100, h: 60, fill: "#fff" }],
    },
  ]);
  const threads = [
    { id: "other", anchor: { kind: "text-range", startLine: 1, startCol: 1, endLine: 1, endCol: 2, quotedText: "a" } },
    { id: "thread-one", anchor: board },
  ];
  const placement = sceneThreadPlacement(design, threads);
  assert.deepEqual(placement, viewerPlacement(design, threads));
  assert.deepEqual(placement.pins, [
    { id: "thread-one", number: 2, frameId: "home", nodeId: "node-1", left: 65, top: 50 },
  ]);
  assert.deepEqual(placement.orphans, []);
  const html = renderSceneDocument(design, undefined, undefined, threads);
  assert.deepEqual(pinMarkup(html), [
    '<span class="scene-pin" tabindex="0" data-thread-id="thread-one" data-node-id="node-1" aria-label="Comment thread 2" style="left:65px;top:50px">2</span>',
  ]);
});

test("slide pins share the old deck viewer's position and number", () => {
  const design = scene([
    {
      id: "home",
      name: "Home",
      x: 0,
      y: 0,
      w: 800,
      h: 450,
      nodes: [{ id: "card", type: "rect", x: 10, y: 20, w: 100, h: 50, fill: "#fff" }],
    },
    {
      id: "away",
      name: "Away",
      x: 0,
      y: 0,
      w: 800,
      h: 450,
      nodes: [{ id: "other", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#fff" }],
    },
  ]);
  const threads = [{ id: "thread-one", anchor: slide }];
  const placement = sceneThreadPlacement(design, threads);
  assert.deepEqual(placement.pins, [
    { id: "thread-one", number: 1, frameId: "home", nodeId: "card", left: 35, top: 45 },
  ]);
  const html = renderSceneDocument(design, undefined, undefined, threads, "deck");
  assert.ok(
    html.includes(
      '<span class="scene-pin" tabindex="0" data-thread-id="thread-one" data-node-id="card" aria-label="Comment thread 1" style="left:35px;top:45px">1</span>',
    ),
  );
});

test("a missing board or slide target is an orphan with the old viewer's words and no pin", () => {
  const design = scene([
    {
      id: "home",
      name: "Home",
      x: 0,
      y: 0,
      w: 200,
      h: 200,
      nodes: [{ id: "node-1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#fff" }],
    },
  ]);
  for (const anchor of [
    { ...board, nodeId: "gone" },
    { ...board, boardId: "gone" },
    { ...slide, slideId: "gone" },
  ]) {
    const threads = [{ id: "thread-one", anchor }];
    const placement = sceneThreadPlacement(design, threads);
    assert.deepEqual(placement.pins, []);
    assert.deepEqual(placement.orphans, [{ id: "thread-one", number: 1 }]);
    const html = renderSceneDocument(
      design,
      undefined,
      undefined,
      threads,
      anchor.kind === "slide-point" ? "deck" : "canvas",
    );
    assert.equal(html.includes('class="scene-pin"'), false);
    assert.ok(html.includes(SCENE_ORPHAN_TITLE));
    assert.ok(html.includes(sceneOrphanLine(1)));
    assert.ok(html.includes('aria-label="Comment threads without a node"'));
  }
});

test("artboard pins share the old viewer's number and element ratios, and a mismatch draws none", () => {
  const html = '<!doctype html><button data-testid="cta">Start free</button>';
  const digest = sceneArtboardDigest(html);
  const design = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page", name: "Page" }],
    frames: [
      {
        id: "frame-a",
        name: "Variant A",
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        html,
        mode: "fixed",
        page: "page",
      },
    ],
  } as unknown as Scene;
  const current = {
    kind: "artboard-point" as const,
    boardId: "frame-a",
    htmlDigest: digest,
    selector: 'button[data-testid="cta"]',
    textHint: "Start free",
    x: 0.4,
    y: 0.6,
    viewportWidth: 1280,
  };
  const stale = { ...current, htmlDigest: "a".repeat(64), x: 0.1, y: 0.1 };
  const threads = [
    { id: "thread-a", anchor: current },
    { id: "thread-b", anchor: stale },
  ];
  const expected = artboardPinsOf(threads, "frame-a", { kind: "inline", htmlDigest: digest });
  assert.deepEqual(expected, [
    {
      id: "thread-a",
      number: 1,
      frameId: "frame-a",
      selector: current.selector,
      textHint: current.textHint,
      x: 0.4,
      y: 0.6,
    },
  ]);
  assert.deepEqual(artboardPinsOf(threads, "frame-a", { kind: "inline", htmlDigest: "b".repeat(64) }), []);
  assert.deepEqual(artboardPinsOf(threads, "missing", { kind: "inline", htmlDigest: digest }), []);
  const artboards: SceneArtboards = {
    "frame-a": { kind: "ready", html, revisionNumber: null, origin: null },
  };
  const page = renderSceneDocument(
    design,
    undefined,
    undefined,
    threads,
    "canvas",
    artboards,
    { kind: "canvas" },
    {
      nonce: "design-nonce",
      canComment: true,
      commentsEndpoint: "/api/artifacts/design-1/comments",
      expectedRevisionId: "revision-design",
      designId: "design-1",
      designTitle: "Pins",
    },
  );
  const encoded = /src="data:text\/html;charset=utf-8;base64,([^"]+)"/.exec(page);
  if (encoded === null) assert.fail("the artboard iframe is missing");
  const framed = Buffer.from(encoded[1] ?? "", "base64").toString("utf8");
  const embedded = /const PINS = (\[[\s\S]*?\]);/.exec(framed);
  if (embedded === null) assert.fail("the selection bridge pins are missing");
  assert.deepEqual(JSON.parse(embedded[1] ?? "[]"), [
    { id: "thread-a", number: 1, selector: current.selector, textHint: current.textHint, x: 0.4, y: 0.6 },
  ]);
});

test("an artboard pin offset matches the old selection bridge formula", () => {
  const box = { left: 12.4, top: 8.2, width: 80, height: 40, scrollX: 3, scrollY: 5 };
  assert.deepEqual(elementPinOffset(box, 0.4, 0.6), {
    left: Math.round(12.4 + 3 + 0.4 * 80),
    top: Math.round(8.2 + 5 + 0.6 * 40),
  });
  const placed = elementPinOffset(box, 0.4, 0.6);
  assert.deepEqual(scenePinViewportOffset(placed, { x: box.scrollX, y: box.scrollY }), {
    left: placed.left - 3,
    top: placed.top - 5,
  });
  const viewer = readFileSync(new URL("../apps/api/src/viewer/selection-bridge-script.ts", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../apps/dashboard/src/canvas/scene-pin-bridge.ts", import.meta.url), "utf8");
  const formula = "Math.round(rect.left + (window.scrollX || 0) + pin.x * rect.width)";
  const vertical = "Math.round(rect.top + (window.scrollY || 0) + pin.y * rect.height)";
  assert.ok(viewer.includes(formula));
  assert.ok(viewer.includes(vertical));
  assert.ok(dashboard.includes(formula));
  assert.ok(dashboard.includes(vertical));
});

test("a new scene pin lands on the same point the old viewer would draw", () => {
  const nodes = [{ id: "node-1", x: 40, y: 20, w: 100, h: 60 }];
  const anchor = sceneNodeAnchorAt("board-point", "home", nodes, { x: 65, y: 50 });
  assert.deepEqual(anchor, { kind: "board-point", boardId: "home", nodeId: "node-1", x: 0.25, y: 0.5 });
  const design = scene([
    { id: "home", name: "Home", x: 10, y: 10, w: 400, h: 300, nodes: [{ ...nodes[0]!, type: "rect", fill: "#fff" }] },
  ]);
  assert.deepEqual(sceneThreadPlacement(design, [{ id: "draft", anchor }]).pins[0], {
    id: "draft",
    number: 1,
    frameId: "home",
    nodeId: "node-1",
    left: 65,
    top: 50,
  });
  assert.equal(sceneNodeAnchorAt("slide-point", "home", nodes, { x: 0, y: 0 }), null);
  assert.equal(
    sceneNodeAnchorAt(
      "board-point",
      "home",
      [
        { id: "under", x: 0, y: 0, w: 40, h: 40 },
        { id: "over", x: 10, y: 10, w: 10, h: 10 },
      ],
      { x: 15, y: 15 },
    )?.nodeId,
    "over",
  );
});

test("a reader cannot create, reply or resolve a scene thread", () => {
  assert.deepEqual(sceneCommentPermission(false), { create: false, reply: false, resolve: false });
  assert.deepEqual(sceneCommentPermission(true), { create: true, reply: true, resolve: true });
  const layer = readFileSync(new URL("../apps/dashboard/src/canvas/scene-comments.tsx", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../apps/dashboard/src/canvas/scene-comments.tsx", import.meta.url), "utf8");
  assert.ok(layer.includes("sceneCommentPermission(comments.canComment)"));
  assert.ok(layer.includes("pins.permission.create"));
  assert.ok(panel.includes("pins.permission.reply ? (thread, body) => pins.reply(thread.id, body) : undefined"));
  assert.ok(
    panel.includes(
      "pins.permission.resolve ? (thread, resolved) => pins.resolveThread(thread.id, resolved) : undefined",
    ),
  );
  assert.equal(layer.includes("commentLocked: true"), false, "scene comments follow the API, not the edit lock");
});
