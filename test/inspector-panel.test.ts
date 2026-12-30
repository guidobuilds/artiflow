import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import { createServer, type Plugin } from "vite";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import {
  SCENE_FORMAT_VERSION,
  validateScene,
  type Scene,
  type SceneCanvasNode,
  type SceneFrame,
  type SceneNode,
} from "@artiflow/domain/scene";
import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import { diffSceneOperations } from "@artiflow/domain/scene-operations";

import { ARTBOARD_LOCKED_REASON } from "../apps/dashboard/src/canvas/canvas-lock.ts";
import { CANVAS_PREVIEW_FAILED_REASON } from "../apps/dashboard/src/canvas/canvas-access.ts";
import type { ArtboardCommands } from "../apps/dashboard/src/canvas/hooks/useArtboardCommands.ts";
import type { InspectorSelection } from "../apps/dashboard/src/canvas/inspector/inspector-layout.ts";
import type { InteriorSelection } from "../apps/dashboard/src/canvas/interior-selection.ts";
import { propertiesTargetOf, type PropertiesTarget } from "../apps/dashboard/src/canvas/properties-target.ts";
import { nodeStyle } from "../apps/dashboard/src/canvas/stage/canvas-model.ts";
import { textNodeDefaultsOf } from "../apps/dashboard/src/canvas/text-defaults.ts";
import { updateFrameScene, updateNodesScene } from "../apps/dashboard/src/canvas/inspector/inspector-edits.ts";
import { radixSsrPlugin } from "./helpers/radix-ssr-plugin.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const require = createRequire(new URL("../apps/dashboard/package.json", import.meta.url));
const { chromium } = require("@playwright/test") as {
  chromium: { launch: () => Promise<HarnessBrowser>; executablePath: () => string };
};
const NO_BROWSER_REASON = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";
const HARNESS_CACHE_DIR = fileURLToPath(
  new URL(`../node_modules/.vite-inspector-harness-${process.pid}`, import.meta.url),
);

const server = await createServer({
  configFile,
  plugins: [radixSsrPlugin()],
  ssr: {
    noExternal: ["@radix-ui/react-dropdown-menu", "@radix-ui/react-popover", "@radix-ui/react-tooltip"],
  },
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});
const shimServer = await createServer({
  configFile,
  plugins: [radixSsrPlugin()],
  ssr: {
    noExternal: ["@radix-ui/react-dropdown-menu", "@radix-ui/react-popover", "@radix-ui/react-tooltip"],
  },
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let panelModule: Record<string, unknown>;
let propertiesModule: Record<string, unknown>;
let editsModule: Record<string, unknown>;
let propertyRowModule: Record<string, unknown>;
let numberFieldModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
try {
  panelModule = await server.ssrLoadModule("/src/canvas/inspector/InspectorPanel.tsx");
  propertiesModule = await server.ssrLoadModule("/src/canvas/inspector/PropertiesPanel.tsx");
  editsModule = await server.ssrLoadModule("/src/canvas/property-edits.ts");
  propertyRowModule = await server.ssrLoadModule("/src/canvas/inspector/PropertyRow.tsx");
  numberFieldModule = await server.ssrLoadModule("/src/canvas/inspector/NumberField.tsx");
  tooltipModule = await shimServer.ssrLoadModule("/src/components/ui/tooltip.tsx");
} catch (error) {
  await server.close();
  await shimServer.close();
  throw error;
}

after(async () => {
  await server.close();
  await shimServer.close();
});

const InspectorPanel = panelModule.InspectorPanel as ComponentType<Record<string, unknown>>;
const PropertiesPanel = propertiesModule.PropertiesPanel as ComponentType<Record<string, unknown>>;
const PropertyEditsProvider = editsModule.PropertyEditsProvider as ComponentType<{
  value: unknown;
  children?: ReactNode;
}>;
const createPropertyEdits = editsModule.createPropertyEdits as () => unknown;
const PropertyRow = propertyRowModule.PropertyRow as ComponentType<Record<string, unknown>>;
const NumberField = numberFieldModule.NumberField as ComponentType<Record<string, unknown>>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const ENABLED: ControlState = { kind: "enabled" };
const BLOCKED_OLD: ControlState = { kind: "blocked", reason: "You’re viewing an old version" };
const BOX = { x: 0, y: 0, width: 20, height: 10 };

const node = (id: string, tag: string, patch: Partial<Omit<InteriorNode, "id" | "tag">> = {}): InteriorNode => ({
  id,
  tag,
  role: "column",
  box: BOX,
  text: "",
  styles: {},
  inline: "",
  children: [],
  ...patch,
});

const snapshotOf = (root: InteriorNode): InteriorSnapshot => ({
  root,
  digest: "digest",
  nodes: 1,
  depth: 1,
  bytes: 1,
  truncated: false,
  truncation: [],
});

const rectA = {
  id: "rect-1",
  type: "rect",
  x: 10,
  y: 20,
  w: 120,
  h: 80,
  fill: "#ff0000",
  radius: 4,
} as SceneNode;

const rectB = {
  id: "rect-2",
  type: "rect",
  x: 200,
  y: 20,
  w: 90,
  h: 60,
  fill: "#00ff00",
  radius: 8,
} as SceneNode;

const textA = {
  id: "text-1",
  type: "text",
  x: 10,
  y: 120,
  w: 180,
  h: 48,
  text: "Hello",
  style: { fontSize: 20, fontWeight: 600, color: "#111111", align: "left" },
} as SceneNode;

const textB = {
  id: "text-2",
  type: "text",
  x: 220,
  y: 120,
  w: 140,
  h: 48,
  text: "Other",
  style: { fontSize: 24, fontWeight: 400, color: "#222222", align: "center" },
} as SceneNode;

const noteNode = {
  id: "note-1",
  type: "text",
  x: 10,
  y: 200,
  w: 200,
  h: 120,
  text: "Remember",
  annotation: { kind: "note" },
} as SceneNode;

const titleNode = {
  id: "title-1",
  type: "text",
  x: 220,
  y: 200,
  w: 200,
  h: 120,
  text: "Intro",
  annotation: { kind: "title", targets: ["art-1", "frame-1"] },
} as SceneNode;

const imageNode = {
  id: "image-1",
  type: "image",
  x: 30,
  y: 40,
  w: 100,
  h: 80,
  assetId: "asset-1234567890",
} as SceneNode;

const pathNode = {
  id: "path-1",
  type: "path",
  x: 50,
  y: 60,
  w: 100,
  h: 80,
  d: "M0 0L10 10",
  fill: "#abcdef",
  stroke: "#123456",
  strokeWidth: 3,
} as SceneNode;

const pathWithoutFill = {
  id: "path-2",
  type: "path",
  x: 60,
  y: 70,
  w: 90,
  h: 70,
  d: "M0 0L20 20",
  stroke: "#333333",
  strokeWidth: 2,
} as SceneNode;

const htmlFrame = {
  id: "art-1",
  name: "Home",
  x: 0,
  y: 0,
  w: 1280,
  h: 800,
  html: "<!doctype html><html><body><button>Go</button></body></html>",
  mode: "fixed",
  page: "page-1",
} as unknown as SceneFrame;

const nativeFrame = {
  id: "frame-1",
  name: "Frame",
  x: 0,
  y: 0,
  w: 400,
  h: 300,
  page: "page-1",
  nodes: [rectA, rectB, textA, textB, imageNode, pathNode, pathWithoutFill],
} as unknown as SceneFrame;

const sceneOf = (patch: Partial<Scene> = {}): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [
      { id: "page-1", name: "Page 1" },
      { id: "page-2", name: "Page 2" },
    ],
    frames: [htmlFrame, nativeFrame],
    nodes: [noteNode, titleNode],
    ...patch,
  }) as unknown as Scene;

const scene = sceneOf();

const elementSelection = (patch: Partial<InteriorSelection> = {}): InteriorSelection => ({
  frameId: "art-1",
  pageId: "page-1",
  hit: { id: "0/1", ancestors: ["0"], tag: "button", box: { x: 10, y: 20, width: 120, height: 40 } },
  ...patch,
});

const commandsOf = (patch: Partial<ArtboardCommands> = {}): NonNullable<ArtboardCommands> => ({
  frameId: "art-1",
  lock: { control: ENABLED, pressed: false, run: () => {} },
  move: {
    control: ENABLED,
    pageId: "page-1",
    pages: [
      { id: "page-1", name: "Page 1" },
      { id: "page-2", name: "Page 2" },
    ],
    run: () => {},
  },
  copyLink: { control: ENABLED, notice: null, run: async () => {} },
  download: { control: ENABLED, pending: false, notice: null, error: null, run: () => {} },
  ...patch,
});

const targetOf = (
  selection: InspectorSelection,
  options: {
    readonly read?: "ready" | "reading" | "missing";
    readonly frame?: SceneFrame | null;
  } = {},
): PropertiesTarget => {
  const frames = scene.frames;
  const notes = scene.nodes ?? [];
  if (selection.kind === "nodes") {
    return propertiesTargetOf({
      scene,
      frames,
      notes,
      selected: selection.nodes.map((entry) => entry.id),
      element: null,
      elementRead: "ready",
      artboardSelected: null,
    });
  }
  if (selection.kind === "artboard") {
    return propertiesTargetOf({
      scene,
      frames,
      notes,
      selected: [],
      element: null,
      elementRead: "ready",
      artboardSelected: selection.frame.id,
    });
  }
  if (selection.kind === "element") {
    const base = elementSelection({ frameId: options.frame?.id ?? "art-1" });
    const element =
      selection.nodeId === null || selection.nodeId === undefined
        ? base
        : { ...base, hit: { ...base.hit, id: selection.nodeId } };
    const frame = frames.find((entry) => entry.id === element.frameId) ?? null;
    return propertiesTargetOf({
      scene,
      frames,
      notes,
      selected: [],
      element,
      elementRead: options.read ?? "ready",
      artboardSelected: null,
      snapshot: selection.snapshot,
      artboardName: frame?.name ?? null,
    });
  }
  return propertiesTargetOf({
    scene,
    frames,
    notes,
    selected: [],
    element: null,
    elementRead: "ready",
    artboardSelected: null,
  });
};

const baseProps = (selection: InspectorSelection, target: PropertiesTarget) => ({
  selection,
  scene,
  target,
  access: "edit",
  oldVersion: false,
  locked: false,
  load: { status: "ready" },
  commands: commandsOf(),
  arrange: ENABLED,
  editScene: () => {},
  liveScene: () => scene,
  onGoToCurrentVersion: () => {},
  onTryAgain: () => {},
  onSelectArtboard: () => {},
  onPlay: () => {},
  onBringToFront: () => {},
  onSendToBack: () => {},
  onDelete: () => {},
});

const withProvider = (nodeValue: ReactNode) => renderToStaticMarkup(createElement(TooltipProvider, null, nodeValue));

const renderPanel = (
  selection: InspectorSelection,
  patch: Record<string, unknown> = {},
  targetOptions: { readonly read?: "ready" | "reading" | "missing"; readonly frame?: SceneFrame | null } = {},
) => {
  const target = targetOf(selection, targetOptions);
  const props = { ...baseProps(selection, target), ...patch };
  return withProvider(
    createElement(
      PropertiesPanel,
      {
        target,
        panelRef: { current: null },
        onClose: () => {},
        onLeave: () => {},
      },
      createElement(PropertyEditsProvider, { value: createPropertyEdits() }, createElement(InspectorPanel, props)),
    ),
  );
};

const hasLabel = (html: string, label: string): boolean => html.includes(`aria-label="${label}"`);
const tagBefore = (html: string, marker: string, tagName: string): string => {
  const at = html.indexOf(marker);
  if (at === -1) return "";
  const start = html.lastIndexOf(`<${tagName}`, at);
  const end = html.indexOf(">", at);
  return start === -1 || end === -1 ? "" : html.slice(start, end + 1);
};

test("A1 draws read-only size, page and lock switch, export with reason, and visible action labels", () => {
  const selection: InspectorSelection = { kind: "artboard", frame: htmlFrame };
  const html = renderPanel(selection);
  assert.match(html, /<h2[^>]*>Home<\/h2>/);
  assert.match(html, /Artboard · Page 1/);
  assert.equal(html.includes("&lt;html&gt;"), false, "the header has no tag or path");
  assert.match(html, /aria-labelledby="[^"]+"[^>]*role="group"|role="group"[^>]*aria-labelledby="[^"]+"/);
  assert.match(html, />Size</);
  assert.match(html, />W</);
  assert.match(html, />1280</);
  assert.match(html, />H</);
  assert.match(html, />800</);
  assert.match(html, />Arrange</);
  assert.equal(hasLabel(html, "Page"), true);
  assert.match(html, /role="switch"/);
  assert.match(html, />Lock artboard</);
  assert.match(html, />Export</);
  assert.match(html, /role="group" aria-label="Export scale"/);
  assert.match(html, /aria-pressed="true"[^>]*>2x</);
  assert.equal(hasLabel(html, "Download PNG"), true);
  assert.match(html, />Copy link</);
  assert.match(html, />Play</);
  assert.equal(html.includes('type="color"'), false, "no native color input");
});

test("A1 failed preview blocks export with its reason while page, lock and size stay available", () => {
  const selection: InspectorSelection = { kind: "artboard", frame: htmlFrame };
  const html = renderPanel(selection, {
    commands: commandsOf({
      download: {
        control: { kind: "blocked", reason: CANVAS_PREVIEW_FAILED_REASON },
        pending: false,
        notice: null,
        error: null,
        run: () => {},
      },
    }),
  });
  assert.equal(html.includes(CANVAS_PREVIEW_FAILED_REASON), true);
  assert.match(tagBefore(html, "Download PNG", "button"), /aria-disabled="true"/);
  assert.equal(tagBefore(html, 'aria-label="Page"', "button").includes("disabled"), false);
  assert.equal(/\sdisabled(?:=|\s|>)/.test(tagBefore(html, 'role="switch"', "button")), false);
  assert.match(html, />1280</);
});

test("N1 draws the native frame with size and arrange only", () => {
  const frame = scene.frames[1] as SceneFrame;
  const html = renderPanel({ kind: "artboard", frame });
  assert.match(html, /<h2[^>]*>Frame<\/h2>/);
  assert.match(html, /Frame · Page 1/);
  assert.match(html, />Size</);
  assert.match(html, />Arrange</);
  assert.match(html, />Lock artboard</);
  assert.equal(html.includes(">Export<"), false);
  assert.equal(html.includes(">Actions<"), false);
});

test("N2 rect draws read-only position and size, editable fill and radius, and actions", () => {
  const html = renderPanel({ kind: "nodes", nodes: [rectA as SceneCanvasNode] });
  assert.match(html, /Rectangle · Frame/);
  assert.match(html, />Position and size</);
  assert.match(html, />Read only</);
  for (const label of ["X", "Y", "W", "H"]) assert.match(html, new RegExp(`>${label}<`));
  assert.match(html, />10</);
  assert.match(html, />120</);
  assert.equal(hasLabel(html, "Fill"), true);
  assert.equal(hasLabel(html, "Fill hex"), true);
  assert.equal(hasLabel(html, "Fill alpha"), true);
  assert.equal(hasLabel(html, "Radius"), true);
  assert.equal(html.includes('type="color"'), false);
  assert.match(html, />Appearance</);
  assert.match(html, />Actions</);
  assert.equal(hasLabel(html, "Bring to front"), true);
  assert.equal(hasLabel(html, "Send to back"), true);
  assert.equal(hasLabel(html, "Delete"), true);
  assert.equal(
    html.includes("<input[^>]*disabled") ||
      /\sdisabled(?:=|\s|>)/.test(tagBefore(html, 'aria-label="Radius"', "input")),
    false,
  );
});

test("N3 text draws content, typography, and read-only position at the end", () => {
  const html = renderPanel({ kind: "nodes", nodes: [textA as SceneCanvasNode] });
  assert.match(html, /<h2[^>]*>Hello<\/h2>/);
  assert.match(html, /Text · Frame/);
  assert.match(html, />Content</);
  assert.equal(hasLabel(html, "Content"), true);
  assert.equal(hasLabel(html, "Size"), true);
  assert.equal(hasLabel(html, "Weight"), true);
  assert.equal(hasLabel(html, "Color"), true);
  assert.equal(hasLabel(html, "Align"), true);
  assert.match(html, />left</);
  assert.match(html, />center</);
  assert.match(html, />right</);
  assert.match(html, />Position and size</);
  assert.ok(html.indexOf(">Content<") < html.indexOf(">Typography<"));
  assert.ok(html.indexOf(">Typography<") < html.indexOf(">Position and size<"));
  assert.equal(hasLabel(html, "Delete"), true);
});

test("N3a note and title show defaults without writing them, and annotation before position", () => {
  const html = renderPanel({ kind: "nodes", nodes: [noteNode as SceneCanvasNode] });
  assert.match(html, />Annotation</);
  assert.match(html, />Note</);
  assert.match(html, />Note defaults</);
  assert.match(html, /aria-label="Size"[^>]*value="14"|value="14"[^>]*aria-label="Size"/);
  assert.match(html, /aria-label="Color hex"[^>]*value="#1f2937"|value="#1f2937"[^>]*aria-label="Color hex"/);
  assert.ok(html.indexOf(">Annotation<") < html.indexOf(">Position and size<"));
  assert.ok(html.indexOf(">Typography<") < html.indexOf(">Annotation<"));
  const title = renderPanel({ kind: "nodes", nodes: [titleNode as SceneCanvasNode] });
  assert.match(title, />Title defaults</);
  assert.match(title, />Title</);
  assert.match(title, />Home, Frame</);
  const defaults = textNodeDefaultsOf(noteNode as never);
  assert.deepEqual([defaults.fontSize, defaults.color], [14, "#1f2937"]);
  const styled = nodeStyle(noteNode as never) as { fontSize?: number; color?: string };
  assert.deepEqual([styled.fontSize, styled.color], [14, "#1f2937"]);
  assert.equal("style" in noteNode, false, "the fixture carries no explicit style");
});

test("N4 image shows its asset name or short id and read-only geometry", () => {
  const html = renderPanel({ kind: "nodes", nodes: [imageNode as SceneCanvasNode] });
  assert.match(html, />Image</);
  assert.match(html, /asset-123456/);
  assert.match(html, />Position and size</);
  assert.match(html, />Read only</);
});

test("N5 path edits stroke, shows fill only when present, and lists geometry", () => {
  const html = renderPanel({ kind: "nodes", nodes: [pathNode as SceneCanvasNode] });
  assert.match(html, />Stroke</);
  assert.equal(hasLabel(html, "Stroke color"), true);
  assert.equal(hasLabel(html, "Stroke width"), true);
  assert.match(html, />Fill</);
  assert.match(html, />#abcdef</);
  assert.match(html, />Position and size</);
  const withoutFill = renderPanel({ kind: "nodes", nodes: [pathWithoutFill as SceneCanvasNode] });
  assert.equal(withoutFill.includes(">Fill<"), false);
});

test("N6 rect and text share fields, show Mixed, and texts explain why Content is absent", () => {
  const rects = renderPanel({ kind: "nodes", nodes: [rectA as SceneCanvasNode, rectB as SceneCanvasNode] });
  assert.match(rects, /<h2[^>]*>2 rectangles<\/h2>/);
  assert.match(rects, /Rectangle · Frame/);
  assert.equal(rects.includes(">Position and size<"), false);
  assert.equal(rects.includes('placeholder="Mixed"'), true);
  assert.match(rects, /aria-describedby="[^"]+"/);
  assert.match(rects, />Mixed</);
  const texts = renderPanel({ kind: "nodes", nodes: [textA as SceneCanvasNode, textB as SceneCanvasNode] });
  assert.match(texts, /<h2[^>]*>2 text objects<\/h2>/);
  assert.equal(texts.includes(">Content<"), false);
  assert.match(texts, /Content differs\. Select one object to edit its text\./);
  assert.match(texts, />Size</);
  assert.equal(texts.includes('placeholder="Mixed"'), true);

  const frameA = { ...nativeFrame, nodes: [rectA] } as SceneFrame;
  const frameB = {
    id: "frame-2",
    name: "Other frame",
    x: 500,
    y: 0,
    w: 300,
    h: 200,
    page: "page-2",
    nodes: [rectB],
  } as unknown as SceneFrame;
  const across = sceneOf({ frames: [frameA, frameB], nodes: [] });
  const acrossTarget = propertiesTargetOf({
    scene: across,
    frames: across.frames,
    notes: [],
    selected: ["rect-1", "rect-2"],
    element: null,
    elementRead: "ready",
    artboardSelected: null,
  });
  const acrossHtml = withProvider(
    createElement(
      PropertiesPanel,
      { target: acrossTarget, panelRef: { current: null }, onClose: () => {}, onLeave: () => {} },
      createElement(
        PropertyEditsProvider,
        { value: createPropertyEdits() },
        createElement(InspectorPanel, {
          ...baseProps({ kind: "nodes", nodes: [rectA as SceneCanvasNode, rectB as SceneCanvasNode] }, acrossTarget),
          scene: across,
        }),
      ),
    ),
  );
  assert.match(acrossHtml, /Rectangle · Several places/);
});

test("N7 several types shows the count, type counts, common-properties sentence, and actions", () => {
  const selection: InspectorSelection = {
    kind: "nodes",
    nodes: [textA as SceneCanvasNode, rectA as SceneCanvasNode, imageNode as SceneCanvasNode],
  };
  const html = renderPanel(selection);
  assert.match(html, /<h2[^>]*>3 objects<\/h2>/);
  assert.match(html, /1 text · 1 rectangle · 1 image/);
  assert.match(html, /These objects have no properties in common\./);
  assert.equal(hasLabel(html, "Bring to front"), true);
  assert.equal(hasLabel(html, "Send to back"), true);
  assert.equal(hasLabel(html, "Delete"), true);
});

test("inspector files never read Escape themselves", () => {
  const directory = new URL("../apps/dashboard/src/canvas/inspector/", import.meta.url);
  for (const file of readdirSync(directory).filter((entry) => /\.tsx?$/.test(entry))) {
    assert.equal(
      readFileSync(new URL(file, directory), "utf8").includes('event.key === "Escape"'),
      false,
      `${file} reads Escape itself`,
    );
  }
  const dismiss = readFileSync(
    new URL("../apps/dashboard/src/components/ui/use-dismiss-layer.ts", import.meta.url),
    "utf8",
  );
  assert.equal(dismiss.includes("data-inspector-field"), false, "the dismiss stack is the only Escape owner");
});

test("the inspector panel is keyed by the selection only", () => {
  const panel = readFileSync(
    new URL("../apps/dashboard/src/canvas/inspector/InspectorPanel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(panel, /key=\{selectionKeyOf\(selection\)\}/);
});

test("the inspector requires an edit function with an undo step", () => {
  const panel = readFileSync(
    new URL("../apps/dashboard/src/canvas/inspector/InspectorPanel.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(panel.includes("editScene = () => {}"), false);
  assert.equal(panel.includes("readonly editScene?:"), false);
  const workspace = readFileSync(new URL("../apps/dashboard/src/canvas/canvas-workspace.tsx", import.meta.url), "utf8");
  assert.equal(workspace.includes("editScene ?? update"), false);
  assert.match(workspace, /inspectorUnavailableReasonOf\(/);
});

test("one node edit keeps every other frame and leaves HTML artboards untouched", () => {
  const before = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "art-1",
        name: "Home",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
        html: "<!doctype html><html><body><p>Hi</p></body></html>",
        mode: "fixed",
        page: "page-1",
      },
      { id: "frame-1", name: "Frame", x: 0, y: 0, w: 400, h: 300, page: "page-1", nodes: [rectA] },
      { id: "frame-2", name: "Other", x: 0, y: 0, w: 400, h: 300, page: "page-1", nodes: [rectB] },
    ],
    nodes: [noteNode],
  } as unknown as Scene;
  assert.equal(validateScene(before).ok, true);
  const after = updateNodesScene(before, ["rect-1"], (node) => (node.type === "rect" ? { ...node, radius: 9 } : node));
  assert.ok(after !== null, "the edit is accepted");
  assert.equal(after.frames[0], before.frames[0], "the HTML artboard is the same object");
  assert.equal("nodes" in (after.frames[0] as object), false, "the HTML artboard gains no nodes key");
  assert.deepEqual(Object.keys(after.frames[0] as object).sort(), Object.keys(before.frames[0] as object).sort());
  assert.equal(after.frames[2], before.frames[2], "the other native frame is the same object");
  assert.equal(after.nodes, before.nodes, "the notes are the same array");
  const operations = diffSceneOperations(before, after);
  assert.equal(operations.length, 1);
  assert.equal(operations[0]?.op, "update_node");
  assert.equal((operations[0] as { readonly id?: string }).id, "rect-1");

  const renamed = updateFrameScene(before, "frame-1", (frame) => ({ ...frame, name: "Renamed" }));
  assert.ok(renamed !== null);
  assert.equal(renamed.frames[0], before.frames[0]);
  assert.equal("nodes" in (renamed.frames[0] as object), false);
  assert.equal(renamed.frames[2], before.frames[2]);
  const frameOperations = diffSceneOperations(before, renamed);
  assert.equal(frameOperations.length, 1);
  assert.equal(frameOperations[0]?.op, "update_frame");
  assert.equal((frameOperations[0] as { readonly id?: string }).id, "frame-1");
});

test("read failures keep their own sentence and only a successful missing node says deleted", () => {
  const snapshot = snapshotOf(node("0", "html"));
  const selection: InspectorSelection = { kind: "element", snapshot, nodeId: "0/1" };
  const expected: Record<string, RegExp> = {
    unsupported: /does not support/i,
    "out-of-frame": /outside/i,
    "too-large": /size limit/i,
    stale: /changed/i,
    "missing-node": /could not be found/i,
    "invalid-edit": /could not be read/i,
  };
  for (const [reason, pattern] of Object.entries(expected)) {
    const html = renderPanel(selection, { load: { status: "unavailable", reason } as never }, { read: "missing" });
    assert.match(html, pattern, reason);
    assert.equal(html.includes("This element no longer exists"), false, reason);
    assert.match(html, />Try again</, reason);
    assert.match(html, />Select artboard</, reason);
  }
  const deleted = renderPanel(selection, { load: { status: "unavailable", reason: "deleted" } }, { read: "missing" });
  assert.match(deleted, /This element no longer exists/);
  assert.equal(deleted.includes(">Try again<"), false);
});

test("annotation names leave deleted artboards out and say None when none is left", () => {
  const removed = { ...noteNode, annotation: { kind: "note", targets: ["gone-1"] } } as SceneCanvasNode;
  const html = renderPanel({ kind: "nodes", nodes: [removed] });
  assert.match(html, />None</);
  assert.equal(html.includes("gone-1"), false);
  const mixed = { ...noteNode, annotation: { kind: "note", targets: ["art-1", "gone-2"] } } as SceneCanvasNode;
  const named = renderPanel({ kind: "nodes", nodes: [mixed] });
  assert.match(named, />Home</);
  assert.equal(named.includes("gone-2"), false);
});

test("nothing selected shows the selection hint", () => {
  const html = renderPanel({ kind: "none" });
  assert.match(html, /Select an artboard or an element to see its properties\./);
});

test("loading an element shows its header, known W and H, Reading properties, three empty rows and one polite announcement", () => {
  const snapshot = snapshotOf(node("0", "html"));
  const selection: InspectorSelection = { kind: "element", snapshot, nodeId: "0/1" };
  const html = renderPanel(
    selection,
    { load: { status: "loading" }, elementSize: { w: 120, h: 40 } },
    { read: "reading" },
  );
  assert.match(html, /<h2[^>]*>Element<\/h2>/);
  assert.match(html, /Element · Home/);
  assert.match(html, />W</);
  assert.match(html, />120</);
  assert.match(html, />H</);
  assert.match(html, />Reading properties…</);
  assert.equal((html.match(/role="status"/g) ?? []).length, 1, "one polite announcement");
  assert.equal((html.match(/inspector-skeleton-row/g) ?? []).length, 3, "three empty rows");
  assert.equal(html.includes(">Arrange<"), false);
  assert.equal(html.includes(">Export<"), false);

  const unknown = renderPanel(selection, { load: { status: "loading" } }, { read: "reading" });
  assert.match(unknown, />Reading properties…</);
  assert.equal(unknown.includes(">W<"), false);
});

test("element headers use the layer label and no tag shows outside Technical details", () => {
  const snapshot = snapshotOf(
    node("0", "html", {
      children: [
        node("0/0", "body", {
          children: [
            node("0/0/0", "button", { role: "button", naming: { text: "Book a ride", hasText: true } }),
            node("0/0/1", "h1", { role: "text", naming: { text: "Ride the ridge", hasText: true } }),
            node("0/0/2", "p", { role: "text", naming: { text: "Easy loops", hasText: true } }),
            node("0/0/3", "div", { role: "column" }),
            node("0/0/4", "svg", {
              role: "graphic",
              naming: { label: "Logo" },
              children: [node("0/0/4/0", "path", { role: "text" })],
            }),
          ],
        }),
      ],
    }),
  );
  const cases: readonly [string, string, string][] = [
    ["0/0/0", "Book a ride", "Button · Home"],
    ["0/0/1", "Ride the ridge", "Heading · Home"],
    ["0/0/2", "Easy loops", "Text · Home"],
    ["0/0/3", "Group", "Group · Home"],
    ["0/0/4/0", "Vector part", "Vector part · Part of Icon “Logo”"],
  ];
  for (const [nodeId, title, detail] of cases) {
    const html = renderPanel({ kind: "element", snapshot, nodeId });
    assert.match(html, new RegExp(`<h2[^>]*>${title}</h2>`), nodeId);
    assert.equal(html.includes(detail), true, `${nodeId}: ${detail}`);
    const beforeTechnical = html.slice(0, html.indexOf(">Technical details<"));
    assert.equal(
      /&lt;\/?[a-z][a-z0-9]*&gt;/.test(beforeTechnical),
      false,
      `${nodeId}: no tag outside Technical details`,
    );
    assert.equal(beforeTechnical.includes("Ride the ridgeEasy loops"), false, nodeId);
  }
  const missing = renderPanel({ kind: "element", snapshot, nodeId: "0/0/99" });
  assert.match(missing, /<h2[^>]*>Element<\/h2>/);
  assert.equal(missing.includes("Element · Home"), true);
  assert.equal(missing.includes("Home · Home"), false);
  assert.equal(missing.includes("&lt;"), false);
});

test("unavailable explains timeout, size limit or deleted and offers the right buttons", () => {
  const snapshot = snapshotOf(node("0", "html"));
  const selection: InspectorSelection = { kind: "element", snapshot, nodeId: "0/1" };
  const timeout = renderPanel(selection, { load: { status: "unavailable", reason: "timeout" } }, { read: "missing" });
  assert.match(timeout, /timed out/i);
  assert.match(timeout, />Try again</);
  assert.match(timeout, />Select artboard</);
  const limit = renderPanel(selection, { load: { status: "unavailable", reason: "limit" } }, { read: "missing" });
  assert.match(limit, /size limit/i);
  assert.match(limit, />Try again</);
  assert.match(limit, />Select artboard</);
  const deleted = renderPanel(selection, { load: { status: "unavailable", reason: "deleted" } }, { read: "missing" });
  assert.match(deleted, /This element no longer exists/);
  assert.match(deleted, />Select artboard</);
  assert.equal(deleted.includes(">Try again<"), false);
});

test("old version shows its notice, read-only Arrange values and available commands", () => {
  const selection: InspectorSelection = { kind: "artboard", frame: htmlFrame };
  const html = renderPanel(selection, {
    oldVersion: true,
    commands: commandsOf({
      lock: { control: BLOCKED_OLD, pressed: false, run: () => {} },
      move: { ...commandsOf().move, control: BLOCKED_OLD },
    }),
  });
  assert.match(html, /You’re viewing an old version\./);
  assert.match(html, />Go to current version</);
  assert.match(html, />Arrange</);
  assert.match(html, />Page</);
  assert.match(html, />Page 1</);
  assert.match(html, />Lock artboard</);
  assert.match(html, />Not locked</);
  assert.equal(hasLabel(html, "Page"), false, "an old version has no page select");
  assert.equal(html.includes('role="switch"'), false, "an old version has no lock switch");
  assert.equal(html.includes('role="combobox"'), false);
  assert.equal(/<input|<textarea|<select/.test(html), false, "an old version has no edit field");
  assert.equal(tagBefore(html, "Download PNG", "button").includes("aria-disabled"), false);
  assert.equal(tagBefore(html, "Play", "button").includes("aria-disabled"), false);
});

test("old version native objects show no edit controls and hide order and delete", () => {
  const html = renderPanel({ kind: "nodes", nodes: [rectA as SceneCanvasNode] }, { oldVersion: true });
  assert.match(html, /You’re viewing an old version\./);
  assert.match(html, />Go to current version</);
  assert.match(html, />Read only</);
  assert.equal(html.includes('role="group" aria-label="Actions"') || html.includes(">Actions<"), false);
  assert.equal(hasLabel(html, "Bring to front"), false);
  assert.equal(hasLabel(html, "Send to back"), false);
  assert.equal(hasLabel(html, "Delete"), false);
  assert.equal(/<input|<textarea|<select/.test(html), false);
  assert.match(html, />#ff0000</);
});

test("locked shows the notice and Unlock artboard for editors, and blocks actions", () => {
  const lockedFrame = { ...htmlFrame, locked: true } as SceneFrame;
  const frameScene = sceneOf({ frames: [lockedFrame, nativeFrame] });
  const target = propertiesTargetOf({
    scene: frameScene,
    frames: frameScene.frames,
    notes: [],
    selected: [],
    element: null,
    elementRead: "ready",
    artboardSelected: "art-1",
  });
  const html = withProvider(
    createElement(
      PropertiesPanel,
      { target, panelRef: { current: null }, onClose: () => {}, onLeave: () => {} },
      createElement(
        PropertyEditsProvider,
        { value: createPropertyEdits() },
        createElement(InspectorPanel, {
          ...baseProps({ kind: "artboard", frame: lockedFrame }, target),
          scene: frameScene,
          locked: true,
          commands: commandsOf({ lock: { control: ENABLED, pressed: true, run: () => {} } }),
        }),
      ),
    ),
  );
  assert.match(html, /This artboard is locked\./);
  assert.match(html, />Unlock artboard</);
  assert.match(tagBefore(html, 'aria-label="Page"', "button"), /disabled/);
  assert.match(html, new RegExp(ARTBOARD_LOCKED_REASON));

  const lockedRect = { ...rectA, id: "rect-locked" } as SceneCanvasNode;
  const nodeScene = sceneOf({
    frames: [{ ...nativeFrame, locked: true, nodes: [lockedRect] } as SceneFrame, htmlFrame],
  });
  const nodeTarget = propertiesTargetOf({
    scene: nodeScene,
    frames: nodeScene.frames,
    notes: [],
    selected: ["rect-locked"],
    element: null,
    elementRead: "ready",
    artboardSelected: null,
  });
  const nodeHtml = withProvider(
    createElement(
      PropertiesPanel,
      { target: nodeTarget, panelRef: { current: null }, onClose: () => {}, onLeave: () => {} },
      createElement(
        PropertyEditsProvider,
        { value: createPropertyEdits() },
        createElement(InspectorPanel, {
          ...baseProps({ kind: "nodes", nodes: [lockedRect] }, nodeTarget),
          scene: nodeScene,
          locked: true,
          commands: commandsOf({ lock: { control: ENABLED, pressed: true, run: () => {} } }),
        }),
      ),
    ),
  );
  assert.match(nodeHtml, /This artboard is locked\./);
  assert.equal(tagBefore(nodeHtml, "Bring to front", "button").includes('aria-disabled="true"'), true);
  assert.match(nodeHtml, />Unlock artboard</);
});

test("reader and commenter see no notice and values only", () => {
  for (const access of ["view", "comment"] as const) {
    const html = renderPanel({ kind: "nodes", nodes: [rectA as SceneCanvasNode] }, { access });
    assert.equal(html.includes("This artboard is locked."), false);
    assert.equal(html.includes("You’re viewing an old version."), false);
    assert.equal(html.includes("Reading properties…"), false);
    assert.equal(/<input|<textarea|<select/.test(html), false, `${access} has no editable controls`);
    assert.match(html, />Read only</);
    assert.match(html, />#ff0000</);
    assert.match(html, />4</);
  }
});

test("saving adds nothing to the panel and fields stay usable", () => {
  const html = renderPanel({ kind: "nodes", nodes: [rectA as SceneCanvasNode] });
  assert.equal(html.includes("saving"), false);
  assert.equal(hasLabel(html, "Radius"), true);
});

test("shared fields expose origin badge, reset and Mixed in the accessible description", () => {
  const html = withProvider(
    createElement(
      PropertyEditsProvider,
      { value: createPropertyEdits() },
      createElement(
        PropertyRow,
        {
          label: "Radius",
          origin: true,
          mixed: true,
          onReset: () => {},
        },
        createElement(NumberField, {
          fieldKey: "shared-radius",
          label: "Radius",
          value: 0,
          min: 0,
          max: 10,
          onCommit: () => {},
        }),
      ),
    ),
  );
  assert.match(html, />From artboard</);
  assert.match(html, />Reset</);
  assert.match(html, /placeholder="Mixed"/);
  assert.match(html, /aria-describedby="[^"]+"/);
  assert.match(html, />From artboard\. Mixed</);
});

type HarnessLocator = {
  readonly waitFor: (options?: { state?: string; timeout?: number }) => Promise<void>;
  readonly fill: (value: string) => Promise<void>;
  readonly click: () => Promise<void>;
  readonly press: (key: string) => Promise<void>;
  readonly inputValue: () => Promise<string>;
  readonly getAttribute: (name: string) => Promise<string | null>;
  readonly focus: () => Promise<void>;
  readonly first: () => HarnessLocator;
  readonly count: () => Promise<number>;
  readonly isVisible: () => Promise<boolean>;
};
type HarnessPage = {
  readonly close: () => Promise<void>;
  readonly goto: (url: string, options?: { waitUntil?: string }) => Promise<unknown>;
  readonly locator: (selector: string) => HarnessLocator;
  readonly getByRole: (role: string, options?: { name?: string | RegExp; exact?: boolean }) => HarnessLocator;
  readonly getByText: (text: string | RegExp) => HarnessLocator;
  readonly evaluate: <T, A = undefined>(fn: (arg: A) => T | Promise<T>, arg?: A) => Promise<T>;
  readonly keyboard: {
    readonly press: (key: string) => Promise<void>;
    readonly type: (text: string) => Promise<void>;
    readonly down: (key: string) => Promise<void>;
    readonly up: (key: string) => Promise<void>;
  };
  readonly mouse: { readonly click: (x: number, y: number) => Promise<void> };
  readonly touchscreen: { readonly tap: (x: number, y: number) => Promise<void> };
};
type HarnessBrowser = {
  readonly newPage: (options?: Record<string, unknown>) => Promise<HarnessPage>;
  readonly close: () => Promise<void>;
};

let sharedHarness: Promise<{
  readonly browser: HarnessBrowser;
  readonly server: Awaited<ReturnType<typeof createServer>>;
}> | null = null;

const HARNESS_SOURCE = String.raw`
import { act, useEffect, useMemo, useRef, useState } from "react";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { frameNodesOf } from "@artiflow/domain/scene";
import { InspectorPanel } from "/src/canvas/inspector/InspectorPanel.tsx";
import { PropertiesPanel } from "/src/canvas/inspector/PropertiesPanel.tsx";
import { PropertyEditsProvider, createPropertyEdits } from "/src/canvas/property-edits.ts";
import { propertiesTargetOf } from "/src/canvas/properties-target.ts";
import { useSceneHistory } from "/src/canvas/hooks/useSceneHistory.ts";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";

const calls = { edits: [], closed: 0, unlock: 0, play: 0, front: 0, back: 0, remove: 0, retry: 0, selectArtboard: 0, current: 0 };
const enabled = { kind: "enabled" };
const rect1 = { id: "rect-1", type: "rect", x: 10, y: 20, w: 120, h: 80, fill: "#ff0000", radius: 0 };
const rect2 = { id: "rect-2", type: "rect", x: 200, y: 20, w: 90, h: 60, fill: "#00ff00", radius: 8 };
const text1 = { id: "text-1", type: "text", x: 10, y: 120, w: 180, h: 48, text: "Hello", style: { fontSize: 20, fontWeight: 600, color: "#111111", align: "left" } };
const note1 = { id: "note-1", type: "text", x: 10, y: 200, w: 200, h: 120, text: "Note", annotation: { kind: "note" } };
const image1 = { id: "image-1", type: "image", x: 30, y: 40, w: 100, h: 80, assetId: "asset-1234567890" };
const path1 = { id: "path-1", type: "path", x: 50, y: 60, w: 100, h: 80, d: "M0 0L10 10", fill: "#abcdef", stroke: "#123456", strokeWidth: 3 };
const baseFrame = { id: "frame-1", name: "Frame", x: 0, y: 0, w: 400, h: 300, page: "page-1", nodes: [rect1, rect2, text1, image1, path1] };
const baseScene = { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [baseFrame], nodes: [note1] };
const patchNode = (scene, id, patch) => ({
  ...scene,
  frames: scene.frames.map((frame) => ({
    ...frame,
    nodes: frameNodesOf(frame).map((node) => (node.id === id ? { ...node, ...patch } : node)),
  })),
  nodes: (scene.nodes ?? []).map((node) => (node.id === id ? { ...node, ...patch } : node)),
});
const nodeOf = (scene, id) => {
  for (const frame of scene.frames) {
    const found = frameNodesOf(frame).find((node) => node.id === id);
    if (found !== undefined) return { node: found, frame };
  }
  const loose = (scene.nodes ?? []).find((node) => node.id === id);
  return loose === undefined ? null : { node: loose, frame: null };
};
const selectionKeyOf = (selected, artboard) => selected.length > 0 ? "nodes:" + selected.join(",") : artboard === null ? "none" : "frame:" + artboard;
const runAct = async (fn) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => { fn(); });
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
};
function App() {
  const [scene, setScene] = useState(baseScene);
  const [selected, setSelected] = useState(["rect-1"]);
  const [artboardSelected, setArtboardSelected] = useState(null);
  const [access, setAccess] = useState("edit");
  const [oldVersion, setOldVersion] = useState(false);
  const [load, setLoad] = useState({ status: "ready" });
  const [elementSize, setElementSize] = useState(null);
  const [propertyEdits] = useState(createPropertyEdits);
  const panelRef = useRef(null);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const frames = scene.frames;
  const notes = scene.nodes ?? [];
  const target = propertiesTargetOf({ scene, frames, notes, selected, element: null, elementRead: "ready", artboardSelected, snapshot: null, artboardName: null });
  const nodes = selected.flatMap((id) => { const found = nodeOf(scene, id); return found === null ? [] : [found.node]; });
  const selection = nodes.length > 0
    ? { kind: "nodes", nodes }
    : artboardSelected === null
      ? { kind: "none" }
      : { kind: "artboard", frame: frames.find((frame) => frame.id === artboardSelected) };
  const locked = frames.some((frame) => frame.locked === true && (selected.some((id) => frameNodesOf(frame).some((node) => node.id === id)) || artboardSelected === frame.id));
  const commandFrame = target.kind === "artboard" ? target.frame : frames.find((frame) => frame.locked === true) ?? frames[0];
  const commands = {
    frameId: commandFrame.id,
    lock: {
      control: enabled,
      pressed: commandFrame.locked === true,
      run: () => { calls.unlock += 1; setScene((current) => ({ ...current, frames: current.frames.map((frame) => frame.id === commandFrame.id ? { ...frame, locked: false } : frame) })); },
    },
    move: { control: enabled, pageId: "page-1", pages: [{ id: "page-1", name: "Page 1" }], run: () => {} },
    copyLink: { control: enabled, notice: null, run: async () => {} },
    download: { control: enabled, pending: false, notice: null, error: null, run: () => {} },
  };
  const selectionKey = selectionKeyOf(selected, artboardSelected);
  useEffect(() => () => { propertyEdits.flush(); }, [selectionKey, propertyEdits]);
  const history = useSceneHistory({
    session: { current: null },
    scene,
    sceneWrites: true,
    selectedNode: null,
    update: (next) => { setScene(next); },
  });
  const editScene = (next) => { calls.edits.push(next); history.editScene(next); };
  globalThis.__inspectorHarness = {
    select: (ids) => runAct(() => { setSelected(ids); setArtboardSelected(null); }),
    selectArtboard: (id) => runAct(() => { setSelected([]); setArtboardSelected(id); }),
    setNodePatch: (id, patch) => runAct(() => { setScene((current) => patchNode(current, id, patch)); }),
    deliverNodePatch: (id, patch) => runAct(() => { setScene((current) => patchNode(current, id, patch)); }),
    setFrameLocked: (locked) => runAct(() => { setScene((current) => ({ ...current, frames: current.frames.map((frame) => frame.id === "frame-1" ? { ...frame, locked } : frame) })); }),
    setAccess: (next) => runAct(() => { setAccess(next); }),
    setOldVersion: (next) => runAct(() => { setOldVersion(next); }),
    setLoad: (next) => runAct(() => { setLoad(next); }),
    setElementSize: (next) => runAct(() => { setElementSize(next); }),
    undo: () => runAct(() => { void history.undo(); }),
    state: () => ({
      scene,
      editCount: calls.edits.length,
      undoCount: calls.edits.length,
      canUndo: history.canUndo,
      closed: calls.closed,
      unlock: calls.unlock,
      activeLabel: document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute("aria-label") : null,
      panelScroll: document.querySelector("[data-artifact-floating-panel] > div:last-child")?.scrollTop ?? 0,
    }),
  };
  return createElement(
    TooltipProvider,
    null,
    createElement(
      PropertyEditsProvider,
      { value: propertyEdits },
      createElement(
        PropertiesPanel,
        { target, panelRef, onClose: () => { calls.closed += 1; }, onLeave: () => {} },
        createElement(InspectorPanel, {
          selection,
          scene,
          target,
          access,
          oldVersion,
          locked,
          load,
          commands,
          arrange: enabled,
          elementSize,
          editScene,
          liveScene: () => sceneRef.current,
          onGoToCurrentVersion: () => { calls.current += 1; },
          onTryAgain: () => { calls.retry += 1; },
          onSelectArtboard: () => { calls.selectArtboard += 1; },
          onPlay: () => { calls.play += 1; },
          onBringToFront: () => { calls.front += 1; },
          onSendToBack: () => { calls.back += 1; },
          onDelete: () => { calls.remove += 1; },
        }),
      ),
    ),
  );
}
const root = createRoot(document.getElementById("root"));
await runAct(() => root.render(createElement(App)));
`;

const NATIVE_HARNESS_SOURCE = String.raw`
import { act, createElement, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { surfaceLayout } from "@artiflow/domain/scene";
import { ScenePinsSuppressed } from "/src/canvas/scene-comments.tsx";
import { CanvasStage } from "/src/canvas/stage/CanvasStage.tsx";
import { LayersPanel } from "/src/canvas/chrome/LayersPanel.tsx";
import { PropertiesPanel } from "/src/canvas/inspector/PropertiesPanel.tsx";
import { InspectorPanel } from "/src/canvas/inspector/InspectorPanel.tsx";
import { PropertyEditsProvider, createPropertyEdits } from "/src/canvas/property-edits.ts";
import { propertiesTargetOf } from "/src/canvas/properties-target.ts";
import { useSceneHistory } from "/src/canvas/hooks/useSceneHistory.ts";
import { useInteriorSession } from "/src/canvas/hooks/useInteriorSession.ts";
import { useStageGestures } from "/src/canvas/hooks/useStageGestures.ts";
import { canvasControlsOf, canvasTopControlsOf } from "/src/canvas/canvas-access.ts";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";

const calls = { selects: [] };
globalThis.__nativeHarnessCalls = calls;
const frame = { id: "frame-1", name: "Frame", x: 20, y: 40, w: 300, h: 200, page: "page-1", nodes: [] };
const scene = { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [frame], nodes: [] };
const layout = surfaceLayout([frame], []);
const runAct = async (fn) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try { await act(async () => { fn(); }); } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = false; }
};
function App() {
  const stage = useRef(null);
  const panelRef = useRef(null);
  const [activeFrame, setActiveFrame] = useState("frame-1");
  const [artboardSelected, setArtboardSelected] = useState(null);
  const [selected, setSelected] = useState([]);
  const [, setMarquee] = useState(null);
  const [propertyEdits] = useState(createPropertyEdits);
  const currentFrame = frame;
  const interior = useInteriorSession({
    interiorKey: null,
    frame: currentFrame,
    artboardView: { frameId: "frame-1", pageId: "page-1" },
    interaction: null,
    writesSettled: true,
  });
  const controls = canvasControlsOf({ access: "edit", readOnly: false });
  const topControls = canvasTopControlsOf({
    role: "owner",
    agentWorking: false,
    comparing: false,
    oldVersion: false,
    frames: 1,
    looseNodes: 0,
    playable: false,
    anchorable: true,
  });
  const placementOf = (id) => {
    const placement = layout.placements.find((entry) => entry.frameId === id);
    return placement === undefined ? { x: 0, y: 0 } : { x: placement.x, y: placement.y };
  };
  const selectArtboard = (id) => {
    calls.selects.push(id);
    setActiveFrame(id);
    setSelected([]);
    setArtboardSelected(id);
  };
  const showFrame = (id) => {
    setActiveFrame(id);
    setSelected([]);
  };
  const gestures = useStageGestures({
    stage,
    scale: 1,
    placementOf,
    view: { x: 0, y: 0 },
    layout,
    visibleNotes: [],
    frame: currentFrame,
    readOnly: false,
    allowEdits: true,
    sceneWrites: true,
    endTextEdit: () => {},
    isSelected: (id) => selected.includes(id),
    selected,
    setSelected,
    session: { current: null },
    scene,
    update: () => {},
    commitEdit: () => {},
    spaceHeld: { current: false },
    startPan: () => {},
    panDrag: { current: null },
    onPanMove: () => {},
    endPan: () => {},
    setMarquee,
    setArtboardSelected,
    artboardSelected,
    selectArtboard,
    interaction: null,
    setInteraction: () => {},
    showFrame,
    freezeView: () => {},
    interior,
  });
  const target = propertiesTargetOf({
    scene,
    frames: scene.frames,
    notes: [],
    selected,
    element: null,
    elementRead: "ready",
    artboardSelected,
    snapshot: null,
    artboardName: null,
  });
  const selection = selected.length > 0
    ? { kind: "nodes", nodes: [] }
    : artboardSelected === null
      ? { kind: "none" }
      : { kind: "artboard", frame: currentFrame };
  globalThis.__nativeHarness = {
    state: () => ({
      artboardSelected,
      selected,
      activeFrame,
      selects: calls.selects.slice(),
      title: document.querySelector('section[aria-label="Properties"] h2')?.textContent ?? null,
      body: document.querySelector('[data-artifact-floating-panel]')?.textContent ?? "",
    }),
    selectNode: () => runAct(() => { setSelected(["rect-1"]); setArtboardSelected(null); }),
  };
  return createElement(
    ScenePinsSuppressed,
    null,
    createElement(
      TooltipProvider,
      null,
      createElement(
        "div",
        { style: { position: "relative", width: "800px", height: "600px" } },
        createElement(CanvasStage, {
          stageRef: stage,
          controls,
          topControls,
          hasSurface: true,
          tool: "select",
          onTool: () => {},
          view: { x: 0, y: 0 },
          scale: 1,
          guidesVisible: false,
          scene,
          layout,
          frames: [currentFrame],
          placementOf,
          frame: currentFrame,
          artboardSelected,
          interaction: null,
          readOnly: false,
          writeReason: null,
          onPresent: () => {},
          toggleInteraction: () => {},
          selectArtboard,
          nodeMarkup: () => null,
          artifactId: "artifact-1",
          visibleNotes: [],
          interior,
          gestures,
          edits: { interiorSelectedBox: null, interiorUnit: 1 },
          systemSignature: "",
          publishedArtboards: false,
          publishedRevision: null,
          agent: null,
        }),
        createElement(
          "div",
          { id: "outside-side", style: { position: "absolute", right: 0, top: 0, width: "220px" } },
          createElement(LayersPanel, {
            layerRowList: [],
            looseRowList: [],
            layerRow: () => null,
            artboard: {
              id: currentFrame.id,
              name: currentFrame.name,
              selected: artboardSelected === currentFrame.id,
              onSelect: () => selectArtboard(currentFrame.id),
            },
            interiorMoveRefusal: null,
            interiorLayersShown: false,
            interiorKey: null,
            interiorSnapshot: null,
            interiorSelection: null,
            interiorView: { current: { frameId: null, pageId: null } },
            requestInteriorMove: () => {},
            setInteriorMoveRefusal: () => {},
            setInteriorSelection: () => {},
          }),
        ),
        createElement(
          PropertyEditsProvider,
          { value: propertyEdits },
          createElement(
            PropertiesPanel,
            { target, panelRef, onClose: () => {}, onLeave: () => {} },
            createElement(InspectorPanel, {
              selection,
              scene,
              access: "edit",
              oldVersion: false,
              locked: false,
              load: { status: "ready" },
              commands: {
                frameId: "frame-1",
                lock: { control: { kind: "enabled" }, pressed: false, run: () => {} },
                move: {
                  control: { kind: "enabled" },
                  pageId: "page-1",
                  pages: [{ id: "page-1", name: "Page 1" }],
                  run: () => {},
                },
                copyLink: { control: { kind: "enabled" }, notice: null, run: async () => {} },
                download: { control: { kind: "absent" }, pending: false, notice: null, error: null, run: () => {} },
              },
              arrange: { kind: "enabled" },
              editScene: () => {},
              liveScene: () => scene,
            }),
          ),
        ),
      ),
    ),
  );
}
const root = createRoot(document.getElementById("root"));
await runAct(() => root.render(createElement(App)));
`;

const HARNESS_START_TIMEOUT = 90_000;

type HarnessWaitState =
  { readonly kind: "ready" } | { readonly kind: "error"; readonly error: string } | { readonly kind: "waiting" };

const isNavigationError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("Execution context was destroyed") ||
    message.includes("Cannot find context") ||
    message.includes("Frame was detached") ||
    message.includes("net::ERR_ABORTED") ||
    message.includes("interrupted by another navigation")
  );
};

const waitForHarness = async (page: HarnessPage, name: string, key: "__inspectorHarness" | "__nativeHarness") => {
  const started = Date.now();
  for (;;) {
    const state = await page
      .evaluate<HarnessWaitState, string>((globalKey) => {
        const host = globalThis as unknown as Record<string, unknown>;
        if (typeof host[globalKey] === "object") return { kind: "ready" };
        const error = host.__harnessError;
        if (typeof error === "string") return { kind: "error", error };
        return { kind: "waiting" };
      }, key)
      .catch((error: unknown): HarnessWaitState => {
        if (isNavigationError(error)) return { kind: "waiting" };
        throw error;
      });
    if (state.kind === "ready") return;
    if (state.kind === "error") throw new Error(`${name} error: ${state.error}`);
    if (Date.now() - started > HARNESS_START_TIMEOUT) throw new Error(`${name} did not start`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

const openHarnessPage = async (
  shared: { readonly browser: HarnessBrowser; readonly server: Awaited<ReturnType<typeof createServer>> },
  path: string,
  name: string,
  key: "__inspectorHarness" | "__nativeHarness",
  options?: Record<string, unknown>,
) => {
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage(options);
  try {
    await page.goto(`http://127.0.0.1:${address.port}${path}`).catch((error: unknown) => {
      if (!isNavigationError(error)) throw error;
    });
    await waitForHarness(page, name, key);
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
};

const harnessOf = () => {
  if (sharedHarness !== null) return sharedHarness;
  sharedHarness = (async () => {
    const harnessPlugin: Plugin = {
      name: "inspector-panel-harness",
      resolveId(id) {
        if (id === "/__inspector_harness__.ts") return "\0inspector-harness.ts";
        if (id === "/__native_harness__.ts") return "\0native-harness.ts";
        return null;
      },
      load(id) {
        if (id === "\0inspector-harness.ts") return HARNESS_SOURCE;
        if (id === "\0native-harness.ts") return NATIVE_HARNESS_SOURCE;
        return null;
      },
      configureServer(harnessServer) {
        harnessServer.middlewares.use((req, res, next) => {
          const pathname = (req.url ?? "").split("?")[0] ?? "";
          if (pathname !== "/__inspector_harness__" && pathname !== "/__native_harness__") return next();
          res.setHeader("content-type", "text/html");
          const native = pathname === "/__native_harness__";
          const style = native
            ? "html,body,#root{margin:0;padding:0}.canvas-stage{position:absolute;inset:0;touch-action:none}.canvas-surface{position:absolute;top:0;left:0;transform-origin:0 0}.canvas-frame{position:absolute;background:#fff}.canvas-node{position:absolute}"
            : "html,body,#root{margin:0;padding:0}";
          const html =
            "<!doctype html><html><head><style>" +
            style +
            '</style><script>window.addEventListener("error", function (event) { var target = event.target; if (target && target !== window && target.tagName === "SCRIPT") { globalThis.__harnessLoadError = String(target.src || event.message || target); return; } globalThis.__harnessError = String((event.error && event.error.stack) || event.message || target || event); }, true); window.addEventListener("unhandledrejection", function (event) { globalThis.__harnessError = String(event.reason || event); });</script></head><body><div id="root"></div><script type="module" src="/__' +
            (native ? "native_harness__" : "inspector_harness__") +
            '.ts"></script></body></html>';
          void harnessServer.transformIndexHtml(req.url ?? pathname, html).then((transformed) => res.end(transformed));
        });
      },
    };
    const harnessServer = await createServer({
      configFile,
      plugins: [harnessPlugin],
      cacheDir: HARNESS_CACHE_DIR,
      server: { host: "127.0.0.1", port: 0, strictPort: false },
      logLevel: "silent",
    });
    let browser: HarnessBrowser | null = null;
    try {
      await harnessServer.listen();
      const launched = await chromium.launch();
      browser = launched;
      const inspectorWarmup = await openHarnessPage(
        { browser: launched, server: harnessServer },
        "/__inspector_harness__",
        "inspector harness",
        "__inspectorHarness",
      );
      await inspectorWarmup.close();
      const nativeWarmup = await openHarnessPage(
        { browser: launched, server: harnessServer },
        "/__native_harness__",
        "native harness",
        "__nativeHarness",
      );
      await nativeWarmup.close();
      return { browser: launched, server: harnessServer };
    } catch (error) {
      await browser?.close().catch(() => {});
      await harnessServer.close();
      throw error;
    }
  })();
  return sharedHarness;
};

after(async () => {
  if (sharedHarness !== null) {
    const shared = await sharedHarness.catch(() => null);
    if (shared !== null) {
      try {
        await shared.browser.close();
      } finally {
        await shared.server.close();
      }
    }
  }
  rmSync(HARNESS_CACHE_DIR, { recursive: true, force: true });
});

const openNativeHarness = async (
  run: (page: HarnessPage) => Promise<void>,
  options: { readonly touch?: boolean } = {},
) => {
  const shared = await harnessOf();
  const page = await openHarnessPage(
    shared,
    "/__native_harness__",
    "native harness",
    "__nativeHarness",
    options.touch === true ? { hasTouch: true } : undefined,
  );
  try {
    await run(page);
  } finally {
    await page.close();
  }
};

type NativeState = {
  readonly artboardSelected: string | null;
  readonly selected: readonly string[];
  readonly activeFrame: string;
  readonly selects: readonly string[];
  readonly title: string | null;
  readonly body: string;
};

const nativeStateOf = (page: HarnessPage) =>
  page.evaluate(() =>
    (globalThis as unknown as { __nativeHarness: { state: () => NativeState } }).__nativeHarness.state(),
  );

const until = async <T>(read: () => Promise<T>, done: (value: T) => boolean, message: string): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() - started > 8000) throw new Error(`timed out waiting for ${message}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

type HarnessState = {
  readonly scene: Scene;
  readonly editCount: number;
  readonly undoCount: number;
  readonly canUndo: boolean;
  readonly closed: number;
  readonly unlock: number;
  readonly activeLabel: string | null;
  readonly panelScroll: number;
};

const openHarness = async (run: (page: HarnessPage) => Promise<void>) => {
  const shared = await harnessOf();
  const page = await openHarnessPage(shared, "/__inspector_harness__", "inspector harness", "__inspectorHarness");
  try {
    await run(page);
  } finally {
    await page.close();
  }
};

const nodeOfScene = (
  scene: Scene,
  id: string,
): { readonly node: SceneNode; readonly frame: SceneFrame | null } | null => {
  for (const frame of scene.frames) {
    const nodes = Array.isArray(frame.nodes) ? frame.nodes : [];
    const found = nodes.find((entry) => entry.id === id);
    if (found !== undefined) return { node: found, frame };
  }
  const loose = (scene.nodes ?? []).find((entry) => entry.id === id);
  return loose === undefined ? null : { node: loose, frame: null };
};

const stateOf = (page: HarnessPage) =>
  page.evaluate(() =>
    (globalThis as unknown as { __inspectorHarness: { state: () => HarnessState } }).__inspectorHarness.state(),
  );

const callHarness = async (page: HarnessPage, method: string, ...args: unknown[]) => {
  await page.evaluate(
    (input: { method: string; args: unknown[] }) => {
      const api = (globalThis as unknown as { __inspectorHarness: Record<string, (...values: unknown[]) => unknown> })
        .__inspectorHarness;
      return api[input.method as keyof typeof api]?.(...input.args);
    },
    { method, args },
  );
};

const testBrowser = (name: string, run: () => Promise<void>) =>
  test(name, { skip: NO_BROWSER_REASON, timeout: 120_000 }, run);

testBrowser(
  "NumberField commits on Enter, blur and key-released arrows, Escape restores, and invalid input sends nothing",
  async () => {
    await openHarness(async (page) => {
      const radius = page.locator('input[aria-label="Radius"]');
      await radius.waitFor({ timeout: 10_000 });
      await radius.fill("24");
      await radius.press("Enter");
      await until(
        async () => stateOf(page),
        (state) => state.editCount === 1 && nodeOfScene(state.scene, "rect-1")?.node.radius === 24,
        "Enter commits radius",
      );
      assert.equal(validateScene((await stateOf(page)).scene).ok, true);

      await radius.fill("30");
      await page.locator("h3").first().click();
      await until(
        async () => stateOf(page),
        (state) => state.editCount === 2 && nodeOfScene(state.scene, "rect-1")?.node.radius === 30,
        "blur commits radius",
      );

      await radius.focus();
      await radius.fill("99");
      await radius.press("Escape");
      assert.equal(await radius.inputValue(), "30");
      assert.equal((await stateOf(page)).editCount, 2);
      assert.equal((await stateOf(page)).closed, 0, "Escape inside the field never closes the panel");
      assert.equal(await page.locator('[aria-label="Properties"]').isVisible(), true);

      await radius.focus();
      await page.keyboard.down("ArrowUp");
      await page.keyboard.down("ArrowUp");
      await page.keyboard.up("ArrowUp");
      await until(
        async () => stateOf(page),
        (state) => state.editCount === 3 && nodeOfScene(state.scene, "rect-1")?.node.radius === 32,
        "held arrows commit once on key release",
      );
      await page.keyboard.press("Shift+ArrowUp");
      await until(
        async () => stateOf(page),
        (state) => state.editCount === 4 && nodeOfScene(state.scene, "rect-1")?.node.radius === 40,
        "Shift ArrowUp adds ten and clamps to half the smaller side",
      );
      await page.keyboard.press("ArrowDown");
      await until(
        async () => stateOf(page),
        (state) => state.editCount === 5 && nodeOfScene(state.scene, "rect-1")?.node.radius === 39,
        "ArrowDown subtracts one",
      );

      await radius.fill("abc");
      await radius.press("Enter");
      assert.equal(await radius.getAttribute("aria-invalid"), "true");
      const describedBy = await radius.getAttribute("aria-describedby");
      assert.ok(describedBy !== null && describedBy !== "", "invalid input is described by an error");
      assert.equal(await page.locator(`#${describedBy}`).isVisible(), true);
      assert.equal((await stateOf(page)).editCount, 5, "invalid input sends nothing");
      assert.equal(nodeOfScene((await stateOf(page)).scene, "rect-1")?.node.radius, 39);
      await callHarness(page, "select", ["rect-2"]);
      await until(
        async () => stateOf(page),
        (state) => state.editCount === 5 && nodeOfScene(state.scene, "rect-1")?.node.radius === 39,
        "an invalid draft is dropped when the selection changes",
      );

      await callHarness(page, "select", ["rect-1"]);
      await radius.waitFor({ timeout: 10_000 });
      await radius.fill("25");
      await callHarness(page, "select", ["rect-2"]);
      await until(
        async () => stateOf(page),
        (state) =>
          state.editCount === 6 &&
          nodeOfScene(state.scene, "rect-1")?.node.radius === 25 &&
          nodeOfScene(state.scene, "rect-2")?.node.radius === 8,
        "a valid draft is saved to the object it was typed for",
      );
    });
  },
);

testBrowser("a saved change elsewhere keeps a draft, announces it and offers the saved value", async () => {
  await openHarness(async (page) => {
    const radius = page.locator('input[aria-label="Radius"]');
    await radius.waitFor({ timeout: 10_000 });
    const before = await stateOf(page);
    await radius.focus();
    await radius.fill("24");
    await callHarness(page, "deliverNodePatch", "rect-1", { radius: 12 });
    await until(
      async () => stateOf(page),
      (state) => nodeOfScene(state.scene, "rect-1")?.node.radius === 12,
      "the saved value changed elsewhere",
    );
    await page.getByText("The saved radius is now 12. Your 24 is not saved yet.").waitFor({ timeout: 10_000 });
    assert.equal(await radius.inputValue(), "24");
    assert.equal((await stateOf(page)).activeLabel, "Radius", "focus never moves");
    assert.equal((await stateOf(page)).panelScroll, before.panelScroll, "scroll never moves");
    await radius.press("Enter");
    await until(
      async () => stateOf(page),
      (state) => state.editCount === 1 && nodeOfScene(state.scene, "rect-1")?.node.radius === 24,
      "Enter saves the draft",
    );
    assert.equal(await page.getByText("The saved radius").count(), 0);

    await callHarness(page, "setNodePatch", "rect-1", { radius: 0 });
    await radius.fill("24");
    await callHarness(page, "deliverNodePatch", "rect-1", { radius: 12 });
    await page.getByText("The saved radius is now 12. Your 24 is not saved yet.").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Use saved value" }).click();
    assert.equal(await radius.inputValue(), "12");
    assert.equal((await stateOf(page)).editCount, 1, "taking the saved value writes nothing");

    await callHarness(page, "setNodePatch", "rect-1", { radius: 0 });
    await radius.fill("24");
    await callHarness(page, "deliverNodePatch", "rect-1", { radius: 12 });
    await page.getByText("The saved radius is now 12. Your 24 is not saved yet.").waitFor({ timeout: 10_000 });
    await radius.press("Escape");
    assert.equal(await radius.inputValue(), "12");
    assert.equal((await stateOf(page)).closed, 0);
    assert.equal((await stateOf(page)).editCount, 1);
  });
});

testBrowser(
  "a mixed selection edits every selected node in one editScene call, and color alpha is preserved",
  async () => {
    await openHarness(async (page) => {
      await callHarness(page, "select", ["rect-1", "rect-2"]);
      const radius = page.locator('input[aria-label="Radius"]');
      await radius.waitFor({ timeout: 10_000 });
      assert.equal(await radius.getAttribute("placeholder"), "Mixed");
      assert.equal(await page.locator('input[aria-label="Fill hex"]').getAttribute("placeholder"), "Mixed");
      assert.equal((await stateOf(page)).editCount, 0, "leaving it untouched changes nothing");
      await radius.fill("10");
      await radius.press("Enter");
      const state = await until(
        async () => stateOf(page),
        (value) =>
          value.editCount === 1 &&
          nodeOfScene(value.scene, "rect-1")?.node.type === "rect" &&
          nodeOfScene(value.scene, "rect-2")?.node.type === "rect" &&
          (nodeOfScene(value.scene, "rect-1")?.node as { radius?: number } | undefined)?.radius === 10 &&
          (nodeOfScene(value.scene, "rect-2")?.node as { radius?: number } | undefined)?.radius === 10,
        "one edit applies to every selected rectangle",
      );
      assert.equal(state.undoCount, 1, "one undo entry");
      assert.equal(validateScene(state.scene).ok, true);

      await callHarness(page, "select", ["rect-1"]);
      const fill = page.locator('button[aria-label="Fill"]');
      await fill.waitFor({ timeout: 10_000 });
      await fill.click();
      await page.locator('button[aria-label="#3b82f6"]').click();
      await until(
        async () => stateOf(page),
        (value) =>
          nodeOfScene(value.scene, "rect-1")?.node.type === "rect" &&
          (nodeOfScene(value.scene, "rect-1")?.node as { fill?: string } | undefined)?.fill?.startsWith("#3b82f6") ===
            true,
        "a swatch changes the fill",
      );
      const alpha = page.locator('input[aria-label="Fill alpha"]');
      await alpha.fill("50");
      await alpha.press("Enter");
      const colored = await until(
        async () => stateOf(page),
        (value) => (nodeOfScene(value.scene, "rect-1")?.node as { fill?: string } | undefined)?.fill === "#3b82f680",
        "alpha becomes an eight digit hex",
      );
      assert.equal(validateScene(colored.scene).ok, true);
      await fill.click();
      await page.locator('button[aria-label="#ef4444"]').click();
      const changed = await until(
        async () => stateOf(page),
        (value) => (nodeOfScene(value.scene, "rect-1")?.node as { fill?: string } | undefined)?.fill === "#ef444480",
        "choosing another color keeps alpha",
      );
      assert.equal(validateScene(changed.scene).ok, true);
    });
  },
);

testBrowser("an editable text note adds lines on Enter and commits on Cmd or Ctrl+Enter and blur", async () => {
  await openHarness(async (page) => {
    await callHarness(page, "select", ["note-1"]);
    const content = page.locator('textarea[aria-label="Content"]');
    await content.waitFor({ timeout: 10_000 });
    await content.fill("First line");
    await content.press("Enter");
    assert.match(await content.inputValue(), /\n/);
    assert.equal((await stateOf(page)).editCount, 0, "Enter only adds a line");
    await content.press("Meta+Enter");
    await until(
      async () => stateOf(page),
      (state) => state.editCount === 1 && String(nodeOfScene(state.scene, "note-1")?.node.text).includes("\n"),
      "Cmd+Enter commits",
    );
    await content.fill("Second");
    const before = (await stateOf(page)).editCount;
    await page.locator("h3").first().click();
    await until(
      async () => stateOf(page),
      (state) => state.editCount === before + 1 && nodeOfScene(state.scene, "note-1")?.node.text === "Second",
      "blur commits",
    );
  });
});

testBrowser("a locked selection is blocked as a whole and Unlock artboard calls the lock command", async () => {
  await openHarness(async (page) => {
    await callHarness(page, "setFrameLocked", true);
    await page.getByText("This artboard is locked.").waitFor({ timeout: 10_000 });
    const radius = page.locator('input[aria-label="Radius"]');
    assert.notEqual(await radius.getAttribute("disabled"), null);
    await page.getByRole("button", { name: "Unlock artboard" }).click();
    await until(
      async () => stateOf(page),
      (state) => state.unlock === 1 && state.scene.frames[0]?.locked !== true,
      "Unlock artboard runs the lock command",
    );
  });
});

testBrowser("Escape in a focused field restores through the dismiss stack and leaves the panel open", async () => {
  await openHarness(async (page) => {
    const radius = page.locator('input[aria-label="Radius"]');
    await radius.waitFor({ timeout: 10_000 });
    await radius.focus();
    await radius.fill("24");
    await radius.press("Escape");
    assert.equal(await radius.inputValue(), "0");
    assert.equal((await stateOf(page)).editCount, 0);
    assert.equal((await stateOf(page)).closed, 0);
    assert.equal(await page.locator('[aria-label="Properties"]').isVisible(), true);
    assert.equal((await stateOf(page)).activeLabel, "Radius");
    await page.locator('button[aria-label="Fill"]').click();
    const swatch = page.locator('button[aria-label="#3b82f6"]');
    await swatch.waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await until(
      async () => swatch.isVisible(),
      (visible) => !visible,
      "the swatch popover closes first",
    );
    assert.equal(await page.locator('[aria-label="Properties"]').isVisible(), true);
    assert.equal((await stateOf(page)).closed, 0);
  });
});

testBrowser("locking with a draft keeps it, sends nothing and shows the reason", async () => {
  await openHarness(async (page) => {
    const radius = page.locator('input[aria-label="Radius"]');
    await radius.waitFor({ timeout: 10_000 });
    await radius.focus();
    await radius.fill("24");
    await callHarness(page, "setFrameLocked", true);
    await page.getByText("This artboard is locked.").waitFor({ timeout: 10_000 });
    assert.equal(await radius.inputValue(), "24");
    assert.equal((await stateOf(page)).editCount, 0, "locking sends nothing");
    assert.notEqual(await radius.getAttribute("disabled"), null);
    await callHarness(page, "setFrameLocked", false);
    await until(
      async () => radius.getAttribute("disabled"),
      (disabled) => disabled === null,
      "the field unlocks",
    );
    await radius.focus();
    assert.equal(await radius.inputValue(), "24");
    await radius.press("Enter");
    await until(
      async () => stateOf(page),
      (state) => state.editCount === 1 && state.scene.frames[0]?.nodes?.[0]?.radius === 24,
      "the kept draft commits after unlock",
    );
  });
});

testBrowser("one field edit makes one undo step through useSceneHistory", async () => {
  await openHarness(async (page) => {
    const radius = page.locator('input[aria-label="Radius"]');
    await radius.waitFor({ timeout: 10_000 });
    await radius.fill("24");
    await radius.press("Enter");
    const edited = await until(
      async () => stateOf(page),
      (state) => state.editCount === 1 && state.canUndo === true && state.scene.frames[0]?.nodes?.[0]?.radius === 24,
      "the field edit lands",
    );
    assert.equal(edited.undoCount, 1);
    await callHarness(page, "undo");
    const undone = await until(
      async () => stateOf(page),
      (state) => state.canUndo === false && state.scene.frames[0]?.nodes?.[0]?.radius === 0,
      "one undo restores the saved value",
    );
    assert.equal(undone.editCount, 1, "undo adds no edit");
    assert.equal(validateScene(undone.scene).ok, true);
  });
});

testBrowser("focusing a visible field does not scroll the panel under the pointer", async () => {
  await openHarness(async (page) => {
    const radius = page.locator('input[aria-label="Radius"]');
    await radius.waitFor({ timeout: 10_000 });
    await page.evaluate(() => {
      const state = globalThis as unknown as { __scrollCalls?: number; __originalScrollIntoView?: unknown };
      state.__scrollCalls = 0;
      const proto = Element.prototype as unknown as { scrollIntoView: (...args: unknown[]) => void };
      state.__originalScrollIntoView = proto.scrollIntoView;
      proto.scrollIntoView = function (this: Element, ...args: unknown[]) {
        state.__scrollCalls = (state.__scrollCalls ?? 0) + 1;
        return (state.__originalScrollIntoView as (...values: unknown[]) => void).apply(this, args);
      };
    });
    await page.locator('button[aria-label="Fill"]').focus();
    await radius.click();
    const visibleCalls = await page.evaluate(
      () => (globalThis as unknown as { __scrollCalls?: number }).__scrollCalls ?? 0,
    );
    assert.equal(visibleCalls, 0, "a visible field is not scrolled");
    await page.evaluate(() => {
      const panel = document.querySelector("[data-artifact-floating-panel]") as HTMLElement | null;
      if (panel === null) throw new Error("missing panel");
      const body = panel.children[1] as HTMLElement | undefined;
      if (body === undefined) throw new Error("missing panel body");
      body.style.overflowY = "auto";
      body.style.height = "40px";
      const fill = document.querySelector('button[aria-label="Fill"]') as HTMLElement | null;
      fill?.focus({ preventScroll: true });
      body.scrollTop = 0;
      const state = globalThis as unknown as { __scrollCalls?: number };
      state.__scrollCalls = 0;
      const input = document.querySelector('input[aria-label="Radius"]') as HTMLElement | null;
      input?.focus({ preventScroll: true });
    });
    await until(
      async () =>
        page.evaluate(() => {
          const panel = document.querySelector("[data-artifact-floating-panel]") as HTMLElement | null;
          const body = panel?.children[1] as HTMLElement | undefined;
          const state = globalThis as unknown as { __scrollCalls?: number };
          return { calls: state.__scrollCalls ?? 0, scrollTop: body?.scrollTop ?? 0 };
        }),
      (value) => value.calls > 0 && value.scrollTop > 0,
      "an out of view field scrolls into view",
    );
  });
});

testBrowser("N1 background selects a native frame by mouse, touch and from Layers", async () => {
  for (const mode of ["mouse", "touch"] as const) {
    await openNativeHarness(
      async (page) => {
        const before = await nativeStateOf(page);
        assert.equal(before.artboardSelected, null);
        if (mode === "mouse") await page.mouse.click(280, 200);
        else await page.touchscreen.tap(280, 200);
        const state = await until(
          async () => nativeStateOf(page),
          (value) => value.artboardSelected === "frame-1" && value.title === "Frame",
          `${mode} background press selects the native frame`,
        );
        assert.equal(state.body.includes("Arrange"), true);
        assert.equal(state.body.includes("Lock artboard"), true);
        assert.equal(state.body.includes("Size"), true);
      },
      { touch: mode === "touch" },
    );
  }
  await openNativeHarness(async (page) => {
    await page.getByRole("button", { name: "Select Frame" }).click();
    const state = await until(
      async () => nativeStateOf(page),
      (value) => value.artboardSelected === "frame-1" && value.title === "Frame",
      "selecting the frame from Layers",
    );
    assert.equal(state.body.includes("Arrange"), true);
  });
});
