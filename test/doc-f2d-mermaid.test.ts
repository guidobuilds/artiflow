import assert from "node:assert/strict";
import { test } from "node:test";

import type { DocState } from "@artiflow/domain/doc";
import {
  buildDocReadingModel,
  renderDocHtmlDocument,
  renderDocReading,
  renderDocReadingHtml,
} from "@artiflow/domain/doc-render";
import { renderDocMermaid } from "@artiflow/domain/doc-mermaid";
import { docSpecializedRenderOptions, renderDocSpecializedBlock } from "@artiflow/domain/doc-specialized";
import { renderDocumentHtmlForPrint } from "../apps/api/src/adapters/print/document-pdf.ts";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const stateOf = (content: unknown[]) =>
  ({
    formatVersion: 2 as const,
    kind: "doc" as const,
    doc: { type: "doc" as const, attrs: { schemaVersion: 1 as const }, content },
  }) as unknown as DocState;

test("mermaid accepts compact valid arrows in editor, public and print rendering while keeping real errors", () => {
  for (const source of [
    "graph TD; A-->B",
    "flowchart LR\nA-->B\nB-->C",
    "graph TD; my-node-->other",
    "graph TD; A---B",
    "graph TD; A-.->B",
    "graph TD; A==>B",
  ]) {
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, true, `${source} renders`);
    if (rendered.ok) assert.ok(rendered.nodeCount >= 2, `${source} keeps nodes`);
  }
  const compact = renderDocMermaid("graph TD; A[Inicio]-->B[Fin]");
  assert.equal(compact.ok, true);
  if (compact.ok) {
    assert.equal(compact.nodeCount, 2);
    assert.equal(compact.edgeCount, 1);
    assert.ok(compact.html.includes("Inicio"));
    assert.ok(compact.html.includes("Fin"));
    assert.ok(compact.html.includes("<polygon"));
  }
  const invalid = renderDocMermaid("graph TD; A-->");
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.error.reason, "syntax_error");
  const limited = renderDocMermaid("graph TD; A-->B-->C", { maxEdges: 1 });
  assert.equal(limited.ok, false);
  if (!limited.ok) assert.equal(limited.error.reason, "too_many_edges");

  const state = stateOf([
    { type: "heading", attrs: { nodeId: id(1), level: 1 }, content: [{ type: "text", text: "F2d" }] },
    { type: "mermaidBlock", attrs: { nodeId: id(2), source: "graph TD; A-->B" } },
    { type: "mermaidBlock", attrs: { nodeId: id(3), source: "graph TD; A-->" } },
  ]);
  const options = docSpecializedRenderOptions();
  const reader = renderDocReading(state, { mode: "screen", ...options });
  assert.equal(reader.ok, true);
  if (!reader.ok) return;
  assert.ok(reader.value.html.includes("<svg "), "editor reader renders the compact arrow");
  assert.ok(reader.value.html.includes('data-specialized-state="rendered"'));
  assert.ok(reader.value.html.includes('data-error-reason="syntax_error"'), "real syntax errors stay visible");
  const publicHtml = renderDocHtmlDocument(state, { title: "F2d", mode: "screen", ...options });
  assert.equal(publicHtml.ok, true);
  if (publicHtml.ok) assert.ok(publicHtml.value.html.includes("<svg "), "static public html renders compact arrow");
  const model = buildDocReadingModel(state);
  assert.equal(model.ok, true);
  if (!model.ok) return;
  const printHtml = renderDocReadingHtml(model.value, { mode: "print", ...options });
  assert.ok(printHtml.includes("<svg "), "print rendering accepts the compact arrow");
  const pdfHtml = renderDocumentHtmlForPrint({ document: state, title: "F2d" });
  assert.equal(pdfHtml.ok, true);
  if (pdfHtml.ok) assert.ok(pdfHtml.html.includes("<svg "), "pdf html accepts the compact arrow");
  const specialized = renderDocSpecializedBlock({ kind: "mermaidBlock", nodeId: id(2), source: "graph TD; A-->B" });
  assert.equal(specialized.ok, true);
});

const REPORTED_MERMAID_SOURCE = [
  "---",
  "title: Mint (Scaled)",
  "---",
  "graph TB",
  "Client --> DNS & CDN & lb[Load Balancer]",
  "lb --> web[Web Server]",
  "subgraph api",
  "web --> accounts[Accounts API] & read[Read API]",
  "memoryCache[Memory Cache]",
  "end",
  "",
  "accounts --> queue[Queue] --> tes",
  "",
  "",
  "subgraph storage",
  "dbPrimary[(SQL Write Primary)] -.- dbReplica[(SQL Read Replicas)]",
  "objectStore[(Object Store)]",
  "end",
  "",
  "subgraph services",
  "tes[Transaction Extraction Service] --> category[Category Service] & budget[Budget Service] & notif[Notification Service]",
  "end",
  "",
  "tes --> objectStore",
  "CDN --> objectStore",
  "tes --> dbPrimary",
  "accounts --> dbPrimary & dbReplica",
  "read --> dbReplica & memoryCache[Memory Cache]",
].join("\n");

const groupRectOf = (html: string, groupId: string) => {
  const pattern = new RegExp(
    `<g class="doc-mermaid-group" data-group-id="${groupId}"[^>]*><rect[^>]* x="([0-9.]+)" y="([0-9.]+)" width="([0-9.]+)" height="([0-9.]+)"`,
  );
  const match = pattern.exec(html);
  assert.ok(match, `group ${groupId} has a boundary rectangle`);
  return match.slice(1, 5).map(Number) as [number, number, number, number];
};

const nodeBoxOf = (html: string, nodeId: string) => {
  const pattern = new RegExp(`<g class="doc-mermaid-node" data-node-id="${nodeId}"[^>]*>`);
  const tag = pattern.exec(html)?.[0];
  assert.ok(tag, `node ${nodeId} exists`);
  const attr = (name: string): number => {
    const value = new RegExp(`data-${name}="([0-9.]+)"`).exec(tag)?.[1];
    assert.ok(value !== undefined, `node ${nodeId} exposes data-${name}`);
    return Number(value);
  };
  return { x: attr("x"), y: attr("y"), width: attr("width"), height: attr("height"), tag };
};

test("reported Mint (Scaled) flowchart renders title, groups, cylinders and every edge", () => {
  const rendered = renderDocMermaid(REPORTED_MERMAID_SOURCE);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assert.equal(rendered.kind, "flowchart");
  assert.equal(rendered.nodeCount, 16);
  assert.equal(rendered.edgeCount, 19);
  assert.ok(rendered.html.startsWith("<svg "));
  assert.ok(rendered.html.includes('role="img"'));
  assert.ok(rendered.html.includes('class="doc-mermaid-title"'));
  assert.ok(rendered.html.includes(">Mint (Scaled)</text>"), "visible diagram title is rendered");
  assert.ok(rendered.html.includes("Transaction Extraction Service"), "node labels stay available in full");

  const nodeIds = [
    "Client",
    "DNS",
    "CDN",
    "lb",
    "web",
    "accounts",
    "read",
    "memoryCache",
    "queue",
    "tes",
    "dbPrimary",
    "dbReplica",
    "objectStore",
    "category",
    "budget",
    "notif",
  ];
  for (const nodeId of nodeIds) nodeBoxOf(rendered.html, nodeId);

  const expectedGroups: Record<string, string[]> = {
    api: ["web", "accounts", "read", "memoryCache"],
    storage: ["dbPrimary", "dbReplica", "objectStore"],
    services: ["tes", "category", "budget", "notif"],
  };
  for (const [groupId, members] of Object.entries(expectedGroups)) {
    assert.ok(rendered.html.includes(`data-group-label="${groupId}"`), `${groupId} label is present`);
    const rect = groupRectOf(rendered.html, groupId);
    const [gx, gy, gw, gh] = rect;
    for (const member of members) {
      const node = nodeBoxOf(rendered.html, member);
      assert.ok(node.x >= gx, `${member} starts inside ${groupId}`);
      assert.ok(node.y >= gy, `${member} sits below the ${groupId} label strip`);
      assert.ok(node.x + node.width <= gx + gw, `${member} ends inside ${groupId}`);
      assert.ok(node.y + node.height <= gy + gh, `${member} sits inside ${groupId}`);
    }
    for (const other of nodeIds.filter((nodeId) => !members.includes(nodeId))) {
      assert.equal(
        other === "Client" ? rendered.html.includes(`data-group-id="${groupId}" data-node-id="${other}"`) : false,
        false,
      );
    }
  }

  const cylinder = nodeBoxOf(rendered.html, "dbPrimary");
  assert.ok(cylinder.tag.includes('data-shape="cylinder"'), "[(...)] node is a cylinder");
  const cylinderMarkup =
    /<g class="doc-mermaid-node" data-node-id="dbPrimary"[^>]*>(.*?)<\/g>/.exec(rendered.html)?.[1] ?? "";
  assert.ok(cylinderMarkup.includes("<path "), "cylinder renders a curved body path");
  assert.ok(cylinderMarkup.includes("<ellipse "), "cylinder renders an elliptical cap");
  assert.equal(cylinderMarkup.includes("<rect "), false, "cylinder does not fall back to a rectangle");

  const edges = [
    ...rendered.html.matchAll(
      /<g class="doc-mermaid-edge" data-from="([^"]+)" data-to="([^"]+)" data-directed="(true|false)" data-dashed="(true|false)"[^>]*>(.*?)<\/g>/gs,
    ),
  ].map((match) => ({
    from: match[1] ?? "",
    to: match[2] ?? "",
    directed: match[3] === "true",
    dashed: match[4] === "true",
    body: match[5] ?? "",
  }));
  assert.equal(edges.length, 19, "all expanded edges are rendered");
  const expectedEdges: Array<[string, string, boolean, boolean]> = [
    ["Client", "DNS", true, false],
    ["Client", "CDN", true, false],
    ["Client", "lb", true, false],
    ["lb", "web", true, false],
    ["web", "accounts", true, false],
    ["web", "read", true, false],
    ["accounts", "queue", true, false],
    ["queue", "tes", true, false],
    ["dbPrimary", "dbReplica", false, true],
    ["tes", "category", true, false],
    ["tes", "budget", true, false],
    ["tes", "notif", true, false],
    ["tes", "objectStore", true, false],
    ["CDN", "objectStore", true, false],
    ["tes", "dbPrimary", true, false],
    ["accounts", "dbPrimary", true, false],
    ["accounts", "dbReplica", true, false],
    ["read", "dbReplica", true, false],
    ["read", "memoryCache", true, false],
  ];
  for (const [from, to, directed, dashed] of expectedEdges) {
    const edge = edges.find((entry) => entry.from === from && entry.to === to);
    assert.ok(edge !== undefined, `edge ${from} -> ${to} is rendered`);
    assert.equal(edge.directed, directed, `edge ${from} -> ${to} direction`);
    assert.equal(edge.dashed, dashed, `edge ${from} -> ${to} line style`);
    if (from === "dbPrimary" && to === "dbReplica") {
      assert.equal(edge.body.includes("<polygon"), false, "dotted SQL link is undirected");
      assert.ok(edge.body.includes('stroke-dasharray="6 4"'));
    } else {
      assert.ok(edge.body.includes("<polygon"), `edge ${from} -> ${to} has an arrow head`);
    }
  }
  assert.equal(edges.filter((edge) => edge.from === "Client").length, 3, "Client branches three ways");
  assert.equal(edges.filter((edge) => edge.from === "tes").length, 5, "services hub keeps all five directed edges");
  assert.equal(edges.filter((edge) => edge.from === "accounts").length, 3, "accounts fan-out is complete");
  assert.equal(edges.filter((edge) => edge.from === "read").length, 2, "read fan-out is complete");

  const titleMatch =
    /<g class="doc-mermaid-title"[^>]*><text[^>]* x="([0-9.]+)" y="([0-9.]+)"[^>]*>Mint \(Scaled\)<\/text><\/g>/.exec(
      rendered.html,
    );
  assert.ok(titleMatch, "title has a reserved visible band");
  const viewBox = /viewBox="0 0 ([0-9]+) ([0-9]+)"/.exec(rendered.html);
  assert.ok(viewBox, "svg declares a bounded viewBox");
  const width = Number(viewBox[1]);
  const height = Number(viewBox[2]);
  for (const nodeId of nodeIds) {
    const box = nodeBoxOf(rendered.html, nodeId);
    assert.ok(
      box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
      `${nodeId} is not clipped`,
    );
  }
  for (const groupId of Object.keys(expectedGroups)) {
    const [gx, gy, gw, gh] = groupRectOf(rendered.html, groupId);
    assert.ok(gx >= 0 && gy >= 0 && gx + gw <= width && gy + gh <= height, `${groupId} is not clipped`);
  }
  assert.equal(/<script\b/i.test(rendered.html), false);
  assert.equal(/<foreignObject\b/i.test(rendered.html), false);
});

test("frontmatter bounds, escaping and original line/column offsets stay safe", () => {
  const malformed = renderDocMermaid("---\ntitle: Missing Close\ngraph TD\nA-->B");
  assert.equal(malformed.ok, false);
  if (!malformed.ok) {
    assert.equal(malformed.error.reason, "syntax_error");
    assert.ok(malformed.error.line >= 1);
    assert.ok(malformed.error.column >= 1);
  }
  const badLine = renderDocMermaid("---\n!!python/object: bad\n---\ngraph TD\nA-->B");
  assert.equal(badLine.ok, false);
  if (!badLine.ok) {
    assert.equal(badLine.error.reason, "syntax_error");
    assert.equal(badLine.error.line, 2);
  }
  const badBody = renderDocMermaid("---\ntitle: Mint (Scaled)\n---\ngraph TB\nA -->");
  assert.equal(badBody.ok, false);
  if (!badBody.ok) {
    assert.equal(badBody.error.reason, "syntax_error");
    assert.equal(badBody.error.line, 5, "errors keep the original line after frontmatter");
    assert.ok(badBody.error.column > 1);
  }
  const tooLongTitle = renderDocMermaid("---\ntitle: Title That Is Too Long\n---\ngraph TD\nA-->B", {
    maxLabelChars: 5,
  });
  assert.equal(tooLongTitle.ok, false);
  if (!tooLongTitle.ok) assert.equal(tooLongTitle.error.reason, "label_too_long");

  const escaped = renderDocMermaid(
    '---\ntitle: <script>alert(1)</script> & "heavy"\n---\ngraph TD\nsubgraph g1[<img src=x onerror=alert(1)>]\nA[Label <b> & "x"] --> B\nend',
  );
  assert.equal(escaped.ok, true);
  if (!escaped.ok) return;
  assert.equal(/<script\b/i.test(escaped.html), false);
  assert.equal(/<img\b/i.test(escaped.html), false);
  assert.ok(escaped.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(escaped.html.includes("&lt;img src=x onerror=alert(1)&gt;"));

  const boundedGroups = renderDocMermaid("---\ntitle: Bounded\n---\ngraph TD\nA & B --> C & D & E", { maxEdges: 5 });
  assert.equal(boundedGroups.ok, false, "multi-node expansion is bounded before allocating edges");
  if (!boundedGroups.ok) assert.equal(boundedGroups.error.reason, "too_many_edges");
  const boundedChain = renderDocMermaid("graph TD\nA --> B & C --> D & E\nF-->G", { maxEdges: 6 });
  assert.equal(boundedChain.ok, false, "multi-node chains are bounded");
  if (!boundedChain.ok) assert.equal(boundedChain.error.reason, "too_many_edges");
  const missingEnd = renderDocMermaid("---\ntitle: Missing\n---\ngraph TD\nsubgraph api\nA-->B");
  assert.equal(missingEnd.ok, false);
  if (!missingEnd.ok) assert.equal(missingEnd.error.reason, "syntax_error");
  const nested = renderDocMermaid(
    "graph TD\nsubgraph outer [Outer Group]\nA-->B\nsubgraph inner [Inner Group]\nB-->C\nend\nend",
  );
  assert.equal(nested.ok, true);
  if (nested.ok) {
    assert.ok(nested.html.includes('data-group-id="outer"'));
    assert.ok(nested.html.includes('data-group-id="inner"'));
    assert.ok(nested.html.includes("Outer Group"));
    assert.ok(nested.html.includes("Inner Group"));
  }
});
