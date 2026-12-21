import assert from "node:assert/strict";
import test from "node:test";

import type { DocV2State } from "@artiflow/domain/doc-v2";
import { renderDocV2ExportHtml, renderDocV2PlainText } from "@artiflow/domain/doc-v2-export";
import { projectMarkdown } from "@artiflow/domain/doc-v2-markdown";
import {
  DOCUMENT_IMPORT_MAX_BYTES,
  DOCUMENT_IMPORT_MAX_COLUMNS,
  DOCUMENT_IMPORT_MAX_ROWS,
  importDocument,
  importFormatOfFilename,
  markdownFromCsv,
} from "@artiflow/domain/document-import";

const okImport = (input: Parameters<typeof importDocument>[0]): { state: DocV2State; markdown: string } => {
  const result = importDocument(input);
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.error));
  if (!result.ok) throw new Error("unreachable");
  return { state: result.value.state, markdown: result.value.markdown };
};

const tableNode = (state: DocV2State) => state.doc.content.find((node) => node.type === "table");

test("import infers Markdown, text, sanitized HTML and CSV from filenames and refuses deferred formats", () => {
  assert.equal(importFormatOfFilename("Notas.MD"), "markdown");
  assert.equal(importFormatOfFilename("notas.txt"), "text");
  assert.equal(importFormatOfFilename("page.html"), "html");
  assert.equal(importFormatOfFilename("datos.csv"), "csv");
  assert.equal(importFormatOfFilename("contrato.docx"), "deferred");
  assert.equal(importFormatOfFilename("contrato.pdf"), "deferred");
  assert.equal(importFormatOfFilename("archive.bin"), null);
  for (const filename of ["contrato.docx", "contrato.pdf"]) {
    const result = importDocument({ filename, text: "contenido" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.reason, "import_format_unsupported");
  }
});

test("Markdown import preserves Unicode, links and a native table", () => {
  const markdown = [
    "# Informe Árbol 漢字",
    "",
    "Ver [docs](https://example.com/docs?x=1).",
    "",
    "| Columna A | Columna B |",
    "| :--- | ---: |",
    "| Fila 1 árbol | 1,50 € |",
    "",
  ].join("\n");
  const { state } = okImport({ filename: "informe.md", text: markdown });
  assert.equal(tableNode(state) !== undefined, true);
  const text = renderDocV2PlainText(state);
  assert.ok(text.includes("Informe Árbol 漢字"));
  assert.ok(text.includes("docs (https://example.com/docs?x=1)"));
  assert.ok(text.includes("Fila 1 árbol | 1,50 €"));
});

test("Markdown import keeps callouts and toggles and roundtrips the Markdown projection", () => {
  const markdown = [
    "# Guía",
    "",
    "> [!WARNING] Atención",
    ">",
    "> Cuidado con el paso final.",
    "",
    "> [!TOGGLE+] Más detalles",
    ">",
    "> Contenido oculto.",
    "",
  ].join("\n");
  const { state } = okImport({ filename: "guia.md", text: markdown });
  assert.deepEqual(
    state.doc.content.map((node) => node.type),
    ["heading", "callout", "toggle"],
  );
  const projected = projectMarkdown(state);
  assert.match(projected.markdown, /> \[!WARNING\] Atención/);
  assert.match(projected.markdown, /> \[!TOGGLE\+\] Más detalles/);
  const again = okImport({ filename: "guia.md", text: projected.markdown });
  assert.ok(again.state.doc.content.some((node) => node.type === "callout"));
  assert.ok(again.state.doc.content.some((node) => node.type === "toggle"));
});

test("plain text import keeps literal markup harmless and readable", () => {
  const { state } = okImport({
    filename: "notas.txt",
    text: "Hola <script>alert(1)</script>\n\nSegunda línea *literal* y 漢字",
  });
  const html = renderDocV2ExportHtml(state, { title: "Notas", resolveImage: () => ({ kind: "unavailable" }) });
  assert.equal(html.ok, true);
  if (!html.ok) return;
  assert.ok(html.html.includes("Hola"));
  assert.ok(html.html.includes("Segunda línea *literal* y 漢字"));
  assert.equal(html.html.includes("<script>"), false);
  assert.equal(html.html.includes("alert(1)</script>"), false);
});

test("HTML import sanitizes XSS, drops remote resources and keeps allowed structure", () => {
  const hostile = `<!doctype html><html><head><title>Malicioso</title><style>p{color:red}</style>
  <script>alert('x')</script></head><body onload="alert(2)">
  <h1>Informe 漢字</h1><p onclick="alert(3)">Hola <strong>mundo</strong> <em>Árbol</em></p>
  <p><a href="javascript:alert(4)">malo</a> y <a href="https://example.com/docs">bueno</a></p>
  <img src="https://evil.test/x.png" onerror="alert(5)" alt="Foto segura">
  <iframe src="https://evil.test"></iframe><svg onload="alert(6)"><text>svg</text></svg>
  <object data="https://evil.test"></object><embed src="https://evil.test">
  <table><thead><tr><th>Columna A</th><th>Columna B</th></tr></thead>
  <tbody><tr><td>Fila 1</td><td>1,50 €</td></tr></tbody></table>
  <ul><li>uno</li><li>dos</li></ul>
  <pre><code>const ok = 1 &lt; 2;</code></pre>
  <p>Entidad: &lt;script&gt;alert(7)&lt;/script&gt;</p>
  </body></html>`;
  const { state, markdown } = okImport({ filename: "pagina.html", text: hostile });
  assert.equal(tableNode(state) !== undefined, true);
  assert.equal(markdown.includes("<script"), false);
  assert.equal(markdown.includes("<iframe"), false);
  assert.equal(markdown.includes("<svg"), false);
  assert.equal(markdown.includes("<object"), false);
  assert.equal(markdown.includes("<embed"), false);
  assert.equal(markdown.includes("javascript:"), false);
  assert.equal(markdown.includes("onclick"), false);
  assert.equal(markdown.includes("onerror"), false);
  assert.equal(markdown.includes("onload"), false);
  assert.equal(markdown.includes("evil.test"), false);
  assert.equal(markdown.includes("alert(1)"), false);
  assert.equal(markdown.includes("alert(7)"), false);
  const text = renderDocV2PlainText(state);
  for (const kept of [
    "Informe 漢字",
    "Hola mundo Árbol",
    "malo y bueno",
    "Columna A | Columna B",
    "Fila 1 | 1,50 €",
    "- uno",
    "- dos",
    "const ok = 1 < 2;",
    "Entidad: <script>alert(7)</script>",
  ])
    assert.equal(text.includes(kept), true, `HTML import keeps ${JSON.stringify(kept)}`);
  const html = renderDocV2ExportHtml(state, { title: "Página", resolveImage: () => ({ kind: "unavailable" }) });
  assert.equal(html.ok, true);
  if (!html.ok) return;
  assert.equal(html.html.includes("<script>"), false);
  assert.equal(html.html.includes("<iframe"), false);
  assert.equal(html.html.includes("onclick="), false);
  assert.equal(html.html.includes('href="javascript:'), false);
  assert.ok(html.html.includes('href="https://example.com/docs"'));
  assert.ok(html.html.includes("<table"));
});

test("CSV import parses quotes, Unicode and escaping into a native table", () => {
  const csv = 'Nombre,Descripción,Importe\n"Árbol, alto","Dice ""hola""\ny sigue","1,50 €"\n"Han|zo",漢字,"2,50 €"\n';
  const { state } = okImport({ filename: "datos.csv", text: csv });
  const table = tableNode(state);
  assert.ok(table);
  const text = renderDocV2PlainText(state);
  for (const kept of [
    "Nombre | Descripción | Importe",
    'Árbol, alto | Dice "hola" y sigue | 1,50 €',
    "Han|zo | 漢字 | 2,50 €",
  ])
    assert.equal(text.includes(kept), true, `CSV keeps ${JSON.stringify(kept)}`);
});

test("CSV and import limits refuse oversized, ragged, empty and malformed input", () => {
  const ragged = importDocument({ filename: "a.csv", text: "a,b\n1\n" });
  assert.equal(ragged.ok, false);
  if (!ragged.ok) assert.equal(ragged.error.reason, "csv_invalid_shape");
  const unclosed = importDocument({ filename: "a.csv", text: 'a,b\n"open,c\n' });
  assert.equal(unclosed.ok, false);
  const tooManyRows = importDocument({
    filename: "a.csv",
    text: `a\n${Array.from({ length: DOCUMENT_IMPORT_MAX_ROWS }, (_, index) => `r${index}`).join("\n")}`,
  });
  assert.equal(tooManyRows.ok, false);
  if (!tooManyRows.ok) assert.equal(tooManyRows.error.reason, "csv_row_limit");
  const tooManyColumns = importDocument({
    filename: "a.csv",
    text: Array.from({ length: DOCUMENT_IMPORT_MAX_COLUMNS + 1 }, (_, index) => `c${index}`).join(","),
  });
  assert.equal(tooManyColumns.ok, false);
  if (!tooManyColumns.ok) assert.equal(tooManyColumns.error.reason, "csv_column_limit");
  const bigCell = importDocument({ filename: "a.csv", text: `a\n${"x".repeat(4_001)}` });
  assert.equal(bigCell.ok, false);
  if (!bigCell.ok) assert.equal(bigCell.error.reason, "csv_cell_limit");
  const empty = importDocument({ filename: "a.txt", text: "   \n\n" });
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.error.reason, "import_empty");
  const tooLarge = importDocument({ filename: "a.txt", text: "x".repeat(DOCUMENT_IMPORT_MAX_BYTES + 1) });
  assert.equal(tooLarge.ok, false);
  if (!tooLarge.ok) {
    assert.equal(tooLarge.error.reason, "too_large");
    assert.equal(tooLarge.error.maxBytes, DOCUMENT_IMPORT_MAX_BYTES);
  }
  assert.equal(markdownFromCsv("").ok, false);
});

test("import refuses invalid Unicode and unsupported Markdown constructs", () => {
  const lone = importDocument({ filename: "a.txt", text: "uno \ud800 dos" });
  assert.equal(lone.ok, false);
  if (!lone.ok) assert.equal(lone.error.reason, "import_invalid_unicode");
  const raw = importDocument({ filename: "a.md", text: "<script>alert(1)</script>\n" });
  assert.equal(raw.ok, false);
  if (!raw.ok) assert.equal(raw.error.reason, "unsupported_markdown_construct");
});
