import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { SCENE_FORMAT_VERSION, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import { artboardControllerScript } from "../apps/api/src/viewer/views/artboard-controller.ts";
import { DOCUMENT_CSP, withDocumentPolicy } from "../apps/api/src/viewer/artifact.ts";
import { escapeAttribute } from "../apps/api/src/viewer/chrome/theme.ts";
import { renderSceneDocument, type SceneArtboards } from "../apps/api/src/viewer/scene.ts";

const HTML_A = "<h1>Proposal A v3</h1>";
const HTML_B = "<h1>Proposal B v2</h1>";

const scene = (overrides: Partial<SceneV2> = {}): SceneV2 =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [
      {
        id: "a",
        name: "Proposal A",
        x: 0,
        y: 0,
        w: 1280,
        h: 640,
        html: HTML_A,
        mode: "fluid",
        page: FIXTURE_PAGE.id,
      },
      {
        id: "b",
        name: "Proposal B",
        x: 1320,
        y: 0,
        w: 640,
        h: 640,
        html: HTML_B,
        mode: "fixed",
        page: FIXTURE_PAGE.id,
      },
    ],
    ...overrides,
  }) as SceneV2;

const artboards = (overrides: Partial<SceneArtboards> = {}): SceneArtboards => ({
  a: { kind: "ready", html: HTML_A, revisionNumber: null, origin: "https://artiflow.test" },
  b: { kind: "ready", html: HTML_B, revisionNumber: null, origin: "https://artiflow.test" },
  ...overrides,
});

const frameTag = (html: string, id: string): string => {
  const start = html.indexOf(`data-frame-id="${id}"`);
  assert.ok(start >= 0, `frame ${id} is rendered`);
  const from = html.lastIndexOf("<section", start);
  const to = html.indexOf("</section>", start);
  return html.slice(from, to);
};

const dataUrlOf = (tag: string): string | null => {
  const match = /src="data:text\/html;charset=utf-8;base64,([A-Za-z0-9+/=]+)"/.exec(tag);
  return match === null ? null : Buffer.from(match[1] as string, "base64").toString("utf8");
};

test("an inline artboard renders as a sandboxed page, not as nodes", () => {
  const html = renderSceneDocument(scene(), undefined, undefined, [], "canvas", artboards());
  const a = frameTag(html, "a");
  assert.match(a, /class="scene-artboard-frame"/);
  assert.match(a, /sandbox="allow-scripts"/);
  assert.match(a, /referrerpolicy="no-referrer"/);
  assert.match(a, /title="Proposal A"/);
  const page = dataUrlOf(a);
  assert.ok(page !== null, "the artboard carries an inline document");
  assert.match(page, /<h1>Proposal A v3<\/h1>/);
});

test("a fixed artboard keeps its authored width and offers no viewport switch", () => {
  const html = renderSceneDocument(scene(), undefined, undefined, [], "canvas", artboards());
  const b = frameTag(html, "b");
  assert.match(b, /style="width:640px;height:100%"/);
  assert.equal(b.includes("data-artboard-width"), false);
  assert.match(b, /Fixed/);
});

test("a fluid artboard offers 390 and 1280 and lays the page out at that width", () => {
  const html = renderSceneDocument(scene(), undefined, undefined, [], "canvas", artboards());
  const a = frameTag(html, "a");
  assert.match(a, /data-artboard-width="390"/);
  assert.match(a, /data-artboard-width="1280"/);
  assert.match(a, /data-artboard-width="1280" aria-pressed="true"/);
  assert.match(a, /data-artboard-width="390" aria-pressed="false"/);
  assert.match(a, /style="width:1280px;height:100%"/);
  assert.equal(/transform:scale/.test(a), false);
});

test("the scene document allows the inline artboard frames it emits", () => {
  const html = renderSceneDocument(scene(), undefined, undefined, [], "canvas", artboards());
  assert.match(html, /content-security-policy" content="[^"]*frame-src data:/);
});

test("an inline artboard without html is reported as unavailable, never blank", () => {
  const empty = scene({
    frames: [
      { id: "a", name: "Proposal A", x: 0, y: 0, w: 1280, h: 640, html: "", mode: "fluid", page: FIXTURE_PAGE.id },
    ] as SceneV2["frames"],
  });
  const html = renderSceneDocument(empty, undefined, undefined, [], "canvas", {});
  const a = frameTag(html, "a");
  assert.match(a, /scene-artboard-unavailable/);
  assert.match(a, /no html to show/i);
  assert.equal(a.includes("data:text/html"), false, "an artboard without html renders no document");
});

test("an unavailable inline artboard leaks no document it does not have", () => {
  const empty = scene({
    frames: [
      { id: "a", name: "Proposal A", x: 0, y: 0, w: 1280, h: 640, html: "", mode: "fluid", page: FIXTURE_PAGE.id },
    ] as SceneV2["frames"],
  });
  const a = frameTag(renderSceneDocument(empty, undefined, undefined, [], "canvas", {}), "a");
  assert.equal(a.includes("scene-artboard-frame"), false);
  assert.equal(a.includes(HTML_A), false);
  assert.match(a, /Proposal A/, "the frame still names itself");
});

test("an inline artboard document injects no base element", () => {
  const b = dataUrlOf(frameTag(renderSceneDocument(scene(), undefined, undefined, [], "canvas", artboards()), "b"));
  assert.ok(b !== null);
  assert.equal(b.includes("<base"), false, "the sealed document injects no base element");
});

test("a scene without artboards renders exactly as before", () => {
  const plain: Scene = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [{ id: "p", name: "Plain", x: 0, y: 0, w: 100, h: 80, nodes: [] }],
  };
  const html = renderSceneDocument(plain);
  const p = frameTag(html, "p");
  assert.equal(p.includes("scene-artboard"), false);
  assert.equal(p.includes("scene-artboard-frame"), false);
  assert.match(p, /scene-frame-body/);
});

class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly classes = new Set<string>();
  readonly listeners = new Map<string, ((event: Record<string, unknown>) => void)[]>();
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  parent: FakeElement | null = null;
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

  addEventListener(type: string, listener: (event: Record<string, unknown>) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.children.filter((child) => selectorOfElement(child).includes(selector));
  }

  querySelector(selector: string): FakeElement | null {
    return this.children.find((child) => selectorOfElement(child).includes(selector)) ?? null;
  }

  closest(selector: string): FakeElement | null {
    if (selectorOfElement(this).includes(selector)) return this;
    return this.parent === null ? null : this.parent.closest(selector);
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
  }

  setPointerCapture(): void {}

  emit(type: string, event: Record<string, unknown> = {}): void {
    const payload = { preventDefault: () => {}, altKey: false, ctrlKey: false, metaKey: false, ...event };
    for (const listener of this.listeners.get(type) ?? []) listener(payload);
  }
}

const selectorOfElement = (element: FakeElement): string[] => {
  const names: string[] = [];
  if (element.getAttribute("data-frame-id") !== null) names.push("[data-frame-id]");
  const width = element.getAttribute("data-artboard-width");
  if (width !== null) names.push(".scene-artboard-width", `button[data-artboard-width="${width}"]`);
  if (element.classes.has("scene-artboard-frame")) names.push(".scene-artboard-frame");
  return names;
};

test("the canvas controller reflows a fluid artboard by width, without scaling it", () => {
  const host = new FakeElement("document");
  const stage = new FakeElement("div");
  const frame = new FakeElement("section");
  frame.setAttribute("data-frame-id", "a");
  frame.setAttribute("data-frame-w", "1280");
  frame.setAttribute("data-frame-h", "640");
  const iframe = new FakeElement("iframe");
  iframe.classes.add("scene-artboard-frame");
  iframe.style.width = "1280px";
  const narrow = new FakeElement("button");
  narrow.classes.add("scene-artboard-width");
  narrow.setAttribute("data-artboard-width", "390");
  narrow.setAttribute("aria-pressed", "false");
  const wide = new FakeElement("button");
  wide.classes.add("scene-artboard-width");
  wide.setAttribute("data-artboard-width", "1280");
  wide.setAttribute("aria-pressed", "true");
  frame.children.push(iframe, narrow, wide);
  for (const child of frame.children) child.parent = frame;
  const context = {
    document: {
      getElementById: (id: string) => (id === "stage" ? stage : null),
      querySelectorAll: (selector: string) => (selector === "[data-frame-id]" ? [frame] : []),
      addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) =>
        host.addEventListener(type, listener),
    },
    location: { hash: "" },
    history: { replaceState: () => {} },
    window: new FakeElement("window"),
  };
  vm.createContext(context);
  new vm.Script(artboardControllerScript(), { filename: "artboard-controller.js" }).runInContext(context);

  host.emit("click", {
    target: { closest: (selector: string) => (selector === ".scene-artboard-width" ? narrow : null) },
  });
  assert.equal(iframe.style.width, "390px");
  assert.equal(narrow.getAttribute("aria-pressed"), "true");
  assert.equal(wide.getAttribute("aria-pressed"), "false");
  assert.equal(frame.style.transform, undefined, "the frame is not scaled to fake a narrower page");

  host.emit("click", {
    target: { closest: (selector: string) => (selector === ".scene-artboard-width" ? wide : null) },
  });
  assert.equal(iframe.style.width, "1280px");
  assert.equal(narrow.getAttribute("aria-pressed"), "false");
  assert.equal(wide.getAttribute("aria-pressed"), "true");
});

const POLICY_META = `content-security-policy" content="${escapeAttribute(DOCUMENT_CSP)}"`;

test("the inline artboard document carries the same policy the html viewer applies", () => {
  const html = renderSceneDocument(scene(), undefined, undefined, [], "canvas", artboards());
  const page = dataUrlOf(frameTag(html, "a"));
  assert.ok(page !== null);
  assert.match(page, new RegExp(POLICY_META.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.ok(page.indexOf("content-security-policy") < page.indexOf("<h1>"), "the policy precedes the body");
  assert.ok(page.includes(escapeAttribute("default-src 'none'")), "the policy seals every other source");
  assert.ok(page.includes(escapeAttribute("connect-src 'self'")), "no connection escapes the sealed frame");
  assert.equal(page.includes("frame-src"), false, "the sealed document cannot frame anything");
  assert.equal(page.includes("img-src *"), false);
  assert.equal(page.includes("unsafe-eval"), false);
});

test("a referenced page without a doctype still receives the policy before its content", () => {
  const page = withDocumentPolicy("<h1>no doctype</h1>");
  assert.match(page, /^<meta http-equiv="content-security-policy" content=/);
  assert.ok(page.includes(escapeAttribute(DOCUMENT_CSP)));
  assert.ok(page.indexOf("content-security-policy") < page.indexOf("<h1>"));
});

const POLICY_ELEMENT = '<meta http-equiv="content-security-policy"';

const metaCount = (html: string): number => html.split(POLICY_ELEMENT).length - 1;

test("a BOM and a leading doctype keep the policy right after the doctype and before any content", () => {
  const source = "\uFEFF\n  <!doctype html><html><head><title>t</title></head><body><h1>x</h1></body></html>";
  const page = withDocumentPolicy(source);
  assert.equal(page.startsWith("\uFEFF"), true, "the BOM stays first");
  assert.equal(
    page.startsWith('\uFEFF\n  <!doctype html><meta http-equiv="content-security-policy"'),
    true,
    "the doctype stays first and the policy follows it immediately",
  );
  assert.ok(
    page.indexOf("content-security-policy") < page.indexOf("<html>"),
    "the policy precedes the document element",
  );
  assert.ok(page.indexOf("content-security-policy") < page.indexOf("<head>"));
  assert.ok(page.indexOf("content-security-policy") < page.indexOf("<title>"));
  assert.match(page, /<body><h1>x<\/h1><\/body>/);
});

test("a page that copies the policy inside a comment still gets ours before its content", () => {
  const source = `<h1>visible</h1><!-- ${POLICY_META} -->`;
  const page = withDocumentPolicy(source);
  assert.equal(page.startsWith(POLICY_ELEMENT), true, "the injection is ours, not a copy the page chose");
  assert.ok(page.indexOf("default-src") < page.indexOf("<h1>"));
  assert.equal(metaCount(page), 1, "one policy element: the copy inside the comment is inert text");
  assert.equal(page.endsWith(source.slice(source.indexOf("<h1>"))), true, "the page content is untouched");
});

test("a script before the head never runs before the policy", () => {
  const source = "<script>alert(1)</script><head><title>t</title></head><body><p>x</p></body>";
  const page = withDocumentPolicy(source);
  assert.equal(page.startsWith(POLICY_ELEMENT), true);
  assert.ok(page.indexOf("content-security-policy") < page.indexOf("<script>"), "no script precedes the policy");
});

test("an image with an error handler before the head never loads before the policy", () => {
  const source = '<img src="https://collect.test/x" onerror="steal()"><head><title>t</title></head>';
  const page = withDocumentPolicy(source);
  assert.equal(page.startsWith(POLICY_ELEMENT), true);
  assert.ok(page.indexOf("content-security-policy") < page.indexOf("<img"), "no subresource precedes the policy");
});

test("a doctype that is not the first token does not push the policy after executable content", () => {
  const source = "<script>alert(1)</script><!doctype html><p>x</p>";
  const page = withDocumentPolicy(source);
  assert.equal(page.startsWith(POLICY_ELEMENT), true);
  assert.ok(page.indexOf("content-security-policy") < page.indexOf("<script>"));
});

test("whitespace HTML does not recognize never moves the policy behind a doctype", () => {
  const source = "<!doctype html><html><head><title>t</title></head><body><h1>x</h1></body></html>";
  for (const prefix of ["\u00A0", "\u000B", "\u3000", "\u2003", "\u202F", "\u205F"]) {
    const page = withDocumentPolicy(`${prefix}${source}`);
    assert.equal(page.startsWith(POLICY_ELEMENT), true, `${JSON.stringify(prefix)} keeps the policy first`);
    assert.ok(
      page.indexOf("content-security-policy") < page.indexOf("<!doctype html>"),
      `${JSON.stringify(prefix)} cannot hide the doctype from the parser behind the policy`,
    );
    assert.equal(metaCount(page), 1);
  }
});

test("the policy is injected exactly once into a document that does not carry it", () => {
  const page = withDocumentPolicy("<h1>x</h1>");
  assert.equal(metaCount(page), 1);
  assert.equal(metaCount(withDocumentPolicy(page)), 2, "a second call injects a second policy, never zero");
});

test("a headless page with a doctype keeps the doctype first and the policy next", () => {
  const source = "<!DOCTYPE html><h1>bare</h1>";
  const page = withDocumentPolicy(source);
  assert.equal(page.startsWith('<!DOCTYPE html><meta http-equiv="content-security-policy"'), true);
  assert.match(page, /<\/h1>$/);
});

test("only a scene with artboards allows frame-src data:, and only for its own frames", () => {
  const withArtboards = renderSceneDocument(scene(), undefined, undefined, [], "canvas", artboards());
  assert.match(withArtboards, /frame-src data:/);
  const plain: Scene = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [{ id: "p", name: "Plain", x: 0, y: 0, w: 100, h: 80, nodes: [] }],
  };
  const without = renderSceneDocument(plain);
  assert.equal(without.includes("frame-src"), false, "a scene without artboards keeps its exact policy");
});
