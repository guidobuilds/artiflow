import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import {
  MARKDOWN_DOC_FIELD,
  markdown,
  markdownExtensions,
  readMarkdownFromFragment,
  replaceMarkdownInFragment,
} from "@artiflow/domain/markdown-doc";
import {
  PendingBlocks,
  pendingReservations,
  pendingReservationsOf,
  PENDING_PRESENCE_META,
  type PendingAgentPresence,
  type PendingBlocksOptions,
  type PendingReservation,
} from "../apps/dashboard/src/components/editor/pending-blocks.ts";
import type { DocumentViewBlock } from "../apps/dashboard/src/suggestions-api.ts";

type Listener = (event: FakeEvent) => void;

type FakeEvent = {
  type: string;
  key?: string;
  isComposing?: boolean;
  target?: unknown;
  defaultPrevented: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
};

const fakeEvent = (type: string, key?: string): FakeEvent => {
  const event: FakeEvent = {
    type,
    key,
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
    stopPropagation() {},
  };
  return event;
};

class FakeNode {
  nodeType: number;
  nodeName: string;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: FakeDocument;
  listeners = new Map<string, Listener[]>();
  focusCalls = 0;

  constructor(nodeType: number, nodeName: string, doc: FakeDocument) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): FakeNode | null {
    const parent = this.parentNode;
    if (parent === null) return null;
    const index = parent.childNodes.indexOf(this);
    return parent.childNodes[index + 1] ?? null;
  }

  get previousSibling(): FakeNode | null {
    const parent = this.parentNode;
    if (parent === null) return null;
    const index = parent.childNodes.indexOf(this);
    return index > 0 ? (parent.childNodes[index - 1] ?? null) : null;
  }

  get parentElement(): FakeNode | null {
    return this.parentNode;
  }

  appendChild(child: FakeNode): FakeNode {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore(child: FakeNode, reference: FakeNode | null): FakeNode {
    if (reference === null) return this.appendChild(child);
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    const index = this.childNodes.indexOf(reference);
    if (index < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(index, 0, child);
    return child;
  }

  removeChild(child: FakeNode): FakeNode {
    const index = this.childNodes.indexOf(child);
    if (index >= 0) {
      this.childNodes.splice(index, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChild(child: FakeNode, previous: FakeNode): FakeNode {
    this.insertBefore(child, previous);
    this.removeChild(previous);
    return previous;
  }

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    this.childNodes = [];
    if (value !== "") this.appendChild(new FakeText(value, this.ownerDocument));
  }

  contains(node: FakeNode | null): boolean {
    let current = node;
    while (current !== null) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }

  cloneNode(_deep = false): FakeNode {
    throw new Error("cloneNode is not needed");
  }

  addEventListener(type: string, listener: Listener): void {
    const current = this.listeners.get(type) ?? [];
    current.push(listener);
    this.listeners.set(type, current);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((entry) => entry !== listener),
    );
  }

  dispatchEvent(event: FakeEvent): boolean {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    return !event.defaultPrevented;
  }

  getBoundingClientRect(): Record<string, number> {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  }

  getClientRects(): never[] {
    return [];
  }

  scrollIntoView(): void {}

  focus(): void {
    this.focusCalls += 1;
  }

  blur(): void {}
}

class FakeText extends FakeNode {
  data: string;

  constructor(text: string, doc: FakeDocument) {
    super(3, "#text", doc);
    this.data = text;
  }

  get nodeValue(): string {
    return this.data;
  }

  set nodeValue(value: string) {
    this.data = value;
  }

  get textContent(): string {
    return this.data;
  }

  set textContent(value: string) {
    this.data = value;
  }

  get length(): number {
    return this.data.length;
  }

  override cloneNode(): FakeText {
    return new FakeText(this.data, this.ownerDocument);
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  attributes = new Map<string, string>();
  classNames = new Set<string>();
  style: Record<string, string> = {};

  constructor(tag: string, doc: FakeDocument) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
  }

  get className(): string {
    return [...this.classNames].join(" ");
  }

  set className(value: string) {
    this.classNames = new Set(value.split(/\s+/).filter((part) => part !== ""));
  }

  get classList() {
    const names = this.classNames;
    return {
      add: (...values: string[]) => values.forEach((value) => names.add(value)),
      remove: (...values: string[]) => values.forEach((value) => names.delete(value)),
      contains: (value: string) => names.has(value),
      toggle: (value: string) => {
        if (names.has(value)) {
          names.delete(value);
          return false;
        }
        names.add(value);
        return true;
      },
    };
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "class") this.className = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  get innerHTML(): string {
    return this.textContent;
  }

  set innerHTML(value: string) {
    this.childNodes = [];
    if (value !== "") this.appendChild(new FakeText(value, this.ownerDocument));
  }

  get outerHTML(): string {
    return this.innerHTML;
  }

  get contentEditable(): string {
    return this.getAttribute("contenteditable") ?? "inherit";
  }

  set contentEditable(value: string) {
    this.setAttribute("contenteditable", value);
  }

  get dataset(): Record<string, string> {
    return {};
  }

  querySelector(): null {
    return null;
  }

  querySelectorAll(): never[] {
    return [];
  }

  matches(): boolean {
    return false;
  }

  closest(): null {
    return null;
  }

  compareDocumentPosition(): number {
    return 0;
  }

  getRootNode(): FakeDocument {
    return this.ownerDocument;
  }

  get draggable(): boolean {
    return false;
  }

  set draggable(_value: boolean) {}
}

class FakeFragment extends FakeNode {
  constructor(doc: FakeDocument) {
    super(11, "#document-fragment", doc);
  }
}

class FakeRange {
  startContainer: FakeNode | null = null;
  endContainer: FakeNode | null = null;
  startOffset = 0;
  endOffset = 0;
  collapsed = true;

  setStart(node: FakeNode, offset: number): void {
    this.startContainer = node;
    this.startOffset = offset;
  }

  setEnd(node: FakeNode, offset: number): void {
    this.endContainer = node;
    this.endOffset = offset;
    this.collapsed = this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  collapse(): void {
    this.collapsed = true;
  }

  cloneRange(): FakeRange {
    return new FakeRange();
  }

  getClientRects(): never[] {
    return [];
  }

  getBoundingClientRect(): Record<string, number> {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  }

  get commonAncestorContainer(): FakeNode | null {
    return this.startContainer;
  }
}

class FakeSelection {
  rangeCount = 0;
  anchorNode: FakeNode | null = null;
  focusNode: FakeNode | null = null;
  anchorOffset = 0;
  focusOffset = 0;
  isCollapsed = true;

  getRangeAt(): FakeRange {
    return new FakeRange();
  }

  removeAllRanges(): void {
    this.rangeCount = 0;
    this.anchorNode = null;
    this.focusNode = null;
  }

  addRange(range: FakeRange): void {
    this.rangeCount = 1;
    this.anchorNode = range.startContainer;
    this.focusNode = range.endContainer;
    this.anchorOffset = range.startOffset;
    this.focusOffset = range.endOffset;
  }

  collapse(): void {}

  extend(): void {}

  setBaseAndExtent(): void {}

  toString(): string {
    return "";
  }
}

type FakeDocument = {
  nodeType: number;
  nodeName: string;
  createElement: (tag: string) => FakeElement;
  createElementNS: (_namespace: string, tag: string) => FakeElement;
  createTextNode: (text: string) => FakeText;
  createDocumentFragment: () => FakeFragment;
  createRange: () => FakeRange;
  createEvent: () => { initEvent: () => void; target: null };
  getSelection: () => FakeSelection;
  addEventListener: () => void;
  removeEventListener: () => void;
  querySelectorAll: () => never[];
  querySelector: () => null;
  get activeElement(): FakeElement | null;
  documentElement: FakeElement;
  head: FakeElement;
  body: FakeElement;
  defaultView: FakeWindow;
  implementation: Record<string, never>;
};

type FakeWindow = {
  document: FakeDocument;
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  requestAnimationFrame: (callback: () => void) => number;
  cancelAnimationFrame: (handle: number) => void;
  getSelection: () => FakeSelection;
  getComputedStyle: () => { getPropertyValue: () => string };
  MutationObserver: new () => { observe: () => void; disconnect: () => void; takeRecords: () => never[] };
  addEventListener: () => void;
  removeEventListener: () => void;
  dispatchEvent: () => boolean;
  navigator: { userAgent: string };
  location: { href: string };
  innerWidth: number;
  innerHeight: number;
  scrollY: number;
  scrollTo: () => void;
};

let DOM: { document: FakeDocument; window: FakeWindow; active: FakeElement | null };

const installDom = (): void => {
  if (DOM !== undefined) return;
  let activeElement: FakeElement | null = null;
  const doc = {
    nodeType: 9,
    nodeName: "#document",
    createElement: (tag: string) => new FakeElement(tag, doc as unknown as FakeDocument),
    createElementNS: (_namespace: string, tag: string) => new FakeElement(tag, doc as unknown as FakeDocument),
    createTextNode: (text: string) => new FakeText(text, doc as unknown as FakeDocument),
    createDocumentFragment: () => new FakeFragment(doc as unknown as FakeDocument),
    createRange: () => new FakeRange(),
    createEvent: () => ({ initEvent: () => {}, target: null }),
    getSelection: () => new FakeSelection(),
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelectorAll: () => [],
    querySelector: () => null,
    get activeElement() {
      return activeElement;
    },
    documentElement: null as unknown as FakeElement,
    head: null as unknown as FakeElement,
    body: null as unknown as FakeElement,
    defaultView: null as unknown as FakeWindow,
    implementation: {},
  };
  Object.defineProperty(doc, "activeElement", { get: () => activeElement, configurable: true });
  const documentRef = doc as unknown as FakeDocument;
  const windowRef = {
    document: documentRef,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0) as unknown as number,
    cancelAnimationFrame: (handle: number) => clearTimeout(handle),
    getSelection: () => new FakeSelection(),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    MutationObserver: class {
      observe(): void {}
      disconnect(): void {}
      takeRecords(): never[] {
        return [];
      }
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    navigator: { userAgent: "node-test" },
    location: { href: "http://localhost/" },
    innerWidth: 1024,
    innerHeight: 768,
    scrollY: 0,
    scrollTo: () => {},
  } as unknown as FakeWindow;
  doc.defaultView = windowRef;
  const html = new FakeElement("html", documentRef);
  const head = new FakeElement("head", documentRef);
  const body = new FakeElement("body", documentRef);
  html.appendChild(head);
  html.appendChild(body);
  doc.documentElement = html;
  doc.head = head;
  doc.body = body;
  globalThis.window = windowRef as unknown as Window & typeof globalThis;
  globalThis.document = documentRef as unknown as Document;
  Object.defineProperty(globalThis, "navigator", { value: windowRef.navigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, "location", { value: windowRef.location, configurable: true, writable: true });
  for (const [key, value] of Object.entries({
    innerWidth: windowRef.innerWidth,
    innerHeight: windowRef.innerHeight,
    scrollX: 0,
    scrollY: windowRef.scrollY,
    pageXOffset: 0,
    pageYOffset: 0,
    devicePixelRatio: 1,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: windowRef.requestAnimationFrame,
    cancelAnimationFrame: windowRef.cancelAnimationFrame,
  })) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  for (const name of ["Node", "Element", "HTMLElement", "Text", "Range", "Selection", "MutationObserver"]) {
    const value =
      name === "Node"
        ? FakeNode
        : name === "Element" || name === "HTMLElement"
          ? FakeElement
          : name === "Text"
            ? FakeText
            : name === "Range"
              ? FakeRange
              : name === "Selection"
                ? FakeSelection
                : windowRef.MutationObserver;
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, "ResizeObserver", {
    value: class {
      observe(): void {}
      disconnect(): void {}
    },
    configurable: true,
    writable: true,
  });
  DOM = { document: documentRef, window: windowRef, active: activeElement };
};

const viewBlock = (id: string, kind: string, line: number, endLine: number, text: string): DocumentViewBlock => ({
  id,
  kind,
  line,
  endLine,
  hash: `hash-${id}`,
  rev: 1,
  text,
  truncated: false,
  intent: kind === "pending" ? text.replace(/^\s*>\s*\[!pending\]\s*/, "") : null,
  suggestion: null,
});

type Harness = {
  editor: Editor;
  doc: Y.Doc;
  fragment: Y.XmlFragment;
  blocks: () => readonly DocumentViewBlock[] | null;
  setBlocks: (blocks: readonly DocumentViewBlock[] | null) => void;
  refreshView: (blocks: readonly DocumentViewBlock[] | null) => void;
  remoteWrite: (text: string) => void;
  pressKey: (key: string) => boolean;
  close: () => void;
};

const openEditor = (
  text: string,
  blocks: readonly DocumentViewBlock[] | null,
  extra: Partial<PendingBlocksOptions> = {},
): Harness => {
  installDom();
  let currentBlocks = blocks;
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(MARKDOWN_DOC_FIELD);
  replaceMarkdownInFragment(fragment, text);
  const element = DOM.document.createElement("div");
  DOM.document.body.appendChild(element);
  const editor = new Editor({
    element: element as unknown as HTMLElement,
    injectCSS: false,
    content: markdown.parse(text),
    extensions: [
      ...markdownExtensions.filter((extension) => extension.name !== "undoRedo"),
      Collaboration.configure({ document: doc, field: MARKDOWN_DOC_FIELD }),
      PendingBlocks.configure({
        blocks: () => currentBlocks,
        fragment: () => fragment,
        ...extra,
      }),
    ],
  });
  return {
    editor,
    doc,
    fragment,
    blocks: () => currentBlocks,
    setBlocks: (next) => {
      currentBlocks = next;
    },
    refreshView: (next) => {
      currentBlocks = next;
      editor.view.dispatch(editor.state.tr.setMeta("af-suggestion-refresh", true));
    },
    remoteWrite: (nextText) => {
      doc.transact(() => replaceMarkdownInFragment(fragment, nextText), "room");
    },
    pressKey: (key) => {
      const event = fakeEvent("keydown", key);
      let handled = false;
      editor.view.someProp("handleKeyDown", (handler) => {
        if (handler(editor.view, event as unknown as KeyboardEvent)) {
          handled = true;
          return true;
        }
        return false;
      });
      return handled;
    },
    close: () => {
      editor.destroy();
      doc.destroy();
      element.parentNode?.removeChild(element);
    },
  };
};

const focusCallsOf = (editor: Editor): number => (editor.view.dom as unknown as FakeElement).focusCalls;

const textPosition = (editor: Editor, text: string, at: "start" | "end"): number => {
  let found = -1;
  editor.state.doc.descendants((node, position) => {
    if (found >= 0) return false;
    if (node.isText && node.text === text) {
      found = at === "start" ? position : position + node.text.length;
      return false;
    }
    return true;
  });
  assert.ok(found >= 0, `text position for ${text}`);
  return found;
};

const parentTextAt = (editor: Editor, position: number): string => {
  const $position = editor.state.doc.resolve(position);
  return $position.parent.isTextblock ? $position.parent.textContent : "";
};

const selectionParentText = (editor: Editor): string => parentTextAt(editor, editor.state.selection.from);

type BlockSpan = { start: number; end: number; text: string };

const textblocksOf = (editor: Editor): BlockSpan[] => {
  const blocks: BlockSpan[] = [];
  editor.state.doc.descendants((node, position) => {
    if (node.isTextblock)
      blocks.push({ start: position + 1, end: position + node.nodeSize - 1, text: node.textContent });
    return true;
  });
  return blocks;
};

const blockPosition = (editor: Editor, text: string, occurrence: number, offset: number): number => {
  const block = textblocksOf(editor).filter((candidate) => candidate.text === text)[occurrence];
  assert.ok(block, `block ${text} occurrence ${occurrence}`);
  return block.start + offset;
};

const selectionBlock = (editor: Editor, position: number): BlockSpan | null => {
  const block = textblocksOf(editor).find((candidate) => position >= candidate.start && position <= candidate.end);
  return block ?? null;
};

const selectionOccurrence = (editor: Editor, position: number): number => {
  const blocks = textblocksOf(editor);
  const current = blocks.find((candidate) => position >= candidate.start && position <= candidate.end);
  if (current === undefined) return -1;
  return blocks.filter((candidate) => candidate.text === current.text && candidate.start <= position).length - 1;
};

const insideReservation = (position: number, ranges: readonly PendingReservation[]): boolean =>
  ranges.some((range) => position > range.from && position < range.to);

const findButtons = (node: FakeNode, className = "af-pending-remove", found: FakeElement[] = []): FakeElement[] => {
  if (node instanceof FakeElement && node.tagName === "BUTTON" && node.classList.contains(className)) found.push(node);
  for (const child of node.childNodes) findButtons(child, className, found);
  return found;
};

const blockquoteNodes = (fragment: Y.XmlFragment): Y.XmlElement[] =>
  fragment
    .toArray()
    .filter((node): node is Y.XmlElement => node instanceof Y.XmlElement && node.nodeName === "blockquote");

const BASE_BLOCKS = [
  viewBlock("b_res_a", "pending", 3, 3, "> [!pending] Reserva A"),
  viewBlock("b_res_b", "pending", 5, 5, "> [!pending] Reserva B"),
  viewBlock("b_tail", "paragraph", 7, 7, "cola humana"),
];

test("a remote fragment sync after saving a split note keeps the caret in the human note and preserves the reservation node and id", () => {
  const withNestedNote = [
    "# Brief",
    "",
    "> [!pending] Reserva A",
    ">",
    "> NOTA",
    "",
    "> [!pending] Reserva B",
    "",
    "cola humana",
  ].join("\n");
  const harness = openEditor(withNestedNote, []);
  try {
    const noteEnd = textPosition(harness.editor, "NOTA", "end");
    harness.editor.commands.setTextSelection(noteEnd);
    assert.equal(selectionParentText(harness.editor), "NOTA");
    harness.setBlocks(BASE_BLOCKS);
    const quoteBefore = blockquoteNodes(harness.fragment);
    assert.equal(quoteBefore.length, 2);
    const [firstQuote, secondQuote] = quoteBefore;
    assert.ok(firstQuote && secondQuote);
    const reservationTextBefore = secondQuote.toString();
    const nestedRanges = pendingReservations(harness.editor.state.doc, harness.blocks());
    assert.equal(nestedRanges.length, 2);
    assert.equal(insideReservation(harness.editor.state.selection.from, nestedRanges), true);
    let updates = 0;
    harness.editor.on("update", () => {
      updates += 1;
    });

    const split = [
      "# Brief",
      "",
      "> [!pending] Reserva A",
      "",
      "NOTA",
      "",
      "> [!pending] Reserva B",
      "",
      "cola humana",
    ].join("\n");
    harness.remoteWrite(split);

    assert.equal(updates, 1, "the remote sync produces one document update, not a selection edit");
    assert.equal(selectionParentText(harness.editor), "NOTA");
    const $selection = harness.editor.state.doc.resolve(harness.editor.state.selection.from);
    assert.equal($selection.parentOffset, 4, "the caret stays at the end of the human note");
    const rangesAfter = pendingReservations(harness.editor.state.doc, harness.blocks());
    assert.equal(insideReservation(harness.editor.state.selection.from, rangesAfter), false);
    assert.deepEqual(
      rangesAfter.map((range) => range.id),
      ["b_res_a", "b_res_b"],
      "both reservations keep their block ids",
    );
    assert.equal(rangesAfter[1]?.node.textContent, "[!pending] Reserva B");
    const quotedAfter = blockquoteNodes(harness.fragment);
    assert.equal(quotedAfter.length, 2);
    assert.equal(quotedAfter[0], firstQuote, "the first reservation keeps its Yjs node identity");
    assert.equal(quotedAfter[1], secondQuote, "the second reservation keeps its Yjs node identity");
    assert.equal(quotedAfter[1]?.toString(), reservationTextBefore);

    harness.editor.view.dispatch(harness.editor.state.tr.insertText(" SIGUE"));
    assert.equal(selectionParentText(harness.editor), "NOTA SIGUE");
    assert.equal(
      readMarkdownFromFragment(harness.fragment).includes("> \\[!pending\\] Reserva B"),
      true,
      "typing after the sync leaves the next reservation marker untouched",
    );
    assert.equal(blockquoteNodes(harness.fragment)[1], secondQuote);
    assert.equal(blockquoteNodes(harness.fragment)[1]?.toString(), reservationTextBefore);
  } finally {
    harness.close();
  }
});

test("a human text selection survives a remote fragment update and remote input does not focus the editor", () => {
  const source = [
    "# Plan",
    "",
    "uno humano",
    "",
    "dos humano",
    "",
    "> [!pending] Reserva única",
    "",
    "cola humana",
  ].join("\n");
  const blocks = [
    viewBlock("b_h1", "paragraph", 3, 3, "uno humano"),
    viewBlock("b_h2", "paragraph", 5, 5, "dos humano"),
    viewBlock("b_pending", "pending", 7, 7, "> [!pending] Reserva única"),
    viewBlock("b_tail", "paragraph", 9, 9, "cola humana"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const start = textPosition(harness.editor, "uno humano", "start");
    const anchor = start + 4;
    const head = textPosition(harness.editor, "dos humano", "end") - 3;
    harness.editor.commands.setTextSelection({ from: anchor, to: head });
    const selectedBefore = harness.editor.state.doc.textBetween(anchor, head, "\n");
    assert.match(selectedBefore, /humano/);
    const focusBefore = focusCallsOf(harness.editor);
    const remote = [
      "# Plan",
      "",
      "nuevo bloque remoto",
      "",
      "uno humano",
      "",
      "dos humano",
      "",
      "> [!pending] Reserva única",
      "",
      "cola humana",
    ].join("\n");
    harness.remoteWrite(remote);
    assert.equal(focusCallsOf(harness.editor), focusBefore, "remote input never focuses the editor");
    const selection = harness.editor.state.selection;
    assert.equal(harness.editor.state.doc.textBetween(selection.from, selection.to, "\n"), selectedBefore);
    assert.equal(harness.editor.state.doc.resolve(selection.from).parent.textContent, "uno humano");
    assert.equal(harness.editor.state.doc.resolve(selection.to).parent.textContent, "dos humano");
  } finally {
    harness.close();
  }
});

test("typing, paste, IME and selection transactions cannot enter or alter a pending reservation, while boundary keys skip it safely", () => {
  const source = [
    "antes",
    "",
    "> [!pending] Reserva A",
    ">",
    "> detalle interno",
    "",
    "entre",
    "",
    "> [!pending] Reserva B",
    "",
    "después",
  ].join("\n");
  const blocks = [
    viewBlock("b_before", "paragraph", 1, 1, "antes"),
    viewBlock("b_a", "pending", 3, 5, "> [!pending] Reserva A"),
    viewBlock("b_between", "paragraph", 7, 7, "entre"),
    viewBlock("b_b", "pending", 9, 9, "> [!pending] Reserva B"),
    viewBlock("b_after", "paragraph", 11, 11, "después"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const ranges = pendingReservations(harness.editor.state.doc, harness.blocks());
    assert.deepEqual(
      ranges.map((range) => range.id),
      ["b_a", "b_b"],
    );
    const beforeEnd = textPosition(harness.editor, "antes", "end");
    const betweenStart = textPosition(harness.editor, "entre", "start");
    const betweenEnd = textPosition(harness.editor, "entre", "end");
    const afterStart = textPosition(harness.editor, "después", "start");
    let updates = 0;
    harness.editor.on("update", () => {
      updates += 1;
    });
    const untouched = harness.editor.state.doc;

    assert.equal(harness.pressKey("Delete"), false);
    harness.editor.commands.setTextSelection(beforeEnd);
    assert.equal(harness.pressKey("ArrowRight"), true);
    assert.equal(harness.editor.state.selection.from, betweenStart);
    assert.equal(harness.pressKey("ArrowLeft"), true);
    assert.equal(harness.editor.state.selection.from, beforeEnd);
    assert.equal(harness.pressKey("Delete"), true);
    assert.equal(harness.editor.state.selection.from, betweenStart);
    assert.equal(harness.pressKey("Backspace"), true);
    assert.equal(harness.editor.state.selection.from, beforeEnd);
    assert.equal(harness.editor.state.doc.eq(untouched), true, "boundary keys never delete a reservation");
    assert.equal(updates, 0);

    harness.editor.commands.setTextSelection(betweenEnd);
    assert.equal(harness.pressKey("ArrowRight"), true);
    assert.equal(harness.editor.state.selection.from, afterStart);
    assert.equal(harness.pressKey("ArrowLeft"), true);
    assert.equal(harness.editor.state.selection.from, betweenEnd);

    const markerPosition = ranges[0]!.from + 2;
    const yBefore = Y.encodeStateAsUpdate(harness.doc);
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("X", markerPosition));
    assert.equal(harness.editor.state.doc.eq(untouched), true, "typing inside a reservation is filtered");
    harness.editor.view.dispatch(
      harness.editor.state.tr.replaceWith(markerPosition, markerPosition, harness.editor.schema.text("PEGADO")),
    );
    assert.equal(harness.editor.state.doc.eq(untouched), true, "pasting inside a reservation is filtered");
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("Í", markerPosition).setMeta("composition", true));
    assert.equal(harness.editor.state.doc.eq(untouched), true, "IME input inside a reservation is filtered");
    assert.deepEqual(Y.encodeStateAsUpdate(harness.doc), yBefore);

    harness.editor.commands.setTextSelection(beforeEnd);
    harness.editor.view.dispatch(
      harness.editor.state.tr.setSelection(TextSelection.create(harness.editor.state.doc, markerPosition)),
    );
    const clamped = harness.editor.state.selection;
    const freshRanges = pendingReservations(harness.editor.state.doc, harness.blocks());
    assert.equal(insideReservation(clamped.from, freshRanges), false);
    assert.equal(clamped.from, beforeEnd, "a selection attempt into the reservation lands at a safe boundary");
    assert.equal(harness.editor.state.doc.eq(untouched), true);
    assert.equal(updates, 0, "selection repairs never add a document update");
    assert.equal(readMarkdownFromFragment(harness.fragment).includes("> \\[!pending\\] Reserva A"), true);
  } finally {
    harness.close();
  }
});

test("a human quote with an escaped pending marker stays editable while the reservation beside it is protected", () => {
  const source = ["> \\[!pending\\] repetido humano", "", "> [!pending] Reserva real", "", "cola"].join("\n");
  const blocks = [
    viewBlock("b_human_quote", "paragraph", 1, 1, "> \\[!pending\\] repetido humano"),
    viewBlock("b_res", "pending", 3, 3, "> [!pending] Reserva real"),
    viewBlock("b_tail", "paragraph", 5, 5, "cola"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const ranges = pendingReservations(harness.editor.state.doc, harness.blocks());
    assert.deepEqual(
      ranges.map((range) => range.id),
      ["b_res"],
      "the escaped human quote is not classified as a reservation",
    );
    const human = textPosition(harness.editor, "[!pending] repetido humano", "end");
    harness.editor.commands.setTextSelection(human);
    harness.editor.view.dispatch(harness.editor.state.tr.insertText(" editado"));
    assert.equal(selectionParentText(harness.editor), "[!pending] repetido humano editado");
    const shifted = pendingReservations(harness.editor.state.doc, harness.blocks());
    const marker = shifted[0]!.from + 2;
    const beforeDoc = harness.editor.state.doc;
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("NO", marker));
    assert.equal(harness.editor.state.doc.eq(beforeDoc), true);
  } finally {
    harness.close();
  }
});

test("a stale document view keeps the real reservation protected and its id when a local edit adds a human escaped marker before it", () => {
  const source = ["antes", "", "> [!pending] Reserva real", "", "cola"].join("\n");
  const blocks = [
    viewBlock("b_before", "paragraph", 1, 1, "antes"),
    viewBlock("b_res", "pending", 3, 3, "> [!pending] Reserva real"),
    viewBlock("b_tail", "paragraph", 5, 5, "cola"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const initial = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      initial.map((range) => range.id),
      ["b_res"],
    );
    const before = initial[0]!.from;
    const humanQuote = harness.editor.schema.nodes.blockquote!.create(
      null,
      harness.editor.schema.nodes.paragraph!.create(null, harness.editor.schema.text("[!pending] humano")),
    );
    harness.editor.view.dispatch(harness.editor.state.tr.insert(before, humanQuote));
    const staleView = harness.blocks();
    const after = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      after.map((range) => range.id),
      ["b_res"],
      "the stale view never moves the pending id to the new human marker",
    );
    assert.equal(after[0]!.from, before + humanQuote.nodeSize);
    assert.equal(after[0]!.node.textContent, "[!pending] Reserva real");
    assert.equal(staleView?.filter((block) => block.kind === "pending").length, 1);
    const humanEnd = textPosition(harness.editor, "[!pending] humano", "end");
    harness.editor.commands.setTextSelection(humanEnd);
    harness.editor.view.dispatch(harness.editor.state.tr.insertText(" editable"));
    assert.equal(selectionParentText(harness.editor), "[!pending] humano editable");
    const marker = pendingReservationsOf(harness.editor.state)[0]!.from + 2;
    const docBefore = harness.editor.state.doc;
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("NO", marker));
    assert.equal(harness.editor.state.doc.eq(docBefore), true, "the real reservation stays protected");
  } finally {
    harness.close();
  }
});

test("a stale document view protects the real reservation through a remote human marker and unblocks the human quote when the view refreshes", () => {
  const source = ["antes", "", "> [!pending] Reserva real", "", "cola"].join("\n");
  const blocks = [
    viewBlock("b_before", "paragraph", 1, 1, "antes"),
    viewBlock("b_res", "pending", 3, 3, "> [!pending] Reserva real"),
    viewBlock("b_tail", "paragraph", 5, 5, "cola"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const reservationNode = blockquoteNodes(harness.fragment)[0];
    assert.ok(reservationNode);
    const remote = ["antes", "", "> \\[!pending\\] humana", "", "> [!pending] Reserva real", "", "cola"].join("\n");
    harness.remoteWrite(remote);
    const transient = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      transient.map((range) => range.id),
      [null, "b_res"],
      "the new remote marker is conservatively pending while the view is stale and the real reservation keeps its id",
    );
    const reservation = transient.find((range) => range.id === "b_res");
    assert.ok(reservation);
    assert.equal(reservation.node.textContent, "[!pending] Reserva real");
    assert.equal(blockquoteNodes(harness.fragment)[1], reservationNode);
    const marker = reservation.from + 2;
    const docBefore = harness.editor.state.doc;
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("NO", marker));
    assert.equal(
      harness.editor.state.doc.eq(docBefore),
      true,
      "the reservation stays protected after the remote insert",
    );
    harness.refreshView([
      viewBlock("b_before", "paragraph", 1, 1, "antes"),
      viewBlock("b_human", "paragraph", 3, 3, "> \\[!pending\\] humana"),
      viewBlock("b_res", "pending", 5, 5, "> [!pending] Reserva real"),
      viewBlock("b_tail", "paragraph", 7, 7, "cola"),
    ]);
    const refreshed = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      refreshed.map((range) => range.id),
      ["b_res"],
      "the refreshed view classifies the new marker as a human paragraph and removes its transient pending state",
    );
    const humanEnd = textPosition(harness.editor, "[!pending] humana", "end");
    assert.ok(humanEnd < refreshed[0]!.from);
    harness.editor.commands.setTextSelection(humanEnd);
    harness.editor.view.dispatch(harness.editor.state.tr.insertText(" editable"));
    assert.equal(selectionParentText(harness.editor), "[!pending] humana editable");
    const markerAfter = pendingReservationsOf(harness.editor.state)[0]!.from + 2;
    const docBeforeMarker = harness.editor.state.doc;
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("NO", markerAfter));
    assert.equal(harness.editor.state.doc.eq(docBeforeMarker), true);
  } finally {
    harness.close();
  }
});

test("a remote new reservation at the end is protected while the block view is stale and keeps typing blocked", () => {
  const source = ["intro", "", "> [!pending] Reserva antigua", "", "cola"].join("\n");
  const blocks = [
    viewBlock("b_intro", "paragraph", 1, 1, "intro"),
    viewBlock("b_old", "pending", 3, 3, "> [!pending] Reserva antigua"),
    viewBlock("b_tail", "paragraph", 5, 5, "cola"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const remote = ["intro", "", "> [!pending] Reserva antigua", "", "> [!pending] Reserva nueva", "", "cola"].join(
      "\n",
    );
    harness.remoteWrite(remote);
    const stale = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      stale.map((range) => range.id),
      ["b_old", null],
      "the old reservation keeps its id and the new remote reservation gets a pending span immediately",
    );
    const newRange = stale[1]!;
    assert.equal(newRange.node.textContent, "[!pending] Reserva nueva");
    const newMarker = newRange.from + 2;
    const beforeNew = harness.editor.state.doc;
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("N", newMarker));
    assert.equal(
      harness.editor.state.doc.eq(beforeNew),
      true,
      "the appended reservation is protected without a view refresh",
    );
    assert.equal(findButtons(harness.editor.view.dom as unknown as FakeNode).length, 2);
    const oldMarker = stale[0]!.from + 2;
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("O", oldMarker));
    assert.equal(harness.editor.state.doc.eq(beforeNew), true);
    harness.refreshView([
      viewBlock("b_intro", "paragraph", 1, 1, "intro"),
      viewBlock("b_old", "pending", 3, 3, "> [!pending] Reserva antigua"),
      viewBlock("b_new", "pending", 5, 5, "> [!pending] Reserva nueva"),
      viewBlock("b_tail", "paragraph", 7, 7, "cola"),
    ]);
    const refreshed = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      refreshed.map((range) => range.id),
      ["b_old", "b_new"],
    );
  } finally {
    harness.close();
  }
});

test("a remote new reservation at the front is protected while the block view is stale and keeps its sibling protected", () => {
  const source = ["intro", "", "> [!pending] Reserva antigua", "", "cola"].join("\n");
  const blocks = [
    viewBlock("b_intro", "paragraph", 1, 1, "intro"),
    viewBlock("b_old", "pending", 3, 3, "> [!pending] Reserva antigua"),
    viewBlock("b_tail", "paragraph", 5, 5, "cola"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const remote = ["intro", "", "> [!pending] Reserva nueva", "", "> [!pending] Reserva antigua", "", "cola"].join(
      "\n",
    );
    harness.remoteWrite(remote);
    const stale = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      stale.map((range) => range.id),
      [null, "b_old"],
      "the prepended remote reservation is pending while the old one keeps its id",
    );
    const before = harness.editor.state.doc;
    for (const range of stale) {
      harness.editor.view.dispatch(harness.editor.state.tr.insertText("X", range.from + 2));
      assert.equal(harness.editor.state.doc.eq(before), true, "both reservations stay protected");
    }
    assert.equal(findButtons(harness.editor.view.dom as unknown as FakeNode).length, 2);
    harness.refreshView([
      viewBlock("b_intro", "paragraph", 1, 1, "intro"),
      viewBlock("b_new", "pending", 3, 3, "> [!pending] Reserva nueva"),
      viewBlock("b_old", "pending", 5, 5, "> [!pending] Reserva antigua"),
      viewBlock("b_tail", "paragraph", 7, 7, "cola"),
    ]);
    const refreshed = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      refreshed.map((range) => range.id),
      ["b_new", "b_old"],
    );
  } finally {
    harness.close();
  }
});

test("a remote insertion above duplicate paragraphs keeps the caret in the same second instance without an edit or history step", () => {
  const source = ["# Plan", "", "repetido", "", "repetido", "", "> [!pending] Reserva", "", "cola"].join("\n");
  const blocks = [
    viewBlock("h", "heading", 1, 1, "# Plan"),
    viewBlock("r1", "paragraph", 3, 3, "repetido"),
    viewBlock("r2", "paragraph", 5, 5, "repetido"),
    viewBlock("p", "pending", 7, 7, "> [!pending] Reserva"),
    viewBlock("t", "paragraph", 9, 9, "cola"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const target = blockPosition(harness.editor, "repetido", 1, 3);
    harness.editor.commands.setTextSelection(target);
    const focusBefore = focusCallsOf(harness.editor);
    const undoBefore = yUndoPluginKey.getState(harness.editor.state)?.undoManager.undoStack.length ?? 0;
    let updates = 0;
    harness.editor.on("update", () => {
      updates += 1;
    });
    harness.remoteWrite(
      ["# Plan", "", "nuevo remoto", "", "repetido", "", "repetido", "", "> [!pending] Reserva", "", "cola"].join("\n"),
    );
    const position = harness.editor.state.selection.from;
    assert.equal(selectionOccurrence(harness.editor, position), 1, "the caret stays in the second duplicate");
    assert.equal(position - (selectionBlock(harness.editor, position)?.start ?? 0), 3);
    assert.equal(selectionParentText(harness.editor), "repetido");
    assert.equal(focusCallsOf(harness.editor), focusBefore);
    assert.equal(updates, 1);
    assert.equal(
      yUndoPluginKey.getState(harness.editor.state)?.undoManager.undoStack.length ?? 0,
      undoBefore,
      "the remote selection repair adds no undo step",
    );
  } finally {
    harness.close();
  }
});

test("a remote insertion above duplicate paragraphs keeps a range spanning both identical paragraphs", () => {
  const source = ["# Plan", "", "repetido", "", "repetido", "", "> [!pending] Reserva", "", "cola"].join("\n");
  const blocks = [
    viewBlock("h", "heading", 1, 1, "# Plan"),
    viewBlock("r1", "paragraph", 3, 3, "repetido"),
    viewBlock("r2", "paragraph", 5, 5, "repetido"),
    viewBlock("p", "pending", 7, 7, "> [!pending] Reserva"),
    viewBlock("t", "paragraph", 9, 9, "cola"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const anchor = blockPosition(harness.editor, "repetido", 0, 2);
    const head = blockPosition(harness.editor, "repetido", 1, 4);
    harness.editor.commands.setTextSelection({ from: anchor, to: head });
    const selectedBefore = harness.editor.state.doc.textBetween(anchor, head, "\n");
    harness.remoteWrite(
      ["# Plan", "", "nuevo remoto", "", "repetido", "", "repetido", "", "> [!pending] Reserva", "", "cola"].join("\n"),
    );
    const selection = harness.editor.state.selection;
    const selectedAfter = harness.editor.state.doc.textBetween(selection.from, selection.to, "\n");
    assert.equal(selectedAfter, selectedBefore);
    const anchorBlock = selectionBlock(harness.editor, selection.anchor);
    const headBlock = selectionBlock(harness.editor, selection.head);
    assert.ok(anchorBlock && headBlock);
    assert.notEqual(anchorBlock.start, headBlock.start, "the range still spans both identical paragraphs");
    assert.equal(anchorBlock.text, "repetido");
    assert.equal(headBlock.text, "repetido");
    assert.equal(selectionOccurrence(harness.editor, selection.anchor), 0);
    assert.equal(selectionOccurrence(harness.editor, selection.head), 1);
  } finally {
    harness.close();
  }
});

test("a remote deletion of the human paragraph leaves a safe selection outside the pending reservation", () => {
  const source = ["# Plan", "", "nota humana", "", "> [!pending] Reserva", "", "cola"].join("\n");
  const blocks = [
    viewBlock("h", "heading", 1, 1, "# Plan"),
    viewBlock("n", "paragraph", 3, 3, "nota humana"),
    viewBlock("p", "pending", 5, 5, "> [!pending] Reserva"),
    viewBlock("t", "paragraph", 7, 7, "cola"),
  ];
  const harness = openEditor(source, blocks);
  try {
    harness.editor.commands.setTextSelection(textPosition(harness.editor, "nota humana", "start") + 4);
    const focusBefore = focusCallsOf(harness.editor);
    const undoBefore = yUndoPluginKey.getState(harness.editor.state)?.undoManager.undoStack.length ?? 0;
    let updates = 0;
    harness.editor.on("update", () => {
      updates += 1;
    });
    harness.remoteWrite(["# Plan", "", "> [!pending] Reserva", "", "cola"].join("\n"));
    const position = harness.editor.state.selection.from;
    const ranges = pendingReservationsOf(harness.editor.state);
    assert.equal(insideReservation(position, ranges), false);
    assert.equal(selectionParentText(harness.editor).startsWith("[!pending]"), false);
    assert.equal(harness.editor.state.selection.empty, true);
    assert.equal(focusCallsOf(harness.editor), focusBefore);
    assert.equal(updates, 1);
    assert.equal(yUndoPluginKey.getState(harness.editor.state)?.undoManager.undoStack.length ?? 0, undoBefore);
  } finally {
    harness.close();
  }
});

test("a loading block view leaves a human escaped marker editable and protects the reservation once the view arrives", () => {
  const source = ["> \\[!pending\\] cita humana", "", "> [!pending] Reserva real", "", "cola"].join("\n");
  const harness = openEditor(source, null);
  try {
    const human = textPosition(harness.editor, "[!pending] cita humana", "end");
    harness.editor.commands.setTextSelection(human);
    harness.editor.view.dispatch(harness.editor.state.tr.insertText(" H"));
    assert.equal(selectionParentText(harness.editor), "[!pending] cita humana H");
    harness.refreshView([
      viewBlock("b_human", "paragraph", 1, 1, "> \\[!pending\\] cita humana H"),
      viewBlock("b_res", "pending", 3, 3, "> [!pending] Reserva real"),
      viewBlock("b_tail", "paragraph", 5, 5, "cola"),
    ]);
    const pending = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      pending.map((range) => range.id),
      ["b_res"],
    );
    const marker = pending[0]!.from + 2;
    const before = harness.editor.state.doc;
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("NO", marker));
    assert.equal(harness.editor.state.doc.eq(before), true);
    const humanAfter = textPosition(harness.editor, "[!pending] cita humana H", "end");
    harness.editor.commands.setTextSelection(humanAfter);
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("!"));
    assert.equal(selectionParentText(harness.editor), "[!pending] cita humana H!");
  } finally {
    harness.close();
  }
});

test("a remote new reservation is protected even before any block view is available", () => {
  const source = ["intro", "", "cola"].join("\n");
  const harness = openEditor(source, null);
  try {
    const remote = ["intro", "", "> [!pending] Reserva remota", "", "cola"].join("\n");
    harness.remoteWrite(remote);
    const pending = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      pending.map((range) => range.id),
      [null],
    );
    assert.equal(pending[0]!.node.textContent, "[!pending] Reserva remota");
    const before = harness.editor.state.doc;
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("X", pending[0]!.from + 2));
    assert.equal(harness.editor.state.doc.eq(before), true);
  } finally {
    harness.close();
  }
});

test("a stale document view after delivery A keeps B pending with its own id and never transfers the delivered id", () => {
  const source = ["# Brief", "", "> [!pending] Reserva A", "", "> [!pending] Reserva B", "", "cola"].join("\n");
  const blocks = [
    viewBlock("b_res_a", "pending", 3, 3, "> [!pending] Reserva A"),
    viewBlock("b_res_b", "pending", 5, 5, "> [!pending] Reserva B"),
    viewBlock("b_tail", "paragraph", 7, 7, "cola"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const quoteB = blockquoteNodes(harness.fragment)[1];
    assert.ok(quoteB);
    const delivered = ["# Brief", "", "Entrega A.", "", "> [!pending] Reserva B", "", "cola"].join("\n");
    harness.remoteWrite(delivered);
    const after = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      after.map((range) => range.id),
      ["b_res_b"],
      "the delivered reservation id disappears instead of moving to the next reservation",
    );
    assert.equal(after[0]!.node.textContent, "[!pending] Reserva B");
    assert.equal(blockquoteNodes(harness.fragment)[0], quoteB);
    const marker = after[0]!.from + 2;
    const beforeTyping = harness.editor.state.doc;
    harness.editor.view.dispatch(harness.editor.state.tr.insertText("NO", marker));
    assert.equal(harness.editor.state.doc.eq(beforeTyping), true);
    const deliveredEnd = textPosition(harness.editor, "Entrega A.", "end");
    harness.editor.commands.setTextSelection(deliveredEnd);
    harness.editor.view.dispatch(harness.editor.state.tr.insertText(" editada"));
    assert.equal(selectionParentText(harness.editor), "Entrega A. editada");
    harness.setBlocks([
      viewBlock("b_delivered", "paragraph", 3, 3, "Entrega A."),
      viewBlock("b_res_b", "pending", 5, 5, "> [!pending] Reserva B"),
      viewBlock("b_tail", "paragraph", 7, 7, "cola"),
    ]);
    harness.editor.view.dispatch(harness.editor.state.tr.setMeta("af-test-view-refresh", true));
    const refreshed = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      refreshed.map((range) => range.id),
      ["b_res_b"],
    );
    assert.equal(refreshed[0]!.node.textContent, "[!pending] Reserva B");
  } finally {
    harness.close();
  }
});

test("an explicit remove control or node selection removes only that reservation, while boundary backspace does not", () => {
  const source = ["antes", "", "> [!pending] Reserva A", "", "> [!pending] Reserva B", "", "después"].join("\n");
  const blocks = [
    viewBlock("b_before", "paragraph", 1, 1, "antes"),
    viewBlock("b_a", "pending", 3, 3, "> [!pending] Reserva A"),
    viewBlock("b_b", "pending", 5, 5, "> [!pending] Reserva B"),
    viewBlock("b_after", "paragraph", 7, 7, "después"),
  ];
  const harness = openEditor(source, blocks);
  try {
    const buttons = findButtons(harness.editor.view.dom as unknown as FakeNode);
    assert.equal(buttons.length, 2);
    for (const button of buttons) {
      assert.match(button.getAttribute("aria-label") ?? "", /^Remove placeholder: Reserva [AB]$/);
      assert.equal(button.getAttribute("contenteditable"), "false");
    }
    const secondQuote = blockquoteNodes(harness.fragment)[1];
    assert.ok(secondQuote);
    buttons[0]!.dispatchEvent(fakeEvent("click"));
    assert.equal(blockquoteNodes(harness.fragment).length, 1);
    assert.equal(blockquoteNodes(harness.fragment)[0], secondQuote, "the sibling reservation stays intact");
    assert.equal(harness.editor.state.doc.textContent.includes("Reserva A"), false);
    assert.equal(harness.editor.state.doc.textContent.includes("Reserva B"), true);
  } finally {
    harness.close();
  }

  const keyboardHarness = openEditor(source, blocks);
  try {
    const ranges = pendingReservations(keyboardHarness.editor.state.doc, keyboardHarness.blocks());
    const target = ranges[1]!;
    keyboardHarness.editor.view.dispatch(
      keyboardHarness.editor.state.tr.setSelection(NodeSelection.create(keyboardHarness.editor.state.doc, target.from)),
    );
    assert.equal(keyboardHarness.pressKey("Backspace"), true);
    assert.equal(keyboardHarness.editor.state.doc.textContent.includes("Reserva B"), false);
    assert.equal(keyboardHarness.editor.state.doc.textContent.includes("Reserva A"), true);
    assert.equal(blockquoteNodes(keyboardHarness.fragment).length, 1);
  } finally {
    keyboardHarness.close();
  }
});

test("selection moves and boundary repairs are presentation only and never add history or Yjs edits", () => {
  const source = ["antes", "", "> [!pending] Reserva A", "", "después"].join("\n");
  const blocks = [
    viewBlock("b_before", "paragraph", 1, 1, "antes"),
    viewBlock("b_a", "pending", 3, 3, "> [!pending] Reserva A"),
    viewBlock("b_after", "paragraph", 5, 5, "después"),
  ];
  const harness = openEditor(source, blocks);
  try {
    let updates = 0;
    harness.editor.on("update", () => {
      updates += 1;
    });
    const undoState = yUndoPluginKey.getState(harness.editor.state);
    const undoDepth = undoState?.undoManager.undoStack.length ?? 0;
    const yBefore = Y.encodeStateAsUpdate(harness.doc);
    const docBefore = harness.editor.state.doc;
    const range = pendingReservations(harness.editor.state.doc, harness.blocks())[0]!;
    harness.editor.commands.setTextSelection(textPosition(harness.editor, "antes", "end"));
    harness.editor.view.dispatch(
      harness.editor.state.tr.setSelection(TextSelection.create(harness.editor.state.doc, range.from + 2)),
    );
    harness.editor.view.dispatch(harness.editor.state.tr.setMeta("af-test-selection-refresh", true));
    assert.equal(updates, 0);
    assert.equal(harness.editor.state.doc.eq(docBefore), true);
    assert.deepEqual(Y.encodeStateAsUpdate(harness.doc), yBefore);
    const afterUndo = yUndoPluginKey.getState(harness.editor.state);
    assert.equal(afterUndo?.undoManager.undoStack.length ?? 0, undoDepth);
    assert.equal(insideReservation(harness.editor.state.selection.from, [range]), false);
  } finally {
    harness.close();
  }
});

test("the placeholder reads as quiet bracketed intent with a hairline only on hover or focus and a 44px remove target", () => {
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  const source = readFileSync(
    new URL("../apps/dashboard/src/components/editor/pending-blocks.ts", import.meta.url),
    "utf8",
  );
  const rest = css.match(/\.markdown-editor blockquote\.af-pending \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rest, /background: transparent;/);
  assert.match(rest, /border: 0;/);
  assert.doesNotMatch(rest, /dashed|accent/);
  assert.doesNotMatch(css, /content: "Pending"|content: "Waiting for content"/);
  assert.match(css, /blockquote\.af-pending > p:first-of-type::before \{[^}]*content: "\[";/);
  assert.match(css, /blockquote\.af-pending > p:last-of-type::after \{[^}]*content: "\]";/);
  assert.match(
    css,
    /blockquote\.af-pending:hover,\n\.markdown-editor blockquote\.af-pending:focus-within \{\n  box-shadow: inset 0 0 0 1px/,
  );
  assert.match(css, /\.markdown-editor blockquote\.af-pending \.af-pending-remove \{[^}]*width: 24px;[^}]*opacity: 0;/);
  assert.match(css, /\.markdown-editor blockquote\.af-pending \.af-pending-remove::before \{[^}]*inset: -10px;/);
  assert.match(css, /\.markdown-editor blockquote\.af-pending:hover \.af-pending-remove/);
  assert.match(css, /\.markdown-editor blockquote\.af-pending:focus-within \.af-pending-remove/);
  assert.match(
    css,
    /@media \(hover: none\), \(pointer: coarse\) \{[\s\S]*?\.markdown-editor blockquote\.af-pending \.af-pending-remove \{[^}]*opacity: 0\.72;[^}]*pointer-events: auto;/,
  );
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.af-pending-remove,[\s\S]*?transition: none;/,
  );
  assert.doesNotMatch(source, /button\.style\./);
});

const SIBLING_SOURCE = ["antes", "", "> [!pending] Reserva A", "", "> [!pending] Reserva B", "", "después"].join("\n");
const SIBLING_BLOCKS = [
  viewBlock("b_before", "paragraph", 1, 1, "antes"),
  viewBlock("b_a", "pending", 3, 3, "> [!pending] Reserva A"),
  viewBlock("b_b", "pending", 5, 5, "> [!pending] Reserva B"),
  viewBlock("b_after", "paragraph", 7, 7, "después"),
];

const typeText = (editor: Editor, text: string): void => {
  editor.view.dispatch(editor.state.tr.insertText(text));
};

const paragraphTexts = (editor: Editor): string[] => {
  const texts: string[] = [];
  editor.state.doc.forEach((node) => {
    if (node.type.name === "paragraph") texts.push(node.textContent);
  });
  return texts;
};

for (const key of ["Enter", " ", "Delete", "Backspace"])
  test(`the remove control activated with ${JSON.stringify(key)} removes once, inserts nothing and focuses a safe nearby paragraph`, () => {
    const harness = openEditor(SIBLING_SOURCE, SIBLING_BLOCKS);
    try {
      const dom = harness.editor.view.dom as unknown as FakeNode;
      const [, second] = findButtons(dom);
      assert.ok(second);
      const firstQuote = blockquoteNodes(harness.fragment)[0];
      const focusBefore = dom.focusCalls;
      const event = fakeEvent("keydown", key);
      second.dispatchEvent(event);
      second.dispatchEvent(fakeEvent("click"));
      assert.equal(event.defaultPrevented, true, "the key never reaches the editor");
      assert.deepEqual(paragraphTexts(harness.editor), ["antes", "después"], "no paragraph was inserted");
      assert.equal(blockquoteNodes(harness.fragment).length, 1, "exactly one reservation was removed");
      assert.equal(blockquoteNodes(harness.fragment)[0], firstQuote, "the sibling reservation stays intact");
      assert.equal(harness.editor.state.doc.textContent.includes("Reserva B"), false);
      assert.equal(harness.editor.state.doc.textContent.includes("Reserva A"), true);
      const ranges = pendingReservationsOf(harness.editor.state);
      assert.equal(insideReservation(harness.editor.state.selection.from, ranges), false);
      assert.equal(selectionParentText(harness.editor), "después", "focus moves to the next safe paragraph");
      assert.ok(dom.focusCalls > focusBefore, "the editor receives focus again");
    } finally {
      harness.close();
    }
  });

test("removing a reservation followed by its sibling lands before the group, never inside the remaining reservation", () => {
  const harness = openEditor(SIBLING_SOURCE, SIBLING_BLOCKS);
  try {
    const [first] = findButtons(harness.editor.view.dom as unknown as FakeNode);
    first!.dispatchEvent(fakeEvent("click"));
    const ranges = pendingReservationsOf(harness.editor.state);
    assert.equal(ranges.length, 1);
    assert.equal(insideReservation(harness.editor.state.selection.from, ranges), false);
    assert.equal(selectionParentText(harness.editor), "antes");
    assert.equal(harness.editor.state.selection.from, textPosition(harness.editor, "antes", "end"));
  } finally {
    harness.close();
  }
});

test("removing the only content leaves an empty editable paragraph instead of a lost focus", () => {
  const harness = openEditor("> [!pending] Única\n", [viewBlock("b_only", "pending", 1, 1, "> [!pending] Única")]);
  try {
    const [only] = findButtons(harness.editor.view.dom as unknown as FakeNode);
    only!.dispatchEvent(fakeEvent("keydown", "Enter"));
    assert.equal(pendingReservationsOf(harness.editor.state).length, 0);
    assert.equal(harness.editor.state.selection.$from.parent.type.name, "paragraph");
    typeText(harness.editor, "nuevo");
    assert.match(readMarkdownFromFragment(harness.fragment), /^nuevo\n?$/);
  } finally {
    harness.close();
  }
});

test("only contiguous reservations get a write-here gap, and it inserts a plain paragraph between them by click or keyboard", () => {
  for (const activate of ["click", "Enter", " "]) {
    const harness = openEditor(SIBLING_SOURCE, SIBLING_BLOCKS);
    try {
      const dom = harness.editor.view.dom as unknown as FakeNode;
      const gaps = findButtons(dom, "af-pending-gap-button");
      assert.equal(gaps.length, 1, "one gap between the two contiguous reservations");
      assert.equal(gaps[0]!.getAttribute("aria-label"), "Write a paragraph here");
      const [quoteA, quoteB] = blockquoteNodes(harness.fragment);
      const idsBefore = pendingReservationsOf(harness.editor.state).map((range) => range.id);
      gaps[0]!.dispatchEvent(activate === "click" ? fakeEvent("click") : fakeEvent("keydown", activate));
      const ranges = pendingReservationsOf(harness.editor.state);
      assert.deepEqual(
        ranges.map((range) => range.id),
        idsBefore,
      );
      assert.equal(insideReservation(harness.editor.state.selection.from, ranges), false);
      assert.equal(harness.editor.state.selection.$from.parent.type.name, "paragraph");
      assert.ok(
        harness.editor.state.selection.from > ranges[0]!.to && harness.editor.state.selection.from < ranges[1]!.from,
      );
      typeText(harness.editor, "entre medias");
      const saved = readMarkdownFromFragment(harness.fragment);
      assert.equal(
        saved,
        [
          "antes",
          "",
          "> \\[!pending\\] Reserva A",
          "",
          "entre medias",
          "",
          "> \\[!pending\\] Reserva B",
          "",
          "después",
        ].join("\n"),
      );
      const [afterA, afterB] = blockquoteNodes(harness.fragment);
      assert.equal(afterA, quoteA);
      assert.equal(afterB, quoteB);
      assert.equal(findButtons(dom, "af-pending-gap-button").length, 0, "the gap disappears once text separates them");
    } finally {
      harness.close();
    }
  }
});

test("gap controls ignore other keys, never touch the document on focus or pointer down, and are absent next to paragraphs", () => {
  const harness = openEditor(SIBLING_SOURCE, SIBLING_BLOCKS);
  try {
    const dom = harness.editor.view.dom as unknown as FakeNode;
    const yBefore = Y.encodeStateAsUpdate(harness.doc);
    const docBefore = harness.editor.state.doc;
    const [gap] = findButtons(dom, "af-pending-gap-button");
    const [remove] = findButtons(dom);
    for (const event of [
      fakeEvent("mousedown"),
      fakeEvent("focus"),
      fakeEvent("keydown", "a"),
      fakeEvent("keydown", "Tab"),
    ]) {
      gap!.dispatchEvent(event);
      remove!.dispatchEvent({ ...event, preventDefault: () => {}, stopPropagation: () => {} });
    }
    assert.equal(harness.editor.state.doc.eq(docBefore), true);
    assert.deepEqual(Y.encodeStateAsUpdate(harness.doc), yBefore);
  } finally {
    harness.close();
  }

  const separated = openEditor(
    ["antes", "", "> [!pending] Reserva A", "", "medio", "", "> [!pending] Reserva B", "", "después"].join("\n"),
    [
      viewBlock("b_before", "paragraph", 1, 1, "antes"),
      viewBlock("b_a", "pending", 3, 3, "> [!pending] Reserva A"),
      viewBlock("b_mid", "paragraph", 5, 5, "medio"),
      viewBlock("b_b", "pending", 7, 7, "> [!pending] Reserva B"),
      viewBlock("b_after", "paragraph", 9, 9, "después"),
    ],
  );
  try {
    assert.equal(findButtons(separated.editor.view.dom as unknown as FakeNode, "af-pending-gap-button").length, 0);
  } finally {
    separated.close();
  }
});

test("a reservation at the document edge gets a gap so text can be written before or after it", () => {
  const harness = openEditor(["> [!pending] Reserva A", "", "> [!pending] Reserva B"].join("\n"), [
    viewBlock("b_a", "pending", 1, 1, "> [!pending] Reserva A"),
    viewBlock("b_b", "pending", 3, 3, "> [!pending] Reserva B"),
  ]);
  try {
    const gaps = findButtons(harness.editor.view.dom as unknown as FakeNode, "af-pending-gap-button");
    assert.equal(gaps.length, 2, "before the first and between both; the trailing paragraph already follows the last");
    gaps[0]!.dispatchEvent(fakeEvent("click"));
    typeText(harness.editor, "intro");
    assert.equal(
      readMarkdownFromFragment(harness.fragment).trimEnd(),
      ["intro", "", "> \\[!pending\\] Reserva A", "", "> \\[!pending\\] Reserva B"].join("\n"),
    );
  } finally {
    harness.close();
  }
});

test("redo brings back a paragraph written in a gap and still leaves both reservations untouched", () => {
  const harness = openEditor(SIBLING_SOURCE, SIBLING_BLOCKS);
  try {
    const before = readMarkdownFromFragment(harness.fragment);
    const [gap] = findButtons(harness.editor.view.dom as unknown as FakeNode, "af-pending-gap-button");
    gap!.dispatchEvent(fakeEvent("click"));
    typeText(harness.editor, "nota");
    const written = readMarkdownFromFragment(harness.fragment);
    assert.equal(written.includes("nota"), true);
    harness.editor.commands.undo();
    assert.equal(readMarkdownFromFragment(harness.fragment), before);
    harness.editor.commands.redo();
    assert.equal(readMarkdownFromFragment(harness.fragment), written);
    assert.deepEqual(
      pendingReservationsOf(harness.editor.state).map((range) => range.id),
      ["b_a", "b_b"],
    );
  } finally {
    harness.close();
  }
});

test("a remote sync after inserting text in a gap keeps the caret in that paragraph and both reservation ids", () => {
  const harness = openEditor(SIBLING_SOURCE, SIBLING_BLOCKS);
  try {
    const [gap] = findButtons(harness.editor.view.dom as unknown as FakeNode, "af-pending-gap-button");
    gap!.dispatchEvent(fakeEvent("click"));
    typeText(harness.editor, "nota");
    const saved = readMarkdownFromFragment(harness.fragment);
    harness.remoteWrite(saved.replace("después", "después remoto"));
    assert.equal(selectionParentText(harness.editor), "nota");
    const ranges = pendingReservationsOf(harness.editor.state);
    assert.deepEqual(
      ranges.map((range) => range.id),
      ["b_a", "b_b"],
    );
    assert.equal(insideReservation(harness.editor.state.selection.from, ranges), false);
  } finally {
    harness.close();
  }
});

test("live collaboration refreshes the document view from fragment updates without a new socket or poll", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(page, /const fragment = collab\.doc\.getXmlFragment\(MARKDOWN_DOC_FIELD\)/);
  assert.match(page, /fragment\.observeDeep\(schedule\)/);
  assert.match(
    page,
    /client\.invalidateQueries\(\{ queryKey: queryKeys\.artifact\.documentView\(initial\.artifactId, tabId\) \}\)/,
  );
  assert.match(page, /fragment\.unobserveDeep\(schedule\)/);
  assert.doesNotMatch(page, /refetchInterval.*documentView/);
});

const findByClass = (node: FakeNode, className: string, found: FakeElement[] = []): FakeElement[] => {
  if (node instanceof FakeElement && node.classList.contains(className)) found.push(node);
  for (const child of node.childNodes) findByClass(child, className, found);
  return found;
};

test("the agent cursor sits on the reservation with the intent's id and moves or retires without touching the document, selection or history", () => {
  let agent: PendingAgentPresence | null = { reservationId: "b_b", label: "Riesgos" };
  const harness = openEditor(SIBLING_SOURCE, SIBLING_BLOCKS, { agent: () => agent });
  try {
    const dom = harness.editor.view.dom as unknown as FakeNode;
    let updates = 0;
    harness.editor.on("update", () => {
      updates += 1;
    });
    harness.editor.commands.setTextSelection(textPosition(harness.editor, "antes", "end"));
    const selectionBefore = harness.editor.state.selection.toJSON();
    const docBefore = harness.editor.state.doc;
    const yBefore = Y.encodeStateAsUpdate(harness.doc);
    const undoDepth = yUndoPluginKey.getState(harness.editor.state)?.undoManager.undoStack.length ?? 0;
    const refresh = () =>
      harness.editor.view.dispatch(
        harness.editor.state.tr.setMeta(PENDING_PRESENCE_META, true).setMeta("addToHistory", false),
      );
    refresh();
    const carets = findByClass(dom, "af-agent-caret");
    assert.equal(carets.length, 1);
    assert.equal(carets[0]?.getAttribute("aria-hidden"), "true");
    const active = findByClass(dom, "af-pending-agent");
    assert.equal(active.length, 1);
    assert.equal(active[0]?.getAttribute("data-pending-id"), "b_b");
    agent = { reservationId: "b_a", label: "Reserva A" };
    refresh();
    assert.equal(findByClass(dom, "af-pending-agent")[0]?.getAttribute("data-pending-id"), "b_a");
    agent = { reservationId: "b_missing", label: "Reserva B" };
    refresh();
    assert.equal(
      findByClass(dom, "af-agent-caret").length,
      0,
      "an unknown id shows no cursor, even with a matching label",
    );
    agent = null;
    refresh();
    assert.equal(findByClass(dom, "af-pending-agent").length, 0);
    assert.equal(updates, 0);
    assert.equal(harness.editor.state.doc.eq(docBefore), true);
    assert.deepEqual(harness.editor.state.selection.toJSON(), selectionBefore);
    assert.deepEqual(Y.encodeStateAsUpdate(harness.doc), yBefore);
    assert.equal(yUndoPluginKey.getState(harness.editor.state)?.undoManager.undoStack.length ?? 0, undoDepth);
    assert.equal(dom.focusCalls, 0, "presence never takes focus");
  } finally {
    harness.close();
  }
});

test("a delivered reservation loses the agent cursor and keeps the human caret where it was", () => {
  const agent: PendingAgentPresence = { reservationId: "b_res_b", label: "Reserva B" };
  const harness = openEditor(
    ["intro", "", "> [!pending] Reserva A", "", "> [!pending] Reserva B", "", "cola humana"].join("\n"),
    [viewBlock("b_intro", "paragraph", 1, 1, "intro"), ...BASE_BLOCKS],
    { agent: () => agent },
  );
  try {
    const dom = harness.editor.view.dom as unknown as FakeNode;
    harness.editor.view.dispatch(harness.editor.state.tr.setMeta(PENDING_PRESENCE_META, true));
    assert.equal(findByClass(dom, "af-agent-caret").length, 1);
    harness.editor.commands.setTextSelection(textPosition(harness.editor, "cola humana", "end"));
    harness.remoteWrite(
      ["intro", "", "> [!pending] Reserva A", "", "Texto entregado por el agente.", "", "cola humana"].join("\n"),
    );
    harness.setBlocks([
      viewBlock("b_intro", "paragraph", 1, 1, "intro"),
      BASE_BLOCKS[0]!,
      viewBlock("b_res_b", "paragraph", 5, 5, "Texto entregado por el agente."),
      viewBlock("b_tail", "paragraph", 7, 7, "cola humana"),
    ]);
    harness.editor.view.dispatch(harness.editor.state.tr.setMeta(PENDING_PRESENCE_META, true));
    assert.equal(findByClass(dom, "af-agent-caret").length, 0, "the cursor never jumps to the sibling reservation");
    assert.equal(selectionParentText(harness.editor), "cola humana");
    assert.deepEqual(
      pendingReservationsOf(harness.editor.state).map((range) => range.id),
      ["b_res_a"],
    );
  } finally {
    harness.close();
  }
});

test("a read-only view shows the quiet placeholder and agent cursor but no remove, gap or keyboard removal", () => {
  const harness = openEditor(SIBLING_SOURCE, SIBLING_BLOCKS, {
    readOnly: () => true,
    agent: () => ({ reservationId: "b_a", label: "Reserva A" }),
  });
  try {
    const dom = harness.editor.view.dom as unknown as FakeNode;
    assert.equal(findButtons(dom).length, 0);
    assert.equal(findButtons(dom, "af-pending-gap-button").length, 0);
    assert.equal(findByClass(dom, "af-pending").length, 2);
    assert.equal(findByClass(dom, "af-agent-caret").length, 1);
    const range = pendingReservationsOf(harness.editor.state)[0]!;
    harness.editor.view.dispatch(
      harness.editor.state.tr.setSelection(NodeSelection.create(harness.editor.state.doc, range.from)),
    );
    harness.pressKey("Backspace");
    harness.pressKey("Delete");
    assert.equal(pendingReservationsOf(harness.editor.state).length, 2, "keys never remove in a read-only view");
  } finally {
    harness.close();
  }
});

test("an explicit replace-block announcement on a pending block shows one cursor and no intent cursor", () => {
  const harness = openEditor(SIBLING_SOURCE, SIBLING_BLOCKS, {
    agent: () => ({ reservationId: "b_b", label: "Riesgos" }),
    announcement: () => ({ kind: "replace-block", blockId: "b_b" }),
    source: () => SIBLING_SOURCE,
  });
  try {
    const dom = harness.editor.view.dom as unknown as FakeNode;
    harness.editor.view.dispatch(
      harness.editor.state.tr.setMeta(PENDING_PRESENCE_META, true).setMeta("addToHistory", false),
    );
    assert.equal(findByClass(dom, "af-agent-caret").length, 1, "only the explicit announcement owns the cursor");
    assert.equal(findByClass(dom, "af-agent-announcement").length, 1);
    assert.equal(findByClass(dom, "af-pending-agent").length, 0, "the generation intent yields to the announcement");
    assert.equal(findByClass(dom, "af-agent-blink").length, 1);
  } finally {
    harness.close();
  }
});
