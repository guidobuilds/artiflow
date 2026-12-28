import assert from "node:assert/strict";
import { test } from "node:test";

import { BRIDGE_CHANNEL } from "@artiflow/domain/html-bridge";

import { pageIsEmpty, type EmptyCheckNode } from "../apps/dashboard/src/html/html-empty-page.ts";

const NONCE = "nonce-1";

const text = (value: string): EmptyCheckNode => ({ nodeType: 3, textContent: value, childNodes: [] });

const attrs = (
  entries: readonly (readonly [string, string])[] = [],
): Pick<EmptyCheckNode, "hasAttribute" | "getAttribute"> => ({
  hasAttribute: (name) => entries.some(([key]) => key === name),
  getAttribute: (name) => entries.find(([key]) => key === name)?.[1] ?? null,
});

const element = (
  tagName: string,
  children: readonly EmptyCheckNode[] = [],
  entries: readonly (readonly [string, string])[] = [],
): EmptyCheckNode => ({
  nodeType: 1,
  tagName,
  childNodes: children,
  ...attrs(entries),
});

const page = (
  children: readonly EmptyCheckNode[],
  head: readonly EmptyCheckNode[] = [],
): { body: EmptyCheckNode; documentElement: EmptyCheckNode } => {
  const body = element("BODY", children);
  const documentElement = element("HTML", [element("HEAD", head), body]);
  return { body, documentElement };
};

const bridge = (nonce: string = NONCE, channel: string = BRIDGE_CHANNEL): EmptyCheckNode =>
  element(
    "SCRIPT",
    [text("bridge()")],
    [
      ["data-artiflow-bridge", channel],
      ["data-nonce", nonce],
    ],
  );

const emptiness = (
  children: readonly EmptyCheckNode[],
  head: readonly EmptyCheckNode[] = [],
  nonce: string = NONCE,
): boolean => pageIsEmpty("", nonce, () => page(children, head));

test("a page with nothing in its body is empty", () => {
  assert.equal(emptiness([]), true, "a blank body");
  assert.equal(emptiness([text("   \n\t ")]), true, "whitespace is not text");
  assert.equal(emptiness([element("STYLE", [text("body { color: red }")])]), true, "only styles");
  assert.equal(emptiness([element("LINK"), element("META"), element("TEMPLATE")]), true, "allowed tags");
  assert.equal(emptiness([bridge()]), true, "the server bridge alone");
});

test("a script in the head, a bare script or a script in the template is content", () => {
  assert.equal(
    emptiness([], [element("SCRIPT", [text("document.body.append('Hello')")])]),
    false,
    "a head script that mounts on load",
  );
  assert.equal(
    pageIsEmpty("", NONCE, () => ({
      body: element("BODY"),
      documentElement: element("HTML", [element("SCRIPT", [text("run()")])]),
    })),
    false,
    "a bare script outside the body",
  );
  assert.equal(emptiness([element("SCRIPT", [text("run()")])]), false, "a body script of its own");
  assert.equal(
    emptiness([element("TEMPLATE", [element("SCRIPT", [text("run()")])])]),
    true,
    "a template is inert content",
  );
});

test("only the actual server bridge with its channel and nonce is ignored", () => {
  assert.equal(emptiness([bridge("other-nonce")]), false, "another nonce is not the server bridge");
  assert.equal(emptiness([bridge(NONCE, "other-channel")]), false, "another channel is not the server bridge");
  assert.equal(
    emptiness([element("SCRIPT", [text("run()")], [["data-artiflow-bridge", BRIDGE_CHANNEL]])]),
    false,
    "a missing nonce is not the server bridge",
  );
  assert.equal(emptiness([bridge()], [], ""), false, "an empty nonce never matches a bridge");
  assert.equal(emptiness([element("P", [text("Hello")]), bridge()]), false, "the bridge hides no real content");
  assert.equal(
    emptiness([], [element("SCRIPT", [text("run()")])], NONCE),
    false,
    "the bridge in the body does not hide a head script",
  );
});

test("any text, image or element is content", () => {
  assert.equal(emptiness([text("Hello")]), false, "text");
  assert.equal(emptiness([element("IMG")]), false, "an image");
  assert.equal(emptiness([element("DIV")]), false, "an element");
  assert.equal(emptiness([element("P", [text("Hi")])]), false, "a paragraph");
});
