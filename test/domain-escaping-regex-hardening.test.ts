import assert from "node:assert/strict";
import { test } from "node:test";

import { anchorFromOffsets, commentDecorations, renderedQuote } from "@artiflow/domain/comment-anchors";
import { detectDocCodeLanguage } from "@artiflow/domain/doc-code";
import {
  DOC_FORMAT_VERSION,
  DOC_KIND,
  DOC_SCHEMA_VERSION,
  validateDocState,
  type DocState,
} from "@artiflow/domain/doc";
import { markdownToDoc, projectMarkdown } from "@artiflow/domain/doc-markdown";
import { parseDocRichMarker } from "@artiflow/domain/doc-rich";
import { importDocument, markdownFromCsv, sanitizeImportedHtml } from "@artiflow/domain/document-import";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: DOC_FORMAT_VERSION,
  kind: DOC_KIND,
  doc: { type: "doc", attrs: { schemaVersion: DOC_SCHEMA_VERSION }, content },
});

const okState = (input: unknown): DocState => {
  const validated = validateDocState(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("unreachable");
  return validated.value;
};

const timed = <T>(run: () => T): { value: T; elapsed: number } => {
  const started = performance.now();
  const value = run();
  return { value, elapsed: performance.now() - started };
};

const anchorAt = (source: string, text: string) => {
  const start = source.indexOf(text);
  const anchor = anchorFromOffsets(source, start, start + text.length);
  assert.ok(anchor !== null);
  return anchor;
};

const tableStateWithCell = (cellBlocks: unknown[]): DocState => {
  let next = 1;
  const id = (): string => nodeIdOf(next++);
  const headerCell = (label: string) => ({
    type: "tableHeader",
    attrs: { nodeId: id() },
    content: [{ type: "paragraph", attrs: { nodeId: id() }, content: [{ type: "text", text: label }] }],
  });
  const plainCell = (text: string) => ({
    type: "tableCell",
    attrs: { nodeId: id() },
    content: [{ type: "paragraph", attrs: { nodeId: id() }, content: [{ type: "text", text }] }],
  });
  return okState(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: id(),
          columns: [
            { key: "c1", label: "H0", type: "text", formula: null },
            { key: "c2", label: "H1", type: "text", formula: null },
          ],
        },
        content: [
          { type: "tableRow", attrs: { nodeId: id() }, content: [headerCell("H0"), headerCell("H1")] },
          {
            type: "tableRow",
            attrs: { nodeId: id() },
            content: [{ type: "tableCell", attrs: { nodeId: id() }, content: cellBlocks }, plainCell("ok")],
          },
        ],
      },
    ]),
  );
};

type CellParagraph = {
  type: string;
  content?: Array<{ text?: string; marks?: Array<{ type: string; attrs?: Record<string, unknown> }> }>;
};

const firstCellNode = (blocks: Array<Record<string, unknown>>): CellParagraph => {
  const block = blocks[0];
  assert.ok(block !== undefined, "cell has a block");
  return block as unknown as CellParagraph;
};

const firstCellText = (blocks: Array<Record<string, unknown>>): string | undefined => {
  const content = firstCellNode(blocks).content ?? [];
  return content[0]?.text;
};

const roundTripCell = (cellBlocks: unknown[]) => {
  const projected = projectMarkdown(tableStateWithCell(cellBlocks));
  const parsed = markdownToDoc(projected.markdown, { artifactId: "artifact", tabId: "main" });
  assert.equal(parsed.ok, true, parsed.ok ? "" : JSON.stringify(parsed.error));
  if (!parsed.ok) throw new Error("unreachable");
  const table = parsed.value.state.doc.content[0] as unknown as {
    type: string;
    content: Array<{ content: Array<{ content: Array<Record<string, unknown>> }> }>;
  };
  assert.equal(table.type, "table");
  const rows = table.content.map((row) => row.content);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.length, 2);
  assert.equal(rows[1]?.length, 2);
  return { projected, parsed, blocks: rows[1]?.[0]?.content ?? [] };
};

test("comment quotes strip html block markup and masking avoids backtracking", () => {
  assert.equal(renderedQuote("<div>\nalert(1)\n</div>"), "alert(1)");
  assert.equal(renderedQuote("<div>\nsafe\n<script"), "safe");
  assert.equal(renderedQuote("<div>\ntext\n</div>"), "text");

  const images = timed(() => commentDecorations("![".repeat(60000), [], []));
  assert.deepEqual(images.value, []);
  assert.ok(images.elapsed < 1000, `image masking took ${images.elapsed}ms`);
  const links = timed(() => commentDecorations("](".repeat(60000), [], []));
  assert.deepEqual(links.value, []);
  assert.ok(links.elapsed < 1000, `link masking took ${links.elapsed}ms`);

  const escaped = "![alt](a\\)b) keep";
  assert.deepEqual(
    commentDecorations(
      escaped,
      [{ id: "c", anchor: anchorAt(escaped, "keep"), quotedText: "keep" }],
      [{ text: "keep", from: 0 }],
    ),
    [{ id: "c", from: 0, to: 4, stale: false, className: "comment-marker" }],
  );
  const multiline = "[x](a\nb) keep";
  assert.deepEqual(
    commentDecorations(
      multiline,
      [{ id: "c", anchor: anchorAt(multiline, "keep"), quotedText: "keep" }],
      [{ text: "keep", from: 0 }],
    ),
    [{ id: "c", from: 0, to: 4, stale: false, className: "comment-marker" }],
  );
});

test("code language detection handles adversarial and valid samples in linear time", () => {
  const python = timed(() => detectDocCodeLanguage("def A" + "0".repeat(120000)));
  assert.equal(python.value, null);
  assert.ok(python.elapsed < 1000, `python detection took ${python.elapsed}ms`);
  const html = timed(() => detectDocCodeLanguage("<A".repeat(60000)));
  assert.equal(html.value, null);
  assert.ok(html.elapsed < 1000, `html detection took ${html.elapsed}ms`);
  const css = timed(() => detectDocCodeLanguage("A{{:" + ":".repeat(120000)));
  assert.equal(css.value, null);
  assert.ok(css.elapsed < 1000, `css detection took ${css.elapsed}ms`);

  assert.equal(detectDocCodeLanguage("def run():\n    return 1"), "python");
  assert.equal(detectDocCodeLanguage("  \n.card {\n  color: red;\n}"), "css");
  assert.equal(detectDocCodeLanguage('<img src="x"/>'), "html");
  assert.equal(detectDocCodeLanguage("<div></div>"), "html");
  assert.equal(detectDocCodeLanguage("plain words"), null);
});

test("markdown table projection escapes backslashes and pipes and round-trips cells", () => {
  const codeText = "a\\|b|c\\\\d";
  const codeSpan = roundTripCell([
    {
      type: "paragraph",
      attrs: { nodeId: nodeIdOf(9001) },
      content: [{ type: "text", text: codeText, marks: [{ type: "code" }] }],
    },
  ]);
  assert.equal(codeSpan.projected.losses.length, 0);
  assert.equal(firstCellText(codeSpan.blocks), codeText);

  const codeBlockText = "a\\|b\\\\c\nd";
  const codeBlock = roundTripCell([
    {
      type: "codeBlock",
      attrs: { nodeId: nodeIdOf(9002), language: null },
      content: [{ type: "text", text: codeBlockText }],
    },
  ]);
  assert.ok(codeBlock.projected.losses.some((loss) => loss.reason === "block_structure_not_represented_in_gfm_cell"));
  assert.equal(firstCellText(codeBlock.blocks), "a\\|b\\\\c d");

  const image = roundTripCell([
    {
      type: "image",
      attrs: {
        nodeId: nodeIdOf(9003),
        sha256: "a".repeat(64),
        alt: "a\\|b",
        caption: 't\\|u"v',
        alignment: null,
        width: null,
      },
    },
  ]);
  const parsedImage = firstCellNode(image.blocks) as unknown as { type: string; attrs: Record<string, unknown> };
  assert.equal(parsedImage.type, "image");
  assert.equal(parsedImage.attrs.alt, "a\\|b");
  assert.equal(parsedImage.attrs.caption, 't\\|u"v');

  const link = roundTripCell([
    {
      type: "paragraph",
      attrs: { nodeId: nodeIdOf(9004) },
      content: [
        {
          type: "text",
          text: "label",
          marks: [{ type: "link", attrs: { href: "https://example.test/a|b", title: "t\\|u" } }],
        },
      ],
    },
  ]);
  const linkText = firstCellNode(link.blocks).content?.[0];
  assert.deepEqual(linkText?.marks, [{ type: "link", attrs: { href: "https://example.test/a|b", title: "t\\|u" } }]);

  const list = roundTripCell([
    {
      type: "bulletList",
      attrs: { nodeId: nodeIdOf(9005) },
      content: [
        {
          type: "listItem",
          attrs: { nodeId: nodeIdOf(9006) },
          content: [
            {
              type: "paragraph",
              attrs: { nodeId: nodeIdOf(9007) },
              content: [{ type: "text", text: "x\\|y" }],
            },
          ],
        },
      ],
    },
  ]);
  assert.equal(firstCellText(list.blocks), "x\\|y");

  const longText = "a\\|".repeat(4000);
  const longSpan = timed(() =>
    roundTripCell([
      {
        type: "paragraph",
        attrs: { nodeId: nodeIdOf(9008) },
        content: [{ type: "text", text: longText, marks: [{ type: "code" }] }],
      },
    ]),
  );
  assert.ok(longSpan.elapsed < 1000, `long table code span took ${longSpan.elapsed}ms`);
  assert.equal(firstCellText(longSpan.value.blocks), longText);
});

test("rich marker parsing keeps semantics and rejects adversarial whitespace in linear time", () => {
  assert.deepEqual(parseDocRichMarker("[!TOGGLE+] Detalles"), {
    kind: "toggle",
    open: true,
    title: "Detalles",
  });
  assert.deepEqual(parseDocRichMarker("[!TOGGLE-]"), { kind: "toggle", open: false, title: "Toggle" });
  assert.deepEqual(parseDocRichMarker("[!TOGGLE+]\t  "), { kind: "toggle", open: true, title: "Toggle" });
  assert.deepEqual(parseDocRichMarker("[!INFO]"), { kind: "callout", calloutKind: "info", title: null });
  assert.deepEqual(parseDocRichMarker("[!WARNING]\tAtención"), {
    kind: "callout",
    calloutKind: "warning",
    title: "Atención",
  });
  assert.equal(parseDocRichMarker("[!INFO]\u00a0extra"), null);
  assert.equal(parseDocRichMarker("[!INFO]x"), null);
  assert.equal(parseDocRichMarker("[!UNKNOWN] title"), null);
  assert.equal(parseDocRichMarker("[!TOGGLE+] title\n"), null);
  assert.equal(parseDocRichMarker("[!INFO] title\r"), null);
  assert.equal(parseDocRichMarker("[!TOGGLE+]\txtra\n"), null);

  const toggle = timed(() => parseDocRichMarker("[!TOGGLE+]\t" + "\t\t".repeat(30000) + "\n"));
  assert.equal(toggle.value, null);
  assert.ok(toggle.elapsed < 1000, `rich toggle marker took ${toggle.elapsed}ms`);
  const callout = timed(() => parseDocRichMarker("[!INFO]\t" + "\t\t".repeat(30000) + "\n"));
  assert.equal(callout.value, null);
  assert.ok(callout.elapsed < 1000, `rich callout marker took ${callout.elapsed}ms`);
  assert.deepEqual(parseDocRichMarker("[!TOGGLE+]\t" + "\t\t".repeat(30000)), {
    kind: "toggle",
    open: true,
    title: "Toggle",
  });
});

test("CSV and HTML imports round-trip backslashes and pipes in table cells", () => {
  const csvText = "a\\|b,plain,tab\\\\x\n";
  const csv = importDocument({ filename: "datos.csv", text: csvText });
  assert.equal(csv.ok, true, csv.ok ? "" : JSON.stringify(csv.error));
  if (!csv.ok) return;
  assert.equal(csv.value.markdown.includes("a\\\\\\|b"), true);
  assert.equal(csv.value.markdown.includes("tab\\\\\\\\x"), true);
  const csvMarkdown = markdownFromCsv(csvText);
  assert.equal(csvMarkdown.ok, true);
  if (!csvMarkdown.ok) return;
  assert.equal(csvMarkdown.value.markdown, csv.value.markdown);

  const htmlText =
    "<table><tr><th>H1</th><th>H2</th><th>H3</th></tr><tr><td>a\\|b</td><td>c\\\\d</td><td>x|y</td></tr></table>";
  const html = importDocument({ filename: "pagina.html", text: htmlText });
  assert.equal(html.ok, true, html.ok ? "" : JSON.stringify(html.error));
  if (!html.ok) return;
  assert.equal(html.value.markdown.includes("a\\\\\\|b"), true);
  assert.equal(html.value.markdown.includes("c\\\\\\\\d"), true);
  assert.equal(html.value.markdown.includes("x\\|y"), true);
  const sanitized = sanitizeImportedHtml(htmlText);
  assert.equal(sanitized, html.value.markdown.trim());
});
