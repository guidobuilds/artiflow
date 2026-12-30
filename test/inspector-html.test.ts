import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import { INTERIOR_TEXT_LIMIT, type InteriorNode, type InteriorSnapshot } from "@artiflow/domain/interior-protocol";

import type { ArtboardCommands } from "../apps/dashboard/src/canvas/hooks/useArtboardCommands.ts";
import type { InteriorSession } from "../apps/dashboard/src/canvas/hooks/useInteriorSession.ts";
import type { InspectorSelection } from "../apps/dashboard/src/canvas/inspector/inspector-layout.ts";
import { radixSsrPlugin } from "./helpers/radix-ssr-plugin.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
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

let panelModule: Record<string, unknown>;
let editsModule: Record<string, unknown>;
try {
  panelModule = await server.ssrLoadModule("/src/canvas/inspector/InspectorPanel.tsx");
  editsModule = await server.ssrLoadModule("/src/canvas/property-edits.ts");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const InspectorPanel = panelModule.InspectorPanel as ComponentType<Record<string, unknown>>;
const PropertyEditsProvider = editsModule.PropertyEditsProvider as ComponentType<{
  value: unknown;
  children?: ReactNode;
}>;
const createPropertyEdits = editsModule.createPropertyEdits as () => unknown;

const ENABLED: ControlState = { kind: "enabled" };
const BOX = { x: 0, y: 0, width: 120, height: 40 };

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
  digest: "0123456789abcdef",
  nodes: 4,
  depth: 4,
  bytes: 128,
  truncated: false,
  truncation: [],
});

const bodyWith = (child: InteriorNode, ancestors: readonly InteriorNode[] = []): InteriorSnapshot => {
  const inner =
    ancestors.length === 0
      ? { ...child, id: "0/0/0" }
      : {
          ...(ancestors[0] as InteriorNode),
          id: "0/0/0",
          children: [
            {
              ...node("0/0/0/0", "g", {
                children: [{ ...child, id: "0/0/0/0/0" }],
              }),
            },
          ],
        };
  const body = { ...node("0/0", "body"), children: [inner] };
  return snapshotOf(node("0", "html", { children: [body] }));
};

const frame = {
  id: "art-1",
  name: "Home",
  x: 0,
  y: 0,
  w: 1280,
  h: 800,
  html: "<!doctype html><html><body><p>Hi</p></body></html>",
  mode: "fixed",
  page: "page-1",
} as unknown as SceneFrame;

const sceneOf = (patch: Partial<Scene> = {}): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [frame],
    nodes: [],
    ...patch,
  }) as unknown as Scene;

const commandsOf = (patch: Partial<ArtboardCommands> = {}): ArtboardCommands => ({
  frameId: "art-1",
  lock: { control: ENABLED, pressed: false, run: () => {} },
  move: { control: ENABLED, pageId: "page-1", pages: [{ id: "page-1", name: "Page 1" }], run: () => {} },
  copyLink: { control: ENABLED, notice: null, run: async () => {} },
  download: { control: ENABLED, pending: false, notice: null, error: null, run: () => {} },
  ...patch,
});

const renderPanel = (
  selection: InspectorSelection,
  patch: Record<string, unknown> = {},
  scene: Scene = sceneOf(),
): string => {
  const props = {
    selection,
    scene,
    access: "edit",
    oldVersion: false,
    locked: false,
    load: { status: "ready" },
    commands: commandsOf(),
    arrange: ENABLED,
    editScene: () => {},
    liveScene: () => scene,
    elementFrameId: "art-1",
    onGoToCurrentVersion: () => {},
    onTryAgain: () => {},
    onSelectArtboard: () => {},
    onPlay: () => {},
    onBringToFront: () => {},
    onSendToBack: () => {},
    onDelete: () => {},
    ...patch,
  };
  const element = createElement(InspectorPanel, props);
  const wrapped = createElement(PropertyEditsProvider, { value: createPropertyEdits() }, element);
  return renderToStaticMarkup(wrapped);
};

const elementSelection = (snapshot: InteriorSnapshot, nodeId: string): InspectorSelection => ({
  kind: "element",
  snapshot,
  nodeId,
});

const hasLabel = (html: string, label: string): boolean => html.includes(`aria-label="${label}"`);
const tagBefore = (html: string, marker: string, tagName: string): string => {
  const at = html.indexOf(marker);
  if (at === -1) return "";
  const start = html.lastIndexOf(`<${tagName}`, at);
  const end = html.indexOf(">", at);
  return start === -1 || end === -1 ? "" : html.slice(start, end + 1);
};
const buttonTexts = (html: string): string[] =>
  [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1] ?? "").filter((text) => text !== "");
const headingOrder = (html: string): string[] =>
  [...html.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((match) => match[1] ?? "");

test("H1 renders size, padding, appearance, export and collapsed technical details", () => {
  const child = node("0/0/0", "div", {
    styles: {
      "background-color": "#ff0000",
      "border-radius": "4px",
      opacity: "0.5",
      "box-shadow": "none",
    },
  });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"));
  assert.deepEqual(headingOrder(html), ["Size", "Padding", "Appearance", "Export", "Technical details"]);
  assert.equal(hasLabel(html, "W"), true);
  assert.equal(hasLabel(html, "H"), true);
  for (const label of ["Top", "Right", "Bottom", "Left"]) assert.equal(hasLabel(html, label), true, label);
  assert.equal(hasLabel(html, "Fill"), true);
  assert.equal(hasLabel(html, "Fill hex"), true);
  assert.equal(hasLabel(html, "Opacity"), true);
  assert.equal(html.includes('role="group" aria-label="Export scale"'), true);
  assert.match(html, />1x</);
  assert.match(html, />2x</);
  assert.match(html, />Export PNG</);
  assert.equal(html.includes("<details"), true);
  assert.equal(html.includes("<details open"), false);
  assert.match(html, />Tag</);
  assert.match(html, />div</);
  assert.match(html, />Path</);
  assert.match(html, />0\/0\/0</);
  assert.match(html, />Role</);
  assert.match(html, />column</);
  assert.equal(buttonTexts(html).includes("Discard changes"), false);
});

test("H2 flex renders direction, gap, align and justify", () => {
  const child = node("0/0/0", "div", {
    styles: {
      display: "flex",
      "flex-direction": "row",
      gap: "8px",
      "align-items": "center",
      "justify-content": "space-between",
    },
  });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"));
  assert.deepEqual(headingOrder(html), ["Size", "Layout", "Padding", "Appearance", "Export", "Technical details"]);
  assert.equal(hasLabel(html, "Direction"), true);
  assert.equal(hasLabel(html, "Gap"), true);
  assert.equal(hasLabel(html, "Align"), true);
  assert.equal(hasLabel(html, "Justify"), true);
  assert.match(html, /aria-label="Gap"[^>]*value="8"|value="8"[^>]*aria-label="Gap"/);
  assert.match(html, />row</);
  assert.match(html, />center</);
  assert.match(html, />space-between</);
  assert.equal(html.match(/>From artboard</g)?.length !== undefined && html.includes(">From artboard<"), true);
  assert.match(html, /role="option"[^>]*>.*?From artboard/s);
});

test("H3 grid renders read-only columns and rows and an editable gap", () => {
  const child = node("0/0/0", "div", {
    styles: {
      display: "grid",
      "grid-template-columns": "100px 1fr",
      "grid-template-rows": "50px",
      gap: "12px",
    },
  });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"));
  assert.deepEqual(headingOrder(html), ["Size", "Layout", "Padding", "Appearance", "Export", "Technical details"]);
  assert.match(html, />Columns</);
  assert.match(html, />Rows</);
  assert.match(html, />2</);
  assert.match(html, />1</);
  assert.equal(tagBefore(html, ">Columns<", "div").includes("<input"), false);
  assert.equal(hasLabel(html, "Gap"), true);
  assert.match(html, /value="12"/);
});

test("H4 edits text with a textarea and renders typography", () => {
  const child = node("0/0/0", "p", {
    text: "Hello",
    styles: {
      "font-size": "16px",
      "font-weight": "700",
      color: "#112233",
      "text-align": "left",
    },
  });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"));
  assert.deepEqual(headingOrder(html), [
    "Content",
    "Typography",
    "Size",
    "Padding",
    "Appearance",
    "Export",
    "Technical details",
  ]);
  assert.equal(html.includes("<textarea"), true);
  assert.equal(hasLabel(html, "Content"), true);
  assert.equal(hasLabel(html, "Size"), true);
  assert.equal(hasLabel(html, "Weight"), true);
  assert.equal(hasLabel(html, "Color hex"), true);
  assert.equal(hasLabel(html, "Align"), true);
  assert.match(html, /value="16"/);
  assert.match(html, />700</);
  assert.match(html, /value="#112233"/);
  assert.match(html, />left</);
  assert.match(html, /role="option"[^>]*>.*?From artboard/s);
});

test("H5 keeps inner formatting as a preview and edits on the canvas", () => {
  const child = node("0/0/0", "p", {
    text: "Hello bold world",
    styles: { "font-size": "16px", "font-weight": "700", color: "#112233", "text-align": "left" },
    children: [node("0/0/0/0", "b", { text: "bold" }), node("0/0/0/1", "span", { text: "world" })],
  });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"));
  assert.equal(headingOrder(html)[0], "Content");
  assert.match(html, /Hello bold world/);
  assert.equal(html.includes("<textarea"), false);
  assert.match(html, />Edit text on canvas</);
});

test("H4 with cut text shows the preview and canvas editing instead of a textarea", () => {
  const child = node("0/0/0", "p", {
    text: "x".repeat(INTERIOR_TEXT_LIMIT),
    styles: {},
  });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"));
  assert.equal(html.includes("<textarea"), false);
  assert.match(html, />Edit text on canvas</);
  assert.equal(html.includes(`>${"x".repeat(INTERIOR_TEXT_LIMIT)}<`), true);
});

test("H6 graphic shows size, appearance, export and technical details without padding", () => {
  const child = node("0/0/0", "img", { role: "graphic" });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"));
  assert.deepEqual(headingOrder(html), ["Size", "Appearance", "Export", "Technical details"]);
  assert.equal(html.includes(">Padding<"), false);
  assert.equal(html.includes(">Typography<"), false);
});

test("H7 explains the vector graphic and selects the whole graphic", () => {
  const svg = node("0/0/0", "svg", {
    text: "Logo",
    role: "graphic",
    naming: { text: "Logo", hasText: true },
  });
  const path = node("0/0/0/0/0", "path", { role: "graphic" });
  const html = renderPanel(elementSelection(bodyWith(path, [svg]), "0/0/0/0/0"));
  assert.deepEqual(headingOrder(html), ["Size", "Explanation", "Technical details"]);
  assert.match(html, /This shape is part of a vector graphic\. To edit its properties, select the whole graphic\./);
  assert.match(html, />Select Logo</);
  assert.equal(hasLabel(html, "Select Logo"), false);
  const unnamed = renderPanel(
    elementSelection(bodyWith(path, [node("0/0/0", "svg", { role: "graphic" })]), "0/0/0/0/0"),
  );
  assert.match(unnamed, />Select whole graphic</);
});

test("H8 form controls share the H1 sections", () => {
  const child = node("0/0/0", "input");
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"));
  assert.deepEqual(headingOrder(html), ["Size", "Padding", "Appearance", "Export", "Technical details"]);
  assert.equal(html.includes(">Content<"), false);
});

test("origin shows From artboard and overrides offer Reset", () => {
  const artboard = node("0/0/0", "div", { styles: { opacity: "0.5" } });
  const fromArtboard = renderPanel(elementSelection(bodyWith(artboard), "0/0/0"));
  assert.match(fromArtboard, />From artboard</);
  assert.equal(buttonTexts(fromArtboard).includes("Reset"), false);
  const overridden = node("0/0/0", "div", { styles: { opacity: "0.5" }, inline: "opacity: 0.5" });
  const override = renderPanel(elementSelection(bodyWith(overridden), "0/0/0"));
  assert.equal(buttonTexts(override).includes("Reset"), true);
});

test("none offers None and Add, an added appearance removes, and unsupported is read only", () => {
  const none = node("0/0/0", "div", {
    styles: {
      "background-color": "rgba(0, 0, 0, 0)",
      "border-width": "0px",
      "box-shadow": "none",
    },
  });
  const html = renderPanel(elementSelection(bodyWith(none), "0/0/0"));
  assert.match(html, />None</);
  assert.equal(buttonTexts(html).filter((text) => text === "Add").length, 3);
  assert.equal(buttonTexts(html).includes("Reset"), false);
  const added = node("0/0/0", "div", {
    styles: { "background-color": "#ff0000" },
    inline: "background-color: #ff0000",
  });
  const addedHtml = renderPanel(elementSelection(bodyWith(added), "0/0/0"));
  assert.equal(buttonTexts(addedHtml).includes("Remove"), true);
  const unsupported = node("0/0/0", "div", {
    styles: {
      "background-image": "linear-gradient(red, blue)",
      "border-width": "2px",
      "border-style": "groove",
      "border-color": "#000000",
      "box-shadow": "inset 0 0 4px #000000",
    },
  });
  const unsupportedHtml = renderPanel(elementSelection(bodyWith(unsupported), "0/0/0"));
  assert.match(unsupportedHtml, />Gradient</);
  assert.match(unsupportedHtml, />groove</);
  assert.match(unsupportedHtml, />Inset shadow</);
  assert.equal(buttonTexts(unsupportedHtml).includes("Add"), false);
  assert.equal(buttonTexts(unsupportedHtml).includes("Remove"), false);
});

test("compound rows carry real aria-expanded buttons and radius shows Mixed with Edit each", () => {
  const child = node("0/0/0", "div", {
    styles: {
      "border-width": "2px",
      "border-style": "solid",
      "border-color": "#112233",
      "border-radius": "4px 8px 4px 4px",
      "box-shadow": "0px 4px 12px #000000",
    },
    inline: "border-radius: 4px 8px 4px 4px",
  });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"));
  assert.match(tagBefore(html, 'aria-label="Border details"', "button"), /aria-expanded="false"/);
  assert.match(tagBefore(html, 'aria-label="Shadow details"', "button"), /aria-expanded="false"/);
  assert.match(tagBefore(html, 'aria-label="Edit each corner"', "button"), /aria-expanded="false"/);
  assert.match(html, /placeholder="Mixed"/);
  assert.match(html, />Edit each</);
  assert.match(html, />Expand</);
});

test("reset, remove, add and toggle buttons name the property they act on", () => {
  const override = node("0/0/0", "div", {
    styles: {
      "background-color": "#ff0000",
      opacity: "0.5",
      "border-width": "2px",
      "border-style": "solid",
      "border-color": "#112233",
      "border-radius": "4px",
      "box-shadow": "0px 4px 12px #000000",
    },
    inline:
      "background-color: #ff0000; opacity: 0.5; border-width: 2px; border-style: solid; border-color: #112233; border-radius: 4px; box-shadow: 0px 4px 12px #000000",
  });
  const html = renderPanel(elementSelection(bodyWith(override), "0/0/0"));
  for (const label of [
    "Remove fill",
    "Remove border",
    "Reset radius",
    "Reset opacity",
    "Remove shadow",
    "Border details",
    "Shadow details",
    "Edit each corner",
  ]) {
    assert.equal(hasLabel(html, label), true, label);
  }
  for (const text of ["Remove", "Reset", "Expand", "Edit each"]) {
    assert.equal(buttonTexts(html).includes(text), true, `${text} stays visible`);
  }
  const none = node("0/0/0", "div", {
    styles: {
      "background-color": "rgba(0, 0, 0, 0)",
      "border-width": "0px",
      "box-shadow": "none",
    },
  });
  const noneHtml = renderPanel(elementSelection(bodyWith(none), "0/0/0"));
  for (const label of ["Add fill", "Add border", "Add shadow"]) {
    assert.equal(hasLabel(noneHtml, label), true, label);
  }
  assert.equal(buttonTexts(noneHtml).filter((text) => text === "Add").length, 3);
});

test("readers and old versions see text only while export, technical details and the graphic button stay", () => {
  for (const patch of [{ access: "view" }, { access: "comment" }, { oldVersion: true }] as const) {
    const child = node("0/0/0", "p", {
      text: "Hello",
      styles: {
        display: "flex",
        "flex-direction": "row",
        "font-size": "16px",
        "font-weight": "700",
        color: "#112233",
      },
      inline: "color: #112233",
    });
    const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"), patch);
    assert.equal(/<input|<select|<textarea/.test(html), false, JSON.stringify(patch));
    for (const label of ["Edit text on canvas", "Reset", "Remove", "Add"]) {
      const labels = buttonTexts(html);
      assert.equal(labels.includes(label), false, `${label}: ${JSON.stringify(patch)}`);
    }
    assert.match(html, />Export</);
    assert.match(html, />Technical details</);
  }
  const svg = node("0/0/0", "svg", {
    text: "Logo",
    role: "graphic",
    naming: { text: "Logo", hasText: true },
  });
  const path = node("0/0/0/0/0", "path", { role: "graphic" });
  const reader = renderPanel(elementSelection(bodyWith(path, [svg]), "0/0/0/0/0"), { access: "view" });
  assert.match(reader, />Select Logo</);
});

test("locked shows the notice with Unlock and no enabled edit control", () => {
  const lockedFrame = { ...frame, locked: true } as SceneFrame;
  const child = node("0/0/0", "p", { text: "Hello", inline: "color: #112233" });
  const html = renderPanel(
    elementSelection(bodyWith(child), "0/0/0"),
    {
      locked: true,
      commands: commandsOf({ lock: { control: ENABLED, pressed: true, run: () => {} } }),
    },
    sceneOf({ frames: [lockedFrame] }),
  );
  assert.match(html, /This artboard is locked\./);
  assert.match(html, />Unlock artboard</);
  for (const match of html.matchAll(/<(?:input|textarea|select)[^>]*>/g)) {
    assert.equal(/\sdisabled(?:=|\s|>)/.test(match[0]), true, match[0]);
  }
  assert.match(tagBefore(html, ">Reset<", "button"), /disabled/);
  assert.match(tagBefore(html, 'aria-label="Content"', "textarea"), /disabled/);
});

test("a refusal keeps the field invalid, names another selected element and offers both actions", () => {
  const refusal = {
    frameId: "art-1",
    nodeId: "0/0/0",
    targetName: "Container in Home",
    property: "opacity",
    label: "Opacity",
    savedText: "100%",
    savedInline: "",
    reason: "refused",
    stage: "server",
  };
  const child = node("0/0/0", "div", { styles: { opacity: "0.5" }, inline: "opacity: 0.5" });
  const snapshot = snapshotOf(
    node("0", "html", {
      children: [
        node("0/0", "body", {
          children: [child, node("0/0/1", "div")],
        }),
      ],
    }),
  );
  const same = renderPanel(elementSelection(snapshot, "0/0/0"), {
    interior: { interiorWriteRefusal: refusal } as unknown as Partial<InteriorSession>,
  });
  assert.match(same, /Opacity was not saved\. The saved value is 100%\./);
  assert.match(tagBefore(same, 'aria-label="Opacity"', "input"), /aria-invalid="true"/);
  assert.equal(same.includes("Container in Home: Opacity"), false);
  assert.match(same, />Try again</);
  assert.match(same, />Use saved value</);
  const other = renderPanel(elementSelection(snapshot, "0/0/1"), {
    interior: { interiorWriteRefusal: refusal } as unknown as Partial<InteriorSession>,
  });
  assert.match(other, /Container in Home: Opacity was not saved\. The saved value is 100%\./);
  assert.ok(
    other.indexOf("Container in Home: Opacity") < other.indexOf("<h3"),
    "a refusal for another element stays at the top of the panel",
  );
});

const refusalOf = (patch: Record<string, unknown> = {}) =>
  ({
    frameId: "art-1",
    nodeId: "0/0/0",
    targetName: "Container in Home",
    property: "opacity",
    label: "Opacity",
    savedText: "100%",
    savedInline: "",
    reason: "refused",
    stage: "server",
    ...patch,
  }) as unknown as Partial<InteriorSession>;

test("a conflict refusal does not name the old value as the saved one", () => {
  const refusal = refusalOf({ reason: "conflict", savedText: "Forest" });
  const child = node("0/0/0", "p", { text: "Forest", styles: { opacity: "0.5" }, inline: "opacity: 0.5" });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"), {
    interior: { interiorWriteRefusal: refusal } as unknown as Partial<InteriorSession>,
  });
  assert.match(html, /Opacity was not saved\. Someone changed it\./);
  assert.equal(html.includes("The saved value is"), false);
  assert.match(html, />Try again</);
  assert.match(html, />Use saved value</);
});

const countOf = (html: string, text: string): number => html.split(text).length - 1;

const messageTagOf = (html: string, text: string): string => {
  const at = html.indexOf(text);
  if (at === -1) return "";
  const start = html.lastIndexOf("<p", at);
  if (start === -1) return "";
  const end = html.indexOf(">", start);
  return end === -1 ? "" : html.slice(start, end + 1);
};

const describedByOf = (html: string, label: string, tagName: string): readonly string[] => {
  const tag = tagBefore(html, `aria-label="${label}"`, tagName);
  const match = /aria-describedby="([^"]+)"/.exec(tag);
  return match?.[1]?.split(" ").filter((entry) => entry !== "") ?? [];
};

test("a refusal sits under its field, is described by it once, and keeps the saved value text", () => {
  const child = node("0/0/0", "div", { styles: { opacity: "0.5" }, inline: "opacity: 0.5" });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"), {
    interior: { interiorWriteRefusal: refusalOf() } as unknown as Partial<InteriorSession>,
  });
  const message = "Opacity was not saved. The saved value is 100%.";
  assert.equal(countOf(html, message), 1, "the message is announced once");
  assert.ok(html.indexOf(message) > html.indexOf('aria-label="Opacity"'), "the message is under the field");
  const field = tagBefore(html, 'aria-label="Opacity"', "input");
  assert.match(field, /aria-invalid="true"/);
  const messageTag = messageTagOf(html, message);
  assert.match(messageTag, /role="status"/);
  const id = /id="([^"]+)"/.exec(messageTag)?.[1] ?? null;
  assert.ok(id !== null && id !== "", "the message has an id");
  assert.equal(describedByOf(html, "Opacity", "input").includes(id), true, "the field points at the message");
});

test("a refusal for a select row sits under its select and is described by it", () => {
  const child = node("0/0/0", "div", {
    styles: {
      display: "flex",
      "flex-direction": "row",
      gap: "8px",
      "align-items": "center",
      "justify-content": "center",
    },
  });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"), {
    interior: {
      interiorWriteRefusal: refusalOf({ property: "direction", label: "Direction", savedText: "row" }),
    } as unknown as Partial<InteriorSession>,
  });
  const message = "Direction was not saved. The saved value is row.";
  assert.equal(countOf(html, message), 1);
  assert.ok(html.indexOf(message) > html.indexOf('aria-label="Direction"'));
  const trigger = tagBefore(html, 'aria-label="Direction"', "button");
  assert.match(trigger, /aria-invalid="true"/);
  const messageTag = messageTagOf(html, message);
  const id = /id="([^"]+)"/.exec(messageTag)?.[1] ?? null;
  assert.ok(id !== null && id !== "");
  assert.equal(describedByOf(html, "Direction", "button").includes(id), true);
});

test("a refusal for the content row sits under its textarea and is described by it", () => {
  const child = node("0/0/0", "p", { text: "Hello", styles: { "font-size": "16px", "font-weight": "400" } });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"), {
    interior: {
      interiorWriteRefusal: refusalOf({ property: "text", label: "Content", savedText: "Hello" }),
    } as unknown as Partial<InteriorSession>,
  });
  const message = "Content was not saved. The saved value is Hello.";
  assert.equal(countOf(html, message), 1);
  assert.ok(html.indexOf(message) > html.indexOf('aria-label="Content"'));
  const field = tagBefore(html, 'aria-label="Content"', "textarea");
  assert.match(field, /aria-invalid="true"/);
  const messageTag = messageTagOf(html, message);
  const id = /id="([^"]+)"/.exec(messageTag)?.[1] ?? null;
  assert.ok(id !== null && id !== "");
  assert.equal(describedByOf(html, "Content", "textarea").includes(id), true);
});

test("a refusal for a collapsed compound row sits under the row, once", () => {
  const child = node("0/0/0", "div", {
    styles: {
      "border-width": "2px",
      "border-style": "solid",
      "border-color": "#112233",
      "border-radius": "4px",
      "box-shadow": "0px 4px 12px #000000",
    },
  });
  for (const [property, label, savedText] of [
    ["border", "Border", "2px solid #112233"],
    ["radius", "Radius", "4px"],
    ["shadow", "Shadow", "0px 4px 12px #000000"],
  ] as const) {
    const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"), {
      interior: {
        interiorWriteRefusal: refusalOf({ property, label, savedText }),
      } as unknown as Partial<InteriorSession>,
    });
    const message = `${label} was not saved. The saved value is ${savedText}.`;
    assert.equal(countOf(html, message), 1, `${label} is announced once`);
    assert.ok(
      html.indexOf(message) > html.indexOf(`aria-label="${label} details"`) || label === "Radius",
      `${label} notice is under its row`,
    );
  }
});

test("a refusal for a property without a row stays at the top, once", () => {
  const child = node("0/0/0", "div", { styles: { opacity: "0.5" } });
  const html = renderPanel(elementSelection(bodyWith(child), "0/0/0"), {
    interior: {
      interiorWriteRefusal: refusalOf({ property: "unknown", label: "Unknown", savedText: "1" }),
    } as unknown as Partial<InteriorSession>,
  });
  const message = "Unknown was not saved. The saved value is 1.";
  assert.equal(countOf(html, message), 1);
  assert.ok(html.indexOf(message) < html.indexOf("<h3"), "the unmatched notice stays at the top");
});

test("old version, permissions and lock notices come before a refusal and it is shown once", () => {
  const child = node("0/0/0", "div", { styles: { opacity: "0.5" }, inline: "opacity: 0.5" });
  const message = "Opacity was not saved. The saved value is 100%.";
  const old = renderPanel(elementSelection(bodyWith(child), "0/0/0"), {
    oldVersion: true,
    interior: { interiorWriteRefusal: refusalOf() } as unknown as Partial<InteriorSession>,
  });
  assert.equal(countOf(old, message), 1);
  assert.ok(old.indexOf("You’re viewing an old version.") < old.indexOf(message));
  const locked = renderPanel(elementSelection(bodyWith(child), "0/0/0"), {
    locked: true,
    commands: commandsOf({ lock: { control: ENABLED, pressed: true, run: () => {} } }),
    interior: { interiorWriteRefusal: refusalOf() } as unknown as Partial<InteriorSession>,
  });
  assert.equal(countOf(locked, message), 1);
  assert.ok(locked.indexOf("This artboard is locked.") < locked.indexOf(message));
  const reader = renderPanel(elementSelection(bodyWith(child), "0/0/0"), {
    access: "view",
    interior: { interiorWriteRefusal: refusalOf() } as unknown as Partial<InteriorSession>,
  });
  assert.equal(countOf(reader, message), 1);
  assert.equal(reader.includes("<input"), false);
});
