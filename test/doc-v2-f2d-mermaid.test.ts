import assert from "node:assert/strict";
import { test } from "node:test";

import type { DocV2State } from "@artiflow/domain/doc-v2";
import {
  buildDocV2ReadingModel,
  renderDocV2HtmlDocument,
  renderDocV2Reading,
  renderDocV2ReadingHtml,
} from "@artiflow/domain/doc-v2-render";
import { renderDocV2Mermaid } from "@artiflow/domain/doc-v2-mermaid";
import { docV2SpecializedRenderOptions, renderDocV2SpecializedBlock } from "@artiflow/domain/doc-v2-specialized";
import { renderDocumentHtmlForPrint } from "../apps/api/src/adapters/print/document-pdf.ts";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const stateOf = (content: unknown[]) =>
  ({
    formatVersion: 2 as const,
    kind: "doc" as const,
    doc: { type: "doc" as const, attrs: { schemaVersion: 1 as const }, content },
  }) as unknown as DocV2State;

test("mermaid accepts compact valid arrows in editor, public and print rendering while keeping real errors", () => {
  for (const source of [
    "graph TD; A-->B",
    "flowchart LR\nA-->B\nB-->C",
    "graph TD; my-node-->other",
    "graph TD; A---B",
    "graph TD; A-.->B",
    "graph TD; A==>B",
  ]) {
    const rendered = renderDocV2Mermaid(source);
    assert.equal(rendered.ok, true, `${source} renders`);
    if (rendered.ok) assert.ok(rendered.nodeCount >= 2, `${source} keeps nodes`);
  }
  const compact = renderDocV2Mermaid("graph TD; A[Inicio]-->B[Fin]");
  assert.equal(compact.ok, true);
  if (compact.ok) {
    assert.equal(compact.nodeCount, 2);
    assert.equal(compact.edgeCount, 1);
    assert.ok(compact.html.includes("Inicio"));
    assert.ok(compact.html.includes("Fin"));
    assert.ok(compact.html.includes("<polygon"));
  }
  const invalid = renderDocV2Mermaid("graph TD; A-->");
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.error.reason, "syntax_error");
  const limited = renderDocV2Mermaid("graph TD; A-->B-->C", { maxEdges: 1 });
  assert.equal(limited.ok, false);
  if (!limited.ok) assert.equal(limited.error.reason, "too_many_edges");

  const state = stateOf([
    { type: "heading", attrs: { nodeId: id(1), level: 1 }, content: [{ type: "text", text: "F2d" }] },
    { type: "mermaidBlock", attrs: { nodeId: id(2), source: "graph TD; A-->B" } },
    { type: "mermaidBlock", attrs: { nodeId: id(3), source: "graph TD; A-->" } },
  ]);
  const options = docV2SpecializedRenderOptions();
  const reader = renderDocV2Reading(state, { mode: "screen", ...options });
  assert.equal(reader.ok, true);
  if (!reader.ok) return;
  assert.ok(reader.value.html.includes("<svg "), "editor reader renders the compact arrow");
  assert.ok(reader.value.html.includes('data-specialized-state="rendered"'));
  assert.ok(reader.value.html.includes('data-error-reason="syntax_error"'), "real syntax errors stay visible");
  const publicHtml = renderDocV2HtmlDocument(state, { title: "F2d", mode: "screen", ...options });
  assert.equal(publicHtml.ok, true);
  if (publicHtml.ok) assert.ok(publicHtml.value.html.includes("<svg "), "static public html renders compact arrow");
  const model = buildDocV2ReadingModel(state);
  assert.equal(model.ok, true);
  if (!model.ok) return;
  const printHtml = renderDocV2ReadingHtml(model.value, { mode: "print", ...options });
  assert.ok(printHtml.includes("<svg "), "print rendering accepts the compact arrow");
  const pdfHtml = renderDocumentHtmlForPrint({ document: state, title: "F2d" });
  assert.equal(pdfHtml.ok, true);
  if (pdfHtml.ok) assert.ok(pdfHtml.html.includes("<svg "), "pdf html accepts the compact arrow");
  const specialized = renderDocV2SpecializedBlock({ kind: "mermaidBlock", nodeId: id(2), source: "graph TD; A-->B" });
  assert.equal(specialized.ok, true);
});
