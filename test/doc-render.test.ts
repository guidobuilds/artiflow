import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { chromium } from "playwright-core";

import { resolveChromiumTarget } from "../apps/api/src/adapters/print/chromium.ts";
import { createHtmlPdfPrinter } from "../apps/api/src/adapters/print/html-pdf.ts";

import { renderDocSpecializedBlock } from "@artiflow/domain/doc-specialized";
import {
  DOC_READING_CSS,
  DOC_READING_TOKENS,
  buildDocReadingModel,
  renderDocHtmlDocument,
  renderDocReading,
  renderDocReadingHtml,
  type DocReadingDocument,
} from "@artiflow/domain/doc-render";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const IMAGE_SHA = "a".repeat(64);
const FAST_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const SPECIAL_TEXT = 'Texto <script>alert("x")</script> & \' > Árbol 漢字 العربية हिन्दी 🎯';

const DOC = {
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "heading",
        attrs: { nodeId: id(1), level: 1 },
        content: [{ type: "text", text: "Título <principal> & 🎯" }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: id(2) },
        content: [
          {
            type: "text",
            text: SPECIAL_TEXT,
            marks: [
              { type: "bold" },
              { type: "italic" },
              { type: "strike" },
              { type: "code" },
              { type: "link", attrs: { href: "https://example.test/docs?a=1&b=2", title: "Título <b>" } },
            ],
          },
          { type: "hardBreak" },
          { type: "internalRef", attrs: { nodeId: id(3), targetNodeId: id(1), label: "Ir al inicio" } },
          { type: "text", text: " " },
          { type: "mathInline", attrs: { nodeId: id(4), source: "x < y & z" } },
        ],
      },
      {
        type: "paragraph",
        attrs: { nodeId: id(5) },
        content: [
          { type: "internalRef", attrs: { nodeId: id(6), targetNodeId: id(99), label: "Rota" } },
          { type: "text", text: " " },
          { type: "internalRef", attrs: { nodeId: id(7), targetNodeId: id(98), label: "" } },
        ],
      },
      {
        type: "blockquote",
        attrs: { nodeId: id(8) },
        content: [
          {
            type: "paragraph",
            attrs: { nodeId: id(9) },
            content: [{ type: "text", text: "Cita" }],
          },
          {
            type: "bulletList",
            attrs: { nodeId: id(10) },
            content: [
              {
                type: "listItem",
                attrs: { nodeId: id(11) },
                content: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: id(12) },
                    content: [{ type: "text", text: "Nivel 1" }],
                  },
                  {
                    type: "orderedList",
                    attrs: { nodeId: id(13), start: 3 },
                    content: [
                      {
                        type: "listItem",
                        attrs: { nodeId: id(14) },
                        content: [
                          {
                            type: "paragraph",
                            attrs: { nodeId: id(15) },
                            content: [{ type: "text", text: "Anidado 3" }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "taskList",
        attrs: { nodeId: id(16) },
        content: [
          {
            type: "taskItem",
            attrs: { nodeId: id(17), checked: true },
            content: [
              {
                type: "paragraph",
                attrs: { nodeId: id(18) },
                content: [{ type: "text", text: "Hecho" }],
              },
            ],
          },
          {
            type: "taskItem",
            attrs: { nodeId: id(19), checked: false },
            content: [
              {
                type: "paragraph",
                attrs: { nodeId: id(20) },
                content: [{ type: "text", text: "Pendiente" }],
              },
            ],
          },
        ],
      },
      {
        type: "codeBlock",
        attrs: { nodeId: id(21), language: "ts" },
        content: [{ type: "text", text: 'const x = "<tag>&";' }],
      },
      { type: "mermaidBlock", attrs: { nodeId: id(22), source: "graph TD; A-->B <x>" } },
      { type: "mathBlock", attrs: { nodeId: id(23), source: "\\sum <x> & y" } },
      {
        type: "table",
        attrs: {
          nodeId: id(24),
          columns: [
            { key: "name", label: "Nombre", type: "text", formula: null, alignment: "left" },
            { key: "qty", label: "Cantidad", type: "number", formula: null, alignment: "center" },
            { key: "total", label: "Total", type: "formula", formula: "[qty] * 2", alignment: "right" },
          ],
        },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: id(25) },
            content: [
              {
                type: "tableHeader",
                attrs: { nodeId: id(26) },
                content: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: id(27) },
                    content: [{ type: "text", text: "Nombre" }],
                  },
                ],
              },
              {
                type: "tableHeader",
                attrs: { nodeId: id(28) },
                content: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: id(29) },
                    content: [{ type: "text", text: "Cantidad" }],
                  },
                ],
              },
              {
                type: "tableHeader",
                attrs: { nodeId: id(30) },
                content: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: id(31) },
                    content: [{ type: "text", text: "Total" }],
                  },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: id(32) },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: id(33) },
                content: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: id(34) },
                    content: [{ type: "text", text: "<Árbol> & 漢字 🎯" }],
                  },
                ],
              },
              {
                type: "tableCell",
                attrs: { nodeId: id(35) },
                content: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: id(36) },
                    content: [{ type: "text", text: "2" }],
                  },
                ],
              },
              {
                type: "tableCell",
                attrs: { nodeId: id(37) },
                content: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: id(38) },
                    content: [{ type: "text", text: "4" }],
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
          nodeId: id(39),
          kind: "asset",
          sha256: IMAGE_SHA,
          alt: 'Portada <sintética> "x"',
          caption: "Pie <script>",
          width: 320,
          alignment: "center",
        },
      },
      { type: "horizontalRule", attrs: { nodeId: id(40) } },
    ],
  },
};

const modelOf = (): DocReadingDocument => {
  const built = buildDocReadingModel(DOC);
  assert.equal(built.ok, true);
  if (!built.ok) throw new Error("the synthetic document must validate");
  return built.value;
};

test("the reading model preserves every node id once and exposes assets, links and references", () => {
  const model = modelOf();
  assert.equal(model.formatVersion, 2);
  assert.equal(model.schemaVersion, 1);
  assert.equal(model.kind, "doc-reading");
  assert.equal(model.nodeIds.length, 40);
  assert.equal(new Set(model.nodeIds).size, 40, "every stable node id appears once in the model index");
  assert.deepEqual(model.assets, [
    { nodeId: id(39), sha256: IMAGE_SHA, alt: 'Portada <sintética> "x"', caption: "Pie <script>" },
  ]);
  assert.deepEqual(model.internalRefs, [
    { kind: "internalRef", nodeId: id(3), targetNodeId: id(1), label: "Ir al inicio" },
    { kind: "internalRef", nodeId: id(6), targetNodeId: id(99), label: "Rota" },
    { kind: "internalRef", nodeId: id(7), targetNodeId: id(98), label: "" },
  ]);
  assert.deepEqual(model.links, [
    { href: "https://example.test/docs?a=1&b=2", title: "Título <b>", text: SPECIAL_TEXT },
  ]);
  const table = model.blocks.find((block) => block.kind === "table");
  assert.ok(table !== undefined && table.kind === "table");
  assert.deepEqual(
    table.columns.map((column) => [column.key, column.type, column.alignment, column.formula]),
    [
      ["name", "text", "left", null],
      ["qty", "number", "center", null],
      ["total", "formula", "right", "[qty] * 2"],
    ],
  );
  assert.equal(table.rows[0]?.header, true);
  assert.equal(table.rows[1]?.header, false);
});

test("rendering emits semantic, escaped markup with stable ids for the whole catalog", () => {
  const rendered = renderDocReading(DOC);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  const html = rendered.value.html;
  assert.ok(html.startsWith('<article class="doc" data-format-version="2" data-schema-version="1">'));
  assert.equal((html.match(/ id="n_[0-9a-f]{32}"/g) ?? []).length, 40, "each node is addressable by its stable id");
  assert.equal(html.includes('id="n_00000000000000000000000000000001"'), true);
  assert.equal(
    html.includes(
      '<h1 id="n_00000000000000000000000000000001" data-node-id="n_00000000000000000000000000000001">Título &lt;principal&gt; &amp; 🎯</h1>',
    ),
    true,
  );
  assert.equal(
    html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39; &gt; Árbol 漢字 العربية हिन्दी 🎯"),
    true,
  );
  assert.equal(html.includes("<script"), false, "raw html never survives");
  assert.equal(html.includes('alert("x")'), false, "raw script text never reaches markup unescaped");
  assert.ok(
    html.includes(
      '<a href="https://example.test/docs?a=1&amp;b=2" title="Título &lt;b&gt;" target="_blank" rel="noopener noreferrer">',
    ),
  );
  assert.ok(html.includes("<strong><em><s><code>"));
  assert.ok(html.includes("<br>"));
  assert.ok(
    html.includes(
      '<a href="#n_00000000000000000000000000000001" id="n_00000000000000000000000000000003" data-node-id="n_00000000000000000000000000000003" class="doc-ref" data-ref-state="resolved">Ir al inicio</a>',
    ),
  );
  assert.ok(
    html.includes(
      '<span id="n_00000000000000000000000000000006" data-node-id="n_00000000000000000000000000000006" class="doc-ref doc-ref-broken" data-ref-state="missing">Rota</span>',
    ),
  );
  assert.ok(
    html.includes(
      '<span id="n_00000000000000000000000000000004" data-node-id="n_00000000000000000000000000000004" class="doc-math-inline" data-specialized="math-inline">x &lt; y &amp; z</span>',
    ),
  );
  assert.ok(html.includes('<blockquote id="n_00000000000000000000000000000008"'));
  assert.ok(
    html.includes(
      '<ul id="n_0000000000000000000000000000000a" data-node-id="n_0000000000000000000000000000000a" class="doc-list"',
    ),
  );
  assert.ok(
    html.includes(
      '<ol id="n_0000000000000000000000000000000d" data-node-id="n_0000000000000000000000000000000d" class="doc-list" start="3">',
    ),
  );
  assert.ok(html.includes(">Anidado 3</p>"));
  assert.ok(html.includes('<input type="checkbox" disabled checked aria-label="Completed task">'));
  assert.ok(html.includes('<input type="checkbox" disabled aria-label="Incomplete task">'));
  assert.ok(
    html.includes(
      '<pre id="n_00000000000000000000000000000015" data-node-id="n_00000000000000000000000000000015" class="doc-code" data-language="ts"><code class="language-ts">const x = &quot;&lt;tag&gt;&amp;&quot;;</code></pre>',
    ),
  );
  assert.ok(html.includes('data-specialized="mermaid"'));
  assert.ok(html.includes("graph TD; A--&gt;B &lt;x&gt;"));
  assert.ok(html.includes('data-specialized="math"'));
  assert.ok(html.includes("\\sum &lt;x&gt; &amp; y"));
  assert.ok(
    html.includes(
      '<thead><tr id="n_00000000000000000000000000000019" data-node-id="n_00000000000000000000000000000019">',
    ),
  );
  assert.ok(
    html.includes(
      '<th id="n_0000000000000000000000000000001a" data-node-id="n_0000000000000000000000000000001a" scope="col" style="text-align:left" data-column-key="name" data-column-type="text">',
    ),
  );
  assert.ok(html.includes('scope="col" style="text-align:center" data-column-key="qty" data-column-type="number"'));
  assert.ok(html.includes('scope="col" style="text-align:right" data-column-key="total" data-column-type="formula"'));
  assert.ok(
    html.includes(
      '<td id="n_00000000000000000000000000000021" data-node-id="n_00000000000000000000000000000021" style="text-align:left">',
    ),
  );
  assert.ok(
    html.includes(
      '<p id="n_00000000000000000000000000000022" data-node-id="n_00000000000000000000000000000022">&lt;Árbol&gt; &amp; 漢字 🎯</p>',
    ),
  );
  assert.ok(html.includes('data-image-state="unavailable"'));
  assert.equal(html.includes("<img"), false, "an image without explicit authorization never materializes");
  assert.equal(html.includes(IMAGE_SHA), false, "an unauthorized asset digest is not emitted");
  assert.ok(html.includes('role="img" aria-label="Portada &lt;sintética&gt; &quot;x&quot;"'));
  assert.ok(html.includes("<figcaption>Pie &lt;script&gt;</figcaption>"));
  assert.ok(html.includes('<hr id="n_00000000000000000000000000000028"'));
});

test("images render only with an explicitly authorized and safe source", () => {
  const model = modelOf();
  const imageHtml = (
    decision: { kind: "authorized"; src: string } | { kind: "unavailable" },
    mode: "screen" | "print",
  ) => renderDocReadingHtml(model, { mode, resolveImage: () => decision });

  const dataImage = imageHtml({ kind: "authorized", src: FAST_PNG }, "screen");
  assert.ok(dataImage.includes(`<img src="${FAST_PNG}" alt="Portada &lt;sintética&gt; &quot;x&quot;" width="320">`));
  assert.ok(dataImage.includes('class="doc-image doc-align-center" data-image-state="authorized"'));
  assert.ok(imageHtml({ kind: "authorized", src: FAST_PNG }, "print").includes('<img src="data:image/'));

  const sameOrigin = imageHtml({ kind: "authorized", src: `/artifact/a1/asset/${IMAGE_SHA}` }, "screen");
  assert.ok(sameOrigin.includes(`src="/artifact/a1/asset/${IMAGE_SHA}"`));
  const sameOriginPrint = imageHtml({ kind: "authorized", src: `/artifact/a1/asset/${IMAGE_SHA}` }, "print");
  assert.equal(sameOriginPrint.includes("<img"), false, "print refuses non-data resources");

  for (const unsafe of ["javascript:alert(1)", "//evil.test/x.png", "https://evil.test/x.png", "data:text/html,x"]) {
    const rendered = imageHtml({ kind: "authorized", src: unsafe }, "screen");
    assert.equal(rendered.includes("<img"), false, `unsafe source ${unsafe} is refused`);
    assert.ok(rendered.includes('data-image-state="unavailable"'));
  }
  const unavailable = imageHtml({ kind: "unavailable" }, "screen");
  assert.equal(unavailable.includes("<img"), false);
  assert.ok(unavailable.includes('role="img" aria-label="Portada'));
});

test("links and internal references honor scope and never leak out-of-scope destinations", () => {
  const model = modelOf();
  const outOfScope = renderDocReadingHtml(model, {
    resolveInternalRef: (ref) =>
      ref.targetNodeId === id(98)
        ? { kind: "out-of-scope" }
        : ref.targetNodeId === id(99)
          ? { kind: "missing" }
          : { kind: "link" },
  });
  assert.equal(outOfScope.includes(id(98)), false, "an out-of-scope target id never reaches the output");
  assert.equal(outOfScope.includes(`href="#${id(98)}"`), false);
  assert.ok(outOfScope.includes("Reference unavailable"));

  const noLinks = renderDocReadingHtml(model, { resolveLink: () => ({ kind: "plain" }) });
  assert.equal(noLinks.includes(`href="https://example.test/docs`), false);
  assert.ok(noLinks.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));

  const rewritten = renderDocReadingHtml(model, {
    resolveLink: () => ({ kind: "link", href: "/shared/route" }),
  });
  assert.ok(rewritten.includes('href="/shared/route"'));

  const printHtml = renderDocReadingHtml(model, { mode: "print" });
  assert.ok(printHtml.includes(`href="#${id(1)}"`), "fragment references stay clickable in print");
  assert.ok(printHtml.includes('href="https://example.test/docs?a=1&amp;b=2"'));
  assert.equal(printHtml.includes("relative"), false);
  assert.equal(printHtml.includes('href="./otro.md"'), false);

  const mutated = JSON.parse(JSON.stringify(model)) as DocReadingDocument;
  const paragraph = mutated.blocks[1];
  assert.ok(paragraph?.kind === "paragraph");
  if (paragraph?.kind === "paragraph") {
    const text = paragraph.inlines[0];
    assert.ok(text?.kind === "text");
    if (text?.kind === "text") {
      const linkMark = text.marks.find((mark) => mark.type === "link");
      assert.ok(linkMark?.type === "link");
      if (linkMark?.type === "link") {
        (linkMark.attrs as { href: string }).href = "javascript:alert(1)";
      }
    }
  }
  const defensive = renderDocReadingHtml(mutated);
  assert.equal(defensive.includes("javascript:"), false, "the renderer re-checks schemes even on a hand-built model");
});

test("specialized hooks keep the stable wrapper and let C7 replace only the inner rendering", () => {
  const model = modelOf();
  const html = renderDocReadingHtml(model, {
    renderSpecializedBlock: (block) =>
      block.kind === "mermaidBlock"
        ? '<svg data-specialized-render="mermaid"></svg>'
        : block.kind === "mathBlock"
          ? '<span data-specialized-render="math"></span>'
          : '<mark data-specialized-render="code"></mark>',
    renderSpecializedInline: () => '<span data-specialized-render="inline"></span>',
  });
  assert.ok(
    html.includes(
      `<div id="${id(22)}" data-node-id="${id(22)}" class="doc-block doc-mermaidBlock" data-specialized="mermaid"><svg data-specialized-render="mermaid"></svg></div>`,
    ),
  );
  assert.ok(
    html.includes(
      `<div id="${id(23)}" data-node-id="${id(23)}" class="doc-block doc-mathBlock" data-specialized="math"><span data-specialized-render="math"></span></div>`,
    ),
  );
  assert.ok(
    html.includes(
      `<pre id="${id(21)}" data-node-id="${id(21)}" class="doc-code" data-language="ts"><code class="language-ts"><mark data-specialized-render="code"></mark></code></pre>`,
    ),
  );
  assert.ok(
    html.includes(
      `<span id="${id(4)}" data-node-id="${id(4)}" class="doc-math-inline" data-specialized="math-inline"><span data-specialized-render="inline"></span></span>`,
    ),
  );
  const fallback = renderDocReadingHtml(model, {
    renderSpecializedBlock: () => null,
    renderSpecializedInline: () => null,
  });
  assert.ok(fallback.includes("graph TD; A--&gt;B &lt;x&gt;"));
  assert.equal(fallback.includes("data-specialized-render"), false);
});

test("invalid documents refuse typed and rendering is deterministic", () => {
  const unsupported = renderDocReading({ formatVersion: 3, kind: "doc", doc: { type: "doc", content: [] } });
  assert.equal(unsupported.ok, false);
  if (!unsupported.ok) assert.equal(unsupported.error.code, "unsupported_document_version");
  const invalidLink = JSON.parse(JSON.stringify(DOC)) as {
    doc: { content: Array<{ content?: Array<{ marks?: Array<{ type: string; attrs?: { href?: string } }> }> }> };
  };
  const paragraph = invalidLink.doc.content[1];
  const link = paragraph?.content?.[0]?.marks?.find((mark) => mark.type === "link");
  if (link?.attrs !== undefined) link.attrs.href = "javascript:alert(1)";
  const refused = renderDocReading(invalidLink);
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.error.reason, "invalid_mark");
  const first = renderDocReading(DOC);
  const second = renderDocReading(DOC);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (first.ok && second.ok) {
    assert.equal(first.value.html, second.value.html, "the same state always renders the same html");
    assert.deepEqual(first.value.model.nodeIds, second.value.model.nodeIds);
  }
});

test("shared reading css is token based, screen and print ready, and P3 safe", () => {
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(DOC_READING_CSS), false, "viewer document styles carry no raw hex");
  assert.equal(/--doc-/.test(DOC_READING_CSS), false);
  assert.ok(DOC_READING_CSS.includes("var(--fg"));
  assert.ok(DOC_READING_CSS.includes("@media print"));
  assert.ok(DOC_READING_CSS.includes("break-inside:avoid"));
  assert.ok(DOC_READING_CSS.includes("page-break-inside:avoid"));
  assert.ok(DOC_READING_CSS.includes("display:table-header-group"));
  for (const forbidden of [/@import/i, /url\s*\(/i, /expression\s*\(/i, /\bbehavior\s*:/i]) {
    assert.equal(forbidden.test(DOC_READING_CSS), false, `shared css refuses ${String(forbidden)}`);
    assert.equal(forbidden.test(DOC_READING_TOKENS), false, `tokens refuse ${String(forbidden)}`);
  }
  const document = renderDocHtmlDocument(DOC, {
    title: 'Título <script> & "comillas"',
    lang: "bad lang",
    mode: "print",
    resolveImage: () => ({ kind: "authorized", src: FAST_PNG }),
  });
  assert.equal(document.ok, true);
  if (!document.ok) return;
  const html = document.value.html;
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes('<html lang="en">'));
  assert.ok(html.includes("<title>Título &lt;script&gt; &amp; &quot;comillas&quot;</title>"));
  assert.ok(html.includes('<body class="doc-page">'));
  assert.ok(html.includes(DOC_READING_TOKENS));
  assert.ok(html.includes(DOC_READING_CSS));
  assert.equal(/<(?:script|iframe|frame|frameset|object|embed|applet|base|link|form|portal)\b/i.test(html), false);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false);
  assert.equal(/\bsrcdoc=|\bping=|\bsrcset=/i.test(html), false);
  for (const match of html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)) {
    const href = match[1] ?? "";
    assert.match(href, /^(?:#[^\s]*|https?:\/\/|mailto:)/i, `print link target stays P3 safe: ${href}`);
  }
  for (const match of html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)) {
    const src = match[1] ?? "";
    assert.match(src, /^data:/i, `print resources stay embedded as data urls: ${src}`);
  }
});

type ProbedElement = {
  id: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
};
type ProbedDocument = {
  body: { innerText: string };
  querySelector(selector: string): ProbedElement | null;
  querySelectorAll(selector: string): ArrayLike<ProbedElement>;
};
type ProbedStyle = {
  textAlign: string;
  color: string;
  fontSize: string;
  breakInside: string;
  display: string;
  backgroundColor: string;
};
type ProbedHost = {
  document: ProbedDocument;
  getComputedStyle(element: ProbedElement): ProbedStyle;
  __pwned?: unknown;
};

test("the reading renderer stays browser-safe and depends only on the schema module", () => {
  const source = readFileSync(new URL("../packages/domain/src/render/doc-render.ts", import.meta.url), "utf8");
  assert.equal(/from\s+["']node:/.test(source), false, "no node builtin enters the browser path");
  assert.match(source, /from "\.\.\/doc\/doc\.ts"/);
});

const NO_BROWSER_REASON = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";

test(
  "real DOM keeps semantics, nesting, alignment, accessibility and print styles",
  { skip: NO_BROWSER_REASON },
  async () => {
    const document = renderDocHtmlDocument(DOC, {
      title: "DOM Doc",
      mode: "screen",
      resolveImage: () => ({ kind: "authorized", src: FAST_PNG }),
    });
    assert.equal(document.ok, true);
    if (!document.ok) return;
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(document.value.html, { waitUntil: "load" });
      const facts = await page.evaluate(() => {
        const host = globalThis as unknown as ProbedHost;
        const dom = host.document;
        const text = dom.body.innerText;
        const headers = Array.from(dom.querySelectorAll("table thead th")).map((cell) => ({
          scope: cell.getAttribute("scope"),
          align: host.getComputedStyle(cell).textAlign,
          key: cell.getAttribute("data-column-key"),
        }));
        const cells = Array.from(dom.querySelectorAll("table tbody td")).map(
          (cell) => host.getComputedStyle(cell).textAlign,
        );
        const taskInputs = Array.from(dom.querySelectorAll("input[type=checkbox]")).map((input) => {
          const box = input as unknown as { checked: boolean; disabled: boolean };
          return { checked: box.checked, disabled: box.disabled, label: input.getAttribute("aria-label") };
        });
        const image = dom.querySelector("figure.doc-image img");
        const ids = Array.from(dom.querySelectorAll("[id^='n_']")).map((element) => element.id);
        return {
          scripts: dom.querySelectorAll("script").length,
          text,
          h1: dom.querySelector("h1")?.textContent,
          headers,
          cells,
          taskInputs,
          imageAlt: image?.getAttribute("alt"),
          imageWidth: image?.getAttribute("width"),
          imageSrc: image?.getAttribute("src"),
          ids,
          checkboxes: dom.querySelectorAll("input[type=checkbox]").length,
          pwned: host.__pwned,
        };
      });
      assert.equal(facts.scripts, 0);
      assert.equal(facts.pwned, undefined);
      assert.equal(facts.h1, "Título <principal> & 🎯");
      assert.ok(facts.text.includes('<script>alert("x")</script>'));
      assert.deepEqual(facts.headers, [
        { scope: "col", align: "left", key: "name" },
        { scope: "col", align: "center", key: "qty" },
        { scope: "col", align: "right", key: "total" },
      ]);
      assert.deepEqual(facts.cells, ["left", "center", "right"]);
      assert.deepEqual(facts.taskInputs, [
        { checked: true, disabled: true, label: "Completed task" },
        { checked: false, disabled: true, label: "Incomplete task" },
      ]);
      assert.equal(facts.imageAlt, 'Portada <sintética> "x"');
      assert.equal(facts.imageWidth, "320");
      assert.equal(facts.imageSrc, FAST_PNG);
      assert.equal(facts.ids.length, 40);
      assert.equal(new Set(facts.ids).size, 40);
      assert.equal(facts.checkboxes, 2);

      assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
      assert.equal(await page.getByRole("table").count(), 1);
      assert.equal(await page.getByRole("columnheader", { name: "Cantidad" }).count(), 1);
      assert.equal(await page.getByRole("checkbox", { name: "Completed task" }).count(), 1);
      assert.equal(await page.getByRole("checkbox", { name: "Incomplete task" }).count(), 1);
      assert.equal(await page.getByRole("img", { name: 'Portada <sintética> "x"' }).count(), 1);
      assert.equal(await page.getByRole("link", { name: "Ir al inicio" }).count(), 1);
      assert.equal(await page.getByRole("link", { name: "Rota" }).count(), 0);
      const snapshot = await page.locator("body").ariaSnapshot();
      assert.ok(snapshot.includes("table"));
      assert.ok(snapshot.includes("columnheader"));
      assert.ok(snapshot.includes("Completed task"));
      assert.ok(snapshot.includes("Incomplete task"));

      await page.emulateMedia({ media: "print" });
      const printFacts = await page.evaluate(() => {
        const host = globalThis as unknown as ProbedHost;
        const dom = host.document;
        const root = dom.querySelector(".doc");
        const tr = dom.querySelector("table tbody tr");
        const thead = dom.querySelector("table thead");
        if (root === null || tr === null || thead === null) throw new Error("print probes missing");
        const style = host.getComputedStyle(root);
        return {
          color: style.color,
          fontSize: style.fontSize,
          breakInside: host.getComputedStyle(tr).breakInside,
          headDisplay: host.getComputedStyle(thead).display,
          background: style.backgroundColor,
        };
      });
      assert.equal(printFacts.color, "rgb(0, 0, 0)");
      assert.equal(printFacts.fontSize, "14.6667px");
      assert.equal(printFacts.breakInside, "avoid");
      assert.equal(printFacts.headDisplay, "table-header-group");
      await page.close();
    } finally {
      await browser.close();
    }
  },
);

const PRINT_UNAVAILABLE = (() => {
  const resolution = resolveChromiumTarget();
  return resolution.ok ? false : resolution.reason;
})();

test(
  "the print-mode document and shared css pass the isolated P3 print engine",
  { skip: PRINT_UNAVAILABLE, timeout: 45_000 },
  async () => {
    const document = renderDocHtmlDocument(DOC, {
      title: "Print Doc",
      mode: "print",
      resolveImage: () => ({ kind: "authorized", src: FAST_PNG }),
    });
    assert.equal(document.ok, true);
    if (!document.ok) return;
    const printer = createHtmlPdfPrinter({ timeoutMs: 30_000 });
    const result = await printer.print(document.value.html);
    assert.equal(Buffer.from(result.pdf.subarray(0, 4)).toString("latin1"), "%PDF");
    assert.ok(result.pdf.length > 1_000);
  },
);

test("rendered Doc preview keeps Mermaid errors free of source and unsafe markup", () => {
  const source = "---\ntitle: <script>alert(1)</script>\n---\ngraph TB\nA -->";
  const failing = {
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        { type: "heading", attrs: { nodeId: id(90), level: 1 }, content: [{ type: "text", text: "Mermaid" }] },
        { type: "mermaidBlock", attrs: { nodeId: id(91), source } },
      ],
    },
  };
  const options = {
    renderSpecializedBlock: (block: { kind: string; source?: string; text?: string; language?: string | null }) => {
      const rendered =
        block.kind === "mermaidBlock"
          ? renderDocSpecializedBlock({
              kind: "mermaidBlock",
              nodeId: id(91),
              source: block.source ?? "",
            })
          : null;
      return rendered === null ? null : rendered.ok ? rendered.html : rendered.fallbackHtml;
    },
  };
  const rendered = renderDocReading(failing, options);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  assert.ok(rendered.value.html.includes('data-specialized-state="error"'));
  assert.match(rendered.value.html, /This diagram has an error on line 5, column [0-9]+\./);
  assert.equal(rendered.value.html.includes("graph TB"), false, "preview never renders the source block on error");
  assert.equal(rendered.value.html.includes("&lt;script&gt;"), false, "preview never echoes unsafe title source");
  assert.equal(rendered.value.html.includes("<pre"), false);
  assert.equal(/<script\b/i.test(rendered.value.html), false);
  const model = buildDocReadingModel(failing);
  assert.equal(model.ok, true);
  if (model.ok) {
    const print = renderDocReadingHtml(model.value, { mode: "print", ...options });
    assert.match(print, /This diagram has an error on line 5, column [0-9]+\./);
    assert.equal(print.includes("<pre"), false);
    assert.equal(/<script\b/i.test(print), false);
  }
});
