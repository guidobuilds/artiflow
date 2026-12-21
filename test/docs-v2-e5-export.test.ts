import assert from "node:assert/strict";
import test from "node:test";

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
