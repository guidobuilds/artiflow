import assert from "node:assert/strict";
import test from "node:test";

import {
  renderDocDocx,
  renderDocExportHtml,
  renderDocMarkdown,
  renderDocPlainText,
  selectDocState,
} from "@artiflow/domain/doc-export";
import type { DocState } from "@artiflow/domain/doc";
import { docxXml } from "./helpers/docx-inspect.ts";

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const v2State = (): DocState => ({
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
  const markdown = renderDocMarkdown(state);
  assert.ok(markdown.includes("Informe v2 Árbol 漢字"));
  assert.ok(markdown.includes("[docs](https://example.com/docs?x=1)"));
  assert.equal(markdown.includes("Reserva privada"), false);
  assert.equal(markdown.includes("[!pending]"), false);

  const text = renderDocPlainText(state);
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

  const rendered = renderDocExportHtml(state, {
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

  const bytes = await renderDocDocx(state);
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
  const selected = selectDocState(state, [nodeId(1)]);
  assert.equal(selected.ok, true);
  if (!selected.ok) return;
  assert.deepEqual(
    selected.value.doc.content.map((block) => block.attrs.nodeId),
    [nodeId(1)],
  );
  assert.equal(selectDocState(state, [nodeId(999)]).ok, false);
  assert.equal(selectDocState(state, []).ok, false);
});
