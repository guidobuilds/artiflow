import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

import { BRIDGE_CHANNEL, BRIDGE_VERSION } from "@artiflow/domain/html-bridge";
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
import { scriptTags } from "./helpers/html-scan.ts";
import { selectionBridgeScript } from "../apps/api/src/viewer/selection-bridge-script.ts";
import {
  SCENE_PIN_CHANNEL,
  SCENE_PIN_VERSION,
  scenePinBridgeScript,
  scenePinThreadKeyOf,
  scenePinWireOf,
} from "../apps/dashboard/src/canvas/scene-pin-bridge.ts";
import { sceneCommentSource } from "./helpers/canvas-source.ts";

const scene = (frames: Scene["frames"], nodes?: Scene["nodes"]): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    frames,
    ...(nodes === undefined ? {} : { nodes }),
  }) as Scene;

type BridgeListener = (event: Record<string, unknown>) => void;

class BridgeElement {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, BridgeListener[]>();
  readonly style: Record<string, string> = {};
  readonly children: BridgeElement[] = [];
  parentElement: BridgeElement | null = null;
  id = "";
  textContent = "";
  className = "";
  title = "";
  type = "";
  rect = { left: 0, top: 0, width: 0, height: 0 };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  addEventListener(type: string, listener: BridgeListener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  appendChild(child: BridgeElement): BridgeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  getBoundingClientRect() {
    const { left, top, width, height } = this.rect;
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
  }

  scrollIntoView(): void {}

  animate(): void {}
}

const bridgeElements = (root: BridgeElement): BridgeElement[] => {
  const found: BridgeElement[] = [root];
  for (const child of root.children) found.push(...bridgeElements(child));
  return found;
};

const isTagNameStart = (ch: string | undefined): boolean => {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
};

const isTagNameChar = (ch: string | undefined): boolean => {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  return isTagNameStart(ch) || (code >= 48 && code <= 57) || ch === "-";
};

const tagNameOf = (value: string): string | null => {
  if (!isTagNameStart(value[0])) return null;
  for (let index = 1; index < value.length; index += 1) {
    if (!isTagNameChar(value[index])) return null;
  }
  return value.toLowerCase();
};

type AttributeSelector = { tag: string | null; name: string; value: string };

const attributeSelectorOf = (part: string): AttributeSelector | null => {
  let index = 0;
  let tag: string | null = null;
  if (isTagNameStart(part[0])) {
    const start = index;
    while (index < part.length && isTagNameChar(part[index])) index += 1;
    tag = part.slice(start, index).toLowerCase();
  }
  if (part[index] !== "[") return null;
  index += 1;
  const nameStart = index;
  while (index < part.length && part[index] !== "=" && part[index] !== "]") index += 1;
  if (index === nameStart || part[index] !== "=") return null;
  const name = part.slice(nameStart, index);
  index += 1;
  if (part[index] !== '"') return null;
  index += 1;
  let value = "";
  let closed = false;
  while (index < part.length) {
    const ch = part[index]!;
    if (ch === "\\" && index + 1 < part.length) {
      value += part[index + 1]!;
      index += 2;
      continue;
    }
    if (ch === '"') {
      closed = true;
      index += 1;
      break;
    }
    value += ch;
    index += 1;
  }
  if (!closed || part[index] !== "]" || index + 1 !== part.length) return null;
  return { tag, name, value };
};

const bridgeMatch = (element: BridgeElement, part: string): boolean => {
  const attribute = attributeSelectorOf(part);
  if (attribute !== null) {
    if (attribute.tag !== null && element.tagName.toLowerCase() !== attribute.tag) return false;
    return element.getAttribute(attribute.name) === attribute.value;
  }
  if (part.startsWith("[")) throw new Error("invalid selector");
  if (part.startsWith("#")) return element.id === part.slice(1);
  const tag = tagNameOf(part);
  if (tag !== null) return element.tagName.toLowerCase() === tag;
  throw new Error("invalid selector");
};

const bridgeQuery = (root: BridgeElement, selector: string): BridgeElement[] => {
  const parts = selector
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const all = bridgeElements(root);
  return all.filter((element) => parts.some((part) => bridgeMatch(element, part)));
};

const bridgeDom = () => {
  const html = new BridgeElement("html");
  const body = new BridgeElement("body");
  html.appendChild(body);
  const created: BridgeElement[] = [];
  const documentListeners = new Map<string, BridgeListener[]>();
  const document = {
    readyState: "complete",
    documentElement: html,
    createElement: (tagName: string): BridgeElement => {
      const element = new BridgeElement(tagName);
      created.push(element);
      return element;
    },
    getElementById: (id: string): BridgeElement | null =>
      bridgeElements(html).find((element) => element.id === id) ?? null,
    querySelectorAll: (selector: string): BridgeElement[] => bridgeQuery(html, selector),
    addEventListener: (type: string, listener: BridgeListener): void => {
      documentListeners.set(type, [...(documentListeners.get(type) ?? []), listener]);
    },
  };
  const windowListeners = new Map<string, BridgeListener[]>();
  const parentMessages: unknown[] = [];
  const parent = {
    postMessage: (message: unknown): void => {
      parentMessages.push(message);
    },
  };
  const window = {
    parent,
    scrollX: 0,
    scrollY: 0,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (type: string, listener: BridgeListener): void => {
      windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]);
    },
  };
  const run = (script: string): void => {
    const context = { document, window, Element: BridgeElement, console };
    vm.runInNewContext(script, context, { filename: "bridge.js" });
  };
  const dispatchWindow = (type: string, event: Record<string, unknown>): void => {
    for (const listener of windowListeners.get(type) ?? []) listener(event);
  };
  return {
    html,
    body,
    created,
    documentListeners,
    windowListeners,
    parentMessages,
    parent,
    window,
    document,
    run,
    dispatchWindow,
  };
};

const bridgeScriptOf = (html: string): string => {
  const script = scriptTags(html)[0];
  if (script === undefined) assert.fail("the bridge script is missing");
  return script.body;
};

const nestedButtonDom = () => {
  const env = bridgeDom();
  const wrapper = new BridgeElement("div");
  wrapper.textContent = "Start free";
  wrapper.rect = { left: 0, top: 0, width: 200, height: 100 };
  env.body.appendChild(wrapper);
  const button = new BridgeElement("button");
  button.setAttribute("data-testid", "cta");
  button.textContent = "Start free";
  button.rect = { left: 10, top: 20, width: 100, height: 40 };
  wrapper.appendChild(button);
  return { ...env, wrapper, button };
};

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

test("a deck HTML slide draws its artboard pins without the design request surface", () => {
  const html = '<!doctype html><div><button data-testid="cta">Start free</button></div>';
  const digest = sceneArtboardDigest(html);
  const deck = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page", name: "Page" }],
    frames: [{ id: "slide-a", name: "Slide A", x: 0, y: 0, w: 400, h: 300, html, mode: "fixed", page: "page" }],
  } as unknown as Scene;
  const thread = {
    id: "thread-deck",
    anchor: {
      kind: "artboard-point" as const,
      boardId: "slide-a",
      htmlDigest: digest,
      selector: 'button[data-testid="cta"]',
      textHint: "",
      x: 0.4,
      y: 0.6,
      viewportWidth: 1280,
    },
  };
  assert.deepEqual(artboardPinsOf([thread], "slide-a", { kind: "inline", htmlDigest: digest }), [
    {
      id: "thread-deck",
      number: 1,
      frameId: "slide-a",
      selector: thread.anchor.selector,
      textHint: thread.anchor.textHint,
      x: 0.4,
      y: 0.6,
    },
  ]);
  const page = renderSceneDocument(
    deck,
    undefined,
    undefined,
    [thread],
    "deck",
    { "slide-a": { kind: "ready", html, revisionNumber: null, origin: null } },
    { kind: "canvas" },
    {
      nonce: "design-nonce",
      canComment: true,
      commentsEndpoint: "/api/artifacts/deck-1/comments",
      expectedRevisionId: "revision-deck",
      designId: "deck-1",
      designTitle: "Deck",
    },
  );
  assert.equal(page.includes("data-request-start"), false, "a deck never grows the request surface");
  assert.equal(page.includes("data-artiflow-selection="), false, "a deck never adopts the selection surface");
  const encoded = /src="data:text\/html;charset=utf-8;base64,([^"]+)"/.exec(page);
  if (encoded === null) assert.fail("the HTML slide iframe is missing");
  const framed = Buffer.from(encoded[1] ?? "", "base64").toString("utf8");
  const embedded = /const PINS = (\[[\s\S]*?\]);/.exec(framed);
  if (embedded === null) assert.fail("the deck artboard pins are missing");
  assert.deepEqual(JSON.parse(embedded[1] ?? "[]"), [
    {
      id: "thread-deck",
      number: 1,
      selector: thread.anchor.selector,
      textHint: thread.anchor.textHint,
      x: 0.4,
      y: 0.6,
    },
  ]);
  const env = nestedButtonDom();
  env.run(bridgeScriptOf(framed));
  const marks = env.created.filter((element) => element.className === "artiflow-selection-pin");
  assert.equal(marks.length, 1, "the deck mounts one pin mark");
  const mark = marks[0]!;
  assert.equal(mark.tagName, "SPAN", "a deck pin is a non-actionable mark");
  assert.equal(mark.title, "Comment 1");
  assert.equal(mark.style.display, "grid");
  assert.equal(mark.style.transform, "translate(50px,44px)");
  assert.equal(mark.listeners.get("click"), undefined, "the deck pin posts no design action");
  env.dispatchWindow("message", {
    source: env.parent,
    data: {
      channel: BRIDGE_CHANNEL,
      version: BRIDGE_VERSION,
      nonce: "pins:slide-a",
      type: "mode",
      on: true,
    },
  });
  assert.equal(env.document.documentElement.style.cursor ?? "", "", "selection stays disabled on a deck");
  const click = env.documentListeners.get("click")?.[0];
  assert.ok(click, "the bridge still listens for pointer input");
  click({ target: env.button, clientX: 20, clientY: 30, preventDefault: () => {}, stopPropagation: () => {} });
  assert.equal(
    env.parentMessages.some(
      (message) => typeof message === "object" && message !== null && (message as { type?: string }).type === "select",
    ),
    false,
    "the deck bridge never proposes a selection",
  );
});

test("the shared selection bridge keeps design marks actionable and labeled as change requests", () => {
  const env = nestedButtonDom();
  env.run(
    bridgeScriptOf(
      selectionBridgeScript({
        nonce: "design-nonce",
        pins: [
          {
            id: "thread-a",
            number: 1,
            selector: 'button[data-testid="cta"]',
            textHint: "",
            x: 0.4,
            y: 0.6,
          },
        ],
        nodes: [],
        allowSelect: true,
      }),
    ),
  );
  const mark = env.created.find((element) => element.className === "artiflow-selection-pin");
  assert.ok(mark);
  assert.equal(mark.tagName, "BUTTON");
  assert.equal(mark.title, "Change request 1");
  assert.equal(mark.style.display, "grid");
  assert.equal(mark.style.transform, "translate(50px,44px)");
  const click = mark.listeners.get("click")?.[0];
  assert.ok(click);
  click({ preventDefault: () => {}, stopPropagation: () => {} });
  assert.equal(
    env.parentMessages.some(
      (message) =>
        typeof message === "object" && message !== null && (message as { type?: string }).type === "pin-click",
    ),
    true,
  );
});

test("the dashboard bridge resolves a unique nested selector before an ambiguous hint and handles escaped ids", () => {
  const env = nestedButtonDom();
  const spaced = new BridgeElement("p");
  spaced.id = "a b";
  spaced.textContent = "Spaced";
  spaced.rect = { left: 5, top: 6, width: 10, height: 10 };
  env.body.appendChild(spaced);
  env.run(bridgeScriptOf(scenePinBridgeScript("pin-nonce")));
  env.dispatchWindow("message", {
    data: {
      channel: SCENE_PIN_CHANNEL,
      version: SCENE_PIN_VERSION,
      nonce: "pin-nonce",
      type: "pins",
      pins: [
        { id: "nested", number: 1, selector: 'button[data-testid="cta"]', textHint: "", x: 0.4, y: 0.6 },
        { id: "escaped", number: 2, selector: "#a\\ b", textHint: "", x: 0.5, y: 0.5 },
        { id: "invalid", number: 3, selector: "[bad", textHint: "Start free", x: 0.5, y: 0.5 },
      ],
    },
  });
  const placed = env.parentMessages.find(
    (message) => typeof message === "object" && message !== null && (message as { type?: string }).type === "placed",
  ) as { pins: { id: string; left: number; top: number; visible: boolean }[] } | undefined;
  assert.ok(placed, "the dashboard bridge publishes its placed pins");
  const byId = new Map(placed.pins.map((pin) => [pin.id, JSON.parse(JSON.stringify(pin)) as typeof pin]));
  assert.deepEqual(byId.get("nested"), { id: "nested", left: 50, top: 44, visible: true });
  assert.deepEqual(byId.get("escaped"), { id: "escaped", left: 10, top: 11, visible: true });
  assert.equal(byId.get("invalid")?.visible, false, "an invalid selector falls back to the ambiguous hint");
});

test("resolving an HTML-slide comment removes its pin and reopening restores it from the same keyed wire", () => {
  const html = '<!doctype html><div><button data-testid="cta">Start free</button></div>';
  const digest = sceneArtboardDigest(html);
  const identity = { kind: "inline" as const, htmlDigest: digest };
  const anchor = {
    kind: "artboard-point" as const,
    boardId: "frame-a",
    htmlDigest: digest,
    selector: 'button[data-testid="cta"]',
    textHint: "",
    x: 0.4,
    y: 0.6,
    viewportWidth: 1280,
  };
  const open = { id: "thread-a", anchor, resolvedAt: null };
  const keyOpen = scenePinThreadKeyOf([open]);
  const wireOpen = scenePinWireOf([open], "frame-a", identity, false);
  assert.deepEqual(wireOpen, [
    { id: "thread-a", number: 1, selector: 'button[data-testid="cta"]', textHint: "", x: 0.4, y: 0.6 },
  ]);
  const resolved = { ...open, resolvedAt: "2026-01-01T00:00:00.000Z" };
  assert.notEqual(scenePinThreadKeyOf([resolved]), keyOpen, "resolution state is part of the wire key");
  assert.deepEqual(scenePinWireOf([resolved], "frame-a", identity, false), [], "a resolved thread hides its pin");
  assert.deepEqual(scenePinWireOf([resolved], "frame-a", identity, true), wireOpen, "Show resolved keeps the pin");
  const reopened = { ...open, resolvedAt: null };
  assert.equal(scenePinThreadKeyOf([reopened]), keyOpen, "reopening returns to the original wire key");
  assert.deepEqual(scenePinWireOf([reopened], "frame-a", identity, false), wireOpen);
  const frame = readFileSync(new URL("../apps/dashboard/src/canvas/artboard-frame.tsx", import.meta.url), "utf8");
  assert.match(frame, /scenePinThreadKeyOf\(scenePins\.threads\)/);
  assert.match(frame, /scenePinWireOf\(scenePins\.threads, frame\.id, identity, showResolved\)/);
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
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const layer = read("../apps/dashboard/src/canvas/hooks/useSceneComments.ts");
  const pins = read("../apps/dashboard/src/canvas/scene-frame-pins.tsx");
  const panel = read("../apps/dashboard/src/canvas/scene-comments-panel.tsx");
  assert.ok(layer.includes("sceneCommentPermission(comments.canComment)"));
  assert.ok(pins.includes("pins.permission.create"));
  assert.ok(panel.includes("pins.permission.reply ? (thread, body) => pins.reply(thread.id, body) : undefined"));
  assert.ok(
    panel.includes(
      "pins.permission.resolve ? (thread, resolved) => pins.resolveThread(thread.id, resolved) : undefined",
    ),
  );
  assert.equal(
    sceneCommentSource().includes("commentLocked: true"),
    false,
    "scene comments follow the API, not the edit lock",
  );
});
