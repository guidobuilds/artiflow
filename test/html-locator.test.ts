import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { htmlBridgeScript } from "../apps/api/src/viewer/html-bridge-script.ts";
import {
  cssEscape,
  cssString,
  locate,
  quoteDigest,
  rangeAt,
  textHintOf,
  textOffsetsOf,
  uniqueSelectorOf,
} from "../packages/domain/src/html-locator.ts";

type FakeElement = {
  nodeType: 1;
  tagName: string;
  id: string;
  attrs: Record<string, string>;
  parentElement: FakeElement | null;
  children: FakeElement[];
  childNodes: FakeNode[];
  textContent: string;
  append(node: FakeNode): FakeElement;
  text(value: string): FakeElement;
  setAttribute(name: string, value: string): FakeElement;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): FakeElement[];
};

type FakeText = {
  nodeType: 3;
  nodeValue: string;
  parentElement: FakeElement | null;
  childNodes: FakeNode[];
  textContent: string;
};

type FakeNode = FakeElement | FakeText;

type FakeDocument = {
  documentElement: FakeElement;
  getElementById(id: string): FakeElement | null;
  querySelectorAll(selector: string): FakeElement[];
};

const elements = (root: FakeElement, includeRoot: boolean): FakeElement[] => {
  const found: FakeElement[] = includeRoot ? [root] : [];
  for (const child of root.children) found.push(...elements(child, true));
  return found;
};

const simpleMatch = (element: FakeElement, part: string): boolean => {
  const id = /^#(.+)$/.exec(part);
  if (id !== null) return element.id === id[1];
  const attribute = /^\[([^\]=]+)="(.*)"\]$/.exec(part);
  if (attribute !== null) return element.getAttribute(attribute[1]!) === attribute[2]!.replace(/\\(.)/g, "$1");
  const tag = /^([a-zA-Z0-9-]+)(?::nth-of-type\((\d+)\))?$/.exec(part);
  if (tag === null) return false;
  if (element.tagName.toLowerCase() !== tag[1]!.toLowerCase()) return false;
  if (tag[2] === undefined) return true;
  const parent = element.parentElement;
  const siblings = (parent === null ? [element] : parent.children).filter(
    (sibling) => sibling.tagName.toLowerCase() === tag[1]!.toLowerCase(),
  );
  return siblings.indexOf(element) + 1 === Number(tag[2]);
};

const pathMatch = (element: FakeElement, selector: string): boolean => {
  const parts = selector.split(" > ").map((part) => part.trim());
  let node: FakeElement | null = element;
  for (let index = parts.length - 1; index >= 0; index--) {
    if (node === null || !simpleMatch(node, parts[index]!)) return false;
    node = node.parentElement;
  }
  return true;
};

const query = (document: FakeDocument, selector: string): FakeElement[] => {
  const candidates = elements(document.documentElement, true);
  return candidates.filter((element) =>
    selector
      .split(",")
      .map((part) => part.trim())
      .some((part) => pathMatch(element, part)),
  );
};

const element = (tagName: string): FakeElement => {
  const node = {
    nodeType: 1 as const,
    tagName: tagName.toUpperCase(),
    id: "",
    attrs: {} as Record<string, string>,
    parentElement: null as FakeElement | null,
    children: [] as FakeElement[],
    childNodes: [] as FakeNode[],
  } as FakeElement;
  Object.defineProperty(node, "textContent", {
    get: () => node.childNodes.map((child) => child.textContent).join(""),
  });
  node.append = (child: FakeNode) => {
    child.parentElement = node;
    node.childNodes.push(child);
    if (child.nodeType === 1) node.children.push(child);
    return node;
  };
  node.text = (value: string) => node.append(textNode(value));
  node.setAttribute = (name: string, value: string) => {
    node.attrs[name] = value;
    return node;
  };
  node.getAttribute = (name: string) => node.attrs[name] ?? null;
  node.querySelectorAll = (selector: string) =>
    query({ documentElement: node } as FakeDocument, selector).filter((candidate) => candidate !== node);
  return node;
};

const textNode = (value: string): FakeText => ({
  nodeType: 3,
  nodeValue: value,
  parentElement: null,
  childNodes: [],
  textContent: value,
});

const documentOf = (root: FakeElement): FakeDocument => ({
  documentElement: root,
  getElementById: (id: string) => elements(root, true).find((candidate) => candidate.id === id) ?? null,
  querySelectorAll: (selector: string) => query({ documentElement: root } as FakeDocument, selector),
});

const rootOf = (): { document: FakeDocument; app: FakeElement; card1: FakeElement; card2: FakeElement } => {
  const html = element("html");
  const body = element("body");
  html.append(body);
  const app = element("div");
  app.id = "app";
  body.append(app);
  const section = element("section");
  app.append(section);
  const card1 = element("div");
  const first = element("p");
  first.text("Same text");
  card1.append(first);
  const card2 = element("div");
  const second = element("p");
  second.text("Same text");
  card2.append(second);
  section.append(card1);
  section.append(card2);
  return { document: documentOf(html), app, card1, card2 };
};

test("two similar cards get two different selectors and each locates its own card", () => {
  const { document, card1, card2 } = rootOf();
  const first = uniqueSelectorOf(card1, document);
  const second = uniqueSelectorOf(card2, document);
  assert.notEqual(first, "");
  assert.notEqual(second, "");
  assert.notEqual(first, second);
  assert.match(first, /^#app > /, "a unique ancestor id prefixes the path");
  assert.match(second, /^#app > /);
  assert.equal(locate(document, { selector: first, textHint: "Same text" }), card1);
  assert.equal(locate(document, { selector: second, textHint: "Same text" }), card2);
});

test("a unique id wins, a duplicated id is not used and a unique data-testid beats a path", () => {
  const { document, app } = rootOf();
  const hero = element("div");
  hero.id = "hero";
  hero.text("Hero text");
  app.append(hero);
  assert.equal(uniqueSelectorOf(hero, document), "#hero");

  const duplicate1 = element("div");
  duplicate1.id = "dup";
  const duplicate2 = element("div");
  duplicate2.id = "dup";
  app.append(duplicate1);
  app.append(duplicate2);
  const duplicated = uniqueSelectorOf(duplicate1, document);
  assert.equal(duplicated.includes("#dup"), false);
  assert.equal(locate(document, { selector: duplicated, textHint: "" }), duplicate1);

  const tagged = element("button");
  tagged.setAttribute("data-testid", "cta");
  tagged.text("Start free");
  app.append(tagged);
  assert.equal(uniqueSelectorOf(tagged, document), '[data-testid="cta"]');
});

test("a path longer than the selector limit is refused", () => {
  const html = element("html");
  let parent = html;
  for (let level = 0; level < 120; level++) {
    const child = element("div");
    parent.append(child);
    parent = child;
  }
  const document = documentOf(html);
  assert.ok(uniqueSelectorOf(parent, document).length <= 512 || uniqueSelectorOf(parent, document) === "");
  assert.equal(uniqueSelectorOf(parent, document), "");
});

test("locate relocates by text hint when the path points at changed text, and refuses an ambiguous hint", () => {
  const html = element("html");
  const body = element("body");
  html.append(body);
  const app = element("div");
  app.id = "app";
  body.append(app);
  const target = element("section");
  target.id = "target";
  target.text("Different text");
  app.append(target);

  const original = element("p");
  original.text("Original heading");
  app.append(original);
  const document = documentOf(html);
  assert.equal(locate(document, { selector: "#target", textHint: "Original heading" }), original);
  assert.equal(locate(document, { selector: "", textHint: "Original heading" }), original);

  const twin = element("p");
  twin.text("Original heading too");
  app.append(twin);
  assert.equal(locate(document, { selector: "#target", textHint: "Original heading" }), null);
  assert.equal(locate(document, { selector: "", textHint: "Original heading" }), null);
});

test("textOffsetsOf and rangeAt round trip across text nodes and nested inline elements", () => {
  const host = element("div");
  host.text("Hello ");
  const span = element("span");
  span.text("brave");
  host.append(span);
  host.text(" world");
  assert.equal(host.textContent, "Hello brave world");
  for (const [start, end] of [
    [0, 5],
    [3, 12],
    [6, 11],
    [0, 17],
  ]) {
    const offsets = rangeAt(host, start!, end!, null);
    assert.ok(offsets, `${start}..${end} maps to nodes`);
    assert.deepEqual(
      textOffsetsOf(host, {
        startContainer: offsets.startNode,
        startOffset: offsets.startOffset,
        endContainer: offsets.endNode,
        endOffset: offsets.endOffset,
      }),
      { start, end },
    );
  }
  assert.equal(rangeAt(host, 0, 18, null), null);

  const outside = element("div");
  outside.text("Second block");
  assert.deepEqual(
    textOffsetsOf(host, {
      startContainer: host.childNodes[0]!,
      startOffset: 2,
      endContainer: outside.childNodes[0]!,
      endOffset: 4,
    }),
    { start: 2, end: 17 },
    "a selection that leaves the block is clamped to the block end",
  );
});

test("quoteDigest is stable and differs for different text", () => {
  assert.equal(quoteDigest("Hello world"), quoteDigest("Hello world"));
  assert.match(quoteDigest("Hello world"), /^[0-9a-f]{8}$/);
  assert.notEqual(quoteDigest("Hello world"), quoteDigest("Hello there"));
  assert.equal(quoteDigest(""), "811c9dc5");
});

test("the bridge embeds the locator functions and they run in a fresh context", () => {
  const script = htmlBridgeScript({ nonce: "nonce-1", pins: [] });
  for (const fn of [
    cssEscape,
    cssString,
    uniqueSelectorOf,
    textHintOf,
    locate,
    textOffsetsOf,
    rangeAt,
    quoteDigest,
  ])
    assert.ok(script.includes(fn.toString()), `${fn.name} is embedded verbatim`);

  const body = script.slice(script.indexOf(">") + 1, script.lastIndexOf("</script>"));
  const start = body.indexOf("const cssEscape");
  const end = body.indexOf("const describe");
  assert.ok(start >= 0 && end > start);
  const bundle = body.slice(start, end);
  const context = vm.createContext({});
  const api = vm.runInContext(
    `${bundle}\n({ uniqueSelectorOf, locate, textOffsetsOf, rangeAt, quoteDigest });`,
    context,
  ) as {
    uniqueSelectorOf(element: FakeElement, root: FakeDocument): string;
    locate(root: FakeDocument, anchor: { selector: string; textHint: string }): FakeElement | null;
    textOffsetsOf(
      element: FakeElement,
      range: { startContainer: FakeNode; startOffset: number; endContainer: FakeNode; endOffset: number },
    ): { start: number; end: number } | null;
    rangeAt(
      element: FakeElement,
      start: number,
      end: number,
      document: unknown,
    ): { startNode: FakeNode; startOffset: number; endNode: FakeNode; endOffset: number } | null;
    quoteDigest(text: string): string;
  };

  const { document, card1, card2 } = rootOf();
  const first = api.uniqueSelectorOf(card1, document);
  assert.notEqual(first, "");
  assert.equal(api.locate(document, { selector: first, textHint: "Same text" }), card1);
  assert.notEqual(api.uniqueSelectorOf(card2, document), first);

  const host = element("div");
  host.text("Hello ");
  const span = element("span");
  span.text("brave");
  host.append(span);
  host.text(" world");
  const offsets = api.rangeAt(host, 3, 12, null);
  assert.ok(offsets);
  const roundTrip = api.textOffsetsOf(host, {
    startContainer: offsets.startNode,
    startOffset: offsets.startOffset,
    endContainer: offsets.endNode,
    endOffset: offsets.endOffset,
  });
  assert.equal(roundTrip?.start, 3);
  assert.equal(roundTrip?.end, 12);
  assert.equal(api.quoteDigest("Hello world"), quoteDigest("Hello world"));
});
