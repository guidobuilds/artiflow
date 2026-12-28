import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap } from "@artiflow/domain/doc-operations";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import { attachCollabServer, createSessionAuthorizer, type CollabServer } from "../apps/api/src/collab/socket.ts";
import { wrapDocPersistenceMetadata } from "../apps/api/src/application/doc/transport.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";

type BrowserElement = {
  textContent: string | null;
  innerHTML: string;
  tagName: string;
  getAttribute(name: string): string | null;
  querySelector(selector: string): BrowserElement | null;
  querySelectorAll(selector: string): ArrayLike<BrowserElement>;
  children: ArrayLike<BrowserElement>;
  getBoundingClientRect(): {
    x: number;
    y: number;
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
    height: number;
  };
  focus(): void;
  blur(): void;
  click(): void;
  addEventListener(type: string, listener: () => void): void;
  scrollWidth: number;
  clientWidth: number;
  value?: string;
};
declare const document: {
  querySelector(selector: string): BrowserElement | null;
  getElementById(id: string): BrowserElement | null;
  querySelectorAll(selector: string): ArrayLike<BrowserElement>;
  activeElement: BrowserElement | null;
  documentElement: BrowserElement & { dataset: { theme?: string } };
  execCommand(command: string): boolean;
};
declare const navigator: {
  clipboard: { readText(): Promise<string>; writeText(text: string): Promise<void> };
};
declare const window: { __copyAnnouncements?: string[]; __outsideClicked?: number };
declare const MutationObserver: new (callback: () => void) => {
  observe(target: BrowserElement, options: Record<string, unknown>): void;
  disconnect(): void;
};
declare function getComputedStyle(element: BrowserElement): {
  height: string;
  borderRadius: string;
  fontSize: string;
  backgroundColor: string;
  color: string;
  position: string;
  display: string;
  marginLeft: string;
  whiteSpace: string;
  visibility: string;
  zIndex: string;
};

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const SKIP_BROWSER = SKIP || !existsSync(chromium.executablePath()) ? "Playwright Chromium missing" : false;

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const okState = (input: unknown): DocState => {
  const validated = validateDocState(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const ids = {
  heading: nodeIdOf(1),
  before: nodeIdOf(2),
  code: nodeIdOf(3),
  mermaid: nodeIdOf(4),
  math: nodeIdOf(5),
  inline: nodeIdOf(6),
  after: nodeIdOf(7),
} as const;

const LONG_CODE_LINE = `const longLine = "${"x".repeat(240)}";`;
const CODE_SOURCE =
  'const x = "<tag>&";\n// note\n' + LONG_CODE_LINE + "\nfunction double(n: number) {\n  return n * 2;\n}";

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

const sourceEdgeLabelsOf = (source: string): string[] =>
  [...source.matchAll(/\|([^|]*)\|/g)].map((match) => match[1] ?? "");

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

const LARGE_LABEL_COUNTS = [2, 5, 5, 5, 2, 3, 3, 2, 5, 3, 5, 5, 2, 5, 2, 5, 5, 5, 5, 3, 5, 3, 4, 1, 1, 3, 5, 5, 3];

const labeledLargeSource = (): string => {
  const nodeCount = 200;
  const edgeCount = 400;
  return [
    "---",
    "title: Large Labelled",
    "---",
    "graph TB",
    ...Array.from(
      { length: nodeCount },
      (_, index) =>
        `n${index}[${Array.from({ length: LARGE_LABEL_COUNTS[index % LARGE_LABEL_COUNTS.length] ?? 1 }, () => "word").join(" ")}]`,
    ),
    ...Array.from({ length: edgeCount }, (_, index) => {
      const from = (index * 11) % nodeCount;
      const next = (from + 1 + ((index * 7) % 18)) % nodeCount;
      return `n${from} -->|r${index + 1}| n${next === from ? (next + 1) % nodeCount : next}`;
    }),
  ].join("\n");
};

type MermaidLegendRow = { key: string; label: string; endpoint: string; visibleText: string };
type MermaidEdgeInfo = {
  key: string;
  from: string;
  to: string;
  directed: boolean;
  bidirectional: boolean;
  label: string;
};
type MermaidNodeInfo = { id: string; label: string; visibleText: string; lines: string[] };

type MermaidLabelMetrics = {
  texts: string[];
  labelCount: number;
  backingCount: number;
  backingOpaque: boolean;
  nodeOverlaps: number;
  titleOverlaps: number;
  labelOverlaps: number;
  lineIntersections: number;
  outside: number;
  legendItemCount: number;
  legendKeyOverlaps: number;
  legendIdentityMismatch: boolean;
  legendInside: boolean;
  legendRows: MermaidLegendRow[];
  edgeInfo: MermaidEdgeInfo[];
  nodeLabels: MermaidNodeInfo[];
  inlineCount: number;
  inlineMaxOwnDistance: number;
  inlineNotClearlyNearest: number;
  minLabelScreenHeight: number;
  backingCoverageProblems: number;
  nodeTextOverflows: number;
  nodeVisibleTextsUnique: boolean;
  nodeShapeCornerOverflows: number;
  shapeCornerChecks: number;
  brokenGraphemeLines: number;
};

const measureMermaidLabels = (page: Page, selector: string): Promise<MermaidLabelMetrics | null> =>
  page.evaluate((svgSelector) => {
    type Box = { x: number; y: number; width: number; height: number };
    type Point = { x: number; y: number };
    type Segment = { ownerKey: string; start: Point; end: Point };
    type Measured = {
      getBBox(): { x: number; y: number; width: number; height: number };
      getBoundingClientRect?: () => { height: number };
      isPointInFill?: (point: unknown) => boolean;
      getAttribute(name: string): string | null;
      querySelector(selector: string): Measured | null;
      querySelectorAll(selector: string): ArrayLike<Measured>;
      textContent: string | null;
      previousElementSibling?: Measured | null;
      getTotalLength?: () => number;
      getPointAtLength?: (distance: number) => { x: number; y: number };
    };
    const svg = document.querySelector(svgSelector) as unknown as Measured | null;
    if (svg === null) return null;
    const viewBox = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
    const box = (element: Measured): Box => {
      const measured = element.getBBox();
      return { x: measured.x, y: measured.y, width: measured.width, height: measured.height };
    };
    const overlaps = (first: Box, second: Box): boolean =>
      first.x < second.x + second.width &&
      first.x + first.width > second.x &&
      first.y < second.y + second.height &&
      first.y + first.height > second.y;
    const segmentHits = (startX: number, startY: number, endX: number, endY: number, rectangle: Box): boolean => {
      let low = 0;
      let high = 1;
      const dx = endX - startX;
      const dy = endY - startY;
      const clip = (origin: number, delta: number, minimum: number, maximum: number): boolean => {
        if (Math.abs(delta) < 1e-9) return origin > minimum && origin < maximum;
        const first = (minimum - origin) / delta;
        const second = (maximum - origin) / delta;
        low = Math.max(low, Math.min(first, second));
        high = Math.min(high, Math.max(first, second));
        return low < high;
      };
      if (!clip(startX, dx, rectangle.x, rectangle.x + rectangle.width)) return false;
      if (!clip(startY, dy, rectangle.y, rectangle.y + rectangle.height)) return false;
      return low < high;
    };
    const pointToRectDistance = (point: Point, rectangle: Box): number => {
      const dx = Math.max(rectangle.x - point.x, 0, point.x - (rectangle.x + rectangle.width));
      const dy = Math.max(rectangle.y - point.y, 0, point.y - (rectangle.y + rectangle.height));
      return Math.hypot(dx, dy);
    };
    const pointToSegmentDistance = (point: Point, start: Point, end: Point): number => {
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const lengthSquared = dx * dx + dy * dy;
      if (lengthSquared < 1e-9) return Math.hypot(point.x - start.x, point.y - start.y);
      const ratio = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
      return Math.hypot(point.x - (start.x + ratio * dx), point.y - (start.y + ratio * dy));
    };
    const segmentToRectDistance = (start: Point, end: Point, rectangle: Box): number => {
      if (segmentHits(start.x, start.y, end.x, end.y, rectangle)) return 0;
      const corners: Point[] = [
        { x: rectangle.x, y: rectangle.y },
        { x: rectangle.x + rectangle.width, y: rectangle.y },
        { x: rectangle.x, y: rectangle.y + rectangle.height },
        { x: rectangle.x + rectangle.width, y: rectangle.y + rectangle.height },
      ];
      let best = Math.min(pointToRectDistance(start, rectangle), pointToRectDistance(end, rectangle));
      for (const corner of corners) best = Math.min(best, pointToSegmentDistance(corner, start, end));
      return best;
    };
    const labelElements = Array.from(svg.querySelectorAll(".doc-mermaid-edge-label"));
    const labelBoxes = labelElements.map(box);
    const labelInfo = labelElements.map((label, index) => ({
      key: label.getAttribute("data-label-key") ?? "",
      legend: label.getAttribute("data-legend") === "true",
      box: labelBoxes[index]!,
      screenHeight: label.getBoundingClientRect?.().height ?? 0,
    }));
    const nodeElements = Array.from(svg.querySelectorAll(".doc-mermaid-node"));
    const nodeBoxes = nodeElements.map(box);
    const nodeLabels: MermaidNodeInfo[] = nodeElements.map((node) => {
      const lines = Array.from(node.querySelectorAll("tspan")).map((tspan) => tspan.textContent ?? "");
      const fallbackText = (node.querySelector("text")?.textContent ?? "").replace(/\s+/g, " ").trim();
      return {
        id: node.getAttribute("data-node-id") ?? "",
        label: node.getAttribute("data-label") ?? "",
        visibleText: lines.length > 0 ? lines.join("\n") : fallbackText,
        lines,
      };
    });
    const titleElement = svg.querySelector(".doc-mermaid-title");
    const titleBox = titleElement ? box(titleElement) : null;
    const segments: Segment[] = [];
    const edgeInfo: MermaidEdgeInfo[] = [];
    const edgeElements = Array.from(svg.querySelectorAll(".doc-mermaid-edge"));
    for (let edgeIndex = 0; edgeIndex < edgeElements.length; edgeIndex += 1) {
      const edge = edgeElements[edgeIndex]!;
      const key = edge.getAttribute("data-label-key") ?? "";
      const ownerKey = key === "" ? `__edge_${edgeIndex}` : key;
      edgeInfo.push({
        key,
        from: edge.getAttribute("data-from") ?? "",
        to: edge.getAttribute("data-to") ?? "",
        directed: edge.getAttribute("data-directed") === "true",
        bidirectional: edge.getAttribute("data-bidirectional") === "true",
        label: edge.getAttribute("data-label") ?? "",
      });
      const pushSegment = (start: Point, end: Point): void => {
        segments.push({ ownerKey, start, end });
      };
      const line = edge.querySelector("line");
      if (line) {
        pushSegment(
          { x: Number(line.getAttribute("x1")), y: Number(line.getAttribute("y1")) },
          { x: Number(line.getAttribute("x2")), y: Number(line.getAttribute("y2")) },
        );
        continue;
      }
      const path = edge.querySelector("path");
      if (!path) continue;
      const data = path.getAttribute("d") ?? "";
      if (!data.includes("C")) {
        const points = [...data.matchAll(/([ML])\s*(-?[0-9.]+)\s+(-?[0-9.]+)/g)].map((match) => ({
          x: Number(match[2]),
          y: Number(match[3]),
        }));
        for (let index = 0; index + 1 < points.length; index += 1) {
          pushSegment(points[index]!, points[index + 1]!);
        }
        continue;
      }
      if (typeof path.getTotalLength === "function" && typeof path.getPointAtLength === "function") {
        const total = path.getTotalLength();
        if (total <= 0) continue;
        const steps = Math.max(1, Math.ceil(total / 6));
        let previous = path.getPointAtLength(0);
        for (let step = 1; step <= steps; step += 1) {
          const current = path.getPointAtLength((total * step) / steps);
          pushSegment({ x: previous.x, y: previous.y }, { x: current.x, y: current.y });
          previous = current;
        }
      }
    }
    let nodeOverlaps = 0;
    let titleOverlaps = 0;
    let labelOverlaps = 0;
    let lineIntersections = 0;
    let inlineCount = 0;
    let inlineMaxOwnDistance = 0;
    let inlineNotClearlyNearest = 0;
    const inside = (rectangle: Box): boolean =>
      rectangle.x >= (viewBox[0] ?? 0) &&
      rectangle.y >= (viewBox[1] ?? 0) &&
      rectangle.x + rectangle.width <= (viewBox[0] ?? 0) + (viewBox[2] ?? 0) &&
      rectangle.y + rectangle.height <= (viewBox[1] ?? 0) + (viewBox[3] ?? 0);
    for (let index = 0; index < labelInfo.length; index += 1) {
      const info = labelInfo[index]!;
      const labelBox = info.box;
      for (const nodeBox of nodeBoxes) if (overlaps(labelBox, nodeBox)) nodeOverlaps += 1;
      if (titleBox !== null && overlaps(labelBox, titleBox)) titleOverlaps += 1;
      for (let other = index + 1; other < labelInfo.length; other += 1) {
        if (overlaps(labelBox, labelInfo[other]!.box)) labelOverlaps += 1;
      }
      for (const segment of segments) {
        if (segmentHits(segment.start.x, segment.start.y, segment.end.x, segment.end.y, labelBox)) {
          lineIntersections += 1;
        }
      }
      if (!info.legend) {
        inlineCount += 1;
        let ownDistance = Number.POSITIVE_INFINITY;
        let otherDistance = Number.POSITIVE_INFINITY;
        for (const segment of segments) {
          const distance = segmentToRectDistance(segment.start, segment.end, labelBox);
          if (segment.ownerKey === info.key) ownDistance = Math.min(ownDistance, distance);
          else otherDistance = Math.min(otherDistance, distance);
        }
        if (Number.isFinite(ownDistance)) inlineMaxOwnDistance = Math.max(inlineMaxOwnDistance, ownDistance);
        if (info.key === "" || ownDistance > 26 || !(otherDistance > ownDistance + 16)) inlineNotClearlyNearest += 1;
      }
    }
    let backingCoverageProblems = 0;
    for (const label of labelElements) {
      const backing = label.previousElementSibling;
      if (
        backing === null ||
        backing === undefined ||
        !(backing.getAttribute("class") ?? "").includes("doc-mermaid-edge-label-bg")
      ) {
        backingCoverageProblems += 1;
        continue;
      }
      const labelBox = box(label);
      const backingBox = box(backing);
      if (
        labelBox.x < backingBox.x - 0.5 ||
        labelBox.y < backingBox.y - 0.5 ||
        labelBox.x + labelBox.width > backingBox.x + backingBox.width + 0.5 ||
        labelBox.y + labelBox.height > backingBox.y + backingBox.height + 0.5
      ) {
        backingCoverageProblems += 1;
      }
    }
    let nodeTextOverflows = 0;
    for (const node of nodeElements) {
      const textElement = node.querySelector("text");
      if (textElement === null) continue;
      const textBox = box(textElement);
      const nodeX = Number(node.getAttribute("data-x"));
      const nodeY = Number(node.getAttribute("data-y"));
      const nodeWidth = Number(node.getAttribute("data-width"));
      const nodeHeight = Number(node.getAttribute("data-height"));
      if (
        textBox.x < nodeX - 1 ||
        textBox.y < nodeY - 1 ||
        textBox.x + textBox.width > nodeX + nodeWidth + 1 ||
        textBox.y + textBox.height > nodeY + nodeHeight + 1
      ) {
        nodeTextOverflows += 1;
      }
    }
    const DomPointConstructor = (globalThis as unknown as { DOMPoint?: new (x: number, y: number) => unknown })
      .DOMPoint;
    let nodeShapeCornerOverflows = 0;
    let shapeCornerChecks = 0;
    for (const node of nodeElements) {
      const shapeElement = node.querySelector("path, polygon, ellipse, rect");
      if (
        shapeElement === null ||
        typeof shapeElement.isPointInFill !== "function" ||
        DomPointConstructor === undefined
      ) {
        continue;
      }
      for (const tspan of Array.from(node.querySelectorAll("tspan"))) {
        const textBox = box(tspan);
        const corners: Array<[number, number]> = [
          [textBox.x, textBox.y],
          [textBox.x + textBox.width, textBox.y],
          [textBox.x, textBox.y + textBox.height],
          [textBox.x + textBox.width, textBox.y + textBox.height],
        ];
        for (const [x, y] of corners) {
          shapeCornerChecks += 1;
          if (!shapeElement.isPointInFill(new DomPointConstructor(x, y))) nodeShapeCornerOverflows += 1;
        }
      }
    }
    let brokenGraphemeLines = 0;
    for (const node of nodeLabels) {
      for (const line of node.lines) {
        if (line.startsWith("\uFE0F") || line.startsWith("\u200D") || line.endsWith("\u200D")) {
          brokenGraphemeLines += 1;
        }
      }
    }
    const backingElements = Array.from(svg.querySelectorAll(".doc-mermaid-edge-label-bg"));
    const backingOpaque = backingElements.every((backing) => {
      const fill = (backing.getAttribute("fill") ?? "").toLowerCase();
      const opacity = Number(backing.getAttribute("fill-opacity") ?? "1");
      return fill !== "" && !fill.includes("none") && !fill.includes("transparent") && opacity > 0.5;
    });
    let outside = 0;
    for (const element of Array.from(
      svg.querySelectorAll(
        ".doc-mermaid-title, .doc-mermaid-group, .doc-mermaid-node, .doc-mermaid-edge, .doc-mermaid-edge-label, .doc-mermaid-edge-label-bg, .doc-mermaid-legend-panel, .doc-mermaid-legend-item, .doc-mermaid-legend-key, .doc-mermaid-legend-endpoint",
      ),
    )) {
      if (!inside(box(element))) outside += 1;
    }
    const legendItems = Array.from(svg.querySelectorAll(".doc-mermaid-legend-item"));
    const edgeLabelsByKey = new Map(
      edgeInfo.filter((entry) => entry.key !== "").map((entry) => [entry.key, entry.label]),
    );
    let legendIdentityMismatch = false;
    const legendRows: MermaidLegendRow[] = legendItems.map((item) => {
      const key = item.getAttribute("data-label-key") ?? "";
      const labelText = item.querySelector(".doc-mermaid-edge-label")?.textContent ?? "";
      const endpointText = item.querySelector(".doc-mermaid-legend-endpoint")?.textContent ?? "";
      if (!edgeLabelsByKey.has(key) || edgeLabelsByKey.get(key) !== labelText) legendIdentityMismatch = true;
      return {
        key,
        label: labelText,
        endpoint: endpointText,
        visibleText: (item.textContent ?? "").replace(/\s+/g, " ").trim(),
      };
    });
    const legendPanel = svg.querySelector(".doc-mermaid-legend-panel");
    let legendInside = true;
    if (legendPanel !== null) {
      const panelBox = box(legendPanel);
      if (!inside(panelBox)) legendInside = false;
      for (const item of legendItems) {
        const itemBox = box(item);
        if (
          itemBox.x < panelBox.x - 0.5 ||
          itemBox.y < panelBox.y - 0.5 ||
          itemBox.x + itemBox.width > panelBox.x + panelBox.width + 0.5 ||
          itemBox.y + itemBox.height > panelBox.y + panelBox.height + 0.5
        ) {
          legendInside = false;
        }
      }
    }
    const legendTextElements = Array.from(
      svg.querySelectorAll(
        ".doc-mermaid-legend-key, .doc-mermaid-legend-endpoint, .doc-mermaid-legend-item .doc-mermaid-edge-label",
      ),
    );
    const legendTextBoxes = legendTextElements.map(box);
    let legendKeyOverlaps = 0;
    for (let first = 0; first < legendTextBoxes.length; first += 1) {
      for (let second = first + 1; second < legendTextBoxes.length; second += 1) {
        if (overlaps(legendTextBoxes[first]!, legendTextBoxes[second]!)) legendKeyOverlaps += 1;
      }
    }
    const screenHeights = labelElements
      .map((label) => label.getBoundingClientRect?.().height ?? 0)
      .filter((height) => height > 0);
    return {
      texts: labelElements.map((label) => label.textContent ?? ""),
      labelCount: labelElements.length,
      backingCount: backingElements.length,
      backingOpaque,
      nodeOverlaps,
      titleOverlaps,
      labelOverlaps,
      lineIntersections,
      outside,
      legendItemCount: legendItems.length,
      legendKeyOverlaps,
      legendIdentityMismatch,
      legendInside,
      legendRows,
      edgeInfo,
      nodeLabels,
      inlineCount,
      inlineMaxOwnDistance,
      inlineNotClearlyNearest,
      minLabelScreenHeight: screenHeights.length > 0 ? Math.min(...screenHeights) : 0,
      backingCoverageProblems,
      nodeTextOverflows,
      nodeVisibleTextsUnique: new Set(nodeLabels.map((node) => node.lines.join("\n"))).size === nodeLabels.length,
      nodeShapeCornerOverflows,
      shapeCornerChecks,
      brokenGraphemeLines,
    };
  }, selector);

const assertMermaidLabelMetrics = (
  metrics: MermaidLabelMetrics | null,
  source: string,
  name: string,
  options: {
    requireLegend?: boolean;
    requireAllInline?: boolean;
    minScreenHeight?: number;
    expectedNodeTexts?: string[];
    nodeTextJoined?: string[];
    nodeTextSpaced?: string[];
    matchingVisibleText?: string[];
  } = {},
): void => {
  assert.ok(metrics !== null, `${name} metrics are measurable`);
  if (metrics === null) return;
  const expectedLabels = sourceEdgeLabelsOf(source).sort();
  assert.deepEqual(metrics.texts.slice().sort(), expectedLabels, `${name} label multiset matches source`);
  assert.equal(metrics.labelCount, expectedLabels.length, `${name} keeps every label`);
  assert.ok(metrics.backingCount >= metrics.labelCount, `${name} labels have opaque backing`);
  assert.equal(metrics.backingOpaque, true, `${name} backing is opaque`);
  assert.equal(metrics.nodeOverlaps, 0, `${name} labels avoid nodes`);
  assert.equal(metrics.titleOverlaps, 0, `${name} labels avoid title`);
  assert.equal(metrics.labelOverlaps, 0, `${name} labels avoid each other`);
  assert.equal(metrics.lineIntersections, 0, `${name} edge lines do not strike labels`);
  assert.equal(metrics.outside, 0, `${name} elements stay inside viewBox`);
  assert.equal(metrics.legendIdentityMismatch, false, `${name} legend keys preserve identity`);
  assert.equal(metrics.legendInside, true, `${name} legend fits reserved viewBox`);
  assert.equal(metrics.legendKeyOverlaps, 0, `${name} legend text is readable`);
  assert.equal(metrics.inlineNotClearlyNearest, 0, `${name} inline labels are clearly nearest own edge`);
  assert.ok(metrics.inlineMaxOwnDistance <= 26, `${name} inline labels do not drift too far`);
  assert.ok(metrics.legendItemCount <= expectedLabels.length, `${name} legend entries stay bounded`);
  assert.equal(metrics.backingCoverageProblems, 0, `${name} backings cover rendered label text`);
  assert.equal(metrics.nodeTextOverflows, 0, `${name} node names stay inside node boxes`);
  assert.equal(metrics.nodeVisibleTextsUnique, true, `${name} visibly displayed node text stays unique`);
  assert.equal(metrics.brokenGraphemeLines, 0, `${name} node lines keep emoji grapheme clusters intact`);
  assert.equal(metrics.nodeShapeCornerOverflows, 0, `${name} node text corners stay inside shape outlines`);
  assert.ok(metrics.shapeCornerChecks > 0, `${name} shape corner checks ran on real SVG geometry`);
  const labelCounts = new Map<string, number>();
  for (const node of metrics.nodeLabels) labelCounts.set(node.label, (labelCounts.get(node.label) ?? 0) + 1);
  const displayName = (id: string): string => {
    const node = metrics.nodeLabels.find((entry) => entry.id === id);
    assert.ok(node !== undefined, `${name} node ${id} exists for endpoint display`);
    return (labelCounts.get(node.label) ?? 0) > 1 ? `${node.label} (${node.id})` : node.label;
  };
  const edgeByKey = new Map(metrics.edgeInfo.filter((entry) => entry.key !== "").map((entry) => [entry.key, entry]));
  for (const row of metrics.legendRows) {
    const edge = edgeByKey.get(row.key);
    assert.ok(edge !== undefined, `${name} legend row ${row.key} maps to an edge`);
    const endpoint = `${displayName(edge.from)} ${edge.bidirectional ? "↔" : edge.directed ? "→" : "—"} ${displayName(edge.to)}:`;
    assert.equal(row.endpoint, endpoint, `${name} legend row ${row.key} shows visible endpoints`);
    assert.equal(row.label, edge.label, `${name} legend row ${row.key} shows the edge label`);
    assert.ok(row.visibleText.includes(row.key), `${name} legend row ${row.key} shows its key visibly`);
    assert.ok(row.visibleText.includes(endpoint), `${name} legend row ${row.key} shows endpoints visibly`);
    assert.ok(row.visibleText.includes(edge.label), `${name} legend row ${row.key} shows its label visibly`);
  }
  if (options.requireLegend === true) {
    assert.ok(metrics.legendItemCount > 0, `${name} uses keyed legend fallback`);
  }
  if (options.minScreenHeight !== undefined) {
    assert.ok(
      metrics.minLabelScreenHeight >= options.minScreenHeight,
      `${name} labels remain readable at 100% screen size`,
    );
  }
  if (options.expectedNodeTexts !== undefined) {
    const visibleNodeTexts = metrics.nodeLabels.map((node) => node.visibleText).sort();
    assert.deepEqual(
      visibleNodeTexts,
      [...options.expectedNodeTexts].sort(),
      `${name} visible node text matches collision-safe display names`,
    );
  }
  if (options.nodeTextJoined !== undefined) {
    const joined = metrics.nodeLabels.map((node) => node.lines.join("")).sort();
    assert.deepEqual(joined, [...options.nodeTextJoined].sort(), `${name} wrapped node text keeps every character`);
  }
  if (options.nodeTextSpaced !== undefined) {
    const spaced = metrics.nodeLabels.map((node) => node.lines.join(" ")).sort();
    assert.deepEqual(spaced, [...options.nodeTextSpaced].sort(), `${name} wrapped node text keeps every word`);
  }
  if (options.matchingVisibleText !== undefined) {
    for (const text of options.matchingVisibleText) {
      assert.ok(
        metrics.nodeLabels.some((node) => node.lines.join(" ").includes(text)),
        `${name} visible node text includes ${text}`,
      );
      assert.ok(
        metrics.legendRows.some((row) => row.visibleText.includes(text)),
        `${name} legend text includes matching ${text}`,
      );
    }
  }
  if (options.requireAllInline === true) {
    assert.equal(metrics.legendItemCount, 0, `${name} keeps all labels inline`);
  }
};

const fixtureState = (): DocState =>
  okState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: ids.heading, level: 1 },
          content: [{ type: "text", text: "Código, Mermaid y matemáticas" }],
        },
        { type: "paragraph", attrs: { nodeId: ids.before }, content: [{ type: "text", text: "Antes" }] },
        {
          type: "codeBlock",
          attrs: { nodeId: ids.code, language: "ts" },
          content: [{ type: "text", text: CODE_SOURCE }],
        },
        {
          type: "mermaidBlock",
          attrs: { nodeId: ids.mermaid, source: "graph TD; A[Inicio] --> B[Fin]" },
        },
        { type: "mathBlock", attrs: { nodeId: ids.math, source: "\\frac{a}{b} + \\sqrt{x}" } },
        {
          type: "paragraph",
          attrs: { nodeId: ids.inline },
          content: [
            { type: "text", text: "Inline " },
            { type: "mathInline", attrs: { nodeId: nodeIdOf(8), source: "x^2 + y^2" } },
            { type: "text", text: " final." },
          ],
        },
        {
          type: "paragraph",
          attrs: { nodeId: ids.after },
          content: [{ type: "text", text: "Después" }],
        },
      ],
    },
  });

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = address !== null && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });

const portIsListening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(false);
    });
  });

const waitForHttp = async (url: string, timeoutMs = 30_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await fetch(url, { signal: AbortSignal.timeout(2000) }).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timed out waiting for ${url}`);
};

type Harness = { apiUrl: string; uiUrl: string; database: Database; stop: () => Promise<void> };

const startHarness = async (): Promise<Harness> => {
  const apiPort = await freePort();
  const uiPort = await freePort();
  assert.notEqual(apiPort, uiPort);
  assert.equal(await portIsListening(apiPort), false, "API port is free before serving");
  assert.equal(await portIsListening(uiPort), false, "dashboard port is free before serving");
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const uiUrl = `http://127.0.0.1:${uiPort}`;
  const baseConfig = loadConfig(process.env);
  const config: AppConfig = {
    ...baseConfig,
    apiHost: "127.0.0.1",
    apiPort,
    publicOrigin: uiUrl,
    internalOrigin: apiUrl,
  };
  const workspace = memoryStore();
  let server: ReturnType<typeof serve> | null = null;
  let collab: CollabServer | null = null;
  let rooms: Rooms | null = null;
  let vite: ChildProcess | null = null;
  let admin: Pool | null = null;
  let databaseName = "";
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_code_math_${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const databaseUrl = new URL(rawUrl.toString());
  databaseUrl.pathname = `/${databaseName}`;
  const database = createDatabase(databaseUrl.toString());
  try {
    await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
    const documents = drizzleDocumentStore(database);
    rooms = createRooms({
      store: documents,
      artifactStore: workspace.store,
      docPersistence: wrapDocPersistenceMetadata(postgresDocStore(database)),
      debounceMs: 20,
      log: () => undefined,
    });
    const holder = createAuthHolder({ config, database });
    const app = createApiApp({ config, database, store: workspace.store, auth: holder, docRooms: rooms });
    server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: apiPort }, () => resolve(started));
      started.once("error", reject);
    });
    collab = attachCollabServer({
      server,
      rooms,
      authorize: createSessionAuthorizer({ database, auth: holder.auth }),
      allowedOrigin: config.publicOrigin,
      reauthorizeMs: 60_000,
    });
    vite = spawn(
      "node",
      [
        `${ROOT}node_modules/vite/bin/vite.js`,
        "--bypass-lock",
        "--config",
        "apps/dashboard/vite.config.ts",
        "--port",
        String(uiPort),
        "--strictPort",
        "--host",
        "127.0.0.1",
      ],
      {
        cwd: ROOT,
        env: { ...process.env, ARTIFLOW_API_PROXY_TARGET: apiUrl },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    await waitForHttp(`${uiUrl}/`);
    return {
      apiUrl,
      uiUrl,
      database,
      stop: async () => {
        await new Promise<void>((resolve) => {
          if (vite === null || vite.exitCode !== null) return resolve();
          vite.once("exit", () => resolve());
          vite.kill("SIGTERM");
          setTimeout(() => {
            vite?.kill("SIGKILL");
            resolve();
          }, 3000);
        });
        await collab?.close().catch(() => undefined);
        await rooms?.closeAll().catch(() => undefined);
        await new Promise<void>((resolve) => {
          if (server === null) return resolve();
          server.close(() => resolve());
        });
        await database.close().catch(() => undefined);
        await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
        await admin?.end().catch(() => undefined);
      },
    };
  } catch (error) {
    await collab?.close().catch(() => undefined);
    await rooms?.closeAll().catch(() => undefined);
    vite?.kill("SIGKILL");
    await database.close().catch(() => undefined);
    await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
    await admin?.end().catch(() => undefined);
    throw error;
  }
};

const seedArtifact = async (
  pool: Pool,
  input: { ownerId: string; state: DocState; title: string },
): Promise<string> => {
  const artifactId = randomUUID();
  const revisionId = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'doc')`, [
    artifactId,
    input.ownerId,
    input.title,
  ]);
  await pool.query(
    `insert into "artifactRevisions" ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey")
     values ($1, $2, 'main', 1, 2, 0, 0, $3, $4, $5)`,
    [revisionId, artifactId, JSON.stringify(input.state).length, "a".repeat(64), `artifacts/seed-${artifactId}`],
  );
  await pool.query(`update artifacts set "currentRevisionId" = $1, "observedSizeBytes" = $2 where id = $3`, [
    revisionId,
    JSON.stringify(input.state).length,
    artifactId,
  ]);
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position", "currentRevisionId") values ($1, 'main', 'main', 0, $2)`,
    [artifactId, revisionId],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 0, 2, $2::jsonb, '[]'::jsonb, $3::jsonb, '[]'::jsonb)`,
    [artifactId, JSON.stringify(input.state), JSON.stringify(buildAnchorMap([]))],
  );
  return artifactId;
};

const draftState = async (database: Database, artifactId: string): Promise<{ seq: number; state: DocState }> => {
  const rows = await database.pool.query<{ seq: number; state: unknown }>(
    `select seq, state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const row = rows.rows[0];
  assert.ok(row);
  const validated = validateDocState(row.state);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid draft");
  return { seq: row.seq, state: validated.value };
};

const waitDraft = async (
  database: Database,
  artifactId: string,
  predicate: (state: DocState) => void,
  timeout = 15_000,
): Promise<DocState> => {
  const deadline = Date.now() + timeout;
  let failure: unknown = null;
  while (Date.now() < deadline) {
    const draft = await draftState(database, artifactId);
    try {
      predicate(draft.state);
      return draft.state;
    } catch (error) {
      failure = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`draft did not converge: ${failure instanceof Error ? failure.message : "timeout"}`);
};

const waitSaved = async (page: Page, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(() => document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved", null, {
    timeout,
  });
};

const openEditor = async (input: {
  browser: Browser;
  origin: string;
  artifactId: string;
  cookie: string;
  readOnly?: boolean;
  viewport?: { width: number; height: number };
  hasTouch?: boolean;
}): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await input.browser.newContext({
    viewport: input.viewport ?? { width: 1440, height: 900 },
    hasTouch: input.hasTouch === true,
  });
  const separator = input.cookie.indexOf("=");
  await context.addCookies([
    {
      name: input.cookie.slice(0, separator),
      value: input.cookie.slice(separator + 1),
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: input.origin });
  const page = await context.newPage();
  const errors: string[] = [];
  const externalRequests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(input.origin) && !url.startsWith("http://127.0.0.1") && !url.startsWith("data:")) {
      externalRequests.push(url);
    }
  });
  await page.goto(`${input.origin}/edit/${input.artifactId}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
  await page.waitForFunction(
    (readOnly) =>
      document.querySelector('[data-testid="doc-connection"]')?.textContent ===
        (readOnly ? "Read-only" : "Connected") &&
      document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
    input.readOnly === true,
    { timeout: 20_000 },
  );
  return { context, page };
};

const blockOf = (state: DocState, nodeId: string) => state.doc.content.find((block) => block.attrs.nodeId === nodeId);

test(
  "code, mermaid and math blocks edit, render, copy, fail safely and persist in the real editor",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const { apiUrl, uiUrl, database } = harness;
      const owner = await seedTrustedAccount(database, { name: "Code Math Owner" });
      const cookie = await signInTrustedAccount(apiUrl, uiUrl, owner);
      const artifactId = await seedArtifact(database.pool, {
        ownerId: owner.userId,
        title: "Código y fórmulas",
        state: fixtureState(),
      });
      const { context, page } = await openEditor({ browser, origin: uiUrl, artifactId, cookie });
      const consoleErrors: string[] = [];
      page.on("pageerror", (error) => consoleErrors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text());
      });
      try {
        const codeBlock = page.locator(`[data-node-id="${ids.code}"]`);
        await codeBlock.waitFor({ state: "visible", timeout: 10_000 });
        assert.ok((await codeBlock.getAttribute("class"))?.split(/\s+/).includes("doc-code-block"));
        await page
          .waitForFunction(
            (selector) => (document.querySelector(selector)?.querySelectorAll(".doc-tok-keyword").length ?? 0) > 0,
            `.doc-code-block:has([data-node-id="${ids.code}"])`,
            { timeout: 5_000 },
          )
          .catch(async () => {
            const count = await codeBlock.locator(".doc-tok-keyword").count();
            assert.ok(count > 0, "code block renders highlighted keyword tokens");
          });
        const codeText = await codeBlock.locator("code").first().textContent();
        assert.equal(codeText, CODE_SOURCE, "literal code reaches the editable DOM unchanged");
        assert.equal(
          await page.locator(".doc-editor-content script").count(),
          0,
          "literal script source never becomes a script element",
        );
        assert.equal(await codeBlock.locator("script").count(), 0);

        const toolbar = codeBlock.locator(".doc-code-toolbar");
        const languageCombobox = toolbar.getByRole("combobox", { name: "Code language" });
        await languageCombobox.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await languageCombobox.evaluate((node) => (node as unknown as BrowserElement).tagName), "BUTTON");
        assert.equal(await languageCombobox.getAttribute("aria-haspopup"), "listbox");
        assert.equal(await languageCombobox.getAttribute("aria-expanded"), "false");
        assert.equal((await languageCombobox.innerText()).trim(), "TypeScript (ts)");
        const selectStyle = await languageCombobox.evaluate((node) => {
          const style = getComputedStyle(node as unknown as BrowserElement);
          return { height: style.height, borderRadius: style.borderRadius, fontSize: style.fontSize };
        });
        assert.equal(selectStyle.height, "32px");
        assert.equal(selectStyle.borderRadius, "8px");
        assert.equal(selectStyle.fontSize, "13px");

        const expectedLabels = [
          "Auto",
          "TypeScript (ts)",
          "Plain text",
          "TypeScript",
          "JavaScript",
          "JSON",
          "HTML / XML",
          "CSS",
          "Python",
          "Shell",
          "SQL",
          "YAML",
          "Markdown",
          "Diff",
          "Go",
          "Rust",
          "Java",
          "C",
          "C++",
          "Mermaid",
          "LaTeX",
        ];
        const listbox = page.getByRole("listbox", { name: "Code language" });
        await languageCombobox.click();
        await listbox.waitFor({ state: "visible", timeout: 5_000 });
        assert.deepEqual(
          (await listbox.getByRole("option").allTextContents()).map((text) => text.trim()),
          expectedLabels,
        );
        const aliasOption = listbox.getByRole("option", { name: "TypeScript (ts)", exact: true });
        assert.equal(await aliasOption.getAttribute("aria-selected"), "true");
        assert.equal(await aliasOption.getAttribute("data-row-active"), "true");
        await page.keyboard.press("ArrowDown");
        assert.equal(
          await listbox.getByRole("option", { name: "Plain text", exact: true }).getAttribute("data-row-active"),
          "true",
        );
        await page.keyboard.press("Escape");
        await listbox.waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await languageCombobox.getAttribute("aria-expanded"), "false");
        assert.equal(await languageCombobox.evaluate((node) => node === document.activeElement), true);
        assert.equal((await languageCombobox.innerText()).trim(), "TypeScript (ts)");
        assert.equal(await codeBlock.locator("code").first().textContent(), CODE_SOURCE);

        await page.evaluate(() => {
          const heading = document.querySelector(".doc-editor-content h1");
          window.__outsideClicked = 0;
          heading?.addEventListener("click", () => {
            window.__outsideClicked = (window.__outsideClicked ?? 0) + 1;
          });
        });
        await languageCombobox.focus();
        await page.keyboard.press("Enter");
        await listbox.waitFor({ state: "visible", timeout: 5_000 });
        await page.locator(".doc-editor-content h1").click();
        await listbox.waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await page.evaluate(() => window.__outsideClicked), 1, "outside click is not consumed");
        assert.equal(await codeBlock.locator("code").first().textContent(), CODE_SOURCE);

        await languageCombobox.click();
        await listbox.waitFor({ state: "visible", timeout: 5_000 });
        await listbox.getByRole("option", { name: "Auto", exact: true }).click();
        await listbox.waitFor({ state: "hidden", timeout: 5_000 });
        await waitDraft(database, artifactId, (state) => {
          const block = blockOf(state, ids.code);
          assert.ok(block !== undefined && block.type === "codeBlock");
          assert.equal(block.attrs.language, null);
        });
        assert.equal((await languageCombobox.innerText()).trim(), "Auto");
        await languageCombobox.click();
        await listbox.waitFor({ state: "visible", timeout: 5_000 });
        await listbox.getByRole("option", { name: "Python", exact: true }).click();
        await listbox.waitFor({ state: "hidden", timeout: 5_000 });
        await waitDraft(database, artifactId, (state) => {
          const block = blockOf(state, ids.code);
          assert.ok(block !== undefined && block.type === "codeBlock");
          assert.equal(block.attrs.language, "python");
        });
        assert.equal((await languageCombobox.innerText()).trim(), "Python");
        assert.equal(await codeBlock.locator("code").first().textContent(), CODE_SOURCE);

        const wrap = page.getByRole("button", { name: "Toggle line wrap" });
        assert.equal(await wrap.getAttribute("aria-pressed"), "false");
        const codePre = codeBlock.locator(".doc-code-pre");
        const preMetrics = () =>
          codePre.evaluate((node) => {
            const el = node as unknown as BrowserElement;
            const style = getComputedStyle(el);
            return { whiteSpace: style.whiteSpace, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
          });
        const unwrapped = await preMetrics();
        assert.equal(unwrapped.whiteSpace, "pre", "Wrap off uses pre white-space despite ProseMirror defaults");
        assert.ok(
          unwrapped.scrollWidth > unwrapped.clientWidth,
          "a long code line scrolls horizontally when Wrap is off",
        );
        await wrap.click();
        assert.equal(await wrap.getAttribute("aria-pressed"), "true");
        assert.equal(await codeBlock.getAttribute("data-wrap"), "true");
        const wrapped = await preMetrics();
        assert.equal(wrapped.whiteSpace, "pre-wrap", "Wrap on wraps the code whitespace");
        assert.ok(wrapped.scrollWidth <= wrapped.clientWidth + 1, "wrapped long code line has no horizontal overflow");
        await wrap.click();
        assert.equal(await wrap.getAttribute("aria-pressed"), "false");
        assert.equal(await codeBlock.getAttribute("data-wrap"), "false");
        const unwrappedAgain = await preMetrics();
        assert.equal(unwrappedAgain.whiteSpace, "pre");
        assert.ok(unwrappedAgain.scrollWidth > unwrappedAgain.clientWidth);
        await wrap.click();
        assert.equal(await wrap.getAttribute("aria-pressed"), "true");
        assert.equal(await codeBlock.getAttribute("data-wrap"), "true");
        const lineNumbers = page.getByRole("button", { name: "Toggle line numbers" });
        await lineNumbers.click();
        assert.equal(await codeBlock.getAttribute("data-line-numbers"), "true");

        const copy = toolbar.getByRole("button", { name: "Copy code" });
        await copy.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(((await copy.textContent()) ?? "").trim(), "");
        assert.equal(await copy.locator("svg").count(), 1);
        const toolbarBox = await toolbar.boundingBox();
        const languageBox = await languageCombobox.boundingBox();
        const wrapBox = await wrap.boundingBox();
        const linesBox = await lineNumbers.boundingBox();
        const copyBox = await copy.boundingBox();
        assert.ok(toolbarBox && languageBox && wrapBox && linesBox && copyBox);
        assert.ok(languageBox.x < wrapBox.x && wrapBox.x < linesBox.x && linesBox.x < copyBox.x);
        assert.ok(
          Math.abs(copyBox.x + copyBox.width - (toolbarBox.x + toolbarBox.width - 8)) <= 2,
          "Copy sits at the far right of the header",
        );
        assert.ok(Math.abs(copyBox.width - 32) <= 1 && Math.abs(copyBox.height - 32) <= 1);
        const toolbarOrder = await toolbar.evaluate((node) => {
          const toolbarNode = node as unknown as BrowserElement;
          return Array.from(toolbarNode.children).map((child) => ({
            tag: child.tagName,
            label: child.getAttribute("aria-label"),
            role: child.getAttribute("role"),
            className: child.getAttribute("class"),
          }));
        });
        assert.deepEqual(
          toolbarOrder.map((child) => child.label ?? child.role),
          ["Code language", "Toggle line wrap", "Toggle line numbers", "status", "Copy code"],
        );

        const tooltip = page.getByRole("tooltip");
        await copy.hover();
        await tooltip.waitFor({ state: "visible", timeout: 2_000 });
        assert.equal((await tooltip.textContent())?.trim(), "Copy code");
        await page.mouse.move(0, 0);
        await tooltip.waitFor({ state: "hidden", timeout: 2_000 });
        await copy.focus();
        await tooltip.waitFor({ state: "visible", timeout: 600 });
        assert.equal((await tooltip.textContent())?.trim(), "Copy code");

        const copyIconBefore = await copy.innerHTML();
        const status = toolbar.locator('[role="status"]');
        await copy.click();
        await page.getByText("Copied code.").waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await status.getAttribute("role"), "status");
        assert.equal(await status.getAttribute("aria-live"), "polite");
        assert.ok((await status.getAttribute("class"))?.includes("doc-code-status-ok"));
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), CODE_SOURCE);
        assert.equal(await copy.evaluate((node) => node === document.activeElement), true);
        assert.equal(await copy.getAttribute("data-copied"), "true");
        assert.notEqual(await copy.innerHTML(), copyIconBefore);
        assert.equal(await codeBlock.locator("code").first().textContent(), CODE_SOURCE);

        await page.evaluate(() => {
          const live = document.querySelector(".doc-code-toolbar [role='status']");
          window.__copyAnnouncements = [];
          if (live === null) return;
          const observer = new MutationObserver(() => {
            window.__copyAnnouncements?.push(live.textContent ?? "");
          });
          observer.observe(live, { childList: true, characterData: true, subtree: true });
        });
        await copy.focus();
        assert.equal(await copy.evaluate((node) => node === document.activeElement), true);
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          () => window.__copyAnnouncements?.some((text) => text === "Copied code.") ?? false,
          null,
          { timeout: 5_000 },
        );
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), CODE_SOURCE);
        assert.equal(await copy.evaluate((node) => node === document.activeElement), true);
        assert.equal(await codeBlock.locator("code").first().textContent(), CODE_SOURCE);
        await new Promise((resolve) => setTimeout(resolve, 2200));
        assert.equal((await status.textContent())?.trim(), "Copied code.");
        await new Promise((resolve) => setTimeout(resolve, 1300));
        assert.equal((await status.textContent())?.trim(), "");
        assert.equal(await copy.getAttribute("data-copied"), "false");
        assert.equal(await copy.innerHTML(), copyIconBefore);
        await page.mouse.move(0, 0);

        const codeEditor = codeBlock.locator("code").first();
        const codeBox = await codeEditor.boundingBox();
        assert.ok(codeBox !== null);
        await codeEditor.click({ position: { x: 16, y: Math.max(2, codeBox.height - 4) } });
        await page.keyboard.press("End");
        await page.keyboard.type("// editado");
        await waitDraft(database, artifactId, (state) => {
          const block = blockOf(state, ids.code);
          assert.ok(block !== undefined && block.type === "codeBlock");
          const text = block.content.map((child) => (child.type === "text" ? child.text : "")).join("");
          assert.ok(text.includes(CODE_SOURCE), "typing keeps the existing literal code");
          assert.ok(text.includes("// editado"), "typing edits the literal code");
          assert.ok(text.includes("<tag>&"), "literal angle brackets and ampersand survive editing");
        });
        assert.equal(await codeBlock.getAttribute("data-wrap"), "true");
        assert.equal(await codeBlock.getAttribute("data-line-numbers"), "true");

        const mermaidBlock = page.locator(`[data-node-id="${ids.mermaid}"]`);
        await mermaidBlock.waitFor({ state: "visible", timeout: 10_000 });
        const diagramButton = mermaidBlock.getByRole("button", { name: "Mermaid diagram view" });
        const sourceButton = mermaidBlock.getByRole("button", { name: "Mermaid source view" });
        await diagramButton.click();
        const svg = mermaidBlock.locator("svg[role='img']");
        await svg.waitFor({ state: "visible", timeout: 5_000 });
        assert.ok((await svg.textContent())?.includes("Inicio"));
        assert.ok((await svg.textContent())?.includes("Fin"));
        assert.equal(await mermaidBlock.locator("script").count(), 0);
        assert.equal(await mermaidBlock.locator("[href]").count(), 0);

        await sourceButton.click();
        const mermaidSource = mermaidBlock.getByLabel("Mermaid source");
        await mermaidSource.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await mermaidSource.inputValue(), "graph TD; A[Inicio] --> B[Fin]");
        const hiddenPreview = mermaidBlock.locator(".doc-specialized-preview");
        const previewBeforeSource = await hiddenPreview.innerHTML();
        assert.equal(await hiddenPreview.isVisible(), false, "source mode hides the preview");
        await mermaidSource.fill("graph TD; A -->");
        await waitDraft(database, artifactId, (state) => {
          const block = blockOf(state, ids.mermaid);
          assert.ok(block !== undefined && block.type === "mermaidBlock");
          assert.equal(block.attrs.source, "graph TD; A -->");
        });
        assert.equal(
          await hiddenPreview.innerHTML(),
          previewBeforeSource,
          "source mode does not render the hidden preview while typing",
        );
        await diagramButton.click();
        const merError = mermaidBlock.getByRole("alert");
        await merError.waitFor({ state: "visible", timeout: 5_000 });
        const merErrorText = (await merError.textContent()) ?? "";
        assert.match(merErrorText, /This diagram has an error on line 1, column [0-9]+\./);
        assert.equal(await mermaidBlock.locator("script").count(), 0, "error fallback has no unsafe markup");
        assert.equal(merErrorText.includes("graph TD"), false, "error preview does not echo source");
        assert.equal(merErrorText.includes("A -->"), false, "error preview does not echo offending tokens");
        assert.equal(await mermaidBlock.locator("pre").count(), 0, "error preview has no source block");

        await sourceButton.click();
        await mermaidSource.fill('graph LR; A[<script>alert(1)</script>] --> B[Fin]; click A "javascript:alert(1)"');
        await diagramButton.click();
        const escapedSvg = mermaidBlock.locator("svg[role='img']");
        await escapedSvg.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await mermaidBlock.locator("script").count(), 0);
        assert.equal(await mermaidBlock.locator("[href]").count(), 0);
        assert.ok((await escapedSvg.innerHTML()).includes("&lt;script&gt;"));
        assert.ok((await escapedSvg.innerHTML()).includes("javascript:") === false);

        await sourceButton.click();
        await mermaidSource.fill(REPORTED_MERMAID_SOURCE);
        await waitDraft(database, artifactId, (state) => {
          const block = blockOf(state, ids.mermaid);
          assert.ok(block !== undefined && block.type === "mermaidBlock");
          assert.equal(block.attrs.source, REPORTED_MERMAID_SOURCE);
        });
        await page.getByRole("button", { name: /^Mode: / }).click();
        await page.getByRole("menuitemradio", { name: /^Viewing\b/ }).click();
        const viewingSvg = mermaidBlock.locator("svg[role='img']");
        await viewingSvg.waitFor({ state: "visible", timeout: 5_000 });
        assert.ok(
          (await viewingSvg.textContent())!.includes("Mint (Scaled)"),
          "switching live source editing to Viewing renders the latest source",
        );
        await page.getByRole("button", { name: /^Mode: / }).click();
        await page.getByRole("menuitemradio", { name: /^Editing\b/ }).click();
        await mermaidSource.waitFor({ state: "visible", timeout: 5_000 });
        await diagramButton.click();
        const reportedSvg = mermaidBlock.locator("svg[role='img']");
        await reportedSvg.waitFor({ state: "visible", timeout: 5_000 });
        const reportedText = ((await reportedSvg.textContent()) ?? "").replace(/\s+/g, "");
        for (const expectedText of [
          "Mint (Scaled)",
          "api",
          "storage",
          "services",
          "DNS",
          "CDN",
          "Load Balancer",
          "Accounts API",
          "Read API",
          "Memory Cache",
          "Queue",
          "Transaction Extraction Service",
          "Category Service",
          "Budget Service",
          "Notification Service",
          "SQL Write Primary",
          "SQL Read Replicas",
          "Object Store",
        ]) {
          assert.ok(
            reportedText.includes(expectedText.replace(/\s+/g, "")),
            `rendered diagram contains ${expectedText}`,
          );
        }
        assert.equal(await reportedSvg.locator(".doc-mermaid-group").count(), 3);
        assert.equal(await reportedSvg.locator(".doc-mermaid-node").count(), 16);
        assert.equal(await reportedSvg.locator(".doc-mermaid-edge").count(), 19);
        assert.equal(await reportedSvg.locator(".doc-mermaid-edge[data-from='Client']").count(), 3);
        assert.equal(await reportedSvg.locator(".doc-mermaid-edge[data-from='accounts']").count(), 3);
        assert.equal(await reportedSvg.locator(".doc-mermaid-edge[data-from='queue'][data-to='tes']").count(), 1);
        assert.equal(await reportedSvg.locator(".doc-mermaid-edge[data-from='tes'][data-to='objectStore']").count(), 1);
        const sqlLink = reportedSvg.locator(
          ".doc-mermaid-edge[data-from='dbPrimary'][data-to='dbReplica'][data-directed='false'][data-dashed='true']",
        );
        assert.equal(await sqlLink.count(), 1, "dotted undirected SQL link is rendered");
        assert.equal(await sqlLink.locator("polygon").count(), 0);
        const cylinder = reportedSvg.locator(".doc-mermaid-node[data-node-id='dbPrimary']");
        assert.equal(await cylinder.getAttribute("data-shape"), "cylinder");
        assert.equal(await cylinder.locator("path").count(), 1);
        assert.equal(await cylinder.locator("ellipse").count(), 1);

        const svgBox = await reportedSvg.boundingBox();
        assert.ok(svgBox !== null, "reported svg has a box");
        const titleBox = await reportedSvg.locator(".doc-mermaid-title").boundingBox();
        assert.ok(titleBox !== null, "title has a visible box");
        assert.ok(titleBox.x >= svgBox.x - 1 && titleBox.y >= svgBox.y - 1, "title is not clipped at top-left");
        assert.ok(
          titleBox.x + titleBox.width <= svgBox.x + svgBox.width + 1 &&
            titleBox.y + titleBox.height <= svgBox.y + svgBox.height + 1,
          "title is not clipped at bottom-right",
        );
        const groupMembers: Record<string, string[]> = {
          api: ["web", "accounts", "read", "memoryCache"],
          storage: ["dbPrimary", "dbReplica", "objectStore"],
          services: ["tes", "category", "budget", "notif"],
        };
        for (const [groupId, members] of Object.entries(groupMembers)) {
          const group = reportedSvg.locator(`.doc-mermaid-group[data-group-id='${groupId}']`);
          assert.equal(await group.count(), 1);
          assert.equal(await group.getAttribute("data-group-label"), groupId);
          const groupBox = await group.locator("rect").boundingBox();
          const labelBox = await group.locator("text").boundingBox();
          assert.ok(groupBox !== null && labelBox !== null, `${groupId} boundary and label are visible`);
          assert.ok(
            groupBox.x >= svgBox.x - 1 &&
              groupBox.y >= svgBox.y - 1 &&
              groupBox.x + groupBox.width <= svgBox.x + svgBox.width + 1 &&
              groupBox.y + groupBox.height <= svgBox.y + svgBox.height + 1,
            `${groupId} boundary is not clipped`,
          );
          assert.ok(
            labelBox.x >= groupBox.x - 1 &&
              labelBox.y >= groupBox.y - 1 &&
              labelBox.x + labelBox.width <= groupBox.x + groupBox.width + 1 &&
              labelBox.y + labelBox.height <= groupBox.y + groupBox.height + 1,
            `${groupId} label stays inside its boundary`,
          );
          for (const member of members) {
            const nodeBox = await reportedSvg.locator(`.doc-mermaid-node[data-node-id='${member}']`).boundingBox();
            assert.ok(nodeBox !== null, `${member} is visible`);
            assert.ok(
              nodeBox.x >= groupBox.x - 1 &&
                nodeBox.y >= groupBox.y - 1 &&
                nodeBox.x + nodeBox.width <= groupBox.x + groupBox.width + 1 &&
                nodeBox.y + nodeBox.height <= groupBox.y + groupBox.height + 1,
              `${member} stays inside ${groupId}`,
            );
            assert.ok(
              nodeBox.x >= svgBox.x - 1 &&
                nodeBox.y >= svgBox.y - 1 &&
                nodeBox.x + nodeBox.width <= svgBox.x + svgBox.width + 1 &&
                nodeBox.y + nodeBox.height <= svgBox.y + svgBox.height + 1,
              `${member} is not clipped`,
            );
          }
        }
        for (const labelSource of [
          "graph TB\nA -->|yes| B",
          "graph BT\nA -->|yes| B",
          "graph LR\nA -->|skip when cached| B",
        ]) {
          await sourceButton.click();
          await mermaidSource.fill(labelSource);
          await waitDraft(database, artifactId, (blockState) => {
            const block = blockOf(blockState, ids.mermaid);
            assert.ok(block !== undefined && block.type === "mermaidBlock");
            assert.equal(block.attrs.source, labelSource);
          });
          await diagramButton.click();
          const labelSvg = mermaidBlock.locator("svg[role='img']");
          await labelSvg.waitFor({ state: "visible", timeout: 5_000 });
          const metrics = await labelSvg.evaluate((svgNode) => {
            type Measured = {
              getBBox(): { x: number; y: number; width: number; height: number };
              getAttribute(name: string): string | null;
              querySelector(selector: string): Measured | null;
              querySelectorAll(selector: string): ArrayLike<Measured>;
              textContent: string | null;
            };
            const svg = svgNode as unknown as Measured;
            const viewBox = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
            const label = svg.querySelector(".doc-mermaid-edge-label");
            if (label === null) return null;
            const labelBox = label.getBBox();
            const box = (element: Measured) => {
              const measured = element.getBBox();
              return { x: measured.x, y: measured.y, width: measured.width, height: measured.height };
            };
            const overlaps = (
              first: { x: number; y: number; width: number; height: number },
              second: { x: number; y: number; width: number; height: number },
            ) =>
              first.x < second.x + second.width &&
              first.x + first.width > second.x &&
              first.y < second.y + second.height &&
              first.y + first.height > second.y;
            const segmentHits = (
              startX: number,
              startY: number,
              endX: number,
              endY: number,
              rectangle: { x: number; y: number; width: number; height: number },
            ) => {
              let low = 0;
              let high = 1;
              const dx = endX - startX;
              const dy = endY - startY;
              const clip = (origin: number, delta: number, minimum: number, maximum: number) => {
                if (Math.abs(delta) < 1e-9) return origin > minimum && origin < maximum;
                const first = (minimum - origin) / delta;
                const second = (maximum - origin) / delta;
                low = Math.max(low, Math.min(first, second));
                high = Math.min(high, Math.max(first, second));
                return low < high;
              };
              if (!clip(startX, dx, rectangle.x, rectangle.x + rectangle.width)) return false;
              if (!clip(startY, dy, rectangle.y, rectangle.y + rectangle.height)) return false;
              return low < high;
            };
            const nodeOverlaps: number[] = [];
            const nodes = Array.from(svg.querySelectorAll(".doc-mermaid-node"));
            for (const node of nodes) {
              if (overlaps(labelBox, box(node))) nodeOverlaps.push(1);
            }
            const titleNode = svg.querySelector(".doc-mermaid-title");
            const titleOverlap = titleNode !== null && overlaps(labelBox, box(titleNode));
            let lineIntersect = false;
            for (const edge of Array.from(svg.querySelectorAll(".doc-mermaid-edge"))) {
              const line = edge.querySelector("line");
              if (line !== null) {
                const x1 = Number(line.getAttribute("x1"));
                const y1 = Number(line.getAttribute("y1"));
                const x2 = Number(line.getAttribute("x2"));
                const y2 = Number(line.getAttribute("y2"));
                if (segmentHits(x1, y1, x2, y2, labelBox)) lineIntersect = true;
                continue;
              }
              const path = edge.querySelector("path");
              const data = path?.getAttribute("d") ?? "";
              const points = [...data.matchAll(/([ML])\s*(-?[0-9.]+)\s+(-?[0-9.]+)/g)].map((match) => ({
                x: Number(match[2]),
                y: Number(match[3]),
              }));
              for (let index = 0; index + 1 < points.length; index += 1) {
                if (
                  segmentHits(points[index]!.x, points[index]!.y, points[index + 1]!.x, points[index + 1]!.y, labelBox)
                ) {
                  lineIntersect = true;
                }
              }
            }
            const labelInside =
              labelBox.x >= (viewBox[0] ?? 0) &&
              labelBox.y >= (viewBox[1] ?? 0) &&
              labelBox.x + labelBox.width <= (viewBox[0] ?? 0) + (viewBox[2] ?? 0) &&
              labelBox.y + labelBox.height <= (viewBox[1] ?? 0) + (viewBox[3] ?? 0);
            return {
              text: label.textContent ?? "",
              nodeOverlaps: nodeOverlaps.length,
              titleOverlap,
              lineIntersect,
              labelInside,
            };
          });
          assert.ok(metrics !== null, `label metrics are measured for ${labelSource}`);
          assert.equal(metrics.text.trim(), labelSource.includes("yes") ? "yes" : "skip when cached");
          assert.equal(metrics.nodeOverlaps, 0, `${labelSource} label avoids node boxes`);
          assert.equal(metrics.titleOverlap, false, `${labelSource} label avoids title`);
          assert.equal(metrics.lineIntersect, false, `${labelSource} label is not struck by its edge line`);
          assert.equal(metrics.labelInside, true, `${labelSource} label stays inside viewBox`);
        }
        const browserLabelCases: Array<{
          name: string;
          source: string;
          requireLegend?: boolean;
          minScreenHeight?: number;
          expectedNodeTexts?: string[];
          nodeTextJoined?: string[];
          nodeTextSpaced?: string[];
          matchingVisibleText?: string[];
          requireAllInline?: boolean;
        }> = [
          {
            name: "titled last no",
            source: [
              "---",
              "title: Deploy Flow",
              "---",
              "graph TB",
              "N1 -->|no| N3",
              "N1 -->|on success| N2",
              "N0 -->|sends event| N3",
              "N0 -->|no| N2",
            ].join("\n"),
          },
          {
            name: "12 parallel TB",
            source: ["graph TB", ...Array.from({ length: 12 }, (_, index) => `A -->|r${index + 1}| B`)].join("\n"),
            requireLegend: true,
          },
          {
            name: "12 parallel BT",
            source: ["graph BT", ...Array.from({ length: 12 }, (_, index) => `A -->|r${index + 1}| B`)].join("\n"),
            requireLegend: true,
          },
          {
            name: "8 parallel BT",
            source: ["graph BT", ...Array.from({ length: 8 }, (_, index) => `A -->|r${index + 1}| B`)].join("\n"),
          },
          {
            name: "credential crossings TB",
            source: [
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
          },
          {
            name: "six-way fanout TB",
            source: [
              "graph TB",
              "U -->|one| A",
              "U -->|two| B",
              "U -->|three| C",
              "U -->|four| D",
              "U -->|five| E",
              "U -->|six| F",
            ].join("\n"),
          },
          {
            name: "self loop LR",
            source: "graph LR\nA -->|loop back| A\nA -->|go| B",
          },
          {
            name: "repeated loops LR",
            source: "graph LR\nA -->|loop one| A\nA -->|loop two| A\nA -->|go| B",
          },
          {
            name: "opposite edges TB",
            source: "graph TB\nL -->|invalid| E\nE -->|try again| L",
            requireLegend: true,
          },
          {
            name: "last no LR",
            source: [
              "---",
              "title: Deploy Flow",
              "---",
              "graph LR",
              "N1 -->|no| N3",
              "N1 -->|on success| N2",
              "N0 -->|sends event| N3",
              "N0 -->|no| N2",
            ].join("\n"),
          },
          {
            name: "fanout four TB",
            source: ["graph TB", "U -->|u-to-a| A", "U -->|u-to-b| B", "U -->|u-to-c| C", "U -->|u-to-d| D"].join("\n"),
          },
          {
            name: "fanout four LR",
            source: ["graph LR", "U -->|u-to-a| A", "U -->|u-to-b| B", "U -->|u-to-c| C", "U -->|u-to-d| D"].join("\n"),
          },
          {
            name: "repeated names legend",
            source: ["graph TB", ...Array.from({ length: 4 }, (_, index) => `A[Node] -->|t${index + 1}| B[Node]`)].join(
              "\n",
            ),
            requireLegend: true,
          },
          {
            name: "undirected parallel legend",
            source: ["graph TB", ...Array.from({ length: 12 }, (_, index) => `A -.-|r${index + 1}| B`)].join("\n"),
            requireLegend: true,
          },
          {
            name: "wide CJK inline",
            source: "graph LR\nA[ユーザー認証サービス入口] -->|有効な資格情報を送信する| B[ユーザー認証サービス出口]",
            expectedNodeTexts: ["ユーザー認証サービス入口", "ユーザー認証サービス出口"],
          },
          {
            name: "wide CJK parallel legend",
            source:
              "graph LR\nA[ユーザー認証サービス入口] -->|有効な資格情報を送信する| B[ユーザー認証サービス出口]\nA -->|二番目の平行的なラベル| B",
            requireLegend: true,
            expectedNodeTexts: ["ユーザー認証サービス入口", "ユーザー認証サービス出口"],
          },
          {
            name: "wide capitals inline",
            source: "graph LR; A -->|WWWWMMMMWWWWMMMM| B",
            expectedNodeTexts: ["A", "B"],
          },
          {
            name: "emoji inline",
            source: "graph LR\nA[🚀 入口] -->|🚀🎯 実行 漢字| B[🎯 出口]",
            expectedNodeTexts: ["🚀 入口", "🎯 出口"],
          },
          {
            name: "emoji parallel legend",
            source: "graph TB\nA[🚀 入口] -->|🚀🎯 実行| B[🎯 出口]\nA -->|🚀🎯 実行2| B\nA -->|🚀 3| B",
            requireLegend: true,
            expectedNodeTexts: ["🚀 入口", "🎯 出口"],
          },
          {
            name: "duplicate names visible and legend",
            source: [
              "graph TB",
              "A[Node] -->|one| B[Node]",
              "A -->|two| B",
              "C[Node] -->|three| D[Node (A)]",
              "C -->|four| D",
            ].join("\n"),
            requireLegend: true,
            expectedNodeTexts: ["Node (A)", "Node (A) (D)", "Node (B)", "Node (C)"],
          },
          {
            name: "bidirectional parallel legend",
            source: ["graph TB", ...Array.from({ length: 4 }, (_, index) => `A <-->|b${index + 1}| B`)].join("\n"),
            requireLegend: true,
            expectedNodeTexts: ["A", "B"],
          },
          {
            name: "exact glyphs inline check",
            source: "graph LR\nA -->|✅✅✅✅✅✅| B",
            requireAllInline: true,
            expectedNodeTexts: ["A", "B"],
          },
          {
            name: "exact stars inline",
            source: "graph LR\nA -->|⭐⭐⭐⭐⭐| B",
            requireAllInline: true,
            expectedNodeTexts: ["A", "B"],
          },
          {
            name: "exact warning FE0F inline",
            source: "graph LR\nA -->|⚠️⚠️⚠️⚠️| B",
            requireAllInline: true,
            expectedNodeTexts: ["A", "B"],
          },
          {
            name: "exact at percent inline",
            source: "graph LR\nA -->|@@@@%%%%| B",
            requireAllInline: true,
            expectedNodeTexts: ["A", "B"],
          },
          {
            name: "wide Cyrillic capitals inline",
            source: "graph LR\nA -->|ШЩЖЮШЩЖЮ| B",
            requireAllInline: true,
            expectedNodeTexts: ["A", "B"],
          },
          {
            name: "exact glyph legend endpoints",
            source: "graph TB\nA[✅✅✅✅✅✅] -->|⚠️⚠️⚠️⚠️| B[⭐⭐⭐⭐⭐]\nA -->|@@@@%%%%| B\nA -->|ШЩЖЮШЩЖЮ| B",
            requireLegend: true,
            expectedNodeTexts: ["✅✅✅✅✅✅", "⭐⭐⭐⭐⭐"],
          },
          {
            name: "long duplicate names and east west",
            source: [
              "graph TB",
              "A[Payments settlement service production cluster primary region] -->|one| B[Payments settlement service production cluster primary region]",
              "A -->|two| B",
              "C[Payments settlement service production cluster primary region east] -->|three| D[Payments settlement service production cluster primary region west]",
              "C -->|four| D",
            ].join("\n"),
            requireLegend: true,
            matchingVisibleText: ["(A)", "(B)", "east", "west"],
          },
          {
            name: "unbroken CJK rectangle and cylinder",
            source: `graph TB\nA[${"認".repeat(40)}] -->|接続| B[(${"庫".repeat(26)})]`,
            nodeTextJoined: ["認".repeat(40), "庫".repeat(26)],
          },
          {
            name: "FE0F repeated twenty grapheme wrap",
            source: `graph TB\nA[A${"⚠️".repeat(20)}] --> B`,
            nodeTextJoined: [`A${"⚠️".repeat(20)}`, "B"],
          },
          {
            name: "ZWJ family repeated six grapheme wrap",
            source: `graph TB\nA[${"👨‍👩‍👧‍👦".repeat(6)}] --> B`,
            nodeTextJoined: ["👨‍👩‍👧‍👦".repeat(6), "B"],
          },
          {
            name: "long diamond question text corners in polygon",
            source: `graph TB\nA{Why did the deployment pipeline fail to complete the requested production release schedule for the region?} -->|explain| B`,
            nodeTextSpaced: [
              "Why did the deployment pipeline fail to complete the requested production release schedule for the region?",
              "B",
            ],
          },
          {
            name: "160-char CJK circle and stadium outlines",
            source: `graph TB\nA((${"認".repeat(160)})) -->|circle| B([${"庫".repeat(160)}])`,
            nodeTextJoined: ["認".repeat(160), "庫".repeat(160)],
          },
          {
            name: "whitespace-normalized duplicate node names",
            source: ["graph TB", "A[Load  Balancer] -->|one| B[Load Balancer]", "A -->|two| B"].join("\n"),
            requireLegend: true,
            expectedNodeTexts: ["Load Balancer (A)", "Load Balancer (B)"],
          },
          {
            name: "hard-wrap underscore duplicate lines",
            source: [
              "graph TB",
              "A[customer_transaction_extraction_service_primary] -->|one| B[customer_transaction_extr action_service_primary]",
              "A -->|two| B",
            ].join("\n"),
            requireLegend: true,
            matchingVisibleText: ["(A)", "(B)"],
          },
          {
            name: "hard-wrap CJK space duplicate lines",
            source: [
              "graph TB",
              `A[${"認".repeat(28)}] -->|one| B[${"認".repeat(14)} ${"認".repeat(14)}]`,
              "A -->|two| B",
            ].join("\n"),
            requireLegend: true,
            matchingVisibleText: ["(A)", "(B)"],
          },
          {
            name: "large labelled 200/400",
            source: labeledLargeSource(),
            requireLegend: true,
          },
          ...["TB", "BT", "LR", "RL"].map((direction) => ({
            name: `all 19 labels ${direction}`,
            source: labeledIssueSampleSource(direction),
            ...(direction === "LR" || direction === "RL" ? { minScreenHeight: 9 } : {}),
          })),
        ];
        for (const browserCase of browserLabelCases) {
          await sourceButton.click();
          await mermaidSource.fill(browserCase.source);
          await waitDraft(database, artifactId, (blockState) => {
            const block = blockOf(blockState, ids.mermaid);
            assert.ok(block !== undefined && block.type === "mermaidBlock");
            assert.equal(block.attrs.source, browserCase.source);
          });
          await diagramButton.click();
          const caseSvg = mermaidBlock.locator("svg[role='img']");
          await caseSvg.waitFor({ state: "visible", timeout: 5_000 });
          const labelMetrics = await measureMermaidLabels(page, `[data-node-id="${ids.mermaid}"] svg[role='img']`);
          assertMermaidLabelMetrics(labelMetrics, browserCase.source, browserCase.name, browserCase);
        }
        await sourceButton.click();
        await mermaidSource.fill(REPORTED_MERMAID_SOURCE);
        await waitDraft(database, artifactId, (blockState) => {
          const block = blockOf(blockState, ids.mermaid);
          assert.ok(block !== undefined && block.type === "mermaidBlock");
          assert.equal(block.attrs.source, REPORTED_MERMAID_SOURCE);
        });
        await diagramButton.click();
        await mermaidBlock.locator("svg[role='img']").waitFor({ state: "visible", timeout: 5_000 });
        await waitSaved(page);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        const reloadedReported = page.locator(`[data-node-id="${ids.mermaid}"]`);
        const reloadedReportedSvg = reloadedReported.locator("svg[role='img']");
        await reloadedReportedSvg.waitFor({ state: "visible", timeout: 5_000 });
        assert.ok(
          (await reloadedReportedSvg.textContent())?.includes("Mint (Scaled)"),
          "reported diagram survives reload",
        );
        assert.equal(await reloadedReportedSvg.locator(".doc-mermaid-group").count(), 3);
        assert.equal(await reloadedReportedSvg.locator(".doc-mermaid-node").count(), 16);
        assert.equal(await reloadedReportedSvg.locator(".doc-mermaid-edge").count(), 19);
        await reloadedReported.getByRole("button", { name: "Mermaid source view" }).click();
        const reloadedSource = reloadedReported.getByLabel("Mermaid source");
        await reloadedSource.waitFor({ state: "visible", timeout: 5_000 });
        await reloadedSource.fill("graph TB\nClient -->");
        await waitDraft(database, artifactId, (state) => {
          const block = blockOf(state, ids.mermaid);
          assert.ok(block !== undefined && block.type === "mermaidBlock");
          assert.equal(block.attrs.source, "graph TB\nClient -->");
        });
        await reloadedReported.getByRole("button", { name: "Mermaid diagram view" }).click();
        const reloadedError = reloadedReported.getByRole("alert");
        await reloadedError.waitFor({ state: "visible", timeout: 5_000 });
        const reloadedErrorText = (await reloadedError.textContent()) ?? "";
        assert.match(reloadedErrorText, /This diagram has an error on line 2, column [0-9]+\./);
        assert.equal(reloadedErrorText.includes("Client"), false, "line error never echoes source");
        assert.equal(await reloadedReported.locator("pre").count(), 0, "error preview never shows a source block");
        await reloadedReported.getByRole("button", { name: "Mermaid source view" }).click();
        await reloadedSource.fill(REPORTED_MERMAID_SOURCE);
        await waitDraft(database, artifactId, (state) => {
          const block = blockOf(state, ids.mermaid);
          assert.ok(block !== undefined && block.type === "mermaidBlock");
          assert.equal(block.attrs.source, REPORTED_MERMAID_SOURCE);
        });
        await reloadedReported.getByRole("button", { name: "Mermaid diagram view" }).click();
        const fixedSvg = reloadedReported.locator("svg[role='img']");
        await fixedSvg.waitFor({ state: "visible", timeout: 5_000 });
        assert.ok((await fixedSvg.textContent())?.includes("Mint (Scaled)"), "fixing source restores the diagram");
        assert.equal(await fixedSvg.locator(".doc-mermaid-group").count(), 3);

        const mathBlock = page.locator(`[data-node-id="${ids.math}"]`);
        await mathBlock.waitFor({ state: "visible", timeout: 10_000 });
        const mathPreview = mathBlock.locator("[data-math-preview]");
        await mathPreview.waitFor({ state: "visible", timeout: 5_000 });
        assert.ok((await mathPreview.innerHTML()).includes("<mfrac"));
        assert.ok((await mathPreview.innerHTML()).includes("<msqrt"));
        const mathSource = mathBlock.getByLabel("Math source");
        await mathSource.fill("\\frac{a}");
        const mathError = mathBlock.getByRole("alert");
        await mathError.waitFor({ state: "visible", timeout: 5_000 });
        assert.match((await mathError.textContent())?.toLowerCase() ?? "", /formula/);
        assert.ok((await mathError.textContent())?.includes("\\frac{a}"));
        await mathSource.fill("\\text{<script>alert(1)</script>}");
        await page.waitForFunction(
          (selector) => document.querySelector(selector)?.querySelector("script") === null,
          `[data-node-id="${ids.math}"]`,
          { timeout: 5_000 },
        );
        assert.equal(await mathBlock.locator("script").count(), 0);
        assert.ok((await mathPreview.innerHTML()).includes("&lt;script&gt;"));
        await mathSource.fill("\\sqrt{x^2}");
        await waitDraft(database, artifactId, (state) => {
          const block = blockOf(state, ids.math);
          assert.ok(block !== undefined && block.type === "mathBlock");
          assert.equal(block.attrs.source, "\\sqrt{x^2}");
        });
        assert.ok((await mathPreview.innerHTML()).includes("<msqrt"));
        assert.ok((await mathPreview.innerHTML()).includes("<msup"));

        const inlineInput = page.getByLabel("Inline math source");
        await inlineInput.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await inlineInput.inputValue(), "x^2 + y^2");
        const inlinePreview = page.locator('[data-inline-preview="math"]');
        assert.ok((await inlinePreview.innerHTML()).includes("<msup"));
        await inlineInput.fill("x^");
        const inlineError = page.locator('[data-inline-error="math"]');
        await inlineError.waitFor({ state: "visible", timeout: 5_000 });
        await inlineInput.fill("a_1 + b^2");
        await waitDraft(database, artifactId, (state) => {
          const paragraph = blockOf(state, ids.inline);
          assert.ok(paragraph !== undefined && paragraph.type === "paragraph");
          const mathNode = paragraph.content.find((child) => child.type === "mathInline");
          assert.ok(mathNode !== undefined && mathNode.type === "mathInline");
          assert.equal(mathNode.attrs.source, "a_1 + b^2");
        });
        assert.ok((await inlinePreview.innerHTML()).includes("<msub"));
        assert.ok((await inlinePreview.innerHTML()).includes("<msup"));

        const beforeSeq = (await draftState(database, artifactId)).seq;
        await page.locator(`[data-node-id="${ids.after}"]`).click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.getByRole("menuitem", { name: "Mermaid diagram", exact: true }).click();
        await waitDraft(database, artifactId, (state) => {
          assert.ok(
            state.doc.content.some((block) => block.type === "mermaidBlock" && block.attrs.nodeId !== ids.mermaid),
            "inserting a mermaid block persists a new block",
          );
        });
        await page.locator(`[data-node-id="${ids.after}"]`).click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.getByRole("menuitem", { name: "Math block", exact: true }).click();
        await waitDraft(database, artifactId, (state) => {
          assert.ok(
            state.doc.content.some((block) => block.type === "mathBlock" && block.attrs.nodeId !== ids.math),
            "inserting a math block persists a new block",
          );
        });
        assert.ok((await draftState(database, artifactId)).seq > beforeSeq);
        await waitSaved(page);

        const current = await draftState(database, artifactId);
        const mermaidBlockNow = blockOf(current.state, ids.mermaid);
        assert.ok(mermaidBlockNow !== undefined && mermaidBlockNow.type === "mermaidBlock");
        assert.ok(mermaidBlockNow.attrs.source.includes("Mint (Scaled)"));

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        const reloadedCode = page.locator(`[data-node-id="${ids.code}"]`);
        await reloadedCode.waitFor({ state: "visible", timeout: 10_000 });
        assert.ok((await reloadedCode.locator("code").first().textContent())?.includes("// editado"));
        const reloadedToolbar = reloadedCode.locator(".doc-code-toolbar");
        const reloadedCombo = reloadedToolbar.getByRole("combobox", { name: "Code language" });
        assert.equal((await reloadedCombo.innerText()).trim(), "Python");
        assert.equal(await reloadedToolbar.locator(".doc-code-copy").getAttribute("data-copied"), "false");
        const reloadedMath = page.locator(`[data-node-id="${ids.math}"]`);
        assert.ok((await reloadedMath.locator("[data-math-preview]").innerHTML()).includes("<msqrt"));
        const reloadedInline = page.getByLabel("Inline math source");
        assert.equal(await reloadedInline.inputValue(), "a_1 + b^2");
        assert.equal(await page.locator(".doc-editor-content script").count(), 0);

        const themeColors = () =>
          page.evaluate(() => {
            const trigger = document.querySelector(".doc-code-toolbar [role='combobox']");
            const style = trigger === null ? null : getComputedStyle(trigger);
            return {
              theme: document.documentElement.dataset.theme ?? null,
              background: style?.backgroundColor ?? "",
              color: style?.color ?? "",
            };
          });
        await page.emulateMedia({ colorScheme: "light" });
        await page.waitForFunction(() => document.documentElement.dataset.theme === "light", null, {
          timeout: 5_000,
        });
        await page.waitForTimeout(200);
        const lightTheme = await themeColors();
        await page.emulateMedia({ colorScheme: "dark" });
        await page.waitForFunction(() => document.documentElement.dataset.theme === "dark", null, { timeout: 5_000 });
        await page.waitForTimeout(200);
        const darkTheme = await themeColors();
        assert.notEqual(lightTheme.background, darkTheme.background, "language trigger follows theme tokens");
        assert.notEqual(lightTheme.color, darkTheme.color, "language trigger text follows theme tokens");
        await page.emulateMedia({ colorScheme: "light" });

        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(150);
        await reloadedCode.scrollIntoViewIfNeeded();
        const mobileCombo = reloadedToolbar.getByRole("combobox", { name: "Code language" });
        const mobileWrap = reloadedToolbar.getByRole("button", { name: "Toggle line wrap" });
        const mobileLines = reloadedToolbar.getByRole("button", { name: "Toggle line numbers" });
        const mobileCopy = reloadedToolbar.getByRole("button", { name: "Copy code" });
        const mobileToolbarBox = await reloadedToolbar.boundingBox();
        const mobileComboBox = await mobileCombo.boundingBox();
        const mobileWrapBox = await mobileWrap.boundingBox();
        const mobileLinesBox = await mobileLines.boundingBox();
        const mobileCopyBox = await mobileCopy.boundingBox();
        assert.ok(mobileToolbarBox && mobileComboBox && mobileWrapBox && mobileLinesBox && mobileCopyBox);
        assert.ok(Math.abs(mobileToolbarBox.height - 57) <= 2, "narrow toolbar is 57 px high");
        assert.ok(Math.abs(mobileComboBox.height - 44) <= 1, "narrow language control is 44 px high");
        assert.ok(Math.abs(mobileWrapBox.height - 44) <= 1, "narrow Wrap control is 44 px high");
        assert.ok(Math.abs(mobileLinesBox.width - 44) <= 1 && Math.abs(mobileLinesBox.height - 44) <= 1);
        assert.ok(Math.abs(mobileCopyBox.width - 44) <= 1 && Math.abs(mobileCopyBox.height - 44) <= 1);
        assert.ok(
          Math.abs(mobileCopyBox.x + mobileCopyBox.width - (mobileToolbarBox.x + mobileToolbarBox.width - 8)) <= 2,
        );
        const mobileStatus = reloadedToolbar.locator('[role="status"]');
        assert.equal(await mobileStatus.count(), 1, "status live region is rendered before Copy at 390px");
        assert.equal(await mobileStatus.getAttribute("role"), "status");
        assert.equal(await mobileStatus.getAttribute("aria-live"), "polite");
        assert.notEqual(
          await mobileStatus.evaluate((node) => getComputedStyle(node as unknown as BrowserElement).display),
          "none",
          "empty status stays rendered at 390px",
        );
        assert.equal(await reloadedToolbar.getByRole("status").count(), 1, "390px accessibility tree exposes status");
        assert.match(
          await reloadedToolbar.ariaSnapshot(),
          /\bstatus\b/,
          "390px accessibility snapshot exposes status before Copy",
        );

        await mobileCombo.click();
        const sheet = page.getByRole("dialog", { name: "Code language" });
        await sheet.waitFor({ state: "visible", timeout: 5_000 });
        const sheetBox = await sheet.boundingBox();
        assert.ok(sheetBox !== null);
        assert.ok(sheetBox.height <= 844 * 0.7 + 1, "narrow language sheet stays under 70% of the viewport");
        const sheetOption = sheet.getByRole("option", { name: "Auto", exact: true });
        const sheetOptionBox = await sheetOption.boundingBox();
        assert.ok(sheetOptionBox !== null && Math.abs(sheetOptionBox.height - 44) <= 1);
        await page.keyboard.press("Escape");
        await sheet.waitFor({ state: "hidden", timeout: 5_000 });
        await page.waitForTimeout(200);
        assert.equal(
          await page.evaluate(
            () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? null,
          ),
          "Code language",
        );
        await mobileCombo.click();
        await sheet.waitFor({ state: "visible", timeout: 5_000 });
        await page.mouse.click(10, 10);
        await sheet.waitFor({ state: "hidden", timeout: 5_000 });
        await mobileCombo.click();
        await sheet.waitFor({ state: "visible", timeout: 5_000 });
        await page.keyboard.press("Tab");
        await sheet.waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(
          await page.evaluate(
            () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? null,
          ),
          "Toggle line wrap",
          "Tab from the narrow language sheet advances to Wrap",
        );
        await mobileCombo.focus();
        await page.keyboard.press("Shift+Tab");
        const previousFocus = await page.evaluate(
          () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? null,
        );
        assert.notEqual(previousFocus, "Code language");
        await mobileCombo.click();
        await sheet.waitFor({ state: "visible", timeout: 5_000 });
        await page.keyboard.press("Shift+Tab");
        await sheet.waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(
          await page.evaluate(
            () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? null,
          ),
          previousFocus,
          "Shift+Tab from the narrow language sheet advances backwards",
        );

        const touchBackdrop = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie,
          viewport: { width: 390, height: 844 },
          hasTouch: true,
        });
        try {
          const touchPage = touchBackdrop.page;
          const touchBlock = touchPage.locator(`[data-node-id="${ids.code}"]`);
          await touchBlock.waitFor({ state: "visible", timeout: 10_000 });
          const touchCombo = touchBlock.getByRole("combobox", { name: "Code language" });
          const touchWrap = touchBlock.getByRole("button", { name: "Toggle line wrap" });
          await touchCombo.evaluate((node) =>
            (node as unknown as { scrollIntoView(options: { block: string }): void }).scrollIntoView({
              block: "start",
            }),
          );
          await touchPage.waitForTimeout(100);
          const wrapBox = await touchWrap.boundingBox();
          assert.ok(wrapBox !== null);
          const wrapCenter = { x: wrapBox.x + wrapBox.width / 2, y: wrapBox.y + wrapBox.height / 2 };
          await touchCombo.tap();
          const touchSheet = touchPage.getByRole("dialog", { name: "Code language" });
          await touchSheet.waitFor({ state: "visible", timeout: 5_000 });
          const touchSheetBox = await touchSheet.boundingBox();
          assert.ok(touchSheetBox !== null);
          assert.ok(wrapCenter.y < touchSheetBox.y, "Wrap sits behind the sheet backdrop");
          const hitAtWrap = await touchPage.evaluate(({ x, y }) => {
            const doc = document as unknown as {
              elementFromPoint(x: number, y: number): BrowserElement | null;
            };
            const hit = doc.elementFromPoint(x, y);
            return { role: hit?.getAttribute("role") ?? null, ariaHidden: hit?.getAttribute("aria-hidden") ?? null };
          }, wrapCenter);
          assert.notEqual(hitAtWrap.role, "dialog", "Wrap coordinates are over the backdrop, not the sheet panel");
          await touchPage.touchscreen.tap(wrapCenter.x, wrapCenter.y);
          await touchSheet.waitFor({ state: "hidden", timeout: 5_000 });
          assert.equal(await touchWrap.getAttribute("aria-pressed"), "false", "backdrop tap over Wrap keeps Wrap off");
          assert.equal(
            await touchBlock.getAttribute("data-wrap"),
            "false",
            "backdrop tap over Wrap does not change code",
          );

          const backLink = touchPage.getByRole("link", { name: "Back to library" });
          const backLinkBox = await backLink.boundingBox();
          assert.ok(backLinkBox !== null);
          await touchCombo.tap();
          await touchSheet.waitFor({ state: "visible", timeout: 5_000 });
          assert.equal(
            await touchPage.evaluate(() => document.getElementById("root")?.getAttribute("aria-hidden")),
            "true",
            "the sheet hides the app root from assistive technology while open",
          );
          assert.equal(
            (await touchPage.locator("body").ariaSnapshot()).includes("Código, Mermaid y matemáticas"),
            false,
            "the sheet hides background document content from the accessibility tree",
          );
          await touchPage.touchscreen.tap(
            backLinkBox.x + backLinkBox.width / 2,
            backLinkBox.y + backLinkBox.height / 2,
          );
          await touchSheet.waitFor({ state: "hidden", timeout: 5_000 });
          await touchPage.waitForTimeout(200);
          assert.equal(new URL(touchPage.url()).pathname, `/edit/${artifactId}`, "backdrop tap does not navigate away");
          assert.equal(
            await touchPage.evaluate(() => document.getElementById("root")?.getAttribute("aria-hidden")),
            null,
            "closing the sheet restores the app root to assistive technology",
          );
          assert.equal(
            (await touchPage.locator("body").ariaSnapshot()).includes("Código, Mermaid y matemáticas"),
            true,
            "closing the sheet restores background document content to the accessibility tree",
          );
        } finally {
          await touchBackdrop.context.close();
        }

        await mobileCopy.click();
        await reloadedToolbar.getByText("Copied code.").waitFor({ state: "visible", timeout: 5_000 });
        const mobileStatusBox = await mobileStatus.boundingBox();
        const mobileToolbarAfter = await reloadedToolbar.boundingBox();
        const mobileBodyBox = await reloadedCode.locator(".doc-code-body").boundingBox();
        assert.ok(mobileStatusBox && mobileToolbarAfter && mobileBodyBox);
        assert.ok(
          mobileStatusBox.y + mobileStatusBox.height <= mobileToolbarAfter.y + 1,
          "narrow status floats above the toolbar",
        );
        assert.ok(
          mobileStatusBox.x >= mobileToolbarAfter.x - 1 &&
            mobileStatusBox.x + mobileStatusBox.width <= mobileToolbarAfter.x + mobileToolbarAfter.width + 1,
          "narrow status stays inside the toolbar width",
        );
        assert.ok(mobileStatusBox.y + mobileStatusBox.height <= mobileBodyBox.y + 1, "status does not cover code");
        const mobileComboAfter = await mobileCombo.boundingBox();
        const mobileWrapAfter = await mobileWrap.boundingBox();
        const mobileLinesAfter = await mobileLines.boundingBox();
        const mobileCopyAfter = await mobileCopy.boundingBox();
        assert.ok(mobileComboAfter && mobileWrapAfter && mobileLinesAfter && mobileCopyAfter);
        for (const [before, after] of [
          [mobileComboBox, mobileComboAfter],
          [mobileWrapBox, mobileWrapAfter],
          [mobileLinesBox, mobileLinesAfter],
          [mobileCopyBox, mobileCopyAfter],
        ] as const) {
          assert.ok(Math.abs(before.x - after.x) <= 1 && Math.abs(before.y - after.y) <= 1);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(150);
        await page.waitForFunction(
          (selector) => document.querySelector(selector)?.getAttribute("data-copied") === "false",
          `[data-node-id="${ids.code}"] .doc-code-copy`,
          { timeout: 5_000 },
        );

        const reader = await seedTrustedAccount(database, { name: "Code Toolbar Reader" });
        await database.pool.query(
          `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
          [artifactId, reader.userId, owner.userId],
        );
        const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, reader);
        const readerSession = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie: readerCookie,
          readOnly: true,
        });
        try {
          const readerBlock = readerSession.page.locator(`[data-node-id="${ids.code}"]`);
          await readerBlock.waitFor({ state: "visible", timeout: 10_000 });
          const readerCombo = readerBlock.getByRole("combobox", { name: "Code language" });
          await readerCombo.waitFor({ state: "visible", timeout: 5_000 });
          assert.equal(await readerCombo.isDisabled(), true, "read-only disables the language combobox");
          assert.equal(
            await readerBlock.getByRole("button", { name: "Toggle line wrap" }).isDisabled(),
            true,
            "read-only disables Wrap",
          );
          assert.equal(
            await readerBlock.getByRole("button", { name: "Toggle line numbers" }).isDisabled(),
            true,
            "read-only disables line numbers",
          );
          const readerCopy = readerBlock.getByRole("button", { name: "Copy code" });
          assert.equal(await readerCopy.isEnabled(), true, "read-only keeps Copy enabled");
          await readerCopy.focus();
          await readerSession.page.getByRole("tooltip").waitFor({ state: "visible", timeout: 1_000 });
          await readerCopy.click();
          await readerBlock.getByText("Copied code.").waitFor({ state: "visible", timeout: 5_000 });
          const readerSource = await readerBlock.locator("code").first().textContent();
          assert.equal(await readerSession.page.evaluate(() => navigator.clipboard.readText()), readerSource);
        } finally {
          await readerSession.context.close();
        }

        const touchSession = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie,
          viewport: { width: 390, height: 844 },
          hasTouch: true,
        });
        try {
          const touchPage = touchSession.page;
          const touchBlock = touchPage.locator(`[data-node-id="${ids.code}"]`);
          await touchBlock.waitFor({ state: "visible", timeout: 10_000 });
          const touchToolbar = touchBlock.locator(".doc-code-toolbar");
          const touchStatus = touchToolbar.locator('[role="status"]');
          const touchCopy = touchToolbar.getByRole("button", { name: "Copy code" });
          const touchStatusSelector = `[data-node-id="${ids.code}"] .doc-code-toolbar [role="status"]`;
          assert.equal(await touchStatus.count(), 1);
          assert.equal(await touchStatus.getAttribute("role"), "status");
          assert.equal(await touchStatus.getAttribute("aria-live"), "polite");
          assert.equal(await touchToolbar.getByRole("status").count(), 1);
          assert.match(await touchToolbar.ariaSnapshot(), /\bstatus\b/);
          assert.notEqual(
            await touchStatus.evaluate((node) => getComputedStyle(node as unknown as BrowserElement).display),
            "none",
          );
          const touchSource = await touchBlock.locator("code").first().textContent();
          await touchPage.evaluate(() => {
            const doc = document as unknown as {
              __execResult?: boolean;
              __copiedText?: string;
              execCommand(command: string): boolean;
            };
            doc.execCommand = (command: string) => {
              const active = document.activeElement as unknown as BrowserElement | null;
              doc.__copiedText = active?.value ?? "";
              return command === "copy" && doc.__execResult === true;
            };
            doc.__execResult = true;
          });
          await touchPage.evaluate(() => {
            Object.defineProperty(navigator, "clipboard", {
              configurable: true,
              value: {
                writeText: () => Promise.reject(new Error("denied")),
                readText: () => Promise.resolve(""),
              },
            });
          });
          const statusTopmost = async (message: string) => {
            await touchPage.waitForFunction(
              ([selector, text]) => document.querySelector(selector)?.textContent === text,
              [touchStatusSelector, message] as const,
              { timeout: 5_000 },
            );
            const top = await touchStatus.evaluate((node) => {
              const el = node as unknown as BrowserElement;
              const rect = el.getBoundingClientRect();
              const doc = document as unknown as {
                elementFromPoint(x: number, y: number): BrowserElement | null;
              };
              const hit = doc.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
              return {
                text: el.textContent ?? "",
                hitRole: hit?.getAttribute("role") ?? null,
                hitTag: hit?.tagName ?? null,
                display: getComputedStyle(el).display,
              };
            });
            assert.equal(top.text, message);
            assert.equal(top.hitRole, "status", `status is topmost for ${message}`);
            assert.equal(top.hitTag, "SPAN", `status element is topmost for ${message}`);
            assert.notEqual(top.display, "none");
            assert.equal(await touchPage.getByRole("tooltip").count(), 0, `tooltip stays hidden for ${message}`);
          };
          await touchCopy.tap();
          await statusTopmost("Copied code.");
          assert.equal(
            await touchPage.evaluate(() => {
              const doc = document as unknown as { __copiedText?: string };
              return doc.__copiedText ?? "";
            }),
            touchSource,
            "fallback copies the raw source",
          );
          assert.equal(await touchCopy.getAttribute("data-copied"), "true");
          assert.equal(await touchCopy.evaluate((node) => node === document.activeElement), true);
          await touchPage.evaluate(() => {
            const doc = document as unknown as { __execResult?: boolean };
            doc.__execResult = false;
          });
          await touchCopy.tap();
          await statusTopmost("Copy failed.");
          assert.equal(await touchCopy.getAttribute("data-copied"), "false");
          assert.equal(await touchCopy.evaluate((node) => node === document.activeElement), true);
          await touchCopy.evaluate((node) => (node as unknown as BrowserElement).blur());
          await touchCopy.focus();
          await touchPage.waitForTimeout(400);
          assert.equal(
            await touchPage.getByRole("tooltip").count(),
            0,
            "tooltip remains suppressed while status is shown",
          );
          await touchPage.waitForFunction(
            (selector) => document.querySelector(selector)?.textContent === "",
            touchStatusSelector,
            { timeout: 5_000 },
          );
          assert.equal(await touchStatus.getAttribute("role"), "status");
          assert.equal(await touchStatus.getAttribute("aria-live"), "polite");
          assert.equal(await touchToolbar.getByRole("status").count(), 1);
          await touchCopy.evaluate((node) => (node as unknown as BrowserElement).blur());
          await touchCopy.focus();
          const touchTooltip = touchPage.getByRole("tooltip");
          await touchTooltip.waitFor({ state: "visible", timeout: 1_000 });
          assert.equal((await touchTooltip.textContent())?.trim(), "Copy code");
        } finally {
          await touchSession.context.close();
        }

        const failureCopy = reloadedCode.getByRole("button", { name: "Copy code" });
        const failureIconBefore = await failureCopy.innerHTML();
        await page.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: () => Promise.reject(new Error("denied")),
              readText: () => Promise.resolve(""),
            },
          });
          document.execCommand = () => false;
        });
        await failureCopy.click();
        const failureStatus = reloadedToolbar.locator('[role="status"]');
        await page.waitForFunction(
          (selector) => document.querySelector(selector)?.textContent === "Copy failed.",
          `[data-node-id="${ids.code}"] .doc-code-toolbar [role="status"]`,
          { timeout: 5_000 },
        );
        assert.ok((await failureStatus.getAttribute("class"))?.includes("doc-code-status-bad"));
        assert.equal(await failureCopy.getAttribute("data-copied"), "false");
        assert.equal(await failureCopy.innerHTML(), failureIconBefore, "failure keeps the copy icon");
        await new Promise((resolve) => setTimeout(resolve, 3100));
        assert.equal((await failureStatus.textContent())?.trim(), "");

        assert.equal(
          consoleErrors.some((message) =>
            /Cannot read|Attempted to synchronously unmount|Render methods should be a pure function/.test(message),
          ),
          false,
          "no runtime page errors or nested React root updates",
        );
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
