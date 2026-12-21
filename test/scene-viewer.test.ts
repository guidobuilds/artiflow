import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import {
  SCENE_FORMAT_VERSION,
  surfaceLayout,
  type ImageNode,
  type PathNode,
  type RectNode,
  type Scene,
  type SceneFrame,
  type TextNode,
} from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import { canvasControllerScript } from "../apps/api/src/viewer/views/canvas-controller.ts";
import { deckControllerScript } from "../apps/api/src/viewer/views/deck-controller.ts";
import { renderSceneDocument } from "../apps/api/src/viewer/scene.ts";
import { attributeSelectorsOf, matchesSelector } from "./helpers/frame-selector.ts";
import { plainScriptBodies, scriptTags } from "./helpers/html-scan.ts";

const rect = (overrides: Partial<RectNode> = {}): RectNode => ({
  id: "rect-1",
  type: "rect",
  x: 10,
  y: 20,
  w: 100,
  h: 50,
  fill: "#ff0000",
  radius: 8,
  ...overrides,
});

const text = (overrides: Partial<TextNode> = {}): TextNode => ({
  id: "text-1",
  type: "text",
  x: 0,
  y: 0,
  w: 200,
  h: 40,
  text: "Hello",
  style: { fontSize: 24, fontWeight: 600, color: "#112233", align: "center" },
  ...overrides,
});

const path = (overrides: Partial<PathNode> = {}): PathNode => ({
  id: "path-1",
  type: "path",
  x: 0,
  y: 0,
  w: 100,
  h: 100,
  d: "M0 0L100 100",
  fill: "#00ff00",
  stroke: "#000000",
  strokeWidth: 2,
  ...overrides,
});

const image = (overrides: Partial<ImageNode> = {}): ImageNode => ({
  id: "image-1",
  type: "image",
  x: 0,
  y: 0,
  w: 120,
  h: 80,
  assetId: "asset-42",
  ...overrides,
});

const frame = (overrides: Partial<SceneFrame> = {}): SceneFrame => ({
  id: "home",
  name: "Home",
  x: 0,
  y: 0,
  w: 390,
  h: 844,
  nodes: [],
  ...overrides,
});

const scene = (...frames: SceneFrame[]): Scene => ({ formatVersion: SCENE_FORMAT_VERSION, frames });

const twoFrames = scene(frame(), frame({ id: "checkout", name: "Checkout" }));

const inlineScript = (html: string): string => plainScriptBodies(html)[0] ?? "";

const frameTag = (html: string, id: string): string =>
  html.match(new RegExp(`<section[^>]*id="frame-${id}"[^>]*>`))?.[0] ?? "";

const indexMarkup = (html: string): string => html.match(/<nav class="scene-index"[^>]*>([^]*?)<\/nav>/)?.[1] ?? "";

const attrOf = (tag: string, name: string): string | null => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

const sectionTags = (html: string): string[] => html.match(/<section class="scene-frame"[^>]*>/g) ?? [];

const surfaceTag = (html: string): string => html.match(/<div class="scene-surface"[^>]*>/)?.[0] ?? "";

const idsIn = (html: string): string[] =>
  sectionTags(html)
    .map((tag) => attrOf(tag, "data-frame-id"))
    .filter((id): id is string => id !== null);

const placedAt = (html: string, id: string): { x: number; y: number } => ({
  x: Number(attrOf(frameTag(html, id), "data-frame-x")),
  y: Number(attrOf(frameTag(html, id), "data-frame-y")),
});

const nodeTag = (html: string, id: string): string =>
  html.match(new RegExp(`<(?:div|img|svg)[^>]*data-node-id="${id}"[^>]*>`))?.[0] ?? "";

const nodeAt = (html: string, id: string): { x: number; y: number } => {
  const style = attrOf(nodeTag(html, id), "style") ?? "";
  return {
    x: Number(/left:(-?[0-9.]+)px/.exec(style)?.[1]),
    y: Number(/top:(-?[0-9.]+)px/.exec(style)?.[1]),
  };
};

const STAGE = { w: 1280, h: 800 };
const FIT_RATIO = 0.86;

type View = { x: number; y: number; scale: number };
type Size = { w: number; h: number };

const fittedSurface = (surface: { width: number; height: number }): View => {
  const scale = Math.min(STAGE.w / surface.width, STAGE.h / surface.height) * FIT_RATIO;
  return { scale, x: (STAGE.w - surface.width * scale) / 2, y: (STAGE.h - surface.height * scale) / 2 };
};

const centredOn = (at: { x: number; y: number }, size: Size, scale: number): View => ({
  scale,
  x: STAGE.w / 2 - (at.x + size.w / 2) * scale,
  y: STAGE.h / 2 - (at.y + size.h / 2) * scale,
});

const close = (actual: number, expected: number, what: string): void =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${what}: expected ${expected}, got ${actual}`);

const sameView = (actual: View, expected: View, what: string): void => {
  close(actual.scale, expected.scale, `${what} scale`);
  close(actual.x, expected.x, `${what} x`);
  close(actual.y, expected.y, `${what} y`);
};

type Listener = (event: Record<string, unknown>) => void;

class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Listener[]>();
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  hidden = false;
  clientWidth = 1280;
  clientHeight = 800;

  readonly tag: string;

  constructor(tag: string) {
    this.tag = tag;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.children.filter((child) => matchesSelector(child, selector));
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
  }

  setPointerCapture(): void {}

  emit(type: string, event: Record<string, unknown> = {}): void {
    const payload = { preventDefault: () => {}, altKey: false, ctrlKey: false, metaKey: false, ...event };
    for (const listener of this.listeners.get(type) ?? []) listener(payload);
  }

  view(): { x: number; y: number; scale: number } {
    const found = /translate\((-?[\d.e+-]+)px, ?(-?[\d.e+-]+)px\) scale\((-?[\d.e+-]+)\)/.exec(
      this.style.transform ?? "",
    );
    assert.ok(found !== null, `the surface carries a transform, got ${String(this.style.transform)}`);
    return { x: Number(found[1]), y: Number(found[2]), scale: Number(found[3]) };
  }
}

const runScript = (html: string, hash = "", size: Size = STAGE) => {
  const host = new FakeElement("document");
  const stage = new FakeElement("div");
  stage.clientWidth = size.w;
  stage.clientHeight = size.h;
  const observers = new Set<() => void>();
  const surface = new FakeElement("div");
  const index = new FakeElement("nav");
  const fit = new FakeElement("button");
  const window = new FakeElement("window");
  for (const name of ["data-surface-w", "data-surface-h", "data-active-frame"]) {
    const value = attrOf(surfaceTag(html), name);
    if (value !== null) surface.setAttribute(name, value);
  }
  const frames = new Map<string, FakeElement>();
  const tabs = new Map<string, FakeElement>();
  for (const id of idsIn(html)) {
    const tag = frameTag(html, id);
    const element = new FakeElement("section");
    for (const name of ["data-frame-id", "data-frame-w", "data-frame-h", "data-frame-x", "data-frame-y"]) {
      const value = attrOf(tag, name);
      if (value !== null) element.setAttribute(name, value);
    }
    frames.set(id, element);
    const tab = new FakeElement("button");
    tab.setAttribute("data-target", id);
    tabs.set(id, tab);
  }
  index.children.push(...tabs.values());
  const elements = new Map<string, FakeElement>([
    ["stage", stage],
    ["frame-index", index],
    ["fit", fit],
  ]);
  if (surfaceTag(html) !== "") elements.set("surface", surface);
  const location = { hash };
  const context = {
    document: {
      getElementById: (id: string) => elements.get(id) ?? null,
      querySelectorAll: (selector: string) => [...frames.values()].filter((frame) => matchesSelector(frame, selector)),
      addEventListener: (type: string, listener: Listener) => host.addEventListener(type, listener),
    },
    location,
    history: {
      replaceState: (_state: unknown, _title: unknown, next: string) => {
        location.hash = next;
      },
    },
    window,
    ResizeObserver: class {
      readonly run: () => void;
      constructor(run: () => void) {
        this.run = run;
      }
      observe(): void {
        observers.add(this.run);
      }
      disconnect(): void {
        observers.delete(this.run);
      }
    },
  };
  vm.createContext(context);
  new vm.Script(inlineScript(html), { filename: "scene-viewer.js" }).runInContext(context);
  return { host, stage, surface, index, fit, frames, tabs, window, location, observers, document: context.document };
};

test("a canvas that starts before its stage has a size fits once the size arrives, and only once", () => {
  const html = renderSceneDocument(twoFrames);
  const expected = runScript(html).surface.view();
  const run = runScript(html, "", { w: 0, h: 0 });
  assert.equal(run.surface.view().scale, 0.02, "with no size the fit falls to the smallest scale");
  for (const observer of run.observers) observer();
  assert.equal(run.observers.size, 1, "it keeps waiting while the stage is still empty");
  run.stage.clientWidth = STAGE.w;
  run.stage.clientHeight = STAGE.h;
  for (const observer of run.observers) observer();
  sameView(run.surface.view(), expected, "the late fit");
  assert.equal(run.observers.size, 0, "later size changes stay with the window resize");
  assert.equal(runScript(html).observers.size, 0, "a stage that already has a size is not watched");
});

test("the scene doubles answer only the selector they are given", () => {
  const run = runScript(renderSceneDocument(twoFrames));
  assert.equal(
    run.document.querySelectorAll('[data-frame-id="home"]').length,
    1,
    "a selector naming one frame answers it",
  );
  assert.equal(
    run.document.querySelectorAll('[data-frame-id="nope"]').length,
    0,
    "a selector naming a frame the scene does not hold answers nothing",
  );
  assert.deepEqual(run.document.querySelectorAll("[data-not-a-frame]"), [], "an unsupported selector fails closed");
  assert.equal(
    run.index.querySelectorAll('button[data-target="checkout"]').length,
    1,
    "the index answers the tab it names",
  );
  assert.deepEqual(run.index.querySelectorAll("a[href]"), [], "the index fails closed on an unsupported selector");
});

test("the scene script queries the attributes the markup emits", () => {
  const html = renderSceneDocument(twoFrames);
  const script = scriptTags(html)[0];
  const markup = script === undefined ? html : html.slice(0, script.start) + html.slice(script.end);
  const queried = attributeSelectorsOf(inlineScript(html));
  assert.ok(queried.length > 0, "the script queries at least one attribute selector");
  for (const name of queried)
    assert.ok(markup.includes(`${name}="`), `the markup emits ${name}, which the script queries`);
});

test("each scene kind runs exactly its own controller module and no other script", () => {
  assert.equal(
    inlineScript(renderSceneDocument(twoFrames)),
    `\n${canvasControllerScript()}\n`,
    "the canvas document runs the canvas controller and nothing beside it",
  );
  assert.equal(
    inlineScript(renderSceneDocument(twoFrames, undefined, undefined, [], "deck")),
    `\n${deckControllerScript()}\n`,
    "the deck document runs the deck controller and nothing beside it",
  );
  assert.notEqual(canvasControllerScript(), deckControllerScript(), "the two controllers are different scripts");
  assert.equal(
    (renderSceneDocument(twoFrames).match(/<script/gi) ?? []).length,
    1,
    "the canvas ships one script, not both",
  );
  assert.equal(
    (renderSceneDocument(twoFrames, undefined, undefined, [], "deck").match(/<script/gi) ?? []).length,
    1,
    "the deck ships one script, not both",
  );
});

test("the canvas controller owns the viewport and the deck controller never sees it", () => {
  const canvas = canvasControllerScript();
  for (const own of [
    'getElementById("surface")',
    'getElementById("fit")',
    "wheel",
    "pointerdown",
    "data-frame-x",
    "data-surface-w",
    "history.replaceState",
    "aria-pressed",
  ])
    assert.ok(canvas.includes(own), `the canvas controller owns ${own}`);
  for (const deckWord of [
    "frame-counter",
    'getElementById("prev")',
    'getElementById("next")',
    'getElementById("strip")',
  ])
    assert.equal(canvas.includes(deckWord), false, `the canvas controller knows no ${deckWord}`);
  const deck = deckControllerScript();
  for (const own of [
    'getElementById("prev")',
    'getElementById("next")',
    'getElementById("strip")',
    'getElementById("frame-counter")',
    "aria-pressed",
    "hidden =",
  ])
    assert.ok(deck.includes(own), `the deck controller owns ${own}`);
  for (const canvasWord of [
    "wheel",
    "pointerdown",
    "pointermove",
    "data-surface-w",
    "data-frame-x",
    'getElementById("surface")',
    'getElementById("fit")',
  ])
    assert.equal(deck.includes(canvasWord), false, `the deck controller knows no ${canvasWord}`);
});

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

test("PRESERVE: each controller script is pinned to the bytes it ships", () => {
  assert.equal(
    digest(canvasControllerScript()),
    "ea7424470cdc8e5563cbd297d64ad8d626838d75cc4ac70a34567fc2384e6236",
    "the canvas controller is byte for byte the script the renderer used to inline",
  );
  assert.equal(
    digest(deckControllerScript()),
    "db22e79aa820545cab90cf295808a38df2018cb3b03b3191bb30a3abbe0677b5",
    "the deck controller is byte for byte the script the renderer used to inline",
  );
});

test("the renderer inlines neither controller: it imports them", () => {
  const renderer = readFileSync(
    fileURLToPath(new URL("../apps/api/src/viewer/views/scene.ts", import.meta.url)),
    "utf8",
  );
  assert.ok(renderer.includes('from "./canvas-controller.ts"'), "the renderer imports the canvas controller");
  assert.ok(renderer.includes('from "./deck-controller.ts"'), "the renderer imports the deck controller");
  for (const inlined of ['getElementById("stage")', 'getElementById("surface")', "pointerdown", "history.replaceState"])
    assert.equal(renderer.includes(inlined), false, `${inlined} lives in a controller module`);
  assert.ok(renderer.includes("sceneThreadPlacement"), "the renderer keeps the shared pin placement");
  assert.ok(renderer.includes("surfaceLayout"), "the renderer keeps the shared frame placement");
});

test("every canvas frame renders at its own placement on one surface, and all of them stay visible", () => {
  const html = renderSceneDocument(twoFrames);
  const layout = surfaceLayout(twoFrames.frames);
  const index = indexMarkup(html);
  assert.equal((html.match(/data-target="/g) ?? []).length, 2);
  assert.ok(index.includes(">Home</button>"), index);
  assert.ok(index.includes(">Checkout</button>"), index);
  assert.ok(index.indexOf("Home") < index.indexOf("Checkout"), "the index keeps the scene order");
  assert.ok(html.includes('aria-label="Frames"'));
  assert.deepEqual(idsIn(html), ["home", "checkout"], "both frames ship on the surface, in scene order");
  for (const tag of sectionTags(html)) assert.equal(tag.includes("hidden"), false, `no frame is hidden: ${tag}`);
  for (const placement of layout.placements) {
    assert.deepEqual(placedAt(html, placement.frameId), { x: placement.x, y: placement.y }, placement.frameId);
    assert.ok(
      frameTag(html, placement.frameId).includes(`style="left:${placement.x}px;top:${placement.y}px"`),
      `the frame is positioned where the shared layout puts it: ${frameTag(html, placement.frameId)}`,
    );
  }
  const surface = surfaceTag(html);
  assert.ok(surface.length > 0, "the frames share one surface container");
  assert.equal(attrOf(surface, "data-surface-w"), String(layout.width));
  assert.equal(attrOf(surface, "data-surface-h"), String(layout.height));
  assert.ok(html.indexOf(surface) < html.indexOf('id="frame-home"'), "the surface wraps the frames");
});

test("frames that sit apart keep the x/y the scene stores, and a legacy scene shares one column", () => {
  const spread = renderSceneDocument(scene(frame(), frame({ id: "checkout", name: "Checkout", x: 500, y: 40 })));
  assert.deepEqual(placedAt(spread, "home"), { x: 0, y: 0 });
  assert.deepEqual(placedAt(spread, "checkout"), { x: 500, y: 40 }, "the stored x/y is the source of truth");
  assert.equal(attrOf(surfaceTag(spread), "data-surface-w"), "890", "the surface covers both placements");
  assert.equal(attrOf(surfaceTag(spread), "data-surface-h"), "884");

  const legacy = renderSceneDocument(twoFrames);
  const layout = surfaceLayout(twoFrames.frames);
  assert.deepEqual(
    placedAt(legacy, "checkout"),
    { x: 0, y: 884 },
    "two frames on the same origin are separated by the shared layout",
  );
  assert.equal(attrOf(surfaceTag(legacy), "data-surface-h"), String(layout.height));
  assert.deepEqual(placedAt(legacy, "home"), { x: 0, y: 0 });
});

test("the second frame opens from the URL fragment by centring it, and the hash keeps following navigation", () => {
  const html = renderSceneDocument(twoFrames);
  const layout = surfaceLayout(twoFrames.frames);
  const scale = fittedSurface(layout).scale;
  const checkout = layout.placements.find((entry) => entry.frameId === "checkout");
  const home = layout.placements.find((entry) => entry.frameId === "home");
  assert.ok(checkout !== undefined && home !== undefined);

  const linked = runScript(html, "#frame-checkout");
  sameView(linked.surface.view(), centredOn(checkout, { w: 390, h: 844 }, scale), "the fragment centres its frame");
  assert.equal(linked.tabs.get("checkout")?.getAttribute("aria-current"), "true");
  assert.equal(linked.tabs.get("home")?.getAttribute("aria-current"), null);
  for (const frame of linked.frames.values())
    assert.equal(frame.style.transform, undefined, "frames are not transformed one by one");

  const follow = runScript(html);
  sameView(follow.surface.view(), fittedSurface(layout), "without a fragment the whole surface is fitted");
  follow.location.hash = "#frame-checkout";
  follow.window.emit("hashchange");
  sameView(follow.surface.view(), centredOn(checkout, { w: 390, h: 844 }, scale), "the hash follows navigation");
  assert.equal(follow.tabs.get("checkout")?.getAttribute("aria-current"), "true");
});

test("left and right, page up and down, home and end move the active frame and centre it", () => {
  const travel = scene(frame(), frame({ id: "b", name: "B" }), frame({ id: "c", name: "C" }));
  const layout = surfaceLayout(travel.frames);
  const scale = fittedSurface(layout).scale;
  const nav = runScript(renderSceneDocument(travel));
  const current = () =>
    [...nav.tabs.entries()].filter(([, tab]) => tab.getAttribute("aria-current") === "true").map(([id]) => id);
  const centred = (id: string) => {
    const at = layout.placements.find((entry) => entry.frameId === id);
    assert.ok(at !== undefined, id);
    sameView(nav.surface.view(), centredOn(at, { w: 390, h: 844 }, scale), `${id} is centred`);
  };
  assert.deepEqual(current(), ["home"], "the first frame is active before any key");
  nav.host.emit("keydown", { key: "ArrowRight" });
  assert.deepEqual(current(), ["b"]);
  centred("b");
  nav.host.emit("keydown", { key: "PageDown" });
  assert.deepEqual(current(), ["c"]);
  centred("c");
  nav.host.emit("keydown", { key: "ArrowLeft" });
  assert.deepEqual(current(), ["b"]);
  nav.host.emit("keydown", { key: "PageUp" });
  assert.deepEqual(current(), ["home"]);
  centred("home");
  nav.host.emit("keydown", { key: "End" });
  assert.deepEqual(current(), ["c"]);
  nav.host.emit("keydown", { key: "Home" });
  assert.deepEqual(current(), ["home"]);
  assert.equal(nav.frames.size, 3, "every frame stays on the surface");
});

test("clicking an index entry centres that frame and leaves every other frame in place", () => {
  const html = renderSceneDocument(twoFrames);
  const layout = surfaceLayout(twoFrames.frames);
  const scale = fittedSurface(layout).scale;
  const click = runScript(html);
  const target = click.tabs.get("checkout");
  assert.ok(target !== undefined);
  click.index.emit("click", { target: { closest: () => target } });
  assert.equal(click.tabs.get("checkout")?.getAttribute("aria-current"), "true");
  const at = layout.placements.find((entry) => entry.frameId === "checkout");
  assert.ok(at !== undefined);
  sameView(click.surface.view(), centredOn(at, { w: 390, h: 844 }, scale), "the entry pans the surface to its frame");
  assert.deepEqual([...click.frames.keys()], ["home", "checkout"], "no frame leaves the surface");
  assert.equal(click.location.hash, "#frame-checkout", "the index writes the deep link");
});

test("ctrl or cmd with the wheel zooms the whole surface around the pointer", () => {
  const html = renderSceneDocument(scene(frame()));
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    const zoom = runScript(html);
    const before = zoom.surface.view();
    zoom.stage.emit("wheel", { deltaY: -240, deltaX: 0, clientX: 640, clientY: 400, ...modifier });
    const after = zoom.surface.view();
    assert.ok(after.scale > before.scale, `${JSON.stringify(modifier)}: ${after.scale} > ${before.scale}`);
    const anchorX = (view: View) => (640 - view.x) / view.scale;
    const anchorY = (view: View) => (400 - view.y) / view.scale;
    close(anchorX(after), anchorX(before), "the point under the pointer keeps its x");
    close(anchorY(after), anchorY(before), "the point under the pointer keeps its y");
    for (const frame of zoom.frames.values())
      assert.equal(frame.style.transform, undefined, "the zoom belongs to the surface, not to a frame");
  }
});

test("a plain wheel pans the whole surface instead of zooming", () => {
  const html = renderSceneDocument(twoFrames);
  const wheel = runScript(html);
  const start = wheel.surface.view();

  wheel.stage.emit("wheel", { deltaY: 120, deltaX: 40, clientX: 640, clientY: 400 });
  const scrolled = wheel.surface.view();
  close(scrolled.scale, start.scale, "a plain wheel never zooms");
  close(scrolled.x, start.x - 40, "a sideways deltaX moves the surface the other way");
  close(scrolled.y, start.y - 120, "scrolling down lifts the surface so the content below comes into view");

  wheel.stage.emit("wheel", { deltaY: -120, deltaX: -40, clientX: 640, clientY: 400 });
  sameView(wheel.surface.view(), start, "scrolling back returns the surface exactly where it was");

  wheel.stage.emit("wheel", { deltaY: 90, deltaX: 0, shiftKey: true, clientX: 640, clientY: 400 });
  const shifted = wheel.surface.view();
  close(shifted.x, start.x - 90, "shift turns a mouse wheel into a horizontal pan");
  close(shifted.y, start.y, "a shift pan does not drift vertically");
  close(shifted.scale, start.scale, "a shift pan never zooms");

  for (const frame of wheel.frames.values())
    assert.equal(frame.style.transform, undefined, "the pan belongs to the surface, not to a frame");
});

test("a presentation keeps its own script: no wheel, no pan", () => {
  const deck = inlineScript(renderSceneDocument(twoFrames, undefined, undefined, [], "deck"));
  assert.equal(deck.includes("wheel"), false, "a presentation never zooms or pans on the wheel");
  assert.equal(deck.includes("pointerdown"), false, "a presentation never pans by dragging");
});

test("space-drag and middle-drag pan the surface, and fit frames the whole canvas", () => {
  const html = renderSceneDocument(twoFrames);
  const layout = surfaceLayout(twoFrames.frames);
  const pan = runScript(html);
  const fitted = pan.surface.view();
  sameView(fitted, fittedSurface(layout), "the surface starts fitted to every frame");

  pan.host.emit("keydown", { key: " " });
  pan.stage.emit("pointerdown", { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
  pan.stage.emit("pointermove", { clientX: 160, clientY: 140 });
  pan.stage.emit("pointerup", {});
  const dragged = pan.surface.view();
  close(dragged.x, fitted.x + 60, "the pan follows the pointer horizontally");
  close(dragged.y, fitted.y + 40, "the pan follows the pointer vertically");
  close(dragged.scale, fitted.scale, "panning does not zoom");

  pan.host.emit("keyup", { key: " " });
  pan.stage.emit("pointerdown", { button: 0, clientX: 0, clientY: 0 });
  pan.stage.emit("pointermove", { clientX: -20, clientY: 0 });
  close(pan.surface.view().x, dragged.x, "a plain drag without space does not pan");

  pan.stage.emit("pointerdown", { button: 1, clientX: 0, clientY: 0 });
  pan.stage.emit("pointermove", { clientX: 10, clientY: 0 });
  pan.stage.emit("pointerup", {});
  close(pan.surface.view().x, dragged.x + 10, "the middle button pans");

  pan.stage.emit("wheel", { deltaY: -400, deltaX: 0, ctrlKey: true, clientX: 100, clientY: 100 });
  pan.fit.emit("click");
  sameView(pan.surface.view(), fitted, "fit frames the whole surface again");
  const view = pan.surface.view();
  assert.ok(view.x >= -1e-6 && view.y >= -1e-6, "the fitted surface starts inside the viewport");
  assert.ok(view.x + layout.width * view.scale <= STAGE.w + 1e-6, "every frame is in view horizontally");
  assert.ok(view.y + layout.height * view.scale <= STAGE.h + 1e-6, "and vertically");
});

test("one shared view keeps the zoom and the pan when the active frame changes", () => {
  const html = renderSceneDocument(twoFrames);
  const layout = surfaceLayout(twoFrames.frames);
  const travel = runScript(html);
  const fitted = travel.surface.view();
  travel.stage.emit("wheel", { deltaY: -300, deltaX: 0, ctrlKey: true, clientX: 200, clientY: 200 });
  const zoomed = travel.surface.view();
  assert.notEqual(zoomed.scale, fitted.scale);
  travel.host.emit("keydown", { key: "ArrowRight" });
  const after = travel.surface.view();
  const checkout = layout.placements.find((entry) => entry.frameId === "checkout");
  assert.ok(checkout !== undefined);
  close(after.scale, zoomed.scale, "the zoom belongs to the surface, not to a frame");
  sameView(after, centredOn(checkout, { w: 390, h: 844 }, zoomed.scale), "the next frame is centred at the same zoom");
});

test("rect, text, path and image nodes render their markup", () => {
  const html = renderSceneDocument(scene(frame({ nodes: [rect(), text(), path(), image()] })));
  assert.ok(
    html.includes(
      'class="node node-rect" data-node-id="rect-1" style="left:10px;top:20px;width:100px;height:50px;background:#ff0000;border-radius:8px"',
    ),
    html,
  );
  assert.ok(html.includes("font-size:24px;font-weight:600;color:#112233;text-align:center"));
  assert.ok(html.includes(">Hello</div>"));
  assert.ok(html.includes('class="node node-path" data-node-id="path-1"'));
  assert.ok(html.includes('viewBox="0 0 100 100"'));
  assert.ok(html.includes('d="M0 0L100 100" fill="#00ff00" stroke="#000000" stroke-width="2"'));
  assert.ok(html.includes('class="node node-image" data-node-id="image-1"'));
  assert.ok(html.includes('<code class="node-image-id">asset-42</code>'), "the placeholder names the asset");
  assert.ok(html.includes("Image"));
});

test("frame names, text and asset ids are escaped and the document keeps one script tag", () => {
  const hostile = "<script>alert(1)</script>";
  const escaped = "&lt;script&gt;alert(1)&lt;/script&gt;";
  const html = renderSceneDocument(
    scene(frame({ name: hostile, nodes: [text({ text: hostile }), image({ assetId: hostile })] })),
  );
  assert.equal(html.includes(hostile), false);
  assert.ok(html.includes(`<title>${escaped}</title>`), "the document title is escaped");
  assert.ok(indexMarkup(html).includes(`>${escaped}</button>`), "the index entry is escaped");
  assert.ok(html.includes(`<p class="scene-frame-name">${escaped}`), "the frame caption is escaped");
  assert.ok(html.includes(`text-align:center">${escaped}</div>`), "the text content is escaped");
  assert.ok(html.includes(`<code class="node-image-id">${escaped}</code>`), "the asset id is escaped");
  assert.equal((html.match(/<script/gi) ?? []).length, 1, "only the renderer's own script tag");
  assert.equal(/<[a-z][^>]*\son[a-z]+\s*=/i.test(html), false, "no inline event handler attribute");
  assert.equal(/<link\b|@font-face|https?:\/\//i.test(html), false, "nothing is fetched");
});

test("a path d that tries to close the attribute is escaped, not obeyed", () => {
  const hostile = 'M0 0"><script>alert(1)</script>';
  const html = renderSceneDocument(scene(frame({ nodes: [path({ d: hostile })] })));
  assert.equal(html.includes('"><script>'), false);
  assert.ok(html.includes('d="M0 0&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'), html);
  assert.equal((html.match(/<script/gi) ?? []).length, 1);
});

test("attacker influenced colours are validated before they reach a style or svg attribute", () => {
  for (const fill of [
    'red";background:url(javascript:alert(1))',
    "url(#x)",
    "expression(alert(1))",
    "rgb(0,0,0);x:y",
  ]) {
    const html = renderSceneDocument(scene(frame({ nodes: [rect({ fill }), path({ fill, stroke: fill })] })));
    assert.equal(html.includes("url("), false, html);
    assert.equal(html.includes("javascript:"), false, html);
    assert.equal(html.includes("expression("), false, html);
    assert.equal(html.includes(";x:y"), false, html);
  }
  const accepted = renderSceneDocument(scene(frame({ nodes: [rect({ fill: "#0af" }), text()] })));
  assert.ok(accepted.includes("background:#0af"));
  assert.ok(accepted.includes("color:#112233"));
});

test("the document is self-contained: no network, no storage, no external font", () => {
  const html = renderSceneDocument(twoFrames);
  const script = inlineScript(html);
  assert.ok(html.includes("content-security-policy"), "the document carries its own policy");
  assert.ok(html.includes("default-src 'none'"), "the policy denies every fetch by default");
  for (const forbidden of ["fetch(", "XMLHttpRequest", "localStorage", "sessionStorage", "document.cookie", "import("])
    assert.equal(script.includes(forbidden), false, `${forbidden} stays out of the inline script`);
  assert.equal(/<link\b|<img\b|@import|https?:/i.test(html), false, "nothing is fetched");
  assert.ok(html.includes("system-ui"), "only system fonts are named");
});

test("the inline script parses", () => {
  const script = inlineScript(renderSceneDocument(twoFrames));
  assert.ok(script.length > 0);
  assert.doesNotThrow(() => new vm.Script(script, { filename: "scene-viewer.js" }));
});

test("the frame named in the URL query opens centred and the index marks it", () => {
  const html = renderSceneDocument(twoFrames, "checkout");
  assert.equal(
    attrOf(surfaceTag(html), "data-active-frame"),
    "checkout",
    "the server names the frame the link asked for",
  );
  for (const tag of sectionTags(html)) assert.equal(tag.includes("hidden"), false, "nothing is hidden to open a frame");
  const index = indexMarkup(html);
  assert.ok(index.includes('data-target="checkout" aria-current="true"'), index);
  assert.equal(index.includes('data-target="home" aria-current="true"'), false);
  const layout = surfaceLayout(twoFrames.frames);
  const at = layout.placements.find((entry) => entry.frameId === "checkout");
  assert.ok(at !== undefined);
  const opened = runScript(html);
  sameView(
    opened.surface.view(),
    centredOn(at, { w: 390, h: 844 }, fittedSurface(layout).scale),
    "the client pans to the frame the server named",
  );
  assert.equal(opened.tabs.get("checkout")?.getAttribute("aria-current"), "true");
});

test("an unknown or empty frame id fits the whole surface instead of failing the page", () => {
  const layout = surfaceLayout(twoFrames.frames);
  for (const frameId of ["missing", "", undefined]) {
    const html = renderSceneDocument(twoFrames, frameId);
    assert.equal(attrOf(surfaceTag(html), "data-active-frame"), null, `${String(frameId)} names no frame to open`);
    assert.equal(html.includes('id="frame-missing"'), false, "the unknown id renders nothing of its own");
    assert.equal((html.match(/data-target="/g) ?? []).length, 2, "both frames stay reachable");
    for (const tag of sectionTags(html)) assert.equal(tag.includes("hidden"), false, "every frame stays visible");
    assert.doesNotThrow(() => runScript(html), "the page still runs");
    const run = runScript(html);
    sameView(run.surface.view(), fittedSurface(layout), "the whole surface is fitted");
    run.host.emit("keydown", { key: "ArrowRight" });
    assert.equal(run.tabs.get("checkout")?.getAttribute("aria-current"), "true", "the keys reach every frame");
  }
});

test("an empty scene renders a clear empty state", () => {
  const html = renderSceneDocument(scene());
  assert.ok(html.includes('class="scene-empty"'), html);
  assert.ok(html.includes("no frames"), html);
  assert.equal((html.match(/class="scene-frame"/g) ?? []).length, 0);
  assert.equal((html.match(/data-target="/g) ?? []).length, 0);
  assert.doesNotThrow(() => runScript(html), "the script survives an empty scene");
});

test("a frame with no nodes still shows its name and its dimensions", () => {
  const html = renderSceneDocument(scene(frame({ name: "Checkout", w: 320, h: 640 })));
  assert.ok(html.includes('<p class="scene-frame-name">Checkout'), html);
  assert.ok(html.includes("320 × 640"), html);
  assert.ok(html.includes('style="width:320px;height:640px"'));
  assert.equal(html.includes('class="scene-empty"'), false);
});

const DIGEST = "a".repeat(64);
const OTHER_DIGEST = "b".repeat(64);
const ORIGIN = "https://canvas.test";
const imageScene = (node: Partial<ImageNode> = {}): Scene =>
  scene(frame({ nodes: [image({ assetId: DIGEST, ...node })] }));
const images = (
  overrides: Partial<{
    origin: string;
    artifactId: string;
    digests: ReadonlySet<string>;
    token: string;
    previewToken: string;
  }> = {},
) => ({
  origin: ORIGIN,
  artifactId: "artifact-one",
  digests: new Set([DIGEST]),
  ...overrides,
});
const policyOf = (html: string): string => /content-security-policy" content="([^"]*)"/.exec(html)?.[1] ?? "";
const imageTags = (html: string): string[] => html.match(/<img\b[^>]*>/g) ?? [];

test("the scene document allows images from exactly one origin and no other source", () => {
  const policy = policyOf(renderSceneDocument(imageScene(), undefined, images()));
  assert.equal(
    policy,
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https://canvas.test; base-uri 'none'; form-action 'none'",
    "the policy adds img-src with the configured origin and keeps every other directive",
  );
  assert.equal((policy.match(/img-src/g) ?? []).length, 1, "exactly one image directive");
  const imageSources = (policy.split("; ").find((directive) => directive.startsWith("img-src")) ?? "")
    .split(" ")
    .slice(1);
  assert.deepEqual(imageSources, [ORIGIN], "the only image source is the configured origin");
});

test("a scene without an image source keeps the policy it has today", () => {
  assert.equal(
    policyOf(renderSceneDocument(twoFrames)),
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  );
});

test("a referenced asset renders one real image with the delivery url and the node box", () => {
  const html = renderSceneDocument(imageScene(), undefined, images());
  const tags = imageTags(html);
  assert.equal(tags.length, 1, html);
  const tag = tags[0] ?? "";
  assert.ok(tag.includes(`src="${ORIGIN}/artifact/artifact-one/asset/${DIGEST}"`), tag);
  assert.ok(tag.includes('data-node-id="image-1"'), tag);
  assert.ok(tag.includes("left:0px;top:0px;width:120px;height:80px"), tag);
  assert.ok(tag.includes("object-fit:contain"), tag);
  assert.ok(tag.includes('alt="image-1"'), tag);
  assert.equal(html.includes('<span class="node-image-label">'), false, "a real image draws no placeholder beside it");
  assert.equal(html.includes(`<code class="node-image-id">${DIGEST}</code>`), false, "and no digest label");
});

test("an asset the artifact does not reference keeps the labelled placeholder", () => {
  const html = renderSceneDocument(imageScene(), undefined, images({ digests: new Set([OTHER_DIGEST]) }));
  assert.deepEqual(imageTags(html), [], "no image is fetched for an unreferenced digest");
  assert.ok(html.includes('class="node node-image" data-node-id="image-1"'), html);
  assert.ok(html.includes('<span class="node-image-label">Image</span>'), "the placeholder stays diagnosable");
  assert.ok(html.includes(`<code class="node-image-id">${DIGEST}</code>`), "and names the missing asset");
});

test("an asset id that is not a sha256 digest degrades to the placeholder", () => {
  for (const assetId of [
    "asset-42",
    "A".repeat(64),
    `${"a".repeat(63)}g`,
    `${"a".repeat(64)}/../x`,
    `"><script>alert(1)</script>`,
  ]) {
    const html = renderSceneDocument(
      scene(frame({ nodes: [image({ assetId })] })),
      undefined,
      images({
        digests: new Set([assetId]),
      }),
    );
    assert.deepEqual(imageTags(html), [], `${assetId} never reaches the url`);
    assert.ok(html.includes('class="node node-image"'), `${assetId} degrades to the placeholder`);
  }
});

test("a public link's token rides on the image url the delivery route reads", () => {
  const token = "t".repeat(43);
  const html = renderSceneDocument(imageScene(), undefined, images({ token }));
  const tag = imageTags(html)[0] ?? "";
  assert.ok(tag.includes(`src="${ORIGIN}/artifact/artifact-one/asset/${DIGEST}?token=${token}"`), tag);
  assert.equal(renderSceneDocument(imageScene(), undefined, images()).includes("token="), false);
});

test("a recipient preview image uses the signed preview token instead of a public link token", () => {
  const previewToken = "p".repeat(64);
  const html = renderSceneDocument(imageScene(), undefined, images({ token: "t".repeat(43), previewToken }));
  const tag = imageTags(html)[0] ?? "";
  assert.ok(tag.includes(`src="${ORIGIN}/artifact/artifact-one/asset/${DIGEST}?preview=${previewToken}"`), tag);
  assert.equal(tag.includes("token="), false);
});

test("the alt text is a scene string and markup in it is escaped", () => {
  const hostile = '"><script>alert(1)</script>';
  const html = renderSceneDocument(
    scene(frame({ nodes: [image({ id: hostile, assetId: DIGEST })] })),
    undefined,
    images(),
  );
  const tag = imageTags(html)[0] ?? "";
  assert.ok(tag.includes('alt="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'), tag);
  assert.equal(html.includes(hostile), false, "the raw node id never reaches the document");
  assert.equal(/<[a-z][^>]*\son[a-z]+\s*=/i.test(tag), false, "an image carries no event handler attribute");
  assert.equal((tag.match(/\son[a-z]+=/gi) ?? []).length, 0);
});

const boardThread = (overrides: Record<string, unknown> = {}) => ({
  id: "thread-one",
  anchor: { kind: "board-point", boardId: "home", nodeId: "node-1", x: 0.25, y: 0.5, ...overrides },
});

const pinMarkup = (html: string): string[] => html.match(/<span class="scene-pin"[^>]*>[^<]*<\/span>/g) ?? [];

test("a scene pin stays decorative: no handler, no panel and no thread affordance", () => {
  for (const kind of ["canvas", "deck"]) {
    const html = renderSceneDocument(
      scene(frame({ nodes: [rect({ id: "node-1" })] })),
      undefined,
      undefined,
      [boardThread({ boardId: "home", nodeId: "node-1" })],
      kind,
    );
    const pin = pinMarkup(html)[0] ?? "";
    assert.ok(pin.length > 0, `${kind} draws the pin`);
    assert.equal(/\son[a-z]+\s*=/i.test(pin), false, `${kind} pin carries no event handler`);
    for (const affordance of ["role=", "href=", "data-action", "aria-haspopup", "aria-expanded", "contenteditable"])
      assert.equal(pin.includes(affordance), false, `${kind} pin offers no ${affordance}`);
    const script = inlineScript(html);
    for (const wired of ["scene-pin", "data-thread-id", "data-node-id"])
      assert.equal(script.includes(wired), false, `${kind} controller wires no ${wired}`);
    assert.equal(html.includes("scene-thread"), false, `${kind} ships no thread panel`);
  }
});

test("a scene-anchored thread draws one pin at the node-relative point", () => {
  const html = renderSceneDocument(
    scene(frame({ nodes: [rect({ id: "node-1", x: 40, y: 20, w: 100, h: 60 })] })),
    undefined,
    undefined,
    [boardThread()],
  );
  assert.equal((html.match(/class="scene-pin"/g) ?? []).length, 1, "exactly one pin");
  assert.ok(
    html.includes(
      '<span class="scene-pin" tabindex="0" data-thread-id="thread-one" data-node-id="node-1" aria-label="Comment thread 1" style="left:65px;top:50px">1</span>',
    ),
    html,
  );
  assert.equal(html.includes('class="scene-orphans"'), false, "a placed pin needs no orphan list");
});

test("the pin lands in the frame that holds the node, at the frame's own origin", () => {
  const html = renderSceneDocument(
    scene(
      frame({ id: "home", name: "Home", nodes: [rect({ id: "a", x: 0, y: 0, w: 10, h: 10 })] }),
      frame({ id: "away", name: "Away", x: 400, y: 100, nodes: [rect({ id: "b", x: 30, y: 40, w: 20, h: 20 })] }),
    ),
    undefined,
    undefined,
    [boardThread({ boardId: "away", nodeId: "b", x: 0.5, y: 0.25 })],
  );
  const home = html.indexOf('id="frame-home"');
  const away = html.indexOf('id="frame-away"');
  const pin = html.indexOf('class="scene-pin"');
  assert.ok(home < away && away < pin, "the pin is drawn inside the second frame body");
  const pins = pinMarkup(html);
  assert.equal(pins.length, 1);
  assert.ok(
    (pins[0] ?? "").includes('style="left:40px;top:45px"'),
    `20*0.5+30 and 20*0.25+40, never the frame offset: ${pins[0] ?? ""}`,
  );
});

test("a thread whose node is gone draws no pin and is listed in plain words", () => {
  for (const anchor of [boardThread({ nodeId: "node-gone" }).anchor, boardThread({ boardId: "frame-gone" }).anchor]) {
    const html = renderSceneDocument(scene(frame({ nodes: [rect({ id: "node-1" })] })), undefined, undefined, [
      { id: "thread-one", anchor },
    ]);
    assert.equal((html.match(/class="scene-pin"/g) ?? []).length, 0, "no pin at a stale position");
    assert.ok(html.includes('class="scene-orphans" aria-label="Comment threads without a node"'), html);
    assert.ok(html.includes("Threads without a node"));
    assert.ok(html.includes("Thread 1 points at something that no longer exists in this canvas."), html);
    assert.equal((html.match(/<script/gi) ?? []).length, 1, "the document keeps its one script tag");
    assert.doesNotThrow(() => new vm.Script(inlineScript(html), { filename: "scene-viewer.js" }));
  }
});

test("orphaned threads are listed when the scene has no frames at all", () => {
  const html = renderSceneDocument(scene(), undefined, undefined, [boardThread()]);
  assert.ok(html.includes('class="scene-empty"'), "the empty state stays");
  assert.ok(html.includes("Thread 1 points at something that no longer exists in this canvas."), html);
  assert.doesNotThrow(() => new vm.Script(inlineScript(html), { filename: "scene-viewer.js" }));
});

test("a pin id taken from the comment store is escaped", () => {
  const hostile = '"><script>alert(1)</script>';
  const html = renderSceneDocument(scene(frame({ nodes: [rect({ id: "node-1" })] })), undefined, undefined, [
    { id: hostile, anchor: boardThread().anchor },
  ]);
  assert.equal(html.includes(hostile), false, "the raw thread id never reaches the document");
  assert.ok(html.includes('data-thread-id="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'), html);
  assert.equal((html.match(/<script/gi) ?? []).length, 1, "the escaped id is not a script tag");
  assert.equal(/<[a-z][^>]*\son[a-z]+\s*=/i.test(html), false, "no inline event handler attribute");
});

test("omitting the threads argument renders the same document as passing none", () => {
  const pinnedScene = scene(frame({ nodes: [rect()] }));
  assert.equal(renderSceneDocument(pinnedScene, undefined, undefined, []), renderSceneDocument(pinnedScene));
});

test("the canvas draws the scene-level nodes above every frame at their own coordinates", () => {
  const loose: Scene = {
    ...scene(frame({ nodes: [rect()] })),
    nodes: [rect({ id: "loose-1", x: 500, y: 30 }), text({ id: "loose-2", x: 20, y: 900 })],
  };
  const html = renderSceneDocument(loose);
  assert.ok(
    html.includes(
      'class="node node-rect" data-node-id="loose-1" style="left:500px;top:30px;width:100px;height:50px;background:#ff0000;border-radius:8px"',
    ),
    html,
  );
  assert.ok(
    html.includes('class="node node-text" data-node-id="loose-2"'),
    "the canvas-level text keeps the node markup",
  );
  assert.ok(html.includes('text-align:center">Hello</div>'), "and the text content every text node carries");
  assert.ok(surfaceTag(html).length > 0, "the canvas keeps its surface");
  assert.ok(
    html.indexOf(surfaceTag(html)) < html.indexOf('data-node-id="loose-1"'),
    "a loose node rides on the surface",
  );
  assert.ok(
    html.indexOf('id="frame-home"') < html.indexOf('data-node-id="loose-1"'),
    "a loose node paints after the frame that precedes it",
  );
  assert.ok(
    html.lastIndexOf("</section>") < html.indexOf('data-node-id="loose-1"'),
    "and after every frame body, so it floats above the artboards instead of inside one",
  );
  assert.ok(
    html.indexOf('data-node-id="loose-1"') < html.indexOf('data-node-id="loose-2"'),
    "the canvas keeps the order the scene stores",
  );
  assert.ok(
    html.indexOf('data-node-id="rect-1"') < html.indexOf("</section>"),
    "a frame node still renders in its frame",
  );
  assert.doesNotThrow(() => new vm.Script(inlineScript(html), { filename: "scene-viewer.js" }));
});

test("a scene without canvas-level nodes renders exactly the document it rendered before", () => {
  assert.equal(
    renderSceneDocument(scene(frame({ nodes: [rect()] }))),
    renderSceneDocument({ ...scene(frame({ nodes: [rect()] })), nodes: [] }),
    "an empty canvas level adds no markup and no stylesheet byte",
  );
});

test("a frame and a canvas-level node at the same scene coordinates paint at the same offset", () => {
  const shared: Scene = {
    ...scene(frame({ x: 100, y: 60 }), frame({ id: "checkout", name: "Checkout", x: 900, y: 60 })),
    nodes: [rect({ id: "loose-1", x: 100, y: 60 })],
  };
  const layout = surfaceLayout(shared.frames, shared.nodes ?? []);
  assert.deepEqual(layout.origin, { x: 100, y: 60 }, "the surface subtracts the corner it starts at");
  const html = renderSceneDocument(shared);
  const placed = placedAt(html, "home");
  assert.deepEqual(placed, { x: 0, y: 0 }, "a frame keeps its place relative to the origin");
  assert.deepEqual(nodeAt(html, "loose-1"), placed, "the node lands where the frame lands, not 100px further out");

  const far: Scene = { ...scene(frame({ w: 400, h: 400 })), nodes: [rect({ id: "loose-1", x: -200, y: 500 })] };
  const farLayout = surfaceLayout(far.frames, far.nodes ?? []);
  assert.deepEqual(farLayout.origin, { x: -200, y: 0 }, "a node left of every frame owns the origin");
  assert.deepEqual([farLayout.width, farLayout.height], [600, 550], "the surface bounds cover that node too");
  const farHtml = renderSceneDocument(far);
  assert.deepEqual(nodeAt(farHtml, "loose-1"), { x: 0, y: 500 }, "the far node sits at its place on the surface");
  assert.deepEqual(placedAt(farHtml, "home"), { x: 200, y: 0 }, "the frame moves with that same origin");
  assert.equal(attrOf(surfaceTag(farHtml), "data-surface-w"), "600", "the surface is wide enough for both");
  assert.equal(attrOf(surfaceTag(farHtml), "data-surface-h"), "550", "and tall enough for both");
});

test("an empty Design says so with its own name, not the canvas wording", () => {
  const html = renderSceneDocument({ formatVersion: SCENE_FORMAT_VERSION, pages: [FIXTURE_PAGE], frames: [] });
  assert.equal(html.includes("This design has no frames yet."), true, "the empty state names the Design");
  assert.equal(html.includes("This canvas has no frames yet."), false, "the old canvas wording is gone");
});

test("a canvas whose only content is canvas-level draws it instead of the empty message", () => {
  const looseOnly: Scene = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [],
    nodes: [rect({ id: "loose-1", x: 100, y: 40 })],
  };
  const html = renderSceneDocument(looseOnly);
  assert.equal(html.includes("This design has no frames yet."), false, "the message is only for an empty design");
  assert.equal(html.includes('class="scene-empty"'), false, "no empty state stands in front of the nodes");
  assert.ok(surfaceTag(html).length > 0, "the nodes ride on the surface the frames would use");
  assert.deepEqual(nodeAt(html, "loose-1"), { x: 0, y: 0 }, "the only node starts the surface it is drawn on");
  assert.equal(attrOf(surfaceTag(html), "data-surface-w"), "100", "the surface is the node itself");
  assert.equal(attrOf(surfaceTag(html), "data-surface-h"), "50");
  assert.equal((html.match(/data-target="/g) ?? []).length, 0, "a frameless canvas has no frame tabs");
  assert.ok(html.includes('aria-label="Frames"'), "the index still names what it holds");
  assert.doesNotThrow(() => runScript(html), "the controller survives a canvas with no frames");
});

test("a deck has no surface, so its scene-level nodes stay out of the page", () => {
  const withLoose: Scene = { ...scene(frame()), nodes: [rect({ id: "loose-1" })] };
  const deck = renderSceneDocument(withLoose, undefined, undefined, [], "deck");
  assert.equal(deck.includes("loose-1"), false, "a deck never draws a canvas-level node");
  assert.equal(
    deck,
    renderSceneDocument(scene(frame()), undefined, undefined, [], "deck"),
    "a deck document stays what it is",
  );
  assert.ok(renderSceneDocument(withLoose).includes("loose-1"), "the canvas does draw it");
});

const runDeckScript = (html: string, size: Size = STAGE) => {
  const host = new FakeElement("document");
  const stage = new FakeElement("div");
  stage.clientWidth = size.w;
  stage.clientHeight = size.h;
  const index = new FakeElement("nav");
  const prev = new FakeElement("button");
  const next = new FakeElement("button");
  const strip = new FakeElement("button");
  const counter = new FakeElement("p");
  const window = new FakeElement("window");
  const frames = idsIn(html).map((id) => {
    const tag = frameTag(html, id);
    const element = new FakeElement("section");
    for (const name of ["data-frame-id", "data-frame-w", "data-frame-h"]) {
      const value = attrOf(tag, name);
      if (value !== null) element.setAttribute(name, value);
    }
    return element;
  });
  const elements = new Map<string, FakeElement>([
    ["stage", stage],
    ["frame-index", index],
    ["prev", prev],
    ["next", next],
    ["strip", strip],
    ["frame-counter", counter],
  ]);
  const location = { hash: "" };
  const context = {
    document: {
      getElementById: (id: string) => elements.get(id) ?? null,
      querySelectorAll: (selector: string) => frames.filter((frame) => matchesSelector(frame, selector)),
      addEventListener: (type: string, listener: Listener) => host.addEventListener(type, listener),
    },
    location,
    history: {
      replaceState: (_state: unknown, _title: unknown, next: string) => {
        location.hash = next;
      },
    },
    window,
  };
  vm.createContext(context);
  new vm.Script(inlineScript(html), { filename: "deck-viewer.js" }).runInContext(context);
  return { host, stage, frames, window };
};

const deckScaleOf = (frame: FakeElement): number =>
  Number(/scale\((-?[\d.e+-]+)\)/.exec(frame.style.transform ?? "")?.[1] ?? "0");

test("the canvas controller multiplies its fit scale by the viewer zoom and ignores malformed messages", () => {
  const layout = surfaceLayout(twoFrames.frames);
  const run = runScript(renderSceneDocument(twoFrames));
  const fitted = run.surface.view();
  sameView(fitted, fittedSurface(layout), "the canvas starts fitted to the surface");
  const send = (data: unknown): void => run.window.emit("message", { data });
  send({ channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 1.5 });
  const zoomed = run.surface.view();
  close(zoomed.scale, fitted.scale * 1.5, "the fit scale is multiplied by the viewer zoom");
  for (const bad of [
    null,
    "zoom",
    [],
    { channel: "other", version: 1, kind: "zoom", zoom: 1.2 },
    { channel: "artiflow-viewer", version: 2, kind: "zoom", zoom: 1.2 },
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 2 },
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 0.4 },
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: "1.2" },
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: Number.NaN },
    { channel: "artiflow-viewer", version: 1, kind: "mode", mode: "weird" },
    { channel: "artiflow-viewer", version: 1, kind: "other" },
  ])
    send(bad);
  sameView(run.surface.view(), zoomed, "malformed messages change nothing");
  send({ channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 0.5 });
  close(run.surface.view().scale, fitted.scale * 0.5, "zoom 0.5 halves the fit scale");

  send({ channel: "artiflow-viewer", version: 1, kind: "mode", mode: "pan" });
  assert.equal(run.stage.getAttribute("data-tool"), "pan", "the mode message arms the pan tool");
  const before = run.surface.view();
  run.stage.emit("pointerdown", { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
  run.stage.emit("pointermove", { clientX: 130, clientY: 120 });
  run.stage.emit("pointerup", {});
  const dragged = run.surface.view();
  close(dragged.x, before.x + 30, "Move around drags the surface with the primary button");
  close(dragged.y, before.y + 20, "and follows the pointer vertically");
  send({ channel: "artiflow-viewer", version: 1, kind: "mode", mode: "select" });
  assert.equal(run.stage.getAttribute("data-tool"), "select", "Select arms the pointer tool");
  run.stage.emit("pointerdown", { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
  run.stage.emit("pointermove", { clientX: 160, clientY: 140 });
  run.stage.emit("pointerup", {});
  sameView(run.surface.view(), dragged, "Select does not pan on a plain drag");
  send({ channel: "artiflow-viewer", version: 1, kind: "mode", mode: "weird" });
  assert.equal(run.stage.getAttribute("data-tool"), "select", "an unknown mode is ignored");
});

test("the deck controller multiplies its fit scale by the viewer zoom and ignores malformed messages", () => {
  const run = runDeckScript(renderSceneDocument(twoFrames, undefined, undefined, [], "deck"));
  const frame = run.frames[0];
  assert.ok(frame !== undefined, "the deck renders its first slide");
  const fitted = deckScaleOf(frame);
  close(fitted, Math.min(STAGE.w / 390, STAGE.h / 844) * FIT_RATIO, "the slide starts fitted with the deck ratio");
  const send = (data: unknown): void => run.window.emit("message", { data });
  send({ channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 1.5 });
  close(deckScaleOf(frame), fitted * 1.5, "the deck fit scale takes the viewer zoom");
  for (const bad of [
    null,
    "zoom",
    [],
    { channel: "other", version: 1, kind: "zoom", zoom: 1.2 },
    { channel: "artiflow-viewer", version: 2, kind: "zoom", zoom: 1.2 },
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 2 },
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 0.4 },
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: "1.2" },
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: Number.NaN },
    { channel: "artiflow-viewer", version: 1, kind: "mode", mode: "pan" },
  ])
    send(bad);
  close(deckScaleOf(frame), fitted * 1.5, "malformed messages change nothing");
  send({ channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 0.5 });
  close(deckScaleOf(frame), fitted * 0.5, "zoom 0.5 halves the deck fit scale");

  const narrow = runDeckScript(renderSceneDocument(twoFrames, undefined, undefined, [], "deck"), { w: 390, h: 844 });
  const narrowFrame = narrow.frames[0];
  assert.ok(narrowFrame !== undefined, "the narrow deck renders its first slide");
  close(deckScaleOf(narrowFrame), 0.92, "a narrow deck slide takes 92% of the width");
});

test("chromeless strips the in-scene chrome for the public link and leaves every other viewer alone", () => {
  const artboard = {
    formatVersion: 2,
    pages: [FIXTURE_PAGE],
    frames: [
      {
        id: "home",
        name: "Home",
        x: 0,
        y: 0,
        w: 390,
        h: 844,
        html: "<!doctype html><html><body>Artboard</body></html>",
        mode: "fluid",
        page: FIXTURE_PAGE.id,
      },
    ],
  } as unknown as Scene;
  const canvas = renderSceneDocument(artboard, undefined, undefined, [], "canvas", {});
  assert.ok(canvas.includes('class="scene-tools"'), "the session canvas keeps its tools");
  assert.ok(canvas.includes('class="scene-artboard-bar"'), "and its artboard width bar");
  assert.ok(canvas.includes('id="frame-index"'), "and its index");
  const publicCanvas = renderSceneDocument(
    artboard,
    undefined,
    undefined,
    [],
    "canvas",
    {},
    { kind: "canvas" },
    undefined,
    null,
    true,
  );
  assert.equal(publicCanvas.includes('class="scene-tools"'), false, "the public canvas drops the in-scene tools");
  assert.equal(publicCanvas.includes('class="scene-artboard-bar"'), false, "and the artboard width bar");
  assert.equal(publicCanvas.includes('id="frame-index"'), false, "and the index");
  assert.ok(publicCanvas.includes("scene-artboard-frame"), "while the artboard content still renders");

  const deck = renderSceneDocument(twoFrames, undefined, undefined, [], "deck");
  assert.ok(deck.includes('id="frame-index"'), "the session deck keeps its index");
  assert.ok(deck.includes('class="scene-tools"'), "and its tools");
  const publicDeck = renderSceneDocument(
    twoFrames,
    undefined,
    undefined,
    [],
    "deck",
    {},
    { kind: "canvas" },
    undefined,
    null,
    true,
  );
  assert.equal(publicDeck.includes('id="frame-index"'), false, "the public deck drops its index");
  assert.equal(publicDeck.includes('class="scene-tools"'), false, "and its tools");

  const play = { kind: "play", width: 390 } as const;
  assert.ok(
    renderSceneDocument(twoFrames, undefined, undefined, [], "canvas", {}, play).includes('class="scene-play-exit"'),
    "the session play view keeps Exit",
  );
  assert.equal(
    renderSceneDocument(twoFrames, undefined, undefined, [], "canvas", {}, play, undefined, null, true).includes(
      'class="scene-play-exit"',
    ),
    false,
    "the public play view drops the in-scene Exit",
  );
});
