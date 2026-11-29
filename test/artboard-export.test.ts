import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { InteriorNode, InteriorSnapshot } from "../packages/domain/src/interior-protocol.ts";
import {
  ARTBOARD_EXPORT_BLOCKED,
  ARTBOARD_EXPORT_EMPTY,
  ARTBOARD_EXPORT_FAILED,
  ARTBOARD_EXPORT_MAX_PIXELS,
  ARTBOARD_EXPORT_SCALES,
  ARTBOARD_EXPORT_TITLE,
  ARTBOARD_EXPORT_UNAVAILABLE,
  artboardExportDocumentOf,
  artboardExportFilenameOf,
  artboardExportRefusalOf,
  artboardExportRegionOf,
  artboardExportRemoteOf,
  artboardExportRootStyleOf,
  artboardExportSvgOf,
} from "../apps/dashboard/src/artboard-export.ts";
import {
  interiorPropertiesMarkup,
  interiorPropertiesViewOf,
  interiorPropertiesDraftOf,
} from "../apps/dashboard/src/interior-properties.ts";

type Element = { type: unknown; props: Record<string, unknown> };

const isElement = (value: unknown): value is Element =>
  typeof value === "object" && value !== null && "type" in value && "props" in value;

const childrenOf = (element: Element): unknown[] => {
  const children = element.props.children;
  if (children === null || children === undefined) return [];
  return Array.isArray(children) ? children.flat(Infinity) : [children];
};

const collect = (root: unknown, match: (element: Element) => boolean): Element[] => {
  const found: Element[] = [];
  const visit = (entry: unknown) => {
    if (!isElement(entry)) return;
    if (match(entry)) found.push(entry);
    for (const child of childrenOf(entry)) visit(child);
  };
  visit(root);
  return found;
};

const byGroup = (root: unknown, group: string): Element | null =>
  collect(root, (element) => element.props["data-interior-group"] === group)[0] ?? null;

const textsOf = (root: unknown): string[] => {
  const found: string[] = [];
  const visit = (entry: unknown) => {
    if (typeof entry === "string" || typeof entry === "number") {
      found.push(String(entry));
      return;
    }
    if (!isElement(entry)) return;
    for (const child of childrenOf(entry)) visit(child);
  };
  visit(root);
  return found;
};

const node = (
  id: string,
  box: { x: number; y: number; width: number; height: number },
  children: InteriorNode[] = [],
) =>
  ({
    id,
    tag: "div",
    role: "container",
    box,
    text: "",
    styles: {},
    inline: "",
    children,
  }) as unknown as InteriorNode;

const PANEL_NODE = node("hero", { x: 40, y: 60, width: 320, height: 240 });

const ROOT_BOX = { x: 0, y: 0, width: 1280, height: 900 };

const snapshotOf = (box = ROOT_BOX, children: InteriorNode[] = []): InteriorSnapshot =>
  ({
    root: node("0", box, [node("hero", { x: 40, y: 60, width: 320, height: 240 }), ...children]),
    digest: "d".repeat(64),
    nodes: 2,
    depth: 2,
  }) as unknown as InteriorSnapshot;

const document = { width: 1280, height: 900 };

test("the artboard target covers the whole document box at 1x", () => {
  const region = artboardExportRegionOf({
    document,
    selection: { x: 40, y: 60, width: 320, height: 240 },
    target: "artboard",
    scale: 1,
  });
  assert.ok(region !== null);
  assert.equal(region.x, 0);
  assert.equal(region.y, 0);
  assert.equal(region.width, 1280);
  assert.equal(region.height, 900);
  assert.equal(region.pixelWidth, 1280);
  assert.equal(region.pixelHeight, 900);
});

test("the artboard target doubles the raster at 2x while the crop stays in document pixels", () => {
  const region = artboardExportRegionOf({ document, selection: null, target: "artboard", scale: 2 });
  assert.ok(region !== null);
  assert.deepEqual([region.pixelWidth, region.pixelHeight], [2560, 1800]);
  assert.deepEqual([region.width, region.height], [1280, 900]);
});

test("the selection target crops to the element box", () => {
  const region = artboardExportRegionOf({
    document,
    selection: { x: 40, y: 60, width: 320, height: 240 },
    target: "selection",
    scale: 1,
  });
  assert.ok(region !== null);
  assert.deepEqual([region.x, region.y, region.width, region.height], [40, 60, 320, 240]);
  assert.deepEqual([region.pixelWidth, region.pixelHeight], [320, 240]);
});

test("the selection target scales the raster by 2 at 2x", () => {
  const region = artboardExportRegionOf({
    document,
    selection: { x: 40, y: 60, width: 320, height: 240 },
    target: "selection",
    scale: 2,
  });
  assert.ok(region !== null);
  assert.deepEqual([region.pixelWidth, region.pixelHeight], [640, 480]);
  assert.deepEqual([region.width, region.height], [320, 240]);
});

test("a selection that hangs past the document edge is clipped to the visible part", () => {
  const region = artboardExportRegionOf({
    document,
    selection: { x: 1200, y: 820, width: 400, height: 400 },
    target: "selection",
    scale: 1,
  });
  assert.ok(region !== null);
  assert.deepEqual([region.x, region.y, region.width, region.height], [1200, 820, 80, 80]);
});

test("a selection outside the document exports nothing", () => {
  const region = artboardExportRegionOf({
    document,
    selection: { x: 1280, y: 0, width: 100, height: 100 },
    target: "selection",
    scale: 1,
  });
  assert.equal(region, null);
});

test("a selection without target box exports nothing", () => {
  const region = artboardExportRegionOf({ document, selection: null, target: "selection", scale: 1 });
  assert.equal(region, null);
  const empty = artboardExportRegionOf({
    document,
    selection: { x: 10, y: 10, width: 0, height: 40 },
    target: "selection",
    scale: 1,
  });
  assert.equal(empty, null);
});

test("an export larger than the pixel budget exports nothing", () => {
  const region = artboardExportRegionOf({
    document: { width: ARTBOARD_EXPORT_MAX_PIXELS, height: 100 },
    selection: null,
    target: "artboard",
    scale: 2,
  });
  assert.equal(region, null);
});

test("the document size comes from the snapshot root box", () => {
  assert.equal(artboardExportDocumentOf(null), null);
  assert.deepEqual(artboardExportDocumentOf(snapshotOf()), { width: 1280, height: 900 });
  assert.deepEqual(artboardExportDocumentOf(snapshotOf({ x: 0, y: 0, width: 800.4, height: 600.6 })), {
    width: 800,
    height: 601,
  });
  assert.equal(artboardExportDocumentOf(snapshotOf({ x: 0, y: 0, width: 0, height: 0 })), null);
});

test("the svg carries the crop as viewBox and the raster size as width and height", () => {
  const region = artboardExportRegionOf({
    document,
    selection: { x: 40, y: 60, width: 320, height: 240 },
    target: "selection",
    scale: 2,
  });
  assert.ok(region !== null);
  const svg = artboardExportSvgOf({ region, css: "body{color:#111}", rootStyle: "background:#fff", body: "<p>Hi</p>" });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, / width="640" height="480"/);
  assert.match(svg, / viewBox="40 60 320 240"/);
  assert.match(svg, /<foreignObject x="0" y="0" width="1280" height="900">/);
  assert.match(svg, /style="width:1280px;height:900px;background:#fff"/);
  assert.match(svg, /<style>body\{color:#111\}<\/style>/);
  assert.match(svg, /<p>Hi<\/p>/);
  assert.match(svg, /<\/foreignObject><\/svg>$/);
});

test("the wrapper style keeps the artboard typography the snapshot reported", () => {
  const style = artboardExportRootStyleOf({
    "font-family": "Geist, sans-serif",
    "font-size": "16px",
    "line-height": "24px",
    color: "#111111",
    "background-color": "#ffffff",
    display: "flex",
  });
  assert.match(style, /margin:0/);
  assert.match(style, /font-family:Geist, sans-serif/);
  assert.match(style, /background-color:#ffffff/);
  assert.match(style, /color:#111111/);
  assert.doesNotMatch(style, /display:flex/);
  const fallback = artboardExportRootStyleOf({});
  assert.match(fallback, /background:#ffffff/);
});

test("a remote resource is reported because the canvas cannot load it", () => {
  assert.equal(artboardExportRemoteOf('<img src="data:image/png;base64,AAA"><p>ok</p>'), null);
  assert.equal(artboardExportRemoteOf("<style>p{color:#111}</style>"), null);
  assert.equal(artboardExportRemoteOf('<img src="https://cdn.example.com/a.png">'), "https://cdn.example.com/a.png");
  assert.equal(
    artboardExportRemoteOf("<style>.hero{background-image:url(https://cdn.example.com/b.jpg)}</style>"),
    "https://cdn.example.com/b.jpg",
  );
  assert.equal(
    artboardExportRemoteOf('<style>@import url("//fonts.example.com/x.css");</style>'),
    "//fonts.example.com/x.css",
  );
});

test("the file name is a slug of the design, the element and the scale", () => {
  assert.equal(
    artboardExportFilenameOf({
      title: "Onboarding Flow",
      frameName: "Home",
      target: "artboard",
      selectionId: null,
      scale: 1,
    }),
    "onboarding-flow.png",
  );
  assert.equal(
    artboardExportFilenameOf({
      title: "Onboarding Flow",
      frameName: "Home",
      target: "artboard",
      selectionId: null,
      scale: 2,
    }),
    "onboarding-flow-2x.png",
  );
  assert.equal(
    artboardExportFilenameOf({
      title: "Onboarding Flow",
      frameName: "Home",
      target: "selection",
      selectionId: "hero",
      scale: 2,
    }),
    "onboarding-flow-hero-2x.png",
  );
  assert.equal(
    artboardExportFilenameOf({ title: "", frameName: "Home Page", target: "artboard", selectionId: null, scale: 1 }),
    "home-page.png",
  );
  assert.equal(
    artboardExportFilenameOf({ title: "  ", frameName: "", target: "artboard", selectionId: null, scale: 1 }),
    "artboard.png",
  );
});

test("the export copy is user-facing and names the scale pair", () => {
  assert.deepEqual([...ARTBOARD_EXPORT_SCALES], [1, 2]);
  assert.equal(ARTBOARD_EXPORT_TITLE, "Export");
  assert.match(ARTBOARD_EXPORT_UNAVAILABLE, /element inside the artboard/);
  assert.match(ARTBOARD_EXPORT_BLOCKED, /PNG/);
  assert.match(ARTBOARD_EXPORT_FAILED, /PNG/);
});

test("the properties panel shows the export group with both scales and the action", () => {
  const markup = interiorPropertiesMarkup({
    view: interiorPropertiesViewOf({
      node: PANEL_NODE,
      draft: interiorPropertiesDraftOf(PANEL_NODE),
      disabled: false,
      pending: false,
      notice: null,
      error: null,
    }),
    exportView: { target: "selection", scale: 2, pending: false, notice: "Saved onboarding-hero-2x.png.", error: null },
    onDraft: () => {},
    onCommit: () => {},
    onDiscard: () => {},
    onClose: () => {},
    onExportTarget: () => {},
    onExportScale: () => {},
    onExport: () => {},
  });
  const group = byGroup(markup, "export");
  assert.ok(group !== null, "the panel renders the export group");
  assert.equal(group.props["data-interior-export-target"], "selection");
  const labels = collect(group, (element) => element.props["aria-pressed"] !== undefined).map((element) =>
    String(element.props["aria-label"]),
  );
  assert.deepEqual(labels, ["Export scale 1x", "Export scale 2x", "Export selection", "Export whole artboard"]);
  const pressed = collect(group, (element) => element.props["aria-pressed"] === true).map((element) =>
    String(element.props["aria-label"]),
  );
  assert.deepEqual(pressed, ["Export scale 2x", "Export selection"]);
  const action = collect(
    group,
    (element) => element.type === "button" && element.props["data-interior-export"] === "run",
  );
  assert.equal(action.length, 1);
  const run = action[0];
  assert.ok(run !== undefined, "the export action is rendered");
  assert.equal(run.props.disabled, false);
  assert.ok(textsOf(group).includes("Saved onboarding-hero-2x.png."), "the panel reports the saved file");
  assert.ok(textsOf(group).includes(ARTBOARD_EXPORT_TITLE));
});

test("a pending export disables the action and an error replaces the notice", () => {
  const markup = interiorPropertiesMarkup({
    view: interiorPropertiesViewOf({
      node: PANEL_NODE,
      draft: interiorPropertiesDraftOf(PANEL_NODE),
      disabled: false,
      pending: false,
      notice: null,
      error: null,
    }),
    exportView: { target: "artboard", scale: 1, pending: true, notice: null, error: ARTBOARD_EXPORT_FAILED },
    onDraft: () => {},
    onCommit: () => {},
    onDiscard: () => {},
    onClose: () => {},
    onExportTarget: () => {},
    onExportScale: () => {},
    onExport: () => {},
  });
  const group = byGroup(markup, "export");
  assert.ok(group !== null);
  const action = collect(group, (element) => element.props["data-interior-export"] === "run")[0];
  assert.ok(action !== undefined);
  assert.equal(action.props.disabled, true);
  assert.ok(textsOf(group).includes(ARTBOARD_EXPORT_FAILED));
});

test("an export without a snapshot or with remote resources refuses before capturing", () => {
  const base = {
    html: "<!doctype html><html><body><p>Hi</p></body></html>",
    selection: null,
    target: "artboard" as const,
    scale: 2 as const,
  };
  const noSnapshot = artboardExportRefusalOf({ ...base, snapshot: null });
  assert.deepEqual(noSnapshot, { message: ARTBOARD_EXPORT_UNAVAILABLE });
  const remote = artboardExportRefusalOf({
    ...base,
    snapshot: snapshotOf(),
    html: '<!doctype html><html><body><img src="https://cdn.example.com/a.png"></body></html>',
  });
  assert.ok("message" in remote);
  assert.match(remote.message, /cdn\.example\.com/);
  const empty = artboardExportRefusalOf({
    ...base,
    snapshot: snapshotOf(),
    target: "selection",
    selection: { x: 1280, y: 0, width: 10, height: 10 },
  });
  assert.deepEqual(empty, { message: ARTBOARD_EXPORT_EMPTY });
  const planned = artboardExportRefusalOf({
    ...base,
    snapshot: snapshotOf(),
    selection: { x: 40, y: 60, width: 320, height: 240 },
    target: "selection",
  });
  assert.ok("region" in planned);
  assert.deepEqual([planned.region.pixelWidth, planned.region.pixelHeight], [640, 480]);
});

test("the canvas editor wires the export request into the properties panel", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/CanvasEditorPage.tsx", import.meta.url), "utf8");
  assert.match(page, /import \{ artboardExportPngOf \} from "\.\/artboard-export-png\.ts";/);
  assert.match(page, /import \{ fetchArtboardPick \} from "\.\/artboard-source\.ts";/);
  assert.match(page, /onExport=\{\(request\) => void runInteriorExport\(request\)\}/);
  assert.match(page, /exportPending=\{interiorExport\.pending\}/);
  assert.match(page, /const pick = await fetchArtboardPick\(initial\.artifactId, target\.id\);/);
});
