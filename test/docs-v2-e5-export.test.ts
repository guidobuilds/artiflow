import assert from "node:assert/strict";
import test from "node:test";

import {
  renderDocV2Docx,
  renderDocV2ExportHtml,
  renderDocV2Markdown,
  renderDocV2PlainText,
  selectDocV2State,
} from "@artiflow/domain/doc-v2-export";
import type { DocV2State } from "@artiflow/domain/doc-v2";
import { renderDocumentExport } from "@artiflow/domain/document-export";
import { docxXml } from "./helpers/docx-inspect.ts";

const MARKDOWN = [
  "# Informe de intercambio",
  "",
  "Texto con acentos: Árbol, cañón, pingüino, 漢字, العربية, हिन्दी, Ελληνικά y 🎯.",
  "",
  "Ver [docs](https://example.com/docs?x=1) y [detalles](#detalles). Enlace [malo](javascript:alert(1)).",
  "",
  "## Detalles",
  "",
  "| Columna A | Columna B | Importe |",
  "| :--- | :---: | ---: |",
  "| Fila 1 Árbol | Estado 1 | 1,50 € |",
  "| Fila 2 漢 | Estado 2 | 2,50 € |",
  "",
].join("\n");

test("v1 export renders readable TXT with Unicode, tables and link targets", async () => {
  const bytes = await renderDocumentExport({ text: MARKDOWN, format: "text", title: "Intercambio" });
  const text = new TextDecoder().decode(bytes);
  for (const kept of [
    "Informe de intercambio",
    "Árbol, cañón, pingüino, 漢字, العربية, हिन्दी, Ελληνικά y 🎯",
    "Columna A | Columna B | Importe",
    "Fila 1 Árbol | Estado 1 | 1,50 €",
    "docs (https://example.com/docs?x=1)",
    "detalles",
  ])
    assert.equal(text.includes(kept), true, `TXT keeps ${JSON.stringify(kept)}`);
  for (const dropped of ["| --- |", "# Informe", "## Detalles"])
    assert.equal(text.includes(dropped), false, `TXT drops ${JSON.stringify(dropped)}`);
});

test("v1 export renders one self-contained HTML document with a declared language and safe links", async () => {
  const bytes = await renderDocumentExport({
    text: MARKDOWN,
    format: "html",
    title: "Intercambio",
    lang: "es-ES",
  });
  const html = new TextDecoder().decode(bytes);
  assert.match(html, /<html lang="es-ES">/);
  assert.equal(html.startsWith("<!doctype html>"), true);
  for (const kept of [
    "<title>Intercambio</title>",
    "<h1>Informe de intercambio</h1>",
    "<table>",
    'href="https://example.com/docs?x=1"',
    'href="#detalles"',
    "Árbol",
    "漢字",
  ])
    assert.equal(html.includes(kept), true, `HTML keeps ${JSON.stringify(kept)}`);
  for (const dropped of ['href="javascript:', "<script", "<link", " src=", "http://fonts", "@import"])
    assert.equal(html.includes(dropped), false, `HTML refuses ${JSON.stringify(dropped)}`);
});

test("v1 export renders a native DOCX with header cells, Unicode and clickable relationships", async () => {
  const bytes = await renderDocumentExport({ text: MARKDOWN, format: "docx", title: "Intercambio" });
  assert.equal(Buffer.from(bytes.subarray(0, 2)).toString("latin1"), "PK");
  const { documentXml, relationshipsXml } = docxXml(bytes);
  assert.ok(documentXml.includes("<w:tbl>"), "table is native WordprocessingML");
  assert.ok(documentXml.includes("<w:tblHeader/>"), "the header row is marked as a table header");
  assert.ok(documentXml.includes("Árbol"));
  assert.ok(documentXml.includes("漢字"));
  assert.ok(documentXml.includes("Ελληνικά"));
  assert.ok(documentXml.includes("<w:hyperlink"), "external links are native w:hyperlink elements");
  assert.ok(documentXml.includes('w:anchor="detalles"'), "internal links point at a bookmark anchor");
  assert.ok(documentXml.includes('w:name="detalles"'), "headings carry matching bookmarks");
  assert.ok(relationshipsXml.includes("https://example.com/docs?x=1"));
  assert.equal(relationshipsXml.includes("javascript:"), false);
  assert.ok(documentXml.includes('r:id="'), "the external link carries its relationship id");
});

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const v2State = (): DocV2State => ({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "heading",
        attrs: { nodeId: nodeId(1), level: 1 },
        content: [{ type: "text", text: "Informe v2 Árbol 漢字" }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: nodeId(2) },
        content: [
          { type: "text", text: "Ver " },
          {
            type: "text",
            text: "docs",
            marks: [{ type: "link", attrs: { href: "https://example.com/docs?x=1", title: null } }],
          },
          { type: "text", text: " y " },
          {
            type: "text",
            text: "detalles",
            marks: [{ type: "link", attrs: { href: `#${nodeId(1)}`, title: null } }],
          },
          { type: "text", text: "." },
        ],
      },
      {
        type: "paragraph",
        attrs: { nodeId: nodeId(3) },
        content: [{ type: "text", text: "[!pending] Reserva privada" }],
      },
      {
        type: "table",
        attrs: {
          nodeId: nodeId(4),
          columns: [
            { key: "a", label: "Columna A", type: "text", formula: null, alignment: "left" },
            { key: "b", label: "Columna B", type: "text", formula: null, alignment: "right" },
          ],
        },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: nodeId(5) },
            content: [
              {
                type: "tableHeader",
                attrs: { nodeId: nodeId(6) },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodeId(7) }, content: [{ type: "text", text: "Columna A" }] },
                ],
              },
              {
                type: "tableHeader",
                attrs: { nodeId: nodeId(8) },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodeId(9) }, content: [{ type: "text", text: "Columna B" }] },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: nodeId(10) },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: nodeId(11) },
                content: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: nodeId(12) },
                    content: [{ type: "text", text: "Fila 1 Árbol" }],
                  },
                ],
              },
              {
                type: "tableCell",
                attrs: { nodeId: nodeId(13) },
                content: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: nodeId(14) },
                    content: [{ type: "text", text: "1,50 € 🎯" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "image",
        attrs: {
          nodeId: nodeId(15),
          kind: "asset",
          sha256: "a".repeat(64),
          alt: "Pie visible",
          caption: "Pie de foto",
          width: null,
          alignment: "left",
        },
      },
    ],
  },
});

test("v2 export strips pending blocks and renders Markdown, readable TXT, standalone HTML and native DOCX", async () => {
  const state = v2State();
  const markdown = renderDocV2Markdown(state);
  assert.ok(markdown.includes("Informe v2 Árbol 漢字"));
  assert.ok(markdown.includes("[docs](https://example.com/docs?x=1)"));
  assert.equal(markdown.includes("Reserva privada"), false);
  assert.equal(markdown.includes("[!pending]"), false);

  const text = renderDocV2PlainText(state);
  for (const kept of [
    "Informe v2 Árbol 漢字",
    "docs (https://example.com/docs?x=1)",
    "Columna A | Columna B",
    "Fila 1 Árbol | 1,50 € 🎯",
    "[Pie visible] (Pie de foto)",
  ])
    assert.equal(text.includes(kept), true, `v2 TXT keeps ${JSON.stringify(kept)}`);
  for (const dropped of ["Reserva privada", "[!pending]", "| --- |", "a".repeat(64)])
    assert.equal(text.includes(dropped), false, `v2 TXT drops ${JSON.stringify(dropped)}`);

  const rendered = renderDocV2ExportHtml(state, {
    title: "Intercambio v2",
    lang: "es-ES",
    resolveImage: (image) =>
      image.sha256 === "a".repeat(64)
        ? { kind: "authorized", src: "data:image/png;base64,iVBORw0KGgo=" }
        : { kind: "unavailable" },
  });
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  assert.match(rendered.html, /<html lang="es-ES">/);
  assert.ok(rendered.html.includes("data:image/png;base64,iVBORw0KGgo="));
  assert.ok(rendered.html.includes("Pie visible"));
  assert.ok(rendered.html.includes("<table"));
  assert.ok(rendered.html.includes("Árbol"));
  assert.equal(rendered.html.includes("Reserva privada"), false);
  assert.equal(rendered.html.includes("a".repeat(64)), false, "HTML never leaks asset identifiers");

  const bytes = await renderDocV2Docx(state);
  assert.equal(Buffer.from(bytes.subarray(0, 2)).toString("latin1"), "PK");
  const { documentXml, relationshipsXml } = docxXml(bytes);
  assert.ok(documentXml.includes("<w:tbl>"));
  assert.ok(documentXml.includes("<w:tblHeader/>"));
  assert.ok(documentXml.includes("Informe v2 Árbol 漢字"));
  assert.ok(documentXml.includes("Fila 1 Árbol"));
  assert.ok(documentXml.includes("<w:hyperlink"));
  assert.ok(relationshipsXml.includes("https://example.com/docs?x=1"));
  assert.ok(documentXml.includes(`w:anchor="${nodeId(1)}"`));
  assert.equal(documentXml.includes("Reserva privada"), false);
});

test("v2 export selection keeps only selected top-level blocks and refuses unknown nodes", () => {
  const state = v2State();
  const selected = selectDocV2State(state, [nodeId(1)]);
  assert.equal(selected.ok, true);
  if (!selected.ok) return;
  assert.deepEqual(
    selected.value.doc.content.map((block) => block.attrs.nodeId),
    [nodeId(1)],
  );
  assert.equal(selectDocV2State(state, [nodeId(999)]).ok, false);
  assert.equal(selectDocV2State(state, []).ok, false);
});
