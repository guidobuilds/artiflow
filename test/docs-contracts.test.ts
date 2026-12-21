import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DOC_LIMITS, validateDocState } from "@artiflow/domain/doc";
import { renderDocPlainText } from "@artiflow/domain/doc-export";
import { projectMarkdown } from "@artiflow/domain/doc-markdown";
import {
  DOC_FORMULA_AGGREGATES,
  DOC_FORMULA_MAX_DEPTH,
  DOC_FORMULA_MAX_LENGTH,
  DOC_FORMULA_MAX_TOKENS,
  DOC_FORMULA_SCALARS,
} from "@artiflow/domain/doc-formula";
import { DOC_MATH_MAX_BYTES } from "@artiflow/domain/doc-math";
import {
  DOC_MERMAID_MAX_BYTES,
  DOC_MERMAID_MAX_EDGES,
  DOC_MERMAID_MAX_DEPTH,
  DOC_MERMAID_MAX_NODES,
} from "@artiflow/domain/doc-mermaid";
import { DOC_SUGGESTION_GROUP_BYS, normalizeDocSuggestionOperations } from "@artiflow/domain/doc-suggestions";
import {
  DEFERRED_IMPORT_EXTENSIONS,
  DOCUMENT_IMPORT_FORMATS,
  DOCUMENT_IMPORT_MAX_BYTES,
  DOCUMENT_IMPORT_MAX_COLUMNS,
  DOCUMENT_IMPORT_MAX_ROWS,
  importDocument,
} from "@artiflow/domain/document-import";
import { documentExportFormatSchema } from "@artiflow/contracts/document";
import {
  docApplyInput,
  docDecideInput,
  docReadInput,
  docSuggestInput,
  docSuggestionsInput,
} from "../packages/mcp-server/src/doc-tools.ts";
import { toolDefinitions } from "../plugins/opencode/src/tool-definitions.ts";
import { buildOpenApiDocument } from "../apps/api/src/routes/v1/openapi.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const fencedBlocks = (text: string): Map<string, string> => {
  const lines = text.split("\n");
  const blocks = new Map<string, string>();
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(`{3,})([A-Za-z0-9_-]*)\s+title="([^"]+)"\s*$/.exec(lines[index] ?? "");
    if (match === null) continue;
    const fence = match[1] as string;
    const title = match[3] as string;
    const body: string[] = [];
    let cursor = index + 1;
    while (cursor < lines.length && lines[cursor] !== fence) {
      body.push(lines[cursor] as string);
      cursor += 1;
    }
    assert.equal(cursor < lines.length, true, `fenced block ${title} is closed`);
    blocks.set(title, body.join("\n"));
    index = cursor;
  }
  return blocks;
};

const jsonBlock = (blocks: Map<string, string>, title: string): Record<string, unknown> => {
  const body = blocks.get(title);
  assert.ok(body !== undefined, `missing fenced block titled ${title}`);
  return JSON.parse(body) as Record<string, unknown>;
};

test("the Docs MCP examples parse against the declared tool schemas", () => {
  const blocks = fencedBlocks(read("../apps/web/src/content/docs/docs/api/mcp-tools.md"));
  const readExample = jsonBlock(blocks, "document_read");
  assert.equal(docReadInput.safeParse(readExample).success, true);
  assert.equal(readExample.mode, "nodes");
  assert.equal(readExample.section, "Budget");

  const applyExample = jsonBlock(blocks, "document_apply");
  const applyParsed = docApplyInput.safeParse(applyExample);
  assert.equal(applyParsed.success, true, JSON.stringify(applyParsed.error?.issues));
  assert.ok(Array.isArray(applyExample.ops) && applyExample.ops.length >= 2);
  assert.equal(applyExample.idempotencyKey, "release-notes-doc2-1");

  const suggestExample = jsonBlock(blocks, "document_suggest");
  const suggestParsed = docSuggestInput.safeParse(suggestExample);
  assert.equal(suggestParsed.success, true, JSON.stringify(suggestParsed.error?.issues));
  assert.equal(suggestExample.intervention, "budget-review-1");
  const state = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: "n_00000000000000000000000000000002" },
          content: [{ type: "text", text: "Original" }],
        },
      ],
    },
  });
  assert.equal(state.ok, true);
  if (!state.ok) return;
  const normalized = normalizeDocSuggestionOperations({
    state: state.value,
    tabId: "main",
    ops: suggestExample.ops as unknown[],
  });
  assert.equal(normalized.ok, true, JSON.stringify(normalized));
  if (normalized.ok) assert.equal(normalized.value.category, "text");

  const decideExample = jsonBlock(blocks, "document_decide");
  const decideParsed = docDecideInput.safeParse(decideExample);
  assert.equal(decideParsed.success, true, JSON.stringify(decideParsed.error?.issues));
  assert.equal(decideExample.verdict, "accept");
  assert.equal(typeof decideExample.groupKey, "string");

  const listExample = { artifactId: suggestExample.artifactId, tabId: "main", status: "open", groupBy: "intervention" };
  assert.equal(docSuggestionsInput.safeParse(listExample).success, true);
});

test("the exchange examples in the export guide import into real drafts", () => {
  const guide = read("../apps/web/src/content/docs/docs/guides/export.md");
  const blocks = fencedBlocks(guide);
  const markdown = blocks.get("exchange-markdown");
  const csv = blocks.get("exchange-csv");
  const html = blocks.get("exchange-html");
  assert.ok(markdown && csv && html, "the three exchange examples exist");

  const markdownImport = importDocument({ filename: "propuesta.md", text: markdown });
  assert.equal(markdownImport.ok, true, markdownImport.ok ? "" : JSON.stringify(markdownImport.error));
  if (markdownImport.ok) {
    const types: readonly string[] = markdownImport.value.state.doc.content.map((node) => node.type);
    const expectedTypes: readonly string[] = [
      "heading",
      "callout",
      "toggle",
      "table",
      "taskList",
      "mermaidBlock",
      "mathBlock",
    ];
    for (const expected of expectedTypes)
      assert.ok(types.includes(expected), `Markdown example converts to ${expected}`);
    const projection = projectMarkdown(markdownImport.value.state);
    assert.match(projection.markdown, /> \[!INFO\] Vigencia/);
    assert.match(projection.markdown, /> \[!TOGGLE\+\] Alcance/);
    assert.match(projection.markdown, /```mermaid/);
    assert.match(projection.markdown, /```math/);
    assert.ok(projection.losses.some((loss) => loss.kind === "math_block"));
    const reimport = importDocument({ filename: "propuesta.md", text: projection.markdown });
    assert.equal(reimport.ok, true, "Markdown projection imports back");
  }

  const csvImport = importDocument({ filename: "presupuesto.csv", text: csv });
  assert.equal(csvImport.ok, true, csvImport.ok ? "" : JSON.stringify(csvImport.error));
  if (csvImport.ok) {
    const table = csvImport.value.state.doc.content.find((node) => node.type === "table");
    assert.ok(table && table.type === "table");
    assert.deepEqual(
      table.attrs.columns.map((column) => column.label),
      ["Concepto", "Cantidad", "Precio"],
    );
    const text = renderDocPlainText(csvImport.value.state);
    assert.ok(text.includes("Licencias | 5 | 100"));
    assert.ok(text.includes("Soporte | 2 | 250"));
  }

  const htmlImport = importDocument({ filename: "resumen.html", text: html });
  assert.equal(htmlImport.ok, true, htmlImport.ok ? "" : JSON.stringify(htmlImport.error));
  if (htmlImport.ok) {
    const text = renderDocPlainText(htmlImport.value.state);
    assert.ok(text.includes("Resumen"));
    assert.ok(text.includes("condiciones"));
    assert.ok(text.includes("enlace (https://example.com/propuesta)"));
    for (const dropped of ["alert(1)", "onclick", "remote.example"])
      assert.equal(text.includes(dropped), false, `HTML import drops ${dropped}`);
    assert.ok(text.includes("Logo"));
  }

  const importExtension: Record<string, string> = { markdown: "md", text: "txt", html: "html", csv: "csv" };
  for (const format of DOCUMENT_IMPORT_FORMATS) assert.ok(guide.includes(`.${importExtension[format]}`));
  assert.ok(
    guide.includes(DOCUMENT_IMPORT_MAX_BYTES / (1024 * 1024) === 1 ? "1 MiB" : String(DOCUMENT_IMPORT_MAX_BYTES)),
  );
  assert.ok(guide.includes(String(DOCUMENT_IMPORT_MAX_ROWS)));
  assert.ok(guide.includes(String(DOCUMENT_IMPORT_MAX_COLUMNS)));
  for (const extension of DEFERRED_IMPORT_EXTENSIONS)
    assert.ok(new RegExp(`\\b${extension}\\b`, "i").test(guide), `guide names deferred extension ${extension}`);
  for (const format of documentExportFormatSchema.options)
    assert.ok(new RegExp(format, "i").test(guide), `guide names export format ${format}`);
});

test("the Docs page and guides match the domain constants they describe", () => {
  const docs = read("../apps/web/src/content/docs/docs/artifacts/docs.md");
  const markdown = read("../apps/web/src/content/docs/docs/artifacts/markdown.md");
  const mcp = read("../apps/web/src/content/docs/docs/api/mcp-tools.md");
  const http = read("../apps/web/src/content/docs/docs/api/http-api.mdx");
  const connectMcp = read("../apps/web/src/content/docs/docs/connect/mcp.md");
  const connectOpencode = read("../apps/web/src/content/docs/docs/connect/opencode.md");
  const suggestions = read("../apps/web/src/content/docs/docs/guides/suggestions.md");

  for (const name of [...DOC_FORMULA_AGGREGATES, ...DOC_FORMULA_SCALARS])
    assert.ok(docs.includes(name), `Docs page names formula function ${name}`);
  assert.ok(docs.includes(String(DOC_FORMULA_MAX_LENGTH)));
  assert.ok(docs.includes(String(DOC_FORMULA_MAX_TOKENS)));
  assert.ok(docs.includes(String(DOC_FORMULA_MAX_DEPTH)));
  assert.ok(docs.includes(String(DOC_MERMAID_MAX_BYTES).replace(/\B(?=(\d{3})+(?!\d))/g, ",")));
  assert.ok(docs.includes(String(DOC_MERMAID_MAX_NODES)));
  assert.ok(docs.includes(String(DOC_MERMAID_MAX_EDGES)));
  assert.ok(docs.includes(String(DOC_MERMAID_MAX_DEPTH)));
  assert.ok(docs.includes(String(DOC_MATH_MAX_BYTES).replace(/\B(?=(\d{3})+(?!\d))/g, ",")));
  assert.match(docs, /PNG, JPEG, WebP or GIF/);
  assert.match(docs, /1 to 8,192 pixels/);
  assert.match(docs, /32 to 8,192/);
  assert.ok(docs.includes(String(DOC_LIMITS.maxImageWidth).replace(/\B(?=(\d{3})+(?!\d))/g, ",")));
  const imageState = (width: number) => ({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "image",
          attrs: {
            nodeId: "n_00000000000000000000000000000001",
            kind: "asset",
            sha256: "a".repeat(64),
            alt: "Alt",
            caption: null,
            width,
            alignment: null,
          },
        },
      ],
    },
  });
  for (const width of [1, 32, DOC_LIMITS.maxImageWidth])
    assert.equal(validateDocState(imageState(width)).ok, true, `width ${width} is valid`);
  for (const width of [0, DOC_LIMITS.maxImageWidth + 1])
    assert.equal(validateDocState(imageState(width)).ok, false, `width ${width} is refused`);
  for (const kind of ["flowchart", "sequenceDiagram"]) assert.ok(docs.includes(kind));
  for (const target of ["text", "line", "cell", "image", "block"])
    assert.ok(mcp.includes(`\`${target}\``), `MCP reference names doc target ${target}`);

  assert.match(markdown, /Docs/);
  assert.match(markdown, /Legacy Doc/);
  assert.match(markdown, /Markdown/);
  assert.match(docs, /format 2/);
  assert.match(docs, /Legacy Doc/);
  assert.match(docs, /Markdown/);

  for (const endpoint of [
    "doc/read",
    "doc/apply",
    "doc/history",
    "doc/versions",
    "doc/restore",
    "doc/suggestions",
  ])
    assert.ok(http.includes(endpoint), `HTTP API docs mention ${endpoint}`);
  for (const grouping of DOC_SUGGESTION_GROUP_BYS) {
    assert.ok(mcp.includes(grouping), `MCP reference names suggestion grouping ${grouping}`);
    const label = `${grouping.charAt(0).toUpperCase()}${grouping.slice(1)}`;
    assert.ok(suggestions.includes(label), `suggestions guide names grouping ${label}`);
  }

  assert.equal(mcp.includes("Input `{ artifactId, anchor, quotedText, body }`"), false);
  assert.equal(/(?<!doc__)quote_required/.test(mcp), false, "mcp-tools names only the real quote refusal");
  assert.ok(mcp.includes("doc__quote_required"));
  assert.equal(connectMcp.includes("It has **no** tool to list, search, share, publish or delete"), false);
  assert.ok(connectMcp.includes("`doc`"));
  assert.ok(connectOpencode.includes("artiflow_document_read"));
  assert.ok(connectOpencode.includes("artiflow_document_apply"));
  for (const definition of toolDefinitions)
    assert.ok(
      connectOpencode.includes(`artiflow_${definition.name}`),
      `OpenCode guide names artiflow_${definition.name}`,
    );
  for (const tool of ["artiflow_howto", "artiflow_viewer_url"])
    assert.ok(connectOpencode.includes(tool), `OpenCode guide names ${tool}`);
  const pluginReadme = read("../plugins/opencode/README.md");
  for (const tool of ["artiflow_document_read", "artiflow_document_apply"])
    assert.ok(pluginReadme.includes(tool), `plugin README names ${tool}`);
  for (const skill of ["creating-artifacts", "using-artiflow"]) {
    const pluginSkill = read(`../plugins/opencode/skills/${skill}/SKILL.md`);
    assert.ok(pluginSkill.includes("artiflow_document_read"));
    assert.ok(pluginSkill.includes("artiflow_document_apply"));
    assert.equal(/history and suggestion tools/.test(pluginSkill), false, `${skill} does not promise history tools`);
    assert.equal(/document_history|document_suggest/.test(pluginSkill), false);
  }
});

test("the OpenAPI contract accepts the format 2 document wire shape and documents doc routes", () => {
  const document = buildOpenApiDocument() as {
    components?: { schemas?: Record<string, unknown> };
    paths?: Record<string, Record<string, { operationId?: string; description?: string }>>;
  };
  const artifactDocument = document.components?.schemas?.ArtifactDocument as
    { anyOf?: Record<string, unknown>[] } | undefined;
  assert.ok(artifactDocument?.anyOf, "ArtifactDocument is a union");
  const variants = artifactDocument.anyOf as {
    properties?: Record<string, { const?: unknown }>;
    required?: string[];
  }[];
  const legacy = variants.find((variant) => variant.properties?.text !== undefined);
  const docs = variants.find((variant) => variant.properties?.formatVersion?.const === 2);
  const html = variants.find((variant) => variant.properties?.html !== undefined);
  assert.ok(legacy, "the legacy Markdown document shape is declared");
  assert.ok(docs, "the format 2 document shape is declared");
  assert.ok(html, "the HTML document shape is declared");
  assert.ok(docs?.properties?.doc !== undefined);
  assert.ok(docs?.required?.includes("doc"));
  assert.ok(docs?.required?.includes("formatVersion"));
  assert.match(document.paths?.["/artifacts/{artifactId}"]?.["get"]?.operationId ?? "", /getArtifact/);
  for (const path of [
    "/artifacts/{artifactId}/document/read",
    "/artifacts/{artifactId}/document/apply",
    "/artifacts/{artifactId}/document/history",
    "/artifacts/{artifactId}/document/versions",
    "/artifacts/{artifactId}/document/restore",
    "/artifacts/{artifactId}/document/suggestions",
    "/artifacts/{artifactId}/document/suggestions/decide",
    "/artifacts/{artifactId}/document/suggestions/{suggestionId}/decide",
  ])
    assert.ok(document.paths?.[path], `OpenAPI declares ${path}`);
});
