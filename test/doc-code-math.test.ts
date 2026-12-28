import assert from "node:assert/strict";
import type { DocState } from "@artiflow/domain/doc";
import { test } from "node:test";

import {
  DOC_CODE_LANGUAGE_OPTIONS,
  detectDocCodeLanguage,
  highlightDocCode,
  normalizeDocCodeLanguage,
  tokenizeDocCode,
} from "@artiflow/domain/doc-code";
import { docCodeLanguageChoices } from "../apps/dashboard/src/doc/doc-code-language.ts";
import { DOC_MATH_MAX_BYTES, DOC_MATH_MAX_DEPTH, parseDocLatex, renderDocMath } from "@artiflow/domain/doc-math";
import { DOC_MERMAID_MAX_EDGES, DOC_MERMAID_MAX_NODES, renderDocMermaid } from "@artiflow/domain/doc-mermaid";
import {
  docSpecializedRenderOptions,
  renderDocSpecializedBlock,
  renderDocSpecializedInline,
} from "@artiflow/domain/doc-specialized";
import { diffDocStates } from "@artiflow/domain/doc-editor";
import {
  buildDocReadingModel,
  renderDocHtmlDocument,
  renderDocReading,
  renderDocReadingHtml,
} from "@artiflow/domain/doc-render";
import { renderDocumentHtmlForPrint } from "../apps/api/src/adapters/print/document-pdf.ts";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const unescapeHtml = (html: string): string =>
  html
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

const stripTags = (html: string): string => {
  let text = "";
  let index = 0;
  while (index < html.length) {
    const char = html[index]!;
    if (char !== "<") {
      text += char;
      index += 1;
      continue;
    }
    let cursor = index + 1;
    let quote = "";
    let closed = false;
    while (cursor < html.length) {
      const current = html[cursor]!;
      if (quote !== "") {
        if (current === quote) quote = "";
        cursor += 1;
        continue;
      }
      if (current === '"' || current === "'") {
        quote = current;
        cursor += 1;
        continue;
      }
      if (current === ">") {
        closed = true;
        cursor += 1;
        break;
      }
      cursor += 1;
    }
    if (!closed) {
      text += char;
      index += 1;
      continue;
    }
    index = cursor;
  }
  return unescapeHtml(text);
};

const noDangerousMarkup = (html: string, label: string): void => {
  assert.equal(/<script\b/i.test(html), false, `${label} emits no script element`);
  const tags = html.match(/<[A-Za-z][^>]*>/g) ?? [];
  for (const tag of tags) {
    const skeleton = tag.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''");
    const attributes = skeleton.match(/\s([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=/g) ?? [];
    for (const attribute of attributes) {
      const name = attribute.trim().replace(/\s*=.*$/, "");
      assert.equal(/^on/i.test(name), false, `${label} emits no event handler attributes`);
    }
    assert.equal(/javascript:/i.test(tag), false, `${label} emits no javascript URLs`);
  }
  assert.equal(/<foreignObject\b/i.test(html), false, `${label} emits no foreignObject`);
  assert.equal(/<iframe\b/i.test(html), false, `${label} emits no iframes`);
};

const stateOf = (content: unknown[]) =>
  ({
    formatVersion: 2 as const,
    kind: "doc" as const,
    doc: { type: "doc" as const, attrs: { schemaVersion: 1 as const }, content },
  }) as unknown as DocState;

const CODE = 'const x = "<tag>&";\n// comment\nfunction double(n: number) { return n * 2; }';

test("code highlighting keeps literal text, language tokens and escapes untrusted source", () => {
  const result = highlightDocCode(CODE, "ts");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(stripTags(result.html), CODE, "highlighted html preserves every literal character");
  assert.equal(result.language, "typescript");
  assert.ok(result.tokens.some((token) => token.type === "keyword" && token.text === "const"));
  assert.ok(result.tokens.some((token) => token.type === "comment" && token.text.includes("// comment")));
  assert.ok(result.tokens.some((token) => token.type === "string" && token.text === '"<tag>&"'));
  assert.ok(result.html.includes("&lt;tag&gt;&amp;"), "source angle brackets are escaped");
  noDangerousMarkup(result.html, "code highlight");
  assert.equal(
    result.tokens.map((token) => token.text).join(""),
    CODE,
    "token stream concatenates back to the exact source",
  );

  const plain = highlightDocCode("<script>alert(1)</script>", null);
  assert.equal(plain.ok, true);
  if (plain.ok) {
    assert.equal(plain.html.includes("<script"), false);
    assert.equal(stripTags(plain.html), "<script>alert(1)</script>");
  }

  const unknown = highlightDocCode("x < y", "made-up-language");
  assert.equal(unknown.ok, true);
  if (unknown.ok) {
    assert.equal(stripTags(unknown.html), "x < y");
    assert.equal(unknown.detected, null);
  }
});

test("code language normalization, detection and select options are deterministic", () => {
  assert.equal(normalizeDocCodeLanguage("ts"), "typescript");
  assert.equal(normalizeDocCodeLanguage("JS"), "javascript");
  assert.equal(normalizeDocCodeLanguage("py"), "python");
  assert.equal(normalizeDocCodeLanguage(null), null);
  assert.equal(detectDocCodeLanguage('{"ok": true, "items": [1, 2]}'), "json");
  assert.equal(detectDocCodeLanguage("def run():\n    return 1"), "python");
  assert.equal(detectDocCodeLanguage("const value = 1;\nexport default value;"), "typescript");
  assert.equal(detectDocCodeLanguage("<!doctype html><main></main>"), "html");
  assert.ok(DOC_CODE_LANGUAGE_OPTIONS.some((option) => option.id === "typescript"));
  assert.ok(DOC_CODE_LANGUAGE_OPTIONS.some((option) => option.id === "python"));
  assert.equal(new Set(DOC_CODE_LANGUAGE_OPTIONS.map((option) => option.id)).size, DOC_CODE_LANGUAGE_OPTIONS.length);
});

test("code language picker keeps Auto, a stored value and the canonical languages in order", () => {
  const canonicalIds = DOC_CODE_LANGUAGE_OPTIONS.map((option) => option.id);
  const canonicalLabels = DOC_CODE_LANGUAGE_OPTIONS.map((option) => option.label);
  const auto = docCodeLanguageChoices(null);
  assert.deepEqual(auto[0], { value: "", label: "Auto" });
  assert.deepEqual(
    auto.slice(1).map((option) => option.value),
    canonicalIds,
  );
  assert.deepEqual(
    auto.slice(1).map((option) => option.label),
    canonicalLabels,
  );
  assert.equal(docCodeLanguageChoices("").length, canonicalIds.length + 1);
  const canonical = docCodeLanguageChoices("typescript");
  assert.deepEqual(
    canonical.map((option) => option.value),
    ["", ...canonicalIds],
  );
  const alias = docCodeLanguageChoices("ts");
  assert.deepEqual(alias[0], { value: "", label: "Auto" });
  assert.deepEqual(alias[1], { value: "ts", label: "TypeScript (ts)" });
  assert.deepEqual(
    alias.slice(2).map((option) => option.value),
    canonicalIds,
  );
  assert.deepEqual(
    alias.slice(2).map((option) => option.label),
    canonicalLabels,
  );
  const unknown = docCodeLanguageChoices("made-up-language");
  assert.deepEqual(unknown[1], {
    value: "made-up-language",
    label: "made-up-language (made-up-language)",
  });
  assert.equal(unknown.length, canonicalIds.length + 2);
});

test("code rendering enforces size and line limits with typed errors", () => {
  const tooLong = highlightDocCode("x".repeat(20), "typescript", { maxBytes: 8 });
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) {
    assert.equal(tooLong.error.reason, "too_long");
    assert.equal(tooLong.error.limit, 8);
  }
  const tooManyLines = highlightDocCode("a\nb\nc", "text", { maxLines: 2 });
  assert.equal(tooManyLines.ok, false);
  if (!tooManyLines.ok) assert.equal(tooManyLines.error.reason, "too_many_lines");
  const invalid = tokenizeDocCode(123 as unknown as string, "text");
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.error.reason, "invalid_source");
});

test("math renders block and inline static MathML for common LaTeX", () => {
  const block = renderDocMath("\\frac{a}{b} + \\sqrt{x} + \\sum_{i=1}^{n} i^2", { display: "block" });
  assert.equal(block.ok, true);
  if (!block.ok) return;
  assert.ok(block.html.startsWith("<math "));
  assert.ok(block.html.includes('display="block"'));
  assert.ok(block.html.includes("<mfrac>"));
  assert.ok(block.html.includes("<msqrt>"));
  assert.ok(block.html.includes("<munderover>"));
  assert.ok(block.html.includes("<msup>"));
  assert.ok(block.html.includes("∑"));
  noDangerousMarkup(block.html, "math block");

  const inline = renderDocMath("x^2 + y_1", { display: "inline" });
  assert.equal(inline.ok, true);
  if (!inline.ok) return;
  assert.ok(inline.html.includes('display="inline"'));
  assert.ok(inline.html.includes("<msup>"));
  assert.ok(inline.html.includes("<msub>"));
  assert.ok(inline.html.includes("alttext="));
  noDangerousMarkup(inline.html, "math inline");
});

test("math handles environments, text and escaped delimiters", () => {
  const matrix = renderDocMath("\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}");
  assert.equal(matrix.ok, true);
  if (matrix.ok) {
    assert.ok(matrix.html.includes("<mtable>"));
    assert.ok(matrix.html.includes("<mtr>"));
    assert.ok(matrix.html.includes("<mtd>"));
    assert.ok(matrix.html.includes("("));
  }
  const leftRight = renderDocMath("\\left\\{ x \\in \\mathbb{R} \\mid x > 0 \\right\\}");
  assert.equal(leftRight.ok, true);
  if (leftRight.ok) {
    assert.ok(leftRight.html.includes('stretchy="true"'));
    assert.ok(leftRight.html.includes("∈"));
    assert.ok(leftRight.html.includes("ℝ"));
  }
  const text = renderDocMath("\\text{a < b & c}");
  assert.equal(text.ok, true);
  if (text.ok) {
    assert.ok(text.html.includes("a &lt; b &amp; c"));
  }
});

test("math refuses untrusted content and reports typed errors with positions", () => {
  const xss = renderDocMath("\\text{</mtext><script>alert(1)</script><img src=x onerror=alert(1)>}");
  assert.equal(xss.ok, true);
  if (xss.ok) {
    noDangerousMarkup(xss.html, "math text");
    assert.ok(xss.html.includes("&lt;/mtext&gt;&lt;script&gt;"));
  }
  const rawXss = renderDocMath("<script>alert(1)</script>");
  noDangerousMarkup(rawXss.ok ? rawXss.html : "", "math operator source");

  const cases: Array<{ source: string; reason: string; options?: Record<string, number> }> = [
    { source: "\\unknowncommand{x}", reason: "unknown_command" },
    { source: "\\frac{a}", reason: "missing_argument" },
    { source: "{a + b", reason: "unclosed_group" },
    { source: "a }", reason: "unexpected_token" },
    { source: "\\begin{matrix} a & b", reason: "mismatched_environment" },
    { source: "\\begin{unknown} a \\end{unknown}", reason: "unsupported_environment" },
    { source: "x^", reason: "missing_argument" },
    { source: "\\frac{a}{b}", reason: "too_long", options: { maxBytes: 4 } },
    { source: "{{{{{{x}}}}}}", reason: "too_deep", options: { maxDepth: 3 } },
    { source: "a+b+c+d+e+f", reason: "too_many_nodes", options: { maxNodes: 4 } },
  ];
  for (const expected of cases) {
    const rendered = renderDocMath(expected.source, { ...expected.options });
    assert.equal(rendered.ok, false, `${expected.source} is refused`);
    if (!rendered.ok) {
      assert.equal(rendered.error.reason, expected.reason, expected.source);
      assert.equal(typeof rendered.error.offset, "number");
      assert.equal(typeof rendered.error.line, "number");
      assert.equal(typeof rendered.error.column, "number");
      assert.ok(rendered.error.message.length > 0);
    }
  }
  const parsed = parseDocLatex("x", { maxBytes: 0 });
  assert.equal(parsed.ok, false);
  if (!parsed.ok) assert.equal(parsed.error.reason, "too_long");

  const defaultLimit = renderDocMath("x".repeat(DOC_MATH_MAX_BYTES + 1));
  assert.equal(defaultLimit.ok, false);
  if (!defaultLimit.ok) assert.equal(defaultLimit.error.reason, "too_long");
  const defaultDepth = renderDocMath(`${"{".repeat(DOC_MATH_MAX_DEPTH + 2)}x${"}".repeat(DOC_MATH_MAX_DEPTH + 2)}`);
  assert.equal(defaultDepth.ok, false);
  if (!defaultDepth.ok) assert.equal(defaultDepth.error.reason, "too_deep");
});

test("mermaid renders static flowchart SVG with escaped labels and no external or active content", () => {
  const source = [
    "graph TD;",
    "A[Inicio <b>] --> B{¿Listo?};",
    "B -->|sí| C[<script>alert(1)</script>];",
    "B -->|no| D[Espera];",
    'click C "javascript:alert(1)"',
  ].join("\n");
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  assert.equal(rendered.kind, "flowchart");
  assert.equal(rendered.nodeCount, 4);
  assert.equal(rendered.edgeCount, 3);
  assert.ok(rendered.html.startsWith("<svg "));
  assert.ok(rendered.html.includes('role="img"'));
  assert.ok(rendered.html.includes('aria-label="Mermaid diagram"'));
  assert.ok(rendered.html.includes("<title>Mermaid diagram</title>"));
  assert.ok(rendered.html.includes("Inicio &lt;b&gt;"));
  assert.ok(rendered.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(rendered.html.includes("¿Listo?"));
  assert.ok(rendered.html.includes("sí"));
  assert.ok(rendered.html.includes("<polygon"));
  noDangerousMarkup(rendered.html, "mermaid flowchart");

  const again = renderDocMermaid(source);
  assert.equal(again.ok, true);
  if (again.ok) assert.equal(again.html, rendered.html, "same source renders identical static svg");
});

test("mermaid supports sequence diagrams with participants, messages and notes", () => {
  const source = [
    "sequenceDiagram",
    "participant A as Alice",
    "participant B as Bob",
    "A->>B: Hola <script>x</script>",
    "B-->>A: Respuesta",
    "Note over A,B: Nota",
  ].join("\n");
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  assert.equal(rendered.kind, "sequence");
  assert.ok(rendered.html.includes("Alice"));
  assert.ok(rendered.html.includes("Bob"));
  assert.ok(rendered.html.includes("Hola &lt;script&gt;x&lt;/script&gt;"));
  assert.ok(rendered.html.includes("Respuesta"));
  assert.ok(rendered.html.includes("Nota"));
  assert.ok(rendered.html.includes("stroke-dasharray"));
  noDangerousMarkup(rendered.html, "mermaid sequence");
});

test("mermaid reports typed errors for syntax, unsupported content and limits", () => {
  const cases: Array<{ source: string; reason: string; options?: Record<string, number> }> = [
    { source: "", reason: "invalid_source" },
    { source: "pie title Nope", reason: "unsupported_diagram" },
    { source: "graph TD; A -->", reason: "syntax_error" },
    {
      source: "graph TD\nA --> B\nsubgraph S\nA --> B\nsubgraph T\nA --> B\nend\nend",
      reason: "too_deep",
      options: { maxDepth: 1 },
    },
    { source: "graph TD; A[1] --> B[2] --> C[3]", reason: "too_many_nodes", options: { maxNodes: 2 } },
    { source: "graph TD; A --> B --> C --> D", reason: "too_many_edges", options: { maxEdges: 2 } },
    { source: "graph TD; A[xxxxxxxxxx] --> B", reason: "label_too_long", options: { maxLabelChars: 4 } },
    { source: "graph TD; A --> B", reason: "too_long", options: { maxBytes: 4 } },
  ];
  for (const expected of cases) {
    const rendered = renderDocMermaid(expected.source, { ...expected.options });
    assert.equal(rendered.ok, false, `${expected.source} is refused`);
    if (!rendered.ok) {
      assert.equal(rendered.error.reason, expected.reason, expected.source);
      assert.equal(typeof rendered.error.line, "number");
      assert.equal(typeof rendered.error.column, "number");
      assert.ok(rendered.error.message.length > 0);
    }
  }
  const defaultNodes = renderDocMermaid(
    `graph TD\n${Array.from({ length: DOC_MERMAID_MAX_NODES + 1 }, (_, index) => `N${index}`).join("\n")}`,
  );
  assert.equal(defaultNodes.ok, false);
  if (!defaultNodes.ok) assert.equal(defaultNodes.error.reason, "too_many_nodes");
  const defaultEdges = renderDocMermaid(
    `graph TD; A --> B\n${Array.from({ length: DOC_MERMAID_MAX_EDGES + 1 }, () => "A --> B").join("\n")}`,
  );
  assert.equal(defaultEdges.ok, false);
  if (!defaultEdges.ok) assert.equal(defaultEdges.error.reason, "too_many_edges");
});

test("specialized hooks render through the shared reader, print and static html document", () => {
  const state = stateOf([
    { type: "heading", attrs: { nodeId: id(1), level: 1 }, content: [{ type: "text", text: "C7" }] },
    {
      type: "codeBlock",
      attrs: { nodeId: id(2), language: "ts" },
      content: [{ type: "text", text: CODE }],
    },
    { type: "mermaidBlock", attrs: { nodeId: id(3), source: "graph TD; A[Start] --> B[End]" } },
    { type: "mermaidBlock", attrs: { nodeId: id(4), source: "graph TD; A -->" } },
    { type: "mathBlock", attrs: { nodeId: id(5), source: "\\frac{a}{b}" } },
    { type: "mathBlock", attrs: { nodeId: id(6), source: "\\unknown{x}" } },
    {
      type: "paragraph",
      attrs: { nodeId: id(7) },
      content: [
        { type: "text", text: "Inline " },
        { type: "mathInline", attrs: { nodeId: id(8), source: "x^2" } },
        { type: "text", text: " and " },
        { type: "mathInline", attrs: { nodeId: id(9), source: "\\unknown<y>" } },
      ],
    },
  ]);
  const options = docSpecializedRenderOptions();
  const rendered = renderDocReading(state, { mode: "screen", ...options });
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  const html = rendered.value.html;
  assert.ok(html.includes('class="doc-tok-keyword"'));
  assert.ok(html.includes("&lt;tag&gt;&amp;"));
  assert.ok(html.includes('role="img"'));
  assert.ok(html.includes("<title>Mermaid diagram</title>"));
  assert.ok(html.includes("<math "));
  assert.ok(html.includes("<mfrac>"));
  assert.ok(html.includes('data-specialized-state="rendered"'));
  assert.ok(html.includes('data-specialized-state="error"'));
  assert.ok(html.includes('data-error-reason="unknown_command"'));
  assert.ok(html.includes('data-error-reason="syntax_error"'));
  assert.ok(html.includes("\\unknown&lt;y&gt;"));
  assert.ok(html.includes("\\unknown{x}"));
  noDangerousMarkup(html, "reader with specialized hooks");

  const print = renderDocReadingHtml(
    buildDocReadingModel(state).ok ? (buildDocReadingModel(state) as { ok: true; value: never }).value : ({} as never),
    { mode: "print", ...options },
  );
  assert.ok(print.includes("<math "));
  assert.ok(print.includes("<svg "));
  noDangerousMarkup(print, "print render");

  const documentHtml = renderDocHtmlDocument(state, { title: "C7", mode: "screen", ...options });
  assert.equal(documentHtml.ok, true);
  if (documentHtml.ok) {
    assert.ok(documentHtml.value.html.includes("<svg "));
    assert.ok(documentHtml.value.html.includes("<math "));
    noDangerousMarkup(documentHtml.value.html, "static html document");
  }
  const printHtml = renderDocumentHtmlForPrint({ document: state, title: "C7" });
  assert.equal(printHtml.ok, true);
  if (printHtml.ok) {
    assert.ok(printHtml.html.includes("<math "), "print path uses specialized math");
    assert.ok(printHtml.html.includes("<svg "), "print path uses specialized mermaid");
    noDangerousMarkup(printHtml.html, "document pdf html");
  }
});

test("specialized results expose typed errors and safe fallbacks for untrusted content", () => {
  const mermaid = renderDocSpecializedBlock({
    kind: "mermaidBlock",
    nodeId: id(10),
    source: "graph TD; A --> B<script>alert(1)</script>",
  });
  assert.equal(mermaid.ok, false);
  if (!mermaid.ok) {
    assert.equal(mermaid.error.kind, "mermaid");
    assert.equal(mermaid.error.reason, "syntax_error");
    assert.ok(mermaid.fallbackHtml.includes('data-specialized-state="error"'));
    assert.match(mermaid.fallbackHtml, /This diagram has an error on line 1, column [0-9]+\./);
    assert.equal(mermaid.fallbackHtml.includes("&lt;script&gt;"), false, "preview does not echo source");
    assert.equal(mermaid.fallbackHtml.includes("graph TD"), false, "preview does not echo the source block");
    assert.equal(mermaid.fallbackHtml.includes("Unexpected token"), false, "preview does not echo offending tokens");
    assert.equal(mermaid.fallbackHtml.includes("<pre"), false, "preview has no source block");
    noDangerousMarkup(mermaid.fallbackHtml, "mermaid fallback");
  }
  const math = renderDocSpecializedBlock({
    kind: "mathBlock",
    nodeId: id(11),
    source: "\\frac{1}",
  });
  assert.equal(math.ok, false);
  if (!math.ok) {
    assert.equal(math.error.kind, "math");
    assert.equal(math.error.reason, "missing_argument");
    assert.ok(math.fallbackHtml.includes("\\frac{1}"));
    noDangerousMarkup(math.fallbackHtml, "math fallback");
  }
  const inline = renderDocSpecializedInline({
    kind: "mathInline",
    nodeId: id(12),
    source: "<script>alert(1)</script>",
  });
  assert.equal(inline.ok, false);
  if (!inline.ok) {
    assert.equal(inline.error.kind, "math-inline");
    assert.ok(inline.fallbackHtml.includes("&lt;script&gt;"));
    noDangerousMarkup(inline.fallbackHtml, "inline math fallback");
  }
  const code = renderDocSpecializedBlock(
    { kind: "codeBlock", nodeId: id(13), language: "ts", text: "<script>x</script>" },
    { code: { maxBytes: 4 } },
  );
  assert.equal(code.ok, false);
  if (!code.ok) {
    assert.equal(code.error.kind, "code");
    assert.equal(code.error.reason, "too_long");
    assert.ok(code.fallbackHtml.includes("&lt;script&gt;"));
    noDangerousMarkup(code.fallbackHtml, "code fallback");
  }
});

test("math alttext encodes whitespace so benign on... text is not mistaken for an event handler", () => {
  for (const source of ["\\text{ online=up} + \\frac{a}{b}", "\\text{ a\tonerror=y}"]) {
    const rendered = renderDocMath(source, { display: "block" });
    assert.equal(rendered.ok, true);
    if (!rendered.ok) continue;
    const alttext = /alttext="([^"]*)"/.exec(rendered.html)?.[1] ?? "";
    assert.ok(alttext.length > 0);
    assert.equal(/\son[a-z]+\s*=/i.test(alttext), false, `${source} alttext keeps no raw on*= pattern`);
    assert.ok(alttext.includes("&#32;") || alttext.includes("&#9;"));
    noDangerousMarkup(rendered.html, "math alttext");
  }
  const handler = renderDocMath("\\text{x}\\end", {});
  assert.equal(handler.ok, false);
});

test("inline math source edits diff into a syncable set_attrs operation", () => {
  const inlineState = (source: string) =>
    stateOf([
      {
        type: "paragraph",
        attrs: { nodeId: id(20) },
        content: [
          { type: "text", text: "Inline " },
          { type: "mathInline", attrs: { nodeId: id(21), source } },
        ],
      },
    ]);
  const diff = diffDocStates(inlineState("x^2"), inlineState("a_1 + b^2"), { tabId: "main" });
  assert.equal(diff.ok, true);
  if (diff.ok) {
    assert.equal(diff.operations.length, 1);
    const operation = diff.operations[0];
    assert.equal(operation?.op, "set_attrs");
    if (operation?.op === "set_attrs") {
      assert.ok("nodeId" in operation.node);
      if ("nodeId" in operation.node) assert.equal(operation.node.nodeId, id(21));
      assert.equal(operation.attrs.source, "a_1 + b^2");
    }
  }
});

test("mermaid frontmatter errors keep original line/column and preview never echoes source", () => {
  const malformed = renderDocMermaid("---\ntitle: Broken\ngraph TD\nA-->B");
  assert.equal(malformed.ok, false);
  if (!malformed.ok) {
    assert.equal(malformed.error.reason, "syntax_error");
    assert.ok(malformed.error.line >= 3);
    assert.ok(malformed.error.column >= 1);
  }
  const badTerm = renderDocMermaid("graph TD\nA --> %");
  assert.equal(badTerm.ok, false);
  if (!badTerm.ok) {
    assert.equal(badTerm.error.reason, "syntax_error");
    assert.equal(badTerm.error.line, 2);
    assert.ok(badTerm.error.column >= 1);
  }
  const reportedPreview = renderDocSpecializedBlock({
    kind: "mermaidBlock",
    nodeId: id(15),
    source: "---\ntitle: Bad <script>x</script>\n---\ngraph TB\nA -->",
  });
  assert.equal(reportedPreview.ok, false);
  if (!reportedPreview.ok) {
    assert.equal(reportedPreview.error.kind, "mermaid");
    assert.equal(reportedPreview.error.line, 5);
    assert.ok((reportedPreview.error.column ?? 0) >= 1);
    assert.equal(reportedPreview.fallbackHtml.includes("Bad"), false);
    assert.equal(reportedPreview.fallbackHtml.includes("<script"), false);
    assert.equal(reportedPreview.fallbackHtml.includes("A -->"), false);
    assert.ok(reportedPreview.fallbackHtml.includes('role="alert"'));
    noDangerousMarkup(reportedPreview.fallbackHtml, "shared mermaid preview fallback");
  }
  const bounded = renderDocMermaid("graph TD\nA & B --> C & D\nE-->F", { maxEdges: 4 });
  assert.equal(bounded.ok, false);
  if (!bounded.ok) assert.equal(bounded.error.reason, "too_many_edges");
  const dotted = renderDocMermaid("graph TD\nA -.-> B\nA -.- C\nA===D");
  assert.equal(dotted.ok, true);
  if (dotted.ok) {
    assert.ok(dotted.html.includes('data-dashed="true"'));
    assert.ok(dotted.html.includes('data-directed="false"'));
    assert.ok(dotted.html.includes('data-thick="true"'));
    noDangerousMarkup(dotted.html, "mermaid dotted and thick links");
  }
});
