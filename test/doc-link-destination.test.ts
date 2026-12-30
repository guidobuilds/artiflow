import assert from "node:assert/strict";
import { test } from "node:test";

import { getSchema } from "@tiptap/core";

import { docEditorExtensions } from "../apps/dashboard/src/doc/doc-extensions.ts";
import {
  checkDocLinkDestination,
  DOC_LINK_DESTINATION_MESSAGES,
} from "../apps/dashboard/src/doc/doc-link-destination.ts";

const schema = getSchema(docEditorExtensions({ undo: () => {}, redo: () => {}, link: () => {} }));
const doc = schema.node("doc", null, [
  schema.node("heading", { nodeId: "n_section", level: 2 }, [schema.text("Getting Started")]),
  schema.node("heading", { nodeId: "n_title", level: 2 }, [schema.text("Título ñ")]),
  schema.node("paragraph", { nodeId: "n_body" }, [schema.text("Body")]),
]);

test("the destination messages match the approved copy", () => {
  assert.equal(DOC_LINK_DESTINATION_MESSAGES.invalid, "Enter a valid link or a section such as #getting-started.");
  assert.equal(DOC_LINK_DESTINATION_MESSAGES["missing-section"], "Section not found in this document.");
});

test("valid HTTP(S), domain, mailto and resolved section destinations are accepted", () => {
  for (const [raw, href] of [
    ["https://example.com/docs", "https://example.com/docs"],
    ["http://example.com", "http://example.com"],
    ["http://my_host/", "http://my_host/"],
    ["http://example.com./path", "http://example.com./path"],
    ["example.com", "https://example.com"],
    ["www.example.com/a?b=1", "https://www.example.com/a?b=1"],
    ["sub.example.co.uk/path#top", "https://sub.example.co.uk/path#top"],
    ["mailto:equipo@example.test", "mailto:equipo@example.test"],
    ["mailto:equipo@example.test?subject=Hola", "mailto:equipo@example.test?subject=Hola"],
    ["#getting-started", "#getting-started"],
    ["#T%C3%ADtulo-%C3%B1", "#T%C3%ADtulo-%C3%B1"],
    ["#n_section", "#n_section"],
  ] as const) {
    assert.deepEqual(checkDocLinkDestination(doc, raw), { ok: true, href }, raw);
  }
});

test("invalid destinations are rejected with the invalid reason", () => {
  for (const raw of [
    "",
    "   ",
    "#",
    "foo",
    "text with spaces",
    "/documentos",
    "./archivo",
    "../archivo",
    "?q=1",
    "//host",
    "javascript:alert(1)",
    "data:text/html,x",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "https://",
    "https://?q=1",
    "https:///path",
    "https://example.com/a b",
    "https://example.com\\x",
    "https://example.com/\u0000",
    "mailto:",
    "mailto:not-an-email",
    "mailto:foo@bar",
    `https://example.com/${"a".repeat(2049)}`,
  ]) {
    assert.deepEqual(checkDocLinkDestination(doc, raw), { ok: false, reason: "invalid" }, JSON.stringify(raw));
  }
});

test("sections that do not resolve in this document report missing-section", () => {
  for (const raw of ["#missing", "#getting-started-more", "#T%C3%ADtulo-2", " #missing "]) {
    assert.deepEqual(checkDocLinkDestination(doc, raw), { ok: false, reason: "missing-section" }, raw);
  }
});
