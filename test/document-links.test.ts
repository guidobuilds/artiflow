import assert from "node:assert/strict";
import { test } from "node:test";

import {
  classifyDocumentHref,
  headingSlug,
  isAllowedDocumentHref,
  normalizePastedHref,
} from "@artiflow/domain/document-links";
import { codeSpansOf, parseMarkdownClipboardLine } from "../apps/dashboard/src/components/editor/markdown-clipboard.ts";
import { linkClickDestination, linkKeyDestination } from "../apps/dashboard/src/components/editor/link-navigation.ts";

test("document link policy keeps safe schemes, fragments and relative targets while rejecting unsafe URLs", () => {
  for (const href of [
    "https://example.com/docs",
    "http://example.com",
    "mailto:equipo@example.test",
    "#destino",
    "./otro.md",
    "../arriba",
    "/raiz",
    "?vista=1",
  ]) {
    assert.equal(isAllowedDocumentHref(href), true, `${href} is allowed`);
  }
  for (const href of [
    "javascript:alert(1)",
    "data:text/html,x",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "",
    " ",
    "//evil.test/x",
    "https://example.com/a b",
    "https://example.com\\x",
    "https://example.com/\u0000",
  ]) {
    assert.equal(isAllowedDocumentHref(href), false, `${JSON.stringify(href)} is refused`);
  }
  assert.deepEqual(classifyDocumentHref("#T%C3%ADtulo"), {
    kind: "anchor",
    href: "#T%C3%ADtulo",
    fragment: "título",
  });
  assert.deepEqual(classifyDocumentHref("www.example.com/a"), { kind: "external", href: "https://www.example.com/a" });
  assert.equal(normalizePastedHref("www.example.com"), "https://www.example.com");
  assert.equal(normalizePastedHref("javascript:alert(1)"), null);
  assert.equal(headingSlug("Título ñ y más"), "título-ñ-y-más");
});

test("link clicks open by explicit gesture in edit mode and by plain activation outside it", () => {
  const base = { href: "https://example.com", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  assert.equal(linkClickDestination({ ...base, editing: true }), "caret");
  assert.equal(linkClickDestination({ ...base, editing: true, metaKey: true }), "open");
  assert.equal(linkClickDestination({ ...base, editing: true, ctrlKey: true }), "open");
  assert.equal(linkClickDestination({ ...base, editing: true, metaKey: true, shiftKey: true }), "caret");
  assert.equal(linkClickDestination({ ...base, editing: false }), "open");
  assert.equal(linkClickDestination({ ...base, href: "javascript:alert(1)", editing: false }), "unsafe");
  assert.equal(linkKeyDestination("https://example.com", true), "none");
  assert.equal(linkKeyDestination("https://example.com", false), "open");
  assert.equal(linkKeyDestination("javascript:alert(1)", false), "none");
});

test("pasted Markdown links become internal, external and titled targets while code and unsafe URLs stay literal", () => {
  const tokens = parseMarkdownClipboardLine(
    "[interno](#destino) y [externo](https://example.com) y `[codigo](#destino)` y [malo](javascript:alert(1))",
  );
  assert.deepEqual(tokens, [
    { kind: "link", text: "interno", href: "#destino", title: null },
    { kind: "text", text: " y " },
    { kind: "link", text: "externo", href: "https://example.com", title: null },
    { kind: "text", text: " y " },
    { kind: "code", text: "[codigo](#destino)" },
    { kind: "text", text: " y [malo](javascript:alert(1))" },
  ]);
  assert.deepEqual(parseMarkdownClipboardLine('[otro](./otro.md "Otro documento")'), [
    { kind: "link", text: "otro", href: "./otro.md", title: "Otro documento" },
  ]);
  assert.deepEqual(parseMarkdownClipboardLine("\u005c[escapado](#destino) y ![imagen](https://example.com/x.png)"), [
    { kind: "text", text: "\u005c[escapado](#destino) y ![imagen](https://example.com/x.png)" },
  ]);
  assert.deepEqual(parseMarkdownClipboardLine("Ver https://example.com/docs)."), [
    { kind: "text", text: "Ver " },
    { kind: "link", text: "https://example.com/docs", href: "https://example.com/docs", title: null },
    { kind: "text", text: ")." },
  ]);
  assert.deepEqual(codeSpansOf("a `x` b ``y ` z`` c"), [
    { start: 2, end: 5, contentStart: 3, contentEnd: 4 },
    { start: 8, end: 17, contentStart: 10, contentEnd: 15 },
  ]);
});
