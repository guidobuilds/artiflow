import assert from "node:assert/strict";
import { test } from "node:test";

import type { DocState } from "@artiflow/domain/doc";
import {
  buildDocReadingModel,
  renderDocHtmlDocument,
  renderDocReading,
  renderDocReadingHtml,
} from "@artiflow/domain/doc-render";
import { DOC_MERMAID_MAX_ROUTING_WORK, renderDocMermaid } from "@artiflow/domain/doc-mermaid";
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

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

const boxesOverlap = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

const edgeSegmentsOf = (body: string): Point[][] => {
  const pathData = /<path[^>]*\bd="([^"]+)"[^>]*>/.exec(body)?.[1];
  if (pathData !== undefined) {
    const segments: Point[][] = [];
    let current: Point | null = null;
    for (const token of pathData.matchAll(/([MLC])((?:\s*-?[0-9.]+\s+-?[0-9.]+)+)/g)) {
      const command = token[1] ?? "";
      const numbers = (token[2] ?? "").trim().split(/\s+/).map(Number);
      if (command === "M" || command === "L") {
        for (let index = 0; index + 1 < numbers.length; index += 2) {
          const point = { x: numbers[index]!, y: numbers[index + 1]! };
          if (command === "L" && current !== null) segments.push([current, point]);
          current = point;
        }
        continue;
      }
      if (command === "C" && numbers.length >= 6 && current !== null) {
        const startPoint = current;
        const controlFirst = { x: numbers[0]!, y: numbers[1]! };
        const controlSecond = { x: numbers[2]!, y: numbers[3]! };
        const endPoint = { x: numbers[4]!, y: numbers[5]! };
        const steps = 8;
        let previous = startPoint;
        for (let step = 1; step <= steps; step += 1) {
          const t = step / steps;
          const inverse = 1 - t;
          const next = {
            x:
              inverse * inverse * inverse * startPoint.x +
              3 * inverse * inverse * t * controlFirst.x +
              3 * inverse * t * t * controlSecond.x +
              t * t * t * endPoint.x,
            y:
              inverse * inverse * inverse * startPoint.y +
              3 * inverse * inverse * t * controlFirst.y +
              3 * inverse * t * t * controlSecond.y +
              t * t * t * endPoint.y,
          };
          segments.push([previous, next]);
          previous = next;
        }
        current = endPoint;
      }
    }
    return segments;
  }
  const line = /<line[^>]*\bx1="(-?[0-9.]+)"\s+y1="(-?[0-9.]+)"\s+x2="(-?[0-9.]+)"\s+y2="(-?[0-9.]+)"/.exec(body);
  if (line !== null) {
    return [
      [
        { x: Number(line[1]), y: Number(line[2]) },
        { x: Number(line[3]), y: Number(line[4]) },
      ],
    ];
  }
  return [];
};

const segmentIntersectsBox = (start: Point, end: Point, box: Box): boolean => {
  const epsilon = 0.05;
  const left = box.x + epsilon;
  const right = box.x + box.width - epsilon;
  const top = box.y + epsilon;
  const bottom = box.y + box.height - epsilon;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let low = 0;
  let high = 1;
  const clip = (origin: number, delta: number, minimum: number, maximum: number): boolean => {
    if (Math.abs(delta) < 1e-9) return origin > minimum && origin < maximum;
    const first = (minimum - origin) / delta;
    const second = (maximum - origin) / delta;
    low = Math.max(low, Math.min(first, second));
    high = Math.min(high, Math.max(first, second));
    return low < high;
  };
  if (!clip(start.x, dx, left, right)) return false;
  if (!clip(start.y, dy, top, bottom)) return false;
  return low < high;
};

const testPointToRectDistance = (point: Point, rect: Box): number => {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
};

const testPointToSegmentDistance = (point: Point, start: Point, end: Point): number => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 1e-9) return Math.hypot(point.x - start.x, point.y - start.y);
  const ratio = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
  return Math.hypot(point.x - (start.x + ratio * dx), point.y - (start.y + ratio * dy));
};

const testSegmentToRectDistance = (start: Point, end: Point, rect: Box): number => {
  if (
    segmentIntersectsBox(start, end, {
      x: rect.x - 0.001,
      y: rect.y - 0.001,
      width: rect.width + 0.002,
      height: rect.height + 0.002,
    })
  ) {
    return 0;
  }
  const corners: Point[] = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x, y: rect.y + rect.height },
    { x: rect.x + rect.width, y: rect.y + rect.height },
  ];
  let best = Math.min(testPointToRectDistance(start, rect), testPointToRectDistance(end, rect));
  for (const corner of corners) {
    best = Math.min(best, testPointToSegmentDistance(corner, start, end));
  }
  return best;
};

const edgeRecordsOf = (html: string) =>
  [
    ...html.matchAll(
      /<g class="doc-mermaid-edge" data-from="([^"]+)" data-to="([^"]+)" data-directed="(true|false)" data-dashed="(true|false)"[^>]*>(.*?)<\/g>/gs,
    ),
  ].map((match) => ({
    from: match[1] ?? "",
    to: match[2] ?? "",
    directed: match[3] === "true",
    dashed: match[4] === "true",
    body: match[5] ?? "",
  }));

const edgeStartsOnBoxBoundary = (edge: ReturnType<typeof edgeRecordsOf>[number], box: Box): boolean => {
  const segments = edgeSegmentsOf(edge.body);
  const start = segments[0]?.[0];
  if (start === undefined) return false;
  const tolerance = 0.25;
  const withinY = start.y >= box.y - tolerance && start.y <= box.y + box.height + tolerance;
  const withinX = start.x >= box.x - tolerance && start.x <= box.x + box.width + tolerance;
  const onVertical =
    (Math.abs(start.x - box.x) <= tolerance || Math.abs(start.x - (box.x + box.width)) <= tolerance) && withinY;
  const onHorizontal =
    (Math.abs(start.y - box.y) <= tolerance || Math.abs(start.y - (box.y + box.height)) <= tolerance) && withinX;
  return onVertical || onHorizontal;
};

const sharedSegmentsOfEdges = (
  edges: ReturnType<typeof edgeRecordsOf>,
): { pairs: number; totalOverlap: number; details: string[] } => {
  const segments: Array<{ edge: string; from: Point; to: Point }> = [];
  for (const edge of edges) {
    for (const segment of edgeSegmentsOf(edge.body)) {
      const from = segment[0];
      const to = segment[1];
      if (from === undefined || to === undefined) continue;
      segments.push({ edge: `${edge.from}->${edge.to}`, from, to });
    }
  }
  let pairs = 0;
  let totalOverlap = 0;
  const details: string[] = [];
  for (let first = 0; first < segments.length; first += 1) {
    for (let second = first + 1; second < segments.length; second += 1) {
      const left = segments[first]!;
      const right = segments[second]!;
      if (left.edge === right.edge) continue;
      const leftHorizontal = Math.abs(left.from.y - left.to.y) < 0.15;
      const rightHorizontal = Math.abs(right.from.y - right.to.y) < 0.15;
      const leftVertical = Math.abs(left.from.x - left.to.x) < 0.15;
      const rightVertical = Math.abs(right.from.x - right.to.x) < 0.15;
      if (leftHorizontal && rightHorizontal && Math.abs(left.from.y - right.from.y) < 0.15) {
        const low = Math.max(Math.min(left.from.x, left.to.x), Math.min(right.from.x, right.to.x));
        const high = Math.min(Math.max(left.from.x, left.to.x), Math.max(right.from.x, right.to.x));
        if (high - low > 0.5) {
          pairs += 1;
          totalOverlap += high - low;
          details.push(`${left.edge} shares horizontal y=${left.from.y} with ${right.edge}`);
        }
      }
      if (leftVertical && rightVertical && Math.abs(left.from.x - right.from.x) < 0.15) {
        const low = Math.max(Math.min(left.from.y, left.to.y), Math.min(right.from.y, right.to.y));
        const high = Math.min(Math.max(left.from.y, left.to.y), Math.max(right.from.y, right.to.y));
        if (high - low > 0.5) {
          pairs += 1;
          totalOverlap += high - low;
          details.push(`${left.edge} shares vertical x=${left.from.x} with ${right.edge}`);
        }
      }
    }
  }
  return { pairs, totalOverlap, details };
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
      const otherBox = nodeBoxOf(rendered.html, other);
      assert.equal(
        boxesOverlap({ x: gx, y: gy, width: gw, height: gh }, otherBox),
        false,
        `nonmember ${other} stays outside ${groupId}`,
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

  const edges = edgeRecordsOf(rendered.html);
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

  const nodeBoxes = new Map(nodeIds.map((nodeId) => [nodeId, nodeBoxOf(rendered.html, nodeId)]));
  for (const edge of edges) {
    const segments = edgeSegmentsOf(edge.body);
    assert.ok(segments.length > 0, `edge ${edge.from} -> ${edge.to} has drawable geometry`);
    for (const segment of segments) {
      const start = segment[0];
      const end = segment[1];
      if (start === undefined || end === undefined) continue;
      for (const nodeId of nodeIds) {
        if (nodeId === edge.from || nodeId === edge.to) continue;
        const box = nodeBoxes.get(nodeId);
        assert.ok(box !== undefined);
        assert.equal(
          segmentIntersectsBox(start, end, box),
          false,
          `edge ${edge.from} -> ${edge.to} does not cross unrelated node ${nodeId}`,
        );
      }
    }
  }

  for (const edge of edges) {
    const fromBox = nodeBoxes.get(edge.from);
    assert.ok(fromBox !== undefined);
    assert.ok(edgeStartsOnBoxBoundary(edge, fromBox), `edge ${edge.from} -> ${edge.to} starts on its box boundary`);
  }
  const shared = sharedSegmentsOfEdges(edges);
  assert.equal(shared.pairs, 0, `shared edge segments stay minimized: ${shared.details.join("; ")}`);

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
    const outer = groupRectOf(nested.html, "outer");
    const inner = groupRectOf(nested.html, "inner");
    const outerBox = { x: outer[0], y: outer[1], width: outer[2], height: outer[3] };
    const innerBox = { x: inner[0], y: inner[1], width: inner[2], height: inner[3] };
    assert.ok(
      innerBox.x >= outerBox.x &&
        innerBox.y >= outerBox.y &&
        innerBox.x + innerBox.width <= outerBox.x + outerBox.width &&
        innerBox.y + innerBox.height <= outerBox.y + outerBox.height,
      "inner group boundary stays inside outer group boundary",
    );
    const contains = (box: Box, node: Box): boolean =>
      node.x >= box.x &&
      node.y >= box.y &&
      node.x + node.width <= box.x + box.width &&
      node.y + node.height <= box.y + box.height;
    const nodeA = nodeBoxOf(nested.html, "A");
    const nodeB = nodeBoxOf(nested.html, "B");
    const nodeC = nodeBoxOf(nested.html, "C");
    assert.equal(contains(innerBox, nodeA), false, "outer-only node A is not inside inner");
    for (const node of [nodeA, nodeB, nodeC]) assert.ok(contains(outerBox, node), "all nested nodes stay inside outer");
    for (const node of [nodeB, nodeC])
      assert.ok(contains(innerBox, node), "nodes referenced in inner stay inside inner");
  }
  const nestedRef = renderDocMermaid(
    "graph TD\nsubgraph outer [Outer]\nsubgraph inner [Inner]\nB-->C\nend\nC-->D\nend",
  );
  assert.equal(nestedRef.ok, true);
  if (nestedRef.ok) {
    const outer = groupRectOf(nestedRef.html, "outer");
    const inner = groupRectOf(nestedRef.html, "inner");
    const outerBox = { x: outer[0], y: outer[1], width: outer[2], height: outer[3] };
    const innerBox = { x: inner[0], y: inner[1], width: inner[2], height: inner[3] };
    const contains = (box: Box, node: Box): boolean =>
      node.x >= box.x &&
      node.y >= box.y &&
      node.x + node.width <= box.x + box.width &&
      node.y + node.height <= box.y + box.height;
    const nodeB = nodeBoxOf(nestedRef.html, "B");
    const nodeC = nodeBoxOf(nestedRef.html, "C");
    const nodeD = nodeBoxOf(nestedRef.html, "D");
    for (const node of [nodeB, nodeC])
      assert.ok(contains(innerBox, node), "outer reference does not move inner nodes out");
    assert.equal(contains(innerBox, nodeD), false, "outer-only node D stays outside inner");
    for (const node of [nodeB, nodeC, nodeD]) assert.ok(contains(outerBox, node), "all nested nodes stay inside outer");
  }
});

test("anonymous and empty-quoted subgraphs get generated identities", () => {
  const rendered = renderDocMermaid('graph TD\nsubgraph\nA-->B\nend\nsubgraph ""\nC-->D\nend');
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  const ids = [...rendered.html.matchAll(/data-group-id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(ids.length, 2);
  assert.equal(ids[0] === ids[1], false, "generated subgraph identities are unique");
  for (const id of ids) assert.ok((id ?? "").length > 0, "generated subgraph identity is non-empty");
  for (const [nodeId, groupIndex] of [
    ["A", 0],
    ["B", 0],
    ["C", 1],
    ["D", 1],
  ] as Array<[string, number]>) {
    const htmlId = ids[groupIndex];
    assert.ok(htmlId !== undefined);
    const rect = groupRectOf(rendered.html, htmlId);
    const node = nodeBoxOf(rendered.html, nodeId);
    assert.ok(
      !boxesOverlap({ x: rect[0], y: rect[1], width: rect[2], height: rect[3] }, { x: 0, y: 0, width: 0, height: 0 }),
    );
    const [gx, gy, gw, gh] = rect;
    assert.ok(node.x >= gx && node.y >= gy && node.x + node.width <= gx + gw && node.y + node.height <= gy + gh);
  }
});

test("quoted frontmatter titles support single and double quotes with safe parsing", () => {
  for (const source of [
    '---\ntitle: "Q1 *draft* plan"\n---\ngraph TD\nA-->B',
    "---\ntitle: 'Q1 *draft* plan'\n---\ngraph TD\nA-->B",
  ]) {
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (!rendered.ok) continue;
    assert.ok(rendered.html.includes(">Q1 *draft* plan</title>") || rendered.html.includes(">Q1 *draft* plan</text>"));
    assert.equal(rendered.html.includes("&quot;Q1"), false, "quotes are unquoted from the scalar");
  }
  const unquotedAlias = renderDocMermaid("---\ntitle: Q1 *draft* plan\n---\ngraph TD\nA-->B");
  assert.equal(unquotedAlias.ok, true);
  if (unquotedAlias.ok) {
    assert.ok(unquotedAlias.html.includes(">Q1 *draft* plan</text>"));
    assert.equal(/<script\b/i.test(unquotedAlias.html), false);
  }
  const unclosed = renderDocMermaid('---\ntitle: "Q1 *draft* plan\n---\ngraph TD\nA-->B');
  assert.equal(unclosed.ok, false);
  if (!unclosed.ok) assert.equal(unclosed.error.reason, "syntax_error");
  const unsupportedTag = renderDocMermaid('---\ntitle: "<script>alert(1)</script>"\n---\ngraph TD\nA-->B');
  assert.equal(unsupportedTag.ok, true);
  if (unsupportedTag.ok) {
    assert.equal(/<script\b/i.test(unsupportedTag.html), false);
    assert.ok(unsupportedTag.html.includes("&lt;script&gt;"));
  }
});

test("nested config.title never overrides the top-level frontmatter title", () => {
  const source = [
    "---",
    "title: Top Level",
    "config:",
    "  title: Nested Block",
    "  theme: dark",
    "---",
    "graph TD",
    "A-->B",
  ].join("\n");
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assert.ok(rendered.html.includes(">Top Level</text>"));
  assert.equal(rendered.html.includes("Nested Block"), false);
  const nestedOnly = renderDocMermaid("---\nconfig:\n  title: Only Nested\n---\ngraph TD\nA-->B");
  assert.equal(nestedOnly.ok, true);
  if (nestedOnly.ok) {
    assert.equal(nestedOnly.html.includes("doc-mermaid-title"), false);
    assert.equal(nestedOnly.html.includes("Only Nested"), false);
  }
});

test("loop paths and long edge labels stay inside the reserved viewBox", () => {
  const looped = renderDocMermaid("graph TD\nA-->B\nB -->|a very long loop label that would otherwise clip| B");
  assert.equal(looped.ok, true, looped.ok ? "" : `${looped.error.reason}: ${looped.error.message}`);
  if (!looped.ok) return;
  const viewBox = /viewBox="0 0 ([0-9]+) ([0-9]+)"/.exec(looped.html);
  assert.ok(viewBox);
  const width = Number(viewBox[1]);
  const height = Number(viewBox[2]);
  const loopBody =
    /<g class="doc-mermaid-edge" data-from="B" data-to="B"[^>]*>(.*?)<\/g>/s.exec(looped.html)?.[1] ?? "";
  const loopPath = /<path[^>]*\bd="([^"]+)"/.exec(loopBody)?.[1] ?? "";
  const loopPoints = [...loopPath.matchAll(/(-?[0-9.]+)\s+(-?[0-9.]+)/g)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2]),
  }));
  assert.ok(loopPoints.length > 0);
  for (const point of loopPoints) {
    assert.ok(point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height, "loop path stays inside viewBox");
  }
  const loopLabels = labelBoxesOf(looped.html);
  assert.equal(loopLabels.length, 1, "loop label is rendered");
  const loopLabel = loopLabels[0]!;
  assert.equal(loopLabel.text, "a very long loop label that would otherwise clip");
  assert.ok(
    loopLabel.x >= 0 &&
      loopLabel.y >= 0 &&
      loopLabel.x + loopLabel.width <= width &&
      loopLabel.y + loopLabel.height <= height,
    "loop label stays inside viewBox",
  );

  const longEdge = renderDocMermaid(
    "graph TD\nA[Start] -->|this is an extremely long edge label for width reservation checks| B[End]",
  );
  assert.equal(longEdge.ok, true, longEdge.ok ? "" : `${longEdge.error.reason}: ${longEdge.error.message}`);
  if (!longEdge.ok) return;
  const longViewBox = /viewBox="0 0 ([0-9]+) ([0-9]+)"/.exec(longEdge.html);
  assert.ok(longViewBox);
  const longWidth = Number(longViewBox[1]);
  const label = /<text class="doc-mermaid-edge-label" x="([0-9.]+)"[^>]*>(.*?)<\/text>/.exec(longEdge.html);
  assert.ok(label, "long edge label is rendered");
  const labelX = Number(label[1]);
  const labelText = label[2] ?? "";
  const half = (labelText.length * 7.5) / 2;
  assert.ok(labelX - half >= 0, "long edge label is not clipped on the left");
  assert.ok(labelX + half <= longWidth, "long edge label is not clipped on the right");
});

test("links to a subgraph id and colliding subgraph ids are refused without duplicate nodes", () => {
  for (const source of ["graph TD\nsubgraph api\nA-->B\nend\napi --> A", "graph TD\nA-->B\nsubgraph A\nC\nend"]) {
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, false, `${source} is refused instead of creating a duplicate node`);
    if (!rendered.ok) assert.equal(rendered.error.reason, "syntax_error");
  }
  const valid = renderDocMermaid("graph TD\nsubgraph api\nweb-->accounts\nend\naccounts-->queue");
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.nodeCount, 3);
});

test("group count is capped and many empty subgraphs fail boundedly", () => {
  const groups = Array.from({ length: 65 }, (_, index) => `subgraph g${index}\nend`).join("\n");
  const rendered = renderDocMermaid(`graph TD\n${groups}\nA-->B`);
  assert.equal(rendered.ok, false);
  if (!rendered.ok) assert.equal(rendered.error.reason, "too_many_groups");
  const accepted = renderDocMermaid(
    `graph TD\n${Array.from({ length: 64 }, (_, index) => `subgraph g${index}\nend`).join("\n")}\nA-->B`,
  );
  assert.equal(accepted.ok, true);
  const zeroGroups = renderDocMermaid(
    `graph TD\n${Array.from({ length: 30 }, () => "subgraph\nend").join("\n")}\nA-->B`,
  );
  assert.equal(zeroGroups.ok, true, "anonymous empty subgraphs are bounded and renderable");
});

const PROMPT_COUNTS = [2, 5, 5, 5, 2, 3, 3, 2, 5, 3, 5, 5, 2, 5, 2, 5, 5, 5, 5, 3, 5, 3, 4, 1, 1, 3, 5, 5, 3];
const PROMPT_EDGE_PAIRS: Array<[number, number]> =
  "0-1 1-2 1-3 1-4 1-5 1-6 2-7 3-8 7-9 9-10 9-11 9-12 10-13 11-14 12-15 10-16 13-17 14-18 17-19 18-20 19-21 20-22 19-23 21-24 22-25 23-26 21-27 22-28 2-9 0-21 20-27 11-25"
    .split(" ")
    .map((pair) => pair.split("-").map(Number) as [number, number]);

const promptSourceOf = () =>
  [
    "graph TB",
    ...PROMPT_COUNTS.map((count, index) => `n${index}[${Array.from({ length: count }, () => "word").join(" ")}]`),
    ...PROMPT_EDGE_PAIRS.map(([from, to]) => `n${from} --> n${to}`),
  ].join("\n");

test("prompt flowchart routes n0 to n21 clear of n5 with boundary starts and minimal shared segments", () => {
  const rendered = renderDocMermaid(promptSourceOf());
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assert.equal(rendered.nodeCount, 29);
  assert.equal(rendered.edgeCount, 32);
  const nodeIds = PROMPT_COUNTS.map((_, index) => `n${index}`);
  const boxes = new Map(nodeIds.map((nodeId) => [nodeId, nodeBoxOf(rendered.html, nodeId)]));
  const edges = edgeRecordsOf(rendered.html);
  for (const edge of edges) {
    const segments = edgeSegmentsOf(edge.body);
    assert.ok(segments.length > 0);
    const fromBox = boxes.get(edge.from);
    assert.ok(fromBox !== undefined);
    assert.ok(edgeStartsOnBoxBoundary(edge, fromBox), `edge ${edge.from} -> ${edge.to} starts on boundary`);
    for (const segment of segments) {
      const start = segment[0];
      const end = segment[1];
      if (start === undefined || end === undefined) continue;
      for (const nodeId of nodeIds) {
        if (nodeId === edge.from || nodeId === edge.to) continue;
        const box = boxes.get(nodeId);
        assert.ok(box !== undefined);
        assert.equal(
          segmentIntersectsBox(start, end, box),
          false,
          `edge ${edge.from} -> ${edge.to} crosses unrelated ${nodeId}`,
        );
      }
    }
  }
  const shared = sharedSegmentsOfEdges(edges);
  assert.equal(shared.pairs, 0, `prompt shared segments stay minimized: ${shared.details.join("; ")}`);
  const viewBox = /viewBox="0 0 ([0-9]+) ([0-9]+)"/.exec(rendered.html);
  assert.ok(viewBox);
  const width = Number(viewBox[1]);
  const height = Number(viewBox[2]);
  for (const nodeId of nodeIds) {
    const box = boxes.get(nodeId);
    assert.ok(box !== undefined);
    assert.ok(
      box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
      `${nodeId} remains inside viewBox`,
    );
  }
  for (const edge of edges) {
    for (const segment of edgeSegmentsOf(edge.body)) {
      for (const point of segment) {
        assert.ok(point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height);
      }
    }
  }
});

test("frontmatter comments, R &D titles and plain indicators stay safe", () => {
  const source = [
    "---",
    "# leading comment",
    "title: R &D # trailing comment",
    "config:",
    "  title: Nested Commented # ignored",
    "---",
    "graph TD",
    "A[R &D] --> B",
  ].join("\n");
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assert.ok(rendered.html.includes(">R &amp;D</text>"), "title keeps R &D with escaped ampersand");
  assert.equal(rendered.html.includes("trailing comment"), false);
  assert.equal(rendered.html.includes("Nested Commented"), false);
  assert.ok(rendered.html.includes('data-label="R &amp;D"'));
  const quotedHash = renderDocMermaid('---\ntitle: "R &D # not a comment"\n---\ngraph TD\nA --> B');
  assert.equal(quotedHash.ok, true);
  if (quotedHash.ok) assert.ok(quotedHash.html.includes(">R &amp;D # not a comment</text>"));
  const plainStars = renderDocMermaid("---\ntitle: Q1 *draft* plan\n---\ngraph TD\nA --> B");
  assert.equal(plainStars.ok, true, "mid-scalar indicators become escaped literal text");
  if (plainStars.ok) assert.ok(plainStars.html.includes(">Q1 *draft* plan</text>"));
  for (const bad of [
    "---\ntitle: *alias\n---\ngraph TD\nA-->B",
    "---\ntitle: &anchor value\n---\ngraph TD\nA-->B",
    "---\ntitle: !tag value\n---\ngraph TD\nA-->B",
    "---\ntitle: |\n---\ngraph TD\nA-->B",
  ]) {
    const result = renderDocMermaid(bad);
    assert.equal(result.ok, false, `${bad} stays refused`);
    if (!result.ok) assert.equal(result.error.reason, "syntax_error");
  }
});

test("malformed subgraph brackets are refused while valid brackets render", () => {
  for (const source of [
    "graph TD\nsubgraph api [Unclosed\nA-->B\nend",
    "graph TD\nsubgraph api [Broken] trailing\nA-->B\nend",
    "graph TD\nsubgraph [NoId]\nA-->B\nend",
  ]) {
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, false, `${source} is refused`);
    if (!rendered.ok) assert.equal(rendered.error.reason, "syntax_error");
  }
  const valid = renderDocMermaid("graph TD\nsubgraph api [API Layer]\nA-->B\nend");
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.ok(valid.html.includes('data-group-id="api"'));
    assert.ok(valid.html.includes('data-group-label="API Layer"'));
  }
  const quoted = renderDocMermaid('graph TD\nsubgraph x ["a [b] (c)"]\nA-->B\nend');
  assert.equal(quoted.ok, true, quoted.ok ? "" : `${quoted.error.reason}: ${quoted.error.message}`);
  if (quoted.ok) {
    assert.ok(quoted.html.includes('data-group-id="x"'));
    assert.ok(quoted.html.includes('data-group-label="a [b] (c)"'));
  }
});

const testIsEmojiPresentation = (codePoint: number): boolean => {
  if (codePoint >= 0x1f000 && codePoint <= 0x1faff) return true;
  return (
    (codePoint >= 0x231a && codePoint <= 0x231b) ||
    (codePoint >= 0x23e9 && codePoint <= 0x23ec) ||
    codePoint === 0x23f0 ||
    codePoint === 0x23f3 ||
    (codePoint >= 0x25fd && codePoint <= 0x25fe) ||
    (codePoint >= 0x2614 && codePoint <= 0x2615) ||
    (codePoint >= 0x2648 && codePoint <= 0x2653) ||
    codePoint === 0x267f ||
    codePoint === 0x2693 ||
    codePoint === 0x26a1 ||
    (codePoint >= 0x26aa && codePoint <= 0x26ab) ||
    (codePoint >= 0x26bd && codePoint <= 0x26be) ||
    (codePoint >= 0x26c4 && codePoint <= 0x26c5) ||
    codePoint === 0x26ce ||
    codePoint === 0x26d4 ||
    codePoint === 0x26ea ||
    (codePoint >= 0x26f2 && codePoint <= 0x26f3) ||
    codePoint === 0x26f5 ||
    codePoint === 0x26fa ||
    codePoint === 0x26fd ||
    codePoint === 0x2705 ||
    (codePoint >= 0x270a && codePoint <= 0x270b) ||
    codePoint === 0x2728 ||
    codePoint === 0x274c ||
    codePoint === 0x274e ||
    (codePoint >= 0x2753 && codePoint <= 0x2755) ||
    codePoint === 0x2757 ||
    (codePoint >= 0x2795 && codePoint <= 0x2797) ||
    codePoint === 0x27b0 ||
    codePoint === 0x27bf ||
    (codePoint >= 0x2b1b && codePoint <= 0x2b1c) ||
    codePoint === 0x2b50 ||
    codePoint === 0x2b55
  );
};

const testCharWidthFactor = (codePoint: number, followingCodePoint: number | null): number => {
  if (codePoint === 0) return 0;
  if (
    codePoint === 0x200d ||
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    (codePoint >= 0xfe20 && codePoint <= 0xfe2f)
  ) {
    return 0;
  }
  if (testIsEmojiPresentation(codePoint) || followingCodePoint === 0xfe0f) return 1.4;
  if (
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  ) {
    return 1.05;
  }
  if ((codePoint >= 0x2190 && codePoint <= 0x21ff) || codePoint === 0x2013 || codePoint === 0x2014) return 1.0;
  if (codePoint >= 0x2600 && codePoint <= 0x27bf) return 1.1;
  if (codePoint <= 0x7f) {
    const character = String.fromCharCode(codePoint);
    if (character === " ") return 0.36;
    if (character === "W" || character === "w" || character === "M" || character === "m") return 1.0;
    if (character === "@" || character === "%") return 1.0;
    if (codePoint >= 65 && codePoint <= 90) return 0.82;
    if (codePoint >= 97 && codePoint <= 122) return 0.55;
    if ("il.,:;'\"!|[]()/\\".includes(character)) return 0.45;
    if (codePoint >= 48 && codePoint <= 57) return 0.72;
    return 0.75;
  }
  return 1.05;
};

const testApproxTextWidth = (text: string, fontSize: number): number => {
  const characters = [...text];
  return characters.reduce((total, character, index) => {
    const next = characters[index + 1];
    const nextCodePoint = next === undefined ? null : (next.codePointAt(0) ?? null);
    return total + testCharWidthFactor(character.codePointAt(0) ?? 0, nextCodePoint) * fontSize;
  }, 0);
};

const testLabelTextWidth = (text: string): number => testApproxTextWidth(text, 12) + 4;

const labelBoxOf = (html: string) => {
  const label = /<text class="doc-mermaid-edge-label" x="(-?[0-9.]+)" y="(-?[0-9.]+)"[^>]*>([^<]*)<\/text>/.exec(html);
  assert.ok(label, "edge label is rendered");
  const x = Number(label[1]);
  const y = Number(label[2]);
  const text = decodeXmlText(label[3] ?? "");
  const width = testLabelTextWidth(text);
  return { x: x - width / 2, y: y - 14, width, height: 18, text };
};

const labelBoxesOf = (html: string) =>
  [
    ...html.matchAll(/<text class="doc-mermaid-edge-label" x="(-?[0-9.]+)" y="(-?[0-9.]+)"([^>]*)>([^<]*)<\/text>/g),
  ].map((label) => {
    const x = Number(label[1]);
    const y = Number(label[2]);
    const attributes = label[3] ?? "";
    const text = decodeXmlText(label[4] ?? "");
    const width = testLabelTextWidth(text);
    return {
      x: x - width / 2,
      y: y - 14,
      width,
      height: 18,
      text,
      key: /data-label-key="([^"]+)"/.exec(attributes)?.[1] ?? "",
      legend: /data-legend="true"/.test(attributes),
    };
  });

const decodeXmlText = (value: string): string =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

const sourceLabelsOf = (source: string): string[] =>
  [...source.matchAll(/\|([^|]*)\|/g)].map((match) => match[1] ?? "");

const renderedLabelsOf = (html: string): string[] =>
  [...html.matchAll(/<text class="doc-mermaid-edge-label" x="-?[0-9.]+" y="-?[0-9.]+"[^>]*>([^<]*)<\/text>/g)].map(
    (match) => decodeXmlText(match[1] ?? ""),
  );

const assertReadableFlowchartLabels = (source: string, html: string, options: { requireLegend?: boolean } = {}) => {
  const expected = sourceLabelsOf(source).sort();
  const rendered = renderedLabelsOf(html).sort();
  assert.deepEqual(rendered, expected, "source and rendered edge-label multisets match, including duplicates");
  const labels = labelBoxesOf(html);
  assert.equal(labels.length, expected.length, "every source label has a rendered position");
  const viewBox = /viewBox="0 0 ([0-9]+) ([0-9]+)"/.exec(html);
  assert.ok(viewBox);
  const width = Number(viewBox[1]);
  const height = Number(viewBox[2]);
  const nodeMatches = [
    ...html.matchAll(
      /<g class="doc-mermaid-node" data-node-id="([^"]+)" data-label="([^"]*)"[^>]*data-x="([0-9.]+)"[^>]*data-y="([0-9.]+)"[^>]*data-width="([0-9.]+)"[^>]*data-height="([0-9.]+)"/g,
    ),
  ];
  const nodes = nodeMatches.map((match) => ({
    id: match[1] ?? "",
    label: decodeXmlText(match[2] ?? ""),
    x: Number(match[3]),
    y: Number(match[4]),
    width: Number(match[5]),
    height: Number(match[6]),
  }));
  const labelCounts = new Map<string, number>();
  for (const node of nodes) labelCounts.set(node.label, (labelCounts.get(node.label) ?? 0) + 1);
  const displayedName = (nodeId: string): string => {
    const node = nodes.find((entry) => entry.id === nodeId);
    assert.ok(node !== undefined, `node ${nodeId} exists for endpoint display`);
    return (labelCounts.get(node.label) ?? 0) > 1 ? `${node.label} (${node.id})` : node.label;
  };
  const edgeText = /<g class="doc-mermaid-edge"([^>]*)>(.*?)<\/g>/gs;
  const edgeBlocks = [...html.matchAll(edgeText)].map((match) => {
    const attributes = match[1] ?? "";
    return {
      key: /data-label-key="([^"]+)"/.exec(attributes)?.[1] ?? "",
      label: decodeXmlText(/data-label="([^"]*)"/.exec(attributes)?.[1] ?? ""),
      from: /data-from="([^"]+)"/.exec(attributes)?.[1] ?? "",
      to: /data-to="([^"]+)"/.exec(attributes)?.[1] ?? "",
      directed: /data-directed="true"/.test(attributes),
      bidirectional: /data-bidirectional="true"/.test(attributes),
      segments: edgeSegmentsOf(match[2] ?? ""),
    };
  });
  const edgeKeys = new Map(edgeBlocks.filter((entry) => entry.key !== "").map((entry) => [entry.key, entry]));
  const titleMatch = /<g class="doc-mermaid-title">.*?<text[^>]*>([^<]*)<\/text><\/g>/.exec(html);
  const title = titleMatch ? titleBoxOf(html, width, decodeXmlText(titleMatch[1] ?? "")) : null;
  const backingRects = [
    ...html.matchAll(
      /<rect class="doc-mermaid-edge-label-bg" x="(-?[0-9.]+)" y="(-?[0-9.]+)" width="(-?[0-9.]+)" height="(-?[0-9.]+)"[^>]*data-label-key="([^"]+)"[^>]*>/g,
    ),
  ].map((match) => ({
    key: match[5] ?? "",
    x: Number(match[1]),
    y: Number(match[2]),
    width: Number(match[3]),
    height: Number(match[4]),
  }));
  const backgroundCount = backingRects.length;
  assert.ok(backgroundCount >= labels.length, "every rendered label has an opaque backing");
  const backingByKey = new Map(backingRects.map((rect) => [rect.key, rect]));
  for (const label of labels) {
    const backing = backingByKey.get(label.key);
    assert.ok(backing !== undefined, `label ${label.text} has a keyed backing`);
    assert.ok(
      label.x >= backing.x - 0.5 &&
        label.y >= backing.y - 0.5 &&
        label.x + label.width <= backing.x + backing.width + 0.5 &&
        label.y + label.height <= backing.y + backing.height + 0.5,
      `label ${label.text} stays inside its backing`,
    );
    if (title !== null) {
      assert.equal(boxesOverlap(label, title), false, `label ${label.text} avoids title`);
    }
    for (const node of nodes) {
      assert.equal(boxesOverlap(label, node), false, `label ${label.text} avoids node ${node.id}`);
    }
    for (const edge of edgeBlocks) {
      for (const segment of edge.segments) {
        const start = segment[0];
        const end = segment[1];
        if (start === undefined || end === undefined) continue;
        assert.equal(segmentIntersectsBox(start, end, label), false, `label ${label.text} is not struck by an edge`);
      }
    }
    assert.ok(
      label.x >= 0 && label.y >= 0 && label.x + label.width <= width && label.y + label.height <= height,
      `label ${label.text} stays inside viewBox`,
    );
    if (!label.legend) {
      assert.ok(label.key.length > 0, "inline label has edge identity");
      let ownDistance = Number.POSITIVE_INFINITY;
      let otherDistance = Number.POSITIVE_INFINITY;
      for (const edge of edgeBlocks) {
        for (const segment of edge.segments) {
          const start = segment[0];
          const end = segment[1];
          if (start === undefined || end === undefined) continue;
          const distance = testSegmentToRectDistance(start, end, label);
          if (edge.key === label.key) ownDistance = Math.min(ownDistance, distance);
          else otherDistance = Math.min(otherDistance, distance);
        }
      }
      assert.ok(ownDistance <= 26, `inline label ${label.text} is not too far from own edge`);
      assert.ok(otherDistance > ownDistance + 16, `inline label ${label.text} is clearly nearer own edge than others`);
    }
  }
  for (let first = 0; first < labels.length; first += 1) {
    for (let second = first + 1; second < labels.length; second += 1) {
      assert.equal(boxesOverlap(labels[first]!, labels[second]!), false, "labels do not overlap each other");
    }
  }
  const legendItems = [
    ...html.matchAll(/<g class="doc-mermaid-legend-item" data-label-key="([^"]+)">(.*?)<\/g>/gs),
  ].map((match) => {
    const key = match[1] ?? "";
    const body = match[2] ?? "";
    const keyText = /<text class="doc-mermaid-legend-key"[^>]*>([^<]*)<\/text>/.exec(body)?.[1] ?? "";
    const endpointText = /<text class="doc-mermaid-legend-endpoint"[^>]*>([^<]*)<\/text>/.exec(body)?.[1] ?? "";
    const labelText =
      /<text class="doc-mermaid-edge-label"[^>]*data-label-key="[^"]+"[^>]*data-legend="true"[^>]*>([^<]*)<\/text>/.exec(
        body,
      )?.[1] ?? "";
    return {
      key,
      keyText: decodeXmlText(keyText),
      endpoint: decodeXmlText(endpointText),
      label: decodeXmlText(labelText),
    };
  });
  assert.equal(new Set(legendItems.map((item) => item.key)).size, legendItems.length, "legend keys are unique");
  for (const item of legendItems) {
    assert.equal(item.keyText, item.key, `legend key ${item.key} is visibly shown`);
    assert.ok(item.label.length > 0, `legend item ${item.key} carries its readable label`);
    const edge = edgeKeys.get(item.key);
    assert.ok(edge !== undefined, `legend key ${item.key} preserves edge identity`);
    assert.equal(edge.label, item.label, `legend key ${item.key} keeps its edge label identity`);
    const separator = edge.bidirectional ? "↔" : edge.directed ? "→" : "—";
    assert.equal(
      item.endpoint,
      `${displayedName(edge.from)} ${separator} ${displayedName(edge.to)}:`,
      `legend item ${item.key} shows visible endpoints and direction`,
    );
  }
  if (options.requireLegend === true) {
    assert.ok(legendItems.length > 0, "the dense fallback uses a keyed legend");
  }
};

const titleBoxOf = (_html: string, viewBoxWidth: number, title: string) => {
  const width = testApproxTextWidth(title, 16) + 4;
  return { x: viewBoxWidth / 2 - width / 2, y: 8, width, height: 20 };
};

test("routed edge labels stay clear of the title and node boxes in LR and TB", () => {
  for (const direction of ["LR", "TB"]) {
    const source = [
      "---",
      "title: Route Labels",
      "---",
      `graph ${direction}`,
      "A[Alpha] --> B[transformation extraction orchestration accounting]",
      "B --> C[Complete]",
      "A -->|skip when cached| C",
    ].join("\n");
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (!rendered.ok) continue;
    const viewBox = /viewBox="0 0 ([0-9]+) ([0-9]+)"/.exec(rendered.html);
    assert.ok(viewBox);
    const width = Number(viewBox[1]);
    const height = Number(viewBox[2]);
    const label = labelBoxOf(rendered.html);
    const title = titleBoxOf(rendered.html, width, "Route Labels");
    const nodeIds = ["A", "B", "C"];
    assert.equal(boxesOverlap(label, title), false, `LR/TB ${direction} label does not overlap title`);
    for (const nodeId of nodeIds) {
      const node = nodeBoxOf(rendered.html, nodeId);
      assert.equal(boxesOverlap(label, node), false, `${direction} label does not overlap node ${nodeId}`);
    }
    assert.ok(
      label.x >= 0 && label.y >= 0 && label.x + label.width <= width && label.y + label.height <= height,
      `${direction} label stays inside viewBox`,
    );
    const textMatch = label.text;
    assert.equal(textMatch.includes("skip when cached"), true);
  }
});

test("adjacent LR and RL labels avoid nodes, title, other labels and their own edge lines", () => {
  const cases: Array<{ source: string; title: string | null; labels: string[] }> = [
    { source: "graph LR\nA[long]-->|skip when cached|B[long]", title: null, labels: ["skip when cached"] },
    { source: "graph RL\nA[long]-->|skip when cached|B[long]", title: null, labels: ["skip when cached"] },
    {
      source: "graph LR\nA((Start here))-->|skip when cached|B((Finish here))",
      title: null,
      labels: ["skip when cached"],
    },
    {
      source: "---\ntitle: Request Flow\n---\ngraph LR\nA -->|request data| B\nB -->|response data| A",
      title: "Request Flow",
      labels: ["request data", "response data"],
    },
    { source: "graph LR\nA-->|skip when cached|B", title: null, labels: ["skip when cached"] },
    { source: "graph TB\nA-->|yes|B", title: null, labels: ["yes"] },
    { source: "graph BT\nA-->|yes|B", title: null, labels: ["yes"] },
  ];
  for (const entry of cases) {
    const rendered = renderDocMermaid(entry.source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (!rendered.ok) continue;
    const viewBox = /viewBox="0 0 ([0-9]+) ([0-9]+)"/.exec(rendered.html);
    assert.ok(viewBox);
    const width = Number(viewBox[1]);
    const height = Number(viewBox[2]);
    const labels = labelBoxesOf(rendered.html);
    assert.deepEqual(
      labels.map((label) => label.text).sort(),
      [...entry.labels].sort(),
      `all expected labels render for ${entry.source}`,
    );
    const nodes = [
      ...rendered.html.matchAll(
        /<g class="doc-mermaid-node" data-node-id="([^"]+)"[^>]*data-x="([0-9.]+)"[^>]*data-y="([0-9.]+)"[^>]*data-width="([0-9.]+)"[^>]*data-height="([0-9.]+)"/g,
      ),
    ].map((match) => ({
      id: match[1] ?? "",
      x: Number(match[2]),
      y: Number(match[3]),
      width: Number(match[4]),
      height: Number(match[5]),
    }));
    assert.ok(nodes.length >= 2);
    const title = entry.title === null ? null : titleBoxOf(rendered.html, width, entry.title);
    const edges = edgeRecordsOf(rendered.html);
    const edgeSegments = edges.flatMap((edge) => edgeSegmentsOf(edge.body));
    for (const label of labels) {
      if (title !== null) {
        assert.equal(boxesOverlap(label, title), false, `${entry.source} label ${label.text} avoids title`);
      }
      for (const node of nodes) {
        assert.equal(boxesOverlap(label, node), false, `${entry.source} label ${label.text} avoids node ${node.id}`);
      }
      for (const segment of edgeSegments) {
        const start = segment[0];
        const end = segment[1];
        if (start === undefined || end === undefined) continue;
        assert.equal(
          segmentIntersectsBox(start, end, label),
          false,
          `${entry.source} label ${label.text} is not struck by an edge line`,
        );
      }
      assert.ok(
        label.x >= 0 && label.y >= 0 && label.x + label.width <= width && label.y + label.height <= height,
        `${entry.source} label ${label.text} stays inside viewBox`,
      );
    }
    for (let first = 0; first < labels.length; first += 1) {
      for (let second = first + 1; second < labels.length; second += 1) {
        assert.equal(
          boxesOverlap(labels[first]!, labels[second]!),
          false,
          `${entry.source} labels do not overlap each other`,
        );
      }
    }
  }
});

test("keyed fallback legend preserves duplicate and dense edge labels without omissions", () => {
  const lastNo = [
    "---",
    "title: Deploy Flow",
    "---",
    "graph TB",
    "N1 -->|no| N3",
    "N1 -->|on success| N2",
    "N0 -->|sends event| N3",
    "N0 -->|no| N2",
  ].join("\n");
  const lastNoRendered = renderDocMermaid(lastNo);
  assert.equal(lastNoRendered.ok, true);
  if (lastNoRendered.ok) {
    assertReadableFlowchartLabels(lastNo, lastNoRendered.html);
  }

  for (const direction of ["TB", "BT"]) {
    for (const count of [8, 12]) {
      const source = [
        `graph ${direction}`,
        ...Array.from({ length: count }, (_, index) => `A -->|r${index + 1}| B`),
      ].join("\n");
      const rendered = renderDocMermaid(source);
      assert.equal(rendered.ok, true);
      if (!rendered.ok) continue;
      assertReadableFlowchartLabels(source, rendered.html, { requireLegend: count === 12 });
      const legendLabels = [...rendered.html.matchAll(/data-legend="true"/g)].length;
      assert.ok(legendLabels <= count, "legend entries are bounded by the source label count");
    }
  }
});

test("legend endpoints show displayed names, duplicate IDs and directed or undirected separators", () => {
  const oppositeSource = "graph TB\nL -->|invalid| E\nE -->|try again| L";
  const opposite = renderDocMermaid(oppositeSource);
  assert.equal(opposite.ok, true);
  if (opposite.ok) {
    assertReadableFlowchartLabels(oppositeSource, opposite.html, { requireLegend: true });
    assert.ok(opposite.html.includes("L → E:"), "opposite edge shows L to E direction visibly");
    assert.ok(opposite.html.includes("E → L:"), "opposite edge shows E to L direction visibly");
    const endpoints = [...opposite.html.matchAll(/class="doc-mermaid-legend-endpoint"[^>]*>([^<]*)<\/text>/g)].map(
      (match) => match[1] ?? "",
    );
    assert.deepEqual(endpoints.sort(), ["E → L:", "L → E:"]);
  }

  const repeatedSource = [
    "graph TB",
    ...Array.from({ length: 4 }, (_, index) => `A[Node] -->|t${index + 1}| B[Node]`),
  ].join("\n");
  const repeated = renderDocMermaid(repeatedSource);
  assert.equal(repeated.ok, true);
  if (repeated.ok) {
    assertReadableFlowchartLabels(repeatedSource, repeated.html, { requireLegend: true });
    assert.ok(repeated.html.includes("Node (A) → Node (B):"), "duplicate node names keep visible ids");
    assert.equal(/<script\b/i.test(repeated.html), false);
  }

  const undirectedSource = ["graph TB", ...Array.from({ length: 12 }, (_, index) => `A -.-|r${index + 1}| B`)].join(
    "\n",
  );
  const undirected = renderDocMermaid(undirectedSource);
  assert.equal(undirected.ok, true);
  if (undirected.ok) {
    assertReadableFlowchartLabels(undirectedSource, undirected.html, { requireLegend: true });
    const endpoints = [...undirected.html.matchAll(/class="doc-mermaid-legend-endpoint"[^>]*>([^<]*)<\/text>/g)].map(
      (match) => match[1] ?? "",
    );
    assert.ok(endpoints.length > 0);
    for (const endpoint of endpoints) {
      assert.ok(endpoint.includes("A — B:"), "undirected endpoint uses dash separator");
      assert.equal(endpoint.includes("→"), false, "undirected endpoint has no arrow");
    }
  }
  const escapedSource = "graph TB\nA-->|safe &lt;x&gt; display|B\nA-->|safe2|B";
  const escaped = renderDocMermaid(escapedSource.replaceAll("&lt;", "<").replaceAll("&gt;", ">"));
  assert.equal(escaped.ok, true);
  if (escaped.ok) {
    assertReadableFlowchartLabels(escapedSource.replaceAll("&lt;", "<").replaceAll("&gt;", ">"), escaped.html);
    assert.equal(/<script\b/i.test(escaped.html), false);
  }
});

test("credential and fanout TB diagrams keep labels readable across every crossing edge", () => {
  const sources = [
    [
      "---",
      "title: Credentials",
      "---",
      "graph TB",
      "U -->|enters credentials| L",
      "L -->|valid| D",
      "L -->|invalid| E",
      "E -->|try again| L",
      "D -->|logout| U",
    ].join("\n"),
    [
      "graph TB",
      "U -->|one| A",
      "U -->|two| B",
      "U -->|three| C",
      "U -->|four| D",
      "U -->|five| E",
      "U -->|six| F",
    ].join("\n"),
    ["graph TB", "U -->|u-to-a| A", "U -->|u-to-b| B", "U -->|u-to-c| C", "U -->|u-to-d| D"].join("\n"),
    ["graph LR", "U -->|u-to-a| A", "U -->|u-to-b| B", "U -->|u-to-c| C", "U -->|u-to-d| D"].join("\n"),
    [
      "---",
      "title: Deploy Flow",
      "---",
      "graph LR",
      "N1 -->|no| N3",
      "N1 -->|on success| N2",
      "N0 -->|sends event| N3",
      "N0 -->|no| N2",
    ].join("\n"),
  ];
  for (const source of sources) {
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (rendered.ok) {
      assertReadableFlowchartLabels(source, rendered.html);
    }
  }
});

test("self-loop labels share placement and collision accounting with regular labels", () => {
  const sources = [
    "graph LR\nA -->|loop back| A\nA -->|go| B",
    "graph LR\nA -->|loop one| A\nA -->|loop two| A\nA -->|go| B",
    "graph TB\nA -->|loop again| A\nA -->|next| B",
  ];
  for (const source of sources) {
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (rendered.ok) {
      assertReadableFlowchartLabels(source, rendered.html);
    }
  }
});

const labeledIssueSampleSource = (direction: string): string =>
  [
    "---",
    "title: Mint (Scaled)",
    "---",
    `graph ${direction}`,
    "Client -->|e1| DNS",
    "Client -->|e2| CDN",
    "Client -->|e3| lb[Load Balancer]",
    "lb -->|e4| web[Web Server]",
    "subgraph api",
    "web -->|e5| accounts[Accounts API]",
    "web -->|e6| read[Read API]",
    "memoryCache[Memory Cache]",
    "end",
    "accounts -->|e7| queue[Queue]",
    "queue -->|e8| tes",
    "subgraph storage",
    "dbPrimary[(SQL Write Primary)] -.-|e9| dbReplica[(SQL Read Replicas)]",
    "objectStore[(Object Store)]",
    "end",
    "subgraph services",
    "tes[Transaction Extraction Service] -->|e10| category[Category Service]",
    "tes -->|e11| budget[Budget Service]",
    "tes -->|e12| notif[Notification Service]",
    "end",
    "tes -->|e13| objectStore",
    "CDN -->|e14| objectStore",
    "tes -->|e15| dbPrimary",
    "accounts -->|e16| dbPrimary",
    "accounts -->|e17| dbReplica",
    "read -->|e18| dbReplica",
    "read -->|e19| memoryCache[Memory Cache]",
  ].join("\n");

test("all 19 issue-sample edges stay labelled in TB/BT/LR/RL with safe readable bounds", () => {
  for (const direction of ["TB", "BT", "LR", "RL"]) {
    const source = labeledIssueSampleSource(direction);
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (!rendered.ok) continue;
    assert.equal(rendered.nodeCount, 16);
    assert.equal(rendered.edgeCount, 19);
    assertReadableFlowchartLabels(source, rendered.html);
    assert.equal(/<script\b/i.test(rendered.html), false);
    assert.equal(/<foreignObject\b/i.test(rendered.html), false);
    assert.ok(
      (rendered.routingWork ?? 0) <= DOC_MERMAID_MAX_ROUTING_WORK,
      "labelled case stays within the work budget",
    );
  }
});

test("wide CJK, capital and emoji labels fit inline backings, endpoints, nodes and viewBox", () => {
  const cases: Array<{ source: string; requireLegend?: boolean; nodeNames?: string[] }> = [
    { source: "graph LR; A -->|WWWWMMMMWWWWMMMM| B" },
    { source: "graph LR\nA[ユーザー認証サービス入口] -->|有効な資格情報を送信する| B[ユーザー認証サービス出口]" },
    {
      source:
        "graph LR\nA[ユーザー認証サービス入口] -->|有効な資格情報を送信する| B[ユーザー認証サービス出口]\nA -->|二番目の平行的なラベル| B",
      requireLegend: true,
      nodeNames: ["ユーザー認証サービス入口", "ユーザー認証サービス出口"],
    },
    { source: "graph LR\nA[🚀 入口] -->|🚀🎯 実行 漢字| B[🎯 出口]" },
    {
      source: "graph TB\nA[🚀 入口] -->|🚀🎯 実行| B[🎯 出口]\nA -->|🚀🎯 実行2| B\nA -->|🚀 3| B",
      requireLegend: true,
      nodeNames: ["🚀 入口", "🎯 出口"],
    },
    { source: "graph LR\nA -->|✅✅✅✅✅✅| B", nodeNames: ["A", "B"] },
    { source: "graph LR\nA -->|⭐⭐⭐⭐⭐| B", nodeNames: ["A", "B"] },
    { source: "graph LR\nA -->|⚠️⚠️⚠️⚠️| B", nodeNames: ["A", "B"] },
    { source: "graph LR\nA -->|@@@@%%%%| B", nodeNames: ["A", "B"] },
    { source: "graph LR\nA -->|ШЩЖЮШЩЖЮ| B", nodeNames: ["A", "B"] },
    {
      source: "graph TB\nA[✅✅✅✅✅✅] -->|⚠️⚠️⚠️⚠️| B[⭐⭐⭐⭐⭐]\nA -->|@@@@%%%%| B\nA -->|ШЩЖЮШЩЖЮ| B",
      requireLegend: true,
      nodeNames: ["✅✅✅✅✅✅", "⭐⭐⭐⭐⭐"],
    },
  ];
  for (const entry of cases) {
    const rendered = renderDocMermaid(entry.source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (!rendered.ok) continue;
    assertReadableFlowchartLabels(entry.source, rendered.html, { requireLegend: entry.requireLegend });
    assert.equal(/<script\b/i.test(rendered.html), false);
    assert.equal(/<foreignObject\b/i.test(rendered.html), false);
    if (entry.nodeNames !== undefined) {
      const nodeBodies = [
        ...rendered.html.matchAll(/<g class="doc-mermaid-node" data-node-id="([^"]+)"[^>]*>(.*?)<\/g>/gs),
      ].map((match) => ({
        id: match[1] ?? "",
        text: [...(match[2] ?? "").matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)]
          .map((tspan) => decodeXmlText(tspan[1] ?? ""))
          .join(" "),
      }));
      assert.deepEqual(
        nodeBodies.map((node) => node.text).sort(),
        [...entry.nodeNames].sort(),
        "wide node names are visible in full",
      );
    }
  }
});

test("duplicate node names are unique collision-safe names on visible nodes and legend", () => {
  const source = [
    "graph TB",
    "A[Node] -->|one| B[Node]",
    "A -->|two| B",
    "C[Node] -->|three| D[Node (A)]",
    "C -->|four| D",
  ].join("\n");
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assertReadableFlowchartLabels(source, rendered.html, { requireLegend: true });
  const nodeBodies = [
    ...rendered.html.matchAll(/<g class="doc-mermaid-node" data-node-id="([^"]+)"[^>]*>(.*?)<\/g>/gs),
  ].map((match) => ({
    id: match[1] ?? "",
    label: /data-label="([^"]*)"/.exec(match[0])?.[1] ?? "",
    text: [...(match[2] ?? "").matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)]
      .map((tspan) => decodeXmlText(tspan[1] ?? ""))
      .join(" "),
  }));
  assert.deepEqual(
    nodeBodies.map((node) => node.label).sort(),
    ["Node (A)", "Node (A) (D)", "Node (B)", "Node (C)"],
    "displayed node labels are unique and collision-safe",
  );
  for (const node of nodeBodies) {
    assert.equal(node.text, node.label, "visible node text matches its collision-safe display name");
  }
  assert.ok(rendered.html.includes("Node (A) → Node (B):"), "legend uses unique visible names for A and B");
  assert.ok(rendered.html.includes("Node (C) → Node (A) (D):"), "legend uses unique visible names for C and D");
});

test("bidirectional legend rows do not misstate direction", () => {
  const source = ["graph TB", ...Array.from({ length: 4 }, (_, index) => `A <-->|b${index + 1}| B`)].join("\n");
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assertReadableFlowchartLabels(source, rendered.html, { requireLegend: true });
  const endpoints = [...rendered.html.matchAll(/class="doc-mermaid-legend-endpoint"[^>]*>([^<]*)<\/text>/g)].map(
    (match) => decodeXmlText(match[1] ?? ""),
  );
  assert.ok(endpoints.length > 0);
  for (const endpoint of endpoints) assert.equal(endpoint, "A ↔ B:");
});

const nodeVisibleLinesOf = (html: string) =>
  [...html.matchAll(/<g class="doc-mermaid-node" data-node-id="([^"]+)"[^>]*>(.*?)<\/g>/gs)].map((match) => ({
    id: match[1] ?? "",
    label: decodeXmlText(/data-label="([^"]*)"/.exec(match[0])?.[1] ?? ""),
    lines: [...(match[2] ?? "").matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map((tspan) =>
      decodeXmlText(tspan[1] ?? ""),
    ),
  }));

test("wrapped long node names keep distinct visible identifiers matching the legend", () => {
  const base = "Payments settlement service production cluster primary region";
  const source = [
    "graph TB",
    `A[${base}] -->|one| B[${base}]`,
    "A -->|two| B",
    `C[${base} east] -->|three| D[${base} west]`,
    "C -->|four| D",
  ].join("\n");
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assertReadableFlowchartLabels(source, rendered.html, { requireLegend: true });
  const nodes = nodeVisibleLinesOf(rendered.html);
  assert.equal(nodes.length, 4);
  const displayed = nodes.map((node) => node.lines.join(" "));
  assert.equal(new Set(displayed).size, nodes.length, "displayed wrapped node text is unique");
  assert.ok(
    displayed.some((text) => text.includes("(A)")),
    "A identifier remains visible after wrapping",
  );
  assert.ok(
    displayed.some((text) => text.includes("(B)")),
    "B identifier remains visible after wrapping",
  );
  assert.ok(
    displayed.some((text) => text.includes(" east")),
    "east suffix remains visible",
  );
  assert.ok(
    displayed.some((text) => text.includes(" west")),
    "west suffix remains visible",
  );
  for (const node of nodes) {
    assert.equal(node.lines.join(" "), node.label, "wrapping preserves the full displayed name and suffix");
  }
  assert.ok(rendered.html.includes(`${base} (A)`), "legend endpoint shows the full unique A name");
  assert.ok(rendered.html.includes(`${base} (B)`), "legend endpoint shows the full unique B name");
  assert.ok(rendered.html.includes(`${base} east`), "legend endpoint shows the east name");
  assert.ok(rendered.html.includes(`${base} west`), "legend endpoint shows the west name");
});

test("hard-wrapped word tails keep a following word on the final wrapped line", () => {
  const asciiLabel = `${"a".repeat(27)} end`;
  const cjkLabel = `${"認".repeat(39)} 接続`;
  const source = `graph TB\nA[${asciiLabel}] --> B[${cjkLabel}]`;
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  const nodes = nodeVisibleLinesOf(rendered.html);
  const nodeA = nodes.find((node) => node.id === "A");
  const nodeB = nodes.find((node) => node.id === "B");
  assert.ok(nodeA !== undefined && nodeB !== undefined);
  assert.deepEqual(nodeA.lines, ["a".repeat(26), "a end"]);
  assert.deepEqual(nodeB.lines, ["認".repeat(14), "認".repeat(14), `${"認".repeat(11)} 接続`]);
  assert.equal(nodeA.lines.join(""), asciiLabel);
  assert.equal(nodeB.lines.join(""), cjkLabel);
  for (const line of [...nodeA.lines, ...nodeB.lines]) {
    assert.ok(testApproxTextWidth(line, 13) <= 192, "wrapped lines stay inside the line width limit");
  }
});

test("unbroken CJK names wrap inside rectangle and cylinder boxes without clipping", () => {
  const rectangleName = "認".repeat(40);
  const cylinderName = "庫".repeat(26);
  const source = `graph TB\nA[${rectangleName}] -->|接続| B[(${cylinderName})]`;
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assertReadableFlowchartLabels(source, rendered.html);
  const nodes = nodeVisibleLinesOf(rendered.html);
  const rectangle = nodes.find((node) => node.id === "A");
  const cylinder = nodes.find((node) => node.id === "B");
  assert.ok(rectangle !== undefined && cylinder !== undefined);
  assert.equal(rectangle.lines.join(""), rectangleName, "all 40 unbroken CJK characters remain visible");
  assert.equal(cylinder.lines.join(""), cylinderName, "all 26 unbroken CJK characters remain visible");
  assert.ok(rectangle.lines.length > 1, "long CJK rectangle label wraps");
  assert.ok(cylinder.lines.length > 1, "long CJK cylinder label wraps");
  for (const line of [...rectangle.lines, ...cylinder.lines]) {
    assert.ok(testApproxTextWidth(line, 13) <= 192, "wrapped lines stay inside the line width limit");
  }
  assert.ok(rendered.html.includes('data-shape="cylinder"'));
});

test("emoji FE0F and ZWJ sequences wrap by grapheme without orphan joiners", () => {
  const warningName = `A${"⚠️".repeat(20)}`;
  const family = "👨‍👩‍👧‍👦";
  const familyName = family.repeat(6);
  for (const expectedName of [warningName, familyName]) {
    const source = `graph TB\nA[${expectedName}] --> B`;
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (!rendered.ok) continue;
    const node = nodeVisibleLinesOf(rendered.html).find((entry) => entry.id === "A");
    assert.ok(node !== undefined);
    assert.equal(node.lines.join(""), expectedName, "grapheme wrapping preserves every sequence");
    assert.ok(node.lines.length > 1, "long emoji sequence wraps");
    for (const line of node.lines) {
      assert.equal(line.startsWith("\uFE0F"), false, "no line starts with an orphan FE0F selector");
      assert.equal(line.startsWith("\u200D"), false, "no line starts with a ZWJ");
      assert.equal(line.endsWith("\u200D"), false, "no line ends with a ZWJ");
    }
    if (expectedName === familyName) {
      for (const line of node.lines) {
        assert.equal(line.replaceAll(family, ""), "", "families stay intact as grapheme clusters");
      }
    }
  }
});

test("diamond, circle and stadium nodes fit wrapped text inside their sloped and curved outlines", () => {
  const question =
    "Why did the deployment pipeline fail to complete the requested production release schedule for the region?";
  assert.ok(question.length > 90);
  const cjkCircle = "認".repeat(160);
  const cjkStadium = "庫".repeat(160);
  const sources = [
    `graph TB\nA{${question}} -->|query| B`,
    `graph TB\nA((${cjkCircle})) -->|circle| B([${cjkStadium}])`,
  ];
  for (const [index, source] of sources.entries()) {
    const rendered = renderDocMermaid(source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (!rendered.ok) continue;
    assertReadableFlowchartLabels(source, rendered.html);
    if (index === 0) assert.ok(rendered.html.includes("<polygon"));
    else assert.ok(rendered.html.includes("<ellipse"));
  }
  const diamondRendered = renderDocMermaid(`graph TB\nA{${question}} --> B`);
  if (diamondRendered.ok) {
    const node = nodeVisibleLinesOf(diamondRendered.html).find((entry) => entry.id === "A");
    assert.ok(node !== undefined);
    assert.equal(node.lines.join(" "), question);
    assert.equal(renderedHtmlHasShape(diamondRendered.html, "A", "diamond"), true);
  }
  const curvedRendered = renderDocMermaid(`graph TB\nA((${cjkCircle})) -->|circle| B([${cjkStadium}])`);
  if (curvedRendered.ok) {
    const nodes = nodeVisibleLinesOf(curvedRendered.html);
    for (const [nodeId, expected] of [
      ["A", cjkCircle],
      ["B", cjkStadium],
    ] as Array<[string, string]>) {
      const node = nodes.find((entry) => entry.id === nodeId);
      assert.ok(node !== undefined);
      assert.equal(node.lines.join(""), expected);
    }
    assert.equal(renderedHtmlHasShape(curvedRendered.html, "A", "circle"), true);
    assert.equal(renderedHtmlHasShape(curvedRendered.html, "B", "stadium"), true);
  }
});

const renderedHtmlHasShape = (html: string, nodeId: string, shape: string): boolean =>
  new RegExp(`<g class="doc-mermaid-node" data-node-id="${nodeId}"[^>]*data-shape="${shape}"`).test(html);

test("whitespace-normalized duplicate node labels disambiguate visibly on nodes and legend", () => {
  const source = ["graph TB", "A[Load  Balancer] -->|one| B[Load Balancer]", "A -->|two| B"].join("\n");
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assertReadableFlowchartLabels(source, rendered.html, { requireLegend: true });
  const nodes = nodeVisibleLinesOf(rendered.html);
  assert.deepEqual(
    nodes.map((node) => node.label).sort(),
    ["Load Balancer (A)", "Load Balancer (B)"],
    "whitespace-normalized duplicate labels are disambiguated",
  );
  for (const node of nodes) {
    assert.equal(node.lines.join(" "), node.label, "visible text matches the normalized unique label");
  }
  assert.ok(rendered.html.includes("Load Balancer (A) → Load Balancer (B):"));
});

test("hard-wrapped duplicate displayed lines get unique suffixes and matching legend endpoints", () => {
  const underscoreA = "customer_transaction_extraction_service_primary";
  const underscoreB = "customer_transaction_extr action_service_primary";
  const cjkA = "認".repeat(28);
  const cjkB = `${"認".repeat(14)} ${"認".repeat(14)}`;
  const cases: Array<{ source: string; rawA: string; rawB: string }> = [
    {
      source: ["graph TB", `A[${underscoreA}] -->|one| B[${underscoreB}]`, "A -->|two| B"].join("\n"),
      rawA: underscoreA,
      rawB: underscoreB,
    },
    {
      source: ["graph TB", `A[${cjkA}] -->|one| B[${cjkB}]`, "A -->|two| B"].join("\n"),
      rawA: cjkA,
      rawB: cjkB,
    },
  ];
  for (const entry of cases) {
    const rendered = renderDocMermaid(entry.source);
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (!rendered.ok) continue;
    assertReadableFlowchartLabels(entry.source, rendered.html, { requireLegend: true });
    const nodes = nodeVisibleLinesOf(rendered.html);
    const nodeA = nodes.find((node) => node.id === "A");
    const nodeB = nodes.find((node) => node.id === "B");
    assert.ok(nodeA !== undefined && nodeB !== undefined);
    const linesA = nodeA.lines.join("\n");
    const linesB = nodeB.lines.join("\n");
    assert.notEqual(linesA, linesB, "final visible node lines are unique after hard wrapping");
    assert.ok(
      nodeA.lines.some((line) => line.includes("(A)")),
      "A suffix stays visible after wrapping",
    );
    assert.ok(
      nodeB.lines.some((line) => line.includes("(B)")),
      "B suffix stays visible after wrapping",
    );
    assert.ok(rendered.html.includes(`${entry.rawA} (A)`), "legend endpoint shows the unique A full name");
    assert.ok(rendered.html.includes(`${entry.rawB} (B)`), "legend endpoint shows the unique B full name");
  }
});

test("long node ids and long labels stay bounded with linear wrapping", () => {
  const id16A = "a".repeat(16000);
  const id16B = "b".repeat(16000);
  const id60A = "c".repeat(60000);
  const id60B = "d".repeat(60000);
  const spacedLabel = "Payments settlement service production cluster primary region ".repeat(3).slice(0, 160);
  assert.equal(spacedLabel.length, 160);
  const asciiUnbroken = "A".repeat(160);
  const cjkUnbroken = "認".repeat(160);
  const emojiUnbroken = "🚀".repeat(160);
  const cases: Array<{
    name: string;
    source: string;
    maxLabelLength: number;
    expectCompactSuffix: boolean;
  }> = [
    {
      name: "16000-char node ids",
      source: `graph TB\n${id16A}[x] --> ${id16B}[x]`,
      maxLabelLength: 64,
      expectCompactSuffix: true,
    },
    {
      name: "60000-char node ids",
      source: `graph TB\n${id60A}[x] --> ${id60B}[x]`,
      maxLabelLength: 64,
      expectCompactSuffix: true,
    },
    {
      name: "16000-char node ids with 160-char spaced duplicate labels",
      source: `graph TB\n${id16A}[${spacedLabel}] --> ${id16B}[${spacedLabel}]`,
      maxLabelLength: 200,
      expectCompactSuffix: true,
    },
    {
      name: "60000-char node ids with 160-char unbroken duplicate labels",
      source: `graph TB\n${id60A}[${asciiUnbroken}] --> ${id60B}[${asciiUnbroken}]`,
      maxLabelLength: 200,
      expectCompactSuffix: true,
    },
    {
      name: "16000-char node ids with 160-char unbroken CJK duplicate labels",
      source: `graph TB\n${id16A}[${cjkUnbroken}] --> ${id16B}[${cjkUnbroken}]`,
      maxLabelLength: 200,
      expectCompactSuffix: true,
    },
    {
      name: "160-char unbroken ASCII duplicate labels",
      source: `graph TB\nA[${asciiUnbroken}] --> B[${asciiUnbroken}]`,
      maxLabelLength: 170,
      expectCompactSuffix: false,
    },
    {
      name: "160-char unbroken CJK duplicate labels",
      source: `graph TB\nA[${cjkUnbroken}] --> B[${cjkUnbroken}]`,
      maxLabelLength: 170,
      expectCompactSuffix: false,
    },
    {
      name: "160-char unbroken emoji duplicate labels",
      source: `graph TB\nA[${emojiUnbroken}] --> B[${emojiUnbroken}]`,
      maxLabelLength: 170,
      expectCompactSuffix: false,
    },
  ];
  for (const entry of cases) {
    const startedAt = performance.now();
    const rendered = renderDocMermaid(entry.source);
    const elapsed = performance.now() - startedAt;
    assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
    if (!rendered.ok) continue;
    assert.ok(elapsed < 500, `${entry.name} rendered in ${elapsed.toFixed(1)}ms, expected under 500ms`);
    const nodes = nodeVisibleLinesOf(rendered.html);
    assert.equal(nodes.length, 2);
    const displayedLabels = nodes.map((node) => node.label);
    assert.equal(new Set(displayedLabels).size, 2, `${entry.name} display names are unique`);
    for (const label of displayedLabels) {
      assert.ok(
        [...label].length <= entry.maxLabelLength,
        `${entry.name} display label is bounded (${[...label].length})`,
      );
      if (entry.expectCompactSuffix) {
        assert.ok(label.includes("~"), `${entry.name} compact suffix includes a stable ordinal`);
      }
    }
    const displayedLines = nodes.map((node) => node.lines.join("\n"));
    assert.equal(new Set(displayedLines).size, 2, `${entry.name} final visible lines are unique`);
    for (const node of nodes) {
      const visible = node.lines.join(" ");
      if (entry.expectCompactSuffix) {
        assert.ok(visible.includes("~1") || visible.includes("~2"), `${entry.name} suffix stays visible on node text`);
      } else {
        assert.ok(
          visible.includes("(A)") || visible.includes("(B)"),
          `${entry.name} suffix stays visible on node text`,
        );
      }
      for (const line of node.lines) {
        assert.ok(testApproxTextWidth(line, 13) <= 192, `${entry.name} wrapped line stays within the width limit`);
      }
    }
  }
});

test("200 duplicate 160-char labels canonicalize uniquely inside the work budget", () => {
  const longLabel = "Payments settlement service production cluster primary region ".repeat(3).slice(0, 160);
  const source = ["graph TB", ...Array.from({ length: 200 }, (_, index) => `n${index}[${longLabel}]`)].join("\n");
  const startedAt = performance.now();
  const rendered = renderDocMermaid(source);
  const elapsed = performance.now() - startedAt;
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assert.ok(elapsed < 1000, `200 duplicate long labels rendered in ${elapsed.toFixed(1)}ms, expected under 1000ms`);
  assert.equal(rendered.nodeCount, 200);
  const nodes = nodeVisibleLinesOf(rendered.html);
  assert.equal(nodes.length, 200);
  assert.equal(
    new Set(nodes.map((node) => node.lines.join("\n"))).size,
    200,
    "every node keeps distinct visible lines",
  );
  for (const node of nodes) {
    assert.ok(node.label.length <= 170, `node display label stays bounded (${node.label.length})`);
    assert.ok(node.lines.join(" ").includes(`(${node.id})`), `node ${node.id} shows its unique suffix`);
  }
});

test("fan-out edges bound repeated long node ids in data-from and data-to", () => {
  const longId = "x".repeat(60000);
  const leafIds = Array.from({ length: 199 }, (_, index) => `n${index}`);
  const leaves = leafIds.join(" & ");
  const source = `graph TB\n${longId}[hub] --> ${leaves}\n${leaves} --> ${longId}[hub]`;
  assert.ok(source.length > 122000 && source.length < 131072);
  const rendered = renderDocSpecializedBlock({ kind: "mermaidBlock", nodeId: id(2), source });
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.kind}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  const html = rendered.html;
  assert.ok(html.length < 500_000, `fan-out HTML stays bounded (${html.length} chars)`);
  assert.equal(html.split(longId).length - 1, 1, "the raw long id appears only once, on its node");
  assert.ok(html.includes(`data-node-id="${longId}"`), "the node keeps its raw identity");
  assert.equal((html.match(/<g class="doc-mermaid-node"/g) ?? []).length, 200);
  const compactLongId = `${longId.slice(0, 16)}~1`;
  const edges = [...html.matchAll(/<g class="doc-mermaid-edge"([^>]*)>/g)].map((match) => {
    const attributes = match[1] ?? "";
    return {
      from: /data-from="([^"]*)"/.exec(attributes)?.[1] ?? "",
      to: /data-to="([^"]*)"/.exec(attributes)?.[1] ?? "",
    };
  });
  assert.equal(edges.length, 398);
  const expected = new Map<string, true>();
  for (const leafId of leafIds) {
    expected.set(`${compactLongId}|${leafId}`, true);
    expected.set(`${leafId}|${compactLongId}`, true);
  }
  for (const edge of edges) {
    assert.ok(edge.from.length <= 32 && edge.to.length <= 32, "edge endpoint attributes stay bounded");
    assert.ok(edge.from !== longId && edge.to !== longId, "edge endpoint attributes never repeat the raw long id");
    expected.delete(`${edge.from}|${edge.to}`);
  }
  assert.equal(expected.size, 0, "every fan-out and fan-in edge keeps its endpoint identity");

  const sharedPrefixA = `${"p".repeat(40)}a`;
  const sharedPrefixB = `${"p".repeat(40)}b`;
  const paired = renderDocMermaid(
    `graph TB\n${sharedPrefixA}[Alpha] --> ${sharedPrefixB}[Beta]\n${sharedPrefixB} --> ${sharedPrefixA}`,
  );
  assert.equal(paired.ok, true, paired.ok ? "" : `${paired.error.reason}: ${paired.error.message}`);
  if (!paired.ok) return;
  const pairedEdges = [...paired.html.matchAll(/<g class="doc-mermaid-edge"([^>]*)>/g)].map((match) => {
    const attributes = match[1] ?? "";
    return {
      from: /data-from="([^"]*)"/.exec(attributes)?.[1] ?? "",
      to: /data-to="([^"]*)"/.exec(attributes)?.[1] ?? "",
    };
  });
  assert.deepEqual(pairedEdges, [
    { from: `${sharedPrefixA.slice(0, 16)}~1`, to: `${sharedPrefixB.slice(0, 16)}~2` },
    { from: `${sharedPrefixB.slice(0, 16)}~2`, to: `${sharedPrefixA.slice(0, 16)}~1` },
  ]);
});

test("large 200-node/400-edge labelled graph keeps every label readable within the work budget", () => {
  const nodeCount = 200;
  const edgeCount = 400;
  const source = [
    "---",
    "title: Large Labelled",
    "---",
    "graph TB",
    ...Array.from(
      { length: nodeCount },
      (_, index) =>
        `n${index}[${Array.from({ length: PROMPT_COUNTS[index % PROMPT_COUNTS.length] ?? 1 }, () => "word").join(" ")}]`,
    ),
    ...Array.from({ length: edgeCount }, (_, index) => {
      const from = (index * 11) % nodeCount;
      const next = (from + 1 + ((index * 7) % 18)) % nodeCount;
      return `n${from} -->|r${index + 1}| n${next === from ? (next + 1) % nodeCount : next}`;
    }),
  ].join("\n");
  const rendered = renderDocMermaid(source);
  assert.equal(rendered.ok, true, rendered.ok ? "" : `${rendered.error.reason}: ${rendered.error.message}`);
  if (!rendered.ok) return;
  assert.equal(rendered.nodeCount, 200);
  assert.equal(rendered.edgeCount, 400);
  assertReadableFlowchartLabels(source, rendered.html, { requireLegend: true });
  assert.ok(rendered.routingWork <= DOC_MERMAID_MAX_ROUTING_WORK, "large labelled graph respects the work budget");
  const legendCount = (rendered.html.match(/class="doc-mermaid-legend-item"/g) ?? []).length;
  assert.ok(legendCount <= edgeCount, "legend stays bounded by the labelled edge count");
});

test("large routing is deterministic, bounded by the shared work budget and keeps actual bounds", () => {
  const nodeCount = 200;
  const edgeCount = 400;
  const source = [
    "graph TB",
    ...Array.from(
      { length: nodeCount },
      (_, index) =>
        `n${index}[${Array.from({ length: PROMPT_COUNTS[index % PROMPT_COUNTS.length] ?? 1 }, () => "word").join(" ")}]`,
    ),
    ...Array.from({ length: edgeCount }, (_, index) => {
      const from = (index * 11) % nodeCount;
      const next = (from + 1 + ((index * 7) % 18)) % nodeCount;
      return `n${from} --> n${next === from ? (next + 1) % nodeCount : next}`;
    }),
  ].join("\n");
  const first = renderDocMermaid(source);
  assert.equal(first.ok, true, first.ok ? "" : `${first.error.reason}: ${first.error.message}`);
  if (!first.ok) return;
  assert.equal(first.nodeCount, 200);
  assert.equal(first.edgeCount, 400);
  const firstWork = (first as typeof first & { routingWork?: number }).routingWork;
  const firstFallbacks = (first as typeof first & { routingFallbacks?: number }).routingFallbacks;
  assert.equal(typeof firstWork, "number", "routing exposes deterministic work count");
  assert.equal(typeof firstFallbacks, "number");
  assert.ok((firstFallbacks ?? 0) > 0, "large case exercises the documented graceful fallback");
  assert.ok((firstWork ?? Number.POSITIVE_INFINITY) > 0);
  assert.ok(
    (firstWork ?? Number.POSITIVE_INFINITY) <= DOC_MERMAID_MAX_ROUTING_WORK,
    "work count stays inside the hard budget",
  );
  const second = renderDocMermaid(source);
  assert.equal(second.ok, true);
  if (second.ok) {
    const secondWork = (second as typeof second & { routingWork?: number }).routingWork;
    const secondFallbacks = (second as typeof second & { routingFallbacks?: number }).routingFallbacks;
    assert.equal(secondWork, firstWork, "work count is deterministic across renders");
    assert.equal(secondFallbacks, firstFallbacks);
  }
  const viewBox = /viewBox="0 0 ([0-9]+) ([0-9]+)"/.exec(first.html);
  assert.ok(viewBox);
  const width = Number(viewBox[1]);
  const height = Number(viewBox[2]);
  for (const match of first.html.matchAll(
    /<g class="doc-mermaid-node" data-node-id="([^"]+)"[^>]*data-x="([0-9.]+)"[^>]*data-y="([0-9.]+)"[^>]*data-width="([0-9.]+)"[^>]*data-height="([0-9.]+)"/g,
  )) {
    const x = Number(match[2]);
    const y = Number(match[3]);
    const w = Number(match[4]);
    const h = Number(match[5]);
    assert.ok(x >= 0 && y >= 0 && x + w <= width && y + h <= height, `${match[1]} fits inside viewBox`);
  }
  for (const edge of edgeRecordsOf(first.html)) {
    for (const segment of edgeSegmentsOf(edge.body)) {
      for (const point of segment) {
        assert.ok(
          point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height,
          `${edge.from}->${edge.to} fits inside viewBox`,
        );
      }
    }
  }
});
