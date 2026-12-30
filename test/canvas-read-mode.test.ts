import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { createServer } from "vite";

import { navigationShortcutOf, type CanvasNavigationPress } from "../apps/dashboard/src/canvas/canvas-navigation.ts";

const shortcutServer = await createServer({
  configFile: fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url)),
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});
const shortcutModule = (await shortcutServer.ssrLoadModule("/src/canvas/hooks/useCanvasNavigationShortcuts.ts")) as {
  editableTarget: (target: EventTarget | null) => boolean;
  shortcutBlocked: (target: EventTarget | null) => boolean;
};
const layoutModule = (await shortcutServer.ssrLoadModule("/src/canvas/inspector/inspector-layout.ts")) as {
  inspectorActionsOf: (layout: string, state?: string) => readonly string[];
};
after(async () => {
  await shortcutServer.close();
});

const CANVAS_DIR = fileURLToPath(new URL("../apps/dashboard/src/canvas/", import.meta.url));
const read = (name: string): string => readFileSync(join(CANVAS_DIR, name), "utf8");
const reading = read("canvas-reading.tsx");
const readingShortcuts = read("hooks/useCanvasNavigationShortcuts.ts");
const readingKeys = read("canvas-navigation.ts");
const editing = read("canvas-editing.tsx");

const WRITING_HOOKS = [
  "useSceneSession",
  "useSceneHistory",
  "useInteriorWrites",
  "useInteriorEdits",
  "useCanvasShortcuts",
];
const WRITING_MODULES = [
  "scene-autosave",
  "interior-write",
  "artboard-source",
  "scene-reconnect",
  "scene-reconnect-coordinator",
];
const SCENE_WRITERS = [
  "saveScene",
  "moveFrame",
  "moveNode",
  "moveNodes",
  "resizeNode",
  "addNode",
  "removeNode",
  "reorderNodeTo",
  "bringToFront",
  "sendToBack",
  "nudgeSelection",
  "updateTextNode",
  "addTextNode",
  "addRectNode",
  "setFrameLocked",
  "assignFramePage",
  "sendInteriorWrite",
  "retryInteriorWrite",
  "interiorHtmlPath",
];

type Press = {
  key: string;
  code?: string;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  target?: EventTarget | null;
};

const key = (init: Press): CanvasNavigationPress => ({
  defaultPrevented: false,
  isComposing: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  target: null,
  ...init,
});

test("R1 a reader mounts no writing hook at all", () => {
  for (const hook of WRITING_HOOKS) assert.doesNotMatch(reading, new RegExp(`\\b${hook}\\b`), `${hook} never loads`);
  for (const module of WRITING_MODULES) {
    assert.doesNotMatch(reading, new RegExp(`from "\\./${module}"`), `the reader never imports ${module}`);
  }
  for (const hook of WRITING_HOOKS)
    assert.match(editing, new RegExp(`\\b${hook}\\b`), `${hook} still serves the editor`);
});

test("R2 every scene and interior writer stays out of the reader", () => {
  for (const writer of SCENE_WRITERS) {
    assert.doesNotMatch(reading, new RegExp(`\\b${writer}\\b`), `the reader never reaches ${writer}`);
  }
  assert.doesNotMatch(reading, /from "\.\/scene-api\.ts"/, "the reader never opens the module that owns the writers");
});

test("R3 the reader registers navigation shortcuts and nothing else", () => {
  assert.match(readingShortcuts, /if \(intent === null \|\| intent\.kind !== "step"\) return;/);
  assert.match(readingShortcuts, /stepFrame\(intent\.delta\);/);
  assert.match(
    readingKeys,
    /event\.key === "ArrowRight" \|\| event\.key === "PageDown"/,
    "the reader keys are arrows and page steps",
  );
  assert.match(readingShortcuts, /if \(shortcutBlocked\(event\.target\)\) return;/, "typing and modals block the keys");
  assert.match(readingShortcuts, /if \(chromeTarget\(event\.target\)\) return;/, "toolbar and list arrows stay theirs");
  assert.doesNotMatch(readingShortcuts, /setUtility|event\.key === "\?"/, "the shared title owns the shortcuts key");
  for (const editing of ["editScene", "endTextEdit", "undo", "redo", "removeNode", "nudgeSelection", "duplicate"]) {
    assert.doesNotMatch(readingShortcuts, new RegExp(`\\b${editing}\\(`), `a reader never calls ${editing}`);
  }
  assert.match(
    reading,
    /useCanvasNavigationShortcuts\(\{\s*enabled: route\.view === "canvas" && !compareActive\(route\.revision, route\.compare\) && canvas\.interaction === null,\s*stepFrame: navigation\.stepFrame,\s*\}\)/,
    "the reading shortcuts turn off while comparing, over Focus or Play and inside a live artboard",
  );
});

test("R3b a select combobox is editable while listbox roles alone do not block shortcuts", () => {
  class FakeTarget {
    readonly role: string;
    readonly isContentEditable = false;
    constructor(role: string) {
      this.role = role;
    }
    closest(selector: string) {
      const parts = selector.split(",").map((part) => part.trim());
      if (this.role === "combobox" && parts.includes('[role="combobox"]')) return this;
      if (this.role === "listbox" && parts.includes('[role="listbox"]')) return this;
      if (this.role === "dialog" && parts.includes('[role="dialog"]')) return this;
      if (this.role === "menu" && parts.includes('[role="menu"]')) return this;
      return null;
    }
  }
  const globals = globalThis as { HTMLElement?: unknown };
  const original = globals.HTMLElement;
  globals.HTMLElement = FakeTarget;
  try {
    const combobox = new FakeTarget("combobox") as unknown as EventTarget;
    const listbox = new FakeTarget("listbox") as unknown as EventTarget;
    const option = new FakeTarget("option") as unknown as EventTarget;
    assert.equal(shortcutModule.editableTarget(combobox), true);
    assert.equal(shortcutModule.shortcutBlocked(combobox), true);
    assert.equal(shortcutModule.editableTarget(listbox), false);
    assert.equal(shortcutModule.shortcutBlocked(listbox), false);
    assert.equal(shortcutModule.editableTarget(option), false);
    assert.equal(shortcutModule.shortcutBlocked(option), false);
  } finally {
    globals.HTMLElement = original;
  }
});

test("R4 the reader shortcut map answers only navigation keys", () => {
  assert.deepEqual(navigationShortcutOf(key({ key: "ArrowRight" })), { kind: "step", delta: 1 });
  assert.deepEqual(navigationShortcutOf(key({ key: "ArrowLeft" })), { kind: "step", delta: -1 });
  assert.deepEqual(navigationShortcutOf(key({ key: "PageDown" })), { kind: "step", delta: 1 });
  assert.deepEqual(navigationShortcutOf(key({ key: "PageUp" })), { kind: "step", delta: -1 });
  assert.equal(navigationShortcutOf(key({ key: "?" })), null, "the shared title owns the shortcuts key");
  assert.deepEqual(navigationShortcutOf(key({ key: "1", code: "Digit1" })), { kind: "zoom", target: "fit" });
  assert.deepEqual(navigationShortcutOf(key({ key: "-", ctrlKey: true })), { kind: "zoom", target: "out" });
  assert.deepEqual(navigationShortcutOf(key({ key: "=", ctrlKey: true })), { kind: "zoom", target: "in" });
  assert.deepEqual(navigationShortcutOf(key({ key: "+", metaKey: true })), { kind: "zoom", target: "in" });
  for (const pressed of ["Delete", "Backspace", "d", "z", "Z", "a", "Escape", "ArrowUp", "ArrowDown", "Enter"]) {
    assert.equal(navigationShortcutOf(key({ key: pressed })), null, `${pressed} is not a navigation key`);
  }
  assert.equal(navigationShortcutOf(key({ key: "z", metaKey: true })), null, "undo stays in the editor");
  assert.equal(
    navigationShortcutOf(key({ key: "Z", metaKey: true, shiftKey: true })),
    null,
    "redo stays in the editor",
  );
  assert.equal(navigationShortcutOf(key({ key: "d", metaKey: true })), null, "duplicate stays in the editor");
  assert.equal(navigationShortcutOf(key({ key: "Delete", metaKey: true })), null);
  assert.equal(
    navigationShortcutOf(key({ key: "ArrowRight", shiftKey: true })),
    null,
    "a shifted arrow is a selection",
  );
  assert.equal(navigationShortcutOf(key({ key: "ArrowRight", altKey: true })), null, "an alt arrow is not navigation");
  assert.equal(navigationShortcutOf(key({ key: "z", isComposing: true })), null, "an IME keeps its own keys");
  assert.equal(navigationShortcutOf(key({ key: "z", defaultPrevented: true })), null, "a handled key stays handled");
});

test("R5 the reader stage can pan, zoom and select but never commit", () => {
  assert.match(reading, /readOnly: true,\n\s+allowEdits: false,/, "the stage knows the edits are unreachable");
  assert.match(reading, /editScene: noScene,/);
  assert.match(reading, /update: noScene,/);
  assert.match(reading, /commitEdit: noScene,/);
});

test("R6 one workspace serves both containers and no viewer duplicate exists", () => {
  assert.match(reading, /<CanvasWorkspace\b/, "the reader renders the shared workspace");
  assert.match(editing, /<CanvasWorkspace\b/, "the editor renders the same workspace");
  const duplicates = readdirSync(join(CANVAS_DIR, "stage"))
    .concat(readdirSync(join(CANVAS_DIR, "chrome")))
    .concat(readdirSync(CANVAS_DIR))
    .filter((entry) => /Viewer|ReadOnly/.test(entry));
  assert.deepEqual(duplicates, [], "no component duplicates the shared screen for readers");
});

test("R7 the reader opens an interior session that no writer serves", () => {
  assert.match(reading, /useInteriorSession\(\{[\s\S]*?writesSettled: true,[\s\S]*?\}\);/);
  assert.doesNotMatch(reading, /onInteriorOp/, "nothing in the reader enqueues an interior write");
  assert.doesNotMatch(reading, /\bedits=/, "the reader hands the workspace no interior edits");
});

test("R8 reading is a mode of the access table, not a second screen", () => {
  assert.match(reading, /export function ReadingCanvas\(/);
  assert.match(reading, /access = "view",/);
  assert.match(reading, /access\?: Exclude<CanvasAccess, "edit">;/, "a reader container never opens in edit mode");
  assert.match(reading, /const controls = canvasControlsOf\(\{ access, readOnly: true \}\);/);
  assert.match(editing, /access="edit"|access: CanvasAccess;/, "the editor keeps its own access value");
});

test("R9 the reader still dismisses layers and still browses pages and artboards", () => {
  const workspace = read("canvas-workspace.tsx");
  for (const layer of ["textEdit", "interaction", "selection"]) {
    assert.match(workspace, new RegExp(`DISMISS_LEVEL\\.${layer}`), `Escape still pops the ${layer} layer`);
  }
  assert.match(
    workspace,
    /useDismissLayer\(\s*interiorSelection !== null,/,
    "the interior selection belongs to the same dismiss stack as the editor's",
  );
  const actions = read("hooks/useSceneActions.ts");
  const showPage = actions.slice(
    actions.indexOf("const showPage = (id: string) => {"),
    actions.indexOf("const createPage"),
  );
  assert.doesNotMatch(showPage, /editScene|session/, "switching a page only moves the view");
  assert.match(workspace, /onShow=\{showPage\}/, "a reader can still open another page");
  const interactionFocus = read("hooks/useInteractionFocus.ts");
  const toggleStart = interactionFocus.indexOf("const toggleInteraction");
  const toggleEnd = interactionFocus.indexOf("return { toggleInteraction, closeInteraction };");
  assert.notEqual(toggleStart, -1, "the interaction hook owns the toggle");
  assert.equal(toggleEnd > toggleStart, true, "the slice covers the toggle and the close");
  const toggle = interactionFocus.slice(toggleStart, toggleEnd);
  assert.doesNotMatch(toggle, /editScene|commitEdit|session/, "entering Interact only moves the view");
});

test("R11 readers select an HTML element by press and see only its outline", () => {
  const gestures = read("hooks/useStageGestures.ts");
  const start = gestures.slice(gestures.indexOf("const startFrameDrag ="), gestures.indexOf("const onFrameDragMove"));
  assert.match(start, /const interiorHere = entry\.id === frame\?\.id && entry\.id === artboardSelected;/);
  assert.match(
    start,
    /if \(!allowEdits \|\| readOnly\) \{[\s\S]*?startInteriorPress\(event, entry\);[\s\S]*?selectArtboard\(entry\.id\);/,
  );
  assert.match(
    start,
    /if \(!sceneWrites\) \{[\s\S]*?startInteriorPress\(event, entry\);[\s\S]*?selectArtboard\(entry\.id\);/,
  );
  const stage = read("stage/CanvasStage.tsx");
  assert.match(stage, /const readOnlyOverlay = edits === undefined;/);
  assert.match(stage, /interiorOverlayOf\(\{/);
  assert.doesNotMatch(stage, /<ElementBar\b/, "the stage overlay draws no element bar");
  assert.match(
    read("canvas-workspace.tsx"),
    /<CanvasSelectionBar[\s\S]*?canEdit=\{controls\.elementBar\}/,
    "a reader's element selection gets no editing bar",
  );
  assert.match(
    stage,
    /showHandles=\{overlaySelectedBox !== null && !textEditingHere && !selectionLocked\}/,
    "locked artboards hide the HTML element handles while keeping its outline",
  );
  assert.match(
    stage,
    /const selectionLocked =[\s\S]*?frameIsLocked\(entry\)/,
    "the locked state comes from the selected element's artboard",
  );
  assert.match(
    stage,
    /const readSelectedBox =[\s\S]*?interior\.interiorSelection\.frameId === interior\.artboardFrame\?\.id/,
  );
  const overlay = read("stage/SelectionOverlay.tsx");
  assert.match(overlay, /showHandles && controls\.dragResize/, "handles stay behind dragResize");
  assert.match(overlay, /\{controls\.elementBar \? children : null\}/, "the element bar follows elementBar");
  const readingSource = read("canvas-reading.tsx");
  assert.match(readingSource, /access=\{access\}/);
});

test("R11b inspection clicks select the pressed node without starting a drag and keep panning first", () => {
  const gestures = read("hooks/useStageGestures.ts");
  const startDrag = gestures.slice(gestures.indexOf("const startDrag ="), gestures.indexOf("const onPointerMove"));
  assert.match(
    startDrag,
    /if \(readOnly \|\| !allowEdits\) \{[\s\S]*?if \(event\.button === 1 \|\| \(event\.button === 0 && spaceHeld\.current\)\) return;[\s\S]*?if \(event\.button !== 0\) return;[\s\S]*?event\.stopPropagation\(\);[\s\S]*?if \(event\.shiftKey\) \{[\s\S]*?event\.preventDefault\(\);[\s\S]*?return;[\s\S]*?\}[\s\S]*?setSelected\(\[node\.id\]\);[\s\S]*?return;[\s\S]*?\}/,
    "a read-only press selects the node, keeps Shift toggling and never reaches the frame press",
  );
  const inspection =
    /if \(readOnly \|\| !allowEdits\) \{[\s\S]*?setSelected\(\[node\.id\]\);[\s\S]*?return;[\s\S]*?\}/.exec(
      startDrag,
    )?.[0];
  assert.ok(inspection, "the inspection branch is still one block");
  assert.doesNotMatch(inspection, /drag\.current =|openGesture|setPointerCapture/, "inspection never starts a drag");
});

test("R11c old version native objects hide order and delete while artboards keep copy link and play", () => {
  for (const layout of ["N2", "N3", "N3a", "N4", "N5", "N6", "N7"]) {
    assert.deepEqual(layoutModule.inspectorActionsOf(layout, "old-version"), [], `${layout} hides order and delete`);
  }
  assert.deepEqual(layoutModule.inspectorActionsOf("A1", "old-version"), ["copy-link", "play"]);
  const panel = read("inspector/InspectorPanel.tsx");
  assert.match(panel, /label="Page"[\s\S]{0,160}<ReadOnlyValue value=\{pageName\}/);
  assert.match(panel, /label="Lock artboard"[\s\S]{0,160}<ReadOnlyValue value=\{lockValue\}/);
  assert.match(panel, /const readOnlySectionOf =[\s\S]*?state === "old-version"/);
});

test("R16 a locked artboard keeps the outline and hides handles for HTML and native selections", () => {
  const stage = read("stage/CanvasStage.tsx");
  const nodes = read("stage/useNodeRenderers.tsx");
  const overlay = read("stage/SelectionOverlay.tsx");
  assert.match(stage, /showHandles=\{overlaySelectedBox !== null && !textEditingHere && !selectionLocked\}/);
  assert.match(nodes, /controls\.dragResize && !nodeLockedOf\(node\.id\) && selectedNode\?\.id === node\.id/);
  assert.match(overlay, /selectedBox === null \? "canvas-interior-hover" : "canvas-interior-outline"/);
});

test("R13 workspace access is required and the element bar follows its own control", () => {
  const workspace = read("canvas-workspace.tsx");
  assert.match(workspace, /readonly access: CanvasAccess;/);
  assert.doesNotMatch(workspace, /access = "edit"/, "a forgotten prop never grants editing");
  assert.match(workspace, /<CanvasSelectionBar[\s\S]*?canEdit=\{controls\.elementBar\}/);
  assert.match(
    read("selection-actions.ts"),
    /if \(target\.kind === "element"\) return input\.canEdit \? elementBarOf\(input, target\) : null;/,
  );
});

test("R12 element read comes from the interior session and artboard commands are built once", () => {
  const workspace = read("canvas-workspace.tsx");
  const elementBlock = workspace.slice(
    workspace.indexOf("const elementSnapshot ="),
    workspace.indexOf("const elementFrameName"),
  );
  const elementRead = elementBlock.slice(elementBlock.indexOf("const elementRead ="));
  assert.doesNotMatch(elementRead, /\bedits\b/);
  assert.match(elementBlock, /interiorSnapshotNodeAt\(elementSnapshot, element\.hit\.id\)/);
  assert.match(elementRead, /elementNode !== null/);
  assert.equal(workspace.match(/useArtboardCommands\(/g)?.length, 1);
  assert.match(workspace, /const commands = useArtboardCommands\(\{/);
  const inspector = read("inspector/CanvasInspector.tsx");
  assert.match(inspector, /<InspectorPanel/);
  assert.match(inspector, /interior=\{interior\}/);
  const readingSource = read("canvas-reading.tsx");
  assert.doesNotMatch(readingSource, /\bedits=/);
});

test("R10 the page picks its container from the published answer, and the route asks for it first", () => {
  const page = read("CanvasEditorPage.tsx");
  const router = readFileSync(new URL("../apps/dashboard/src/router.tsx", import.meta.url), "utf8");
  const loaders = readFileSync(new URL("../apps/dashboard/src/access/artifact-loaders.ts", import.meta.url), "utf8");
  assert.match(
    page,
    /nextCanvasOpening\(decided\.current, published\.data\)/,
    "the mode is decided by the pure opening table, never by an inline rule",
  );
  assert.match(
    page,
    /const published = useQuery\(\{[\s\S]*?refetchOnWindowFocus: !editorDecided,/,
    "an editor stops paying for the published read once its mode is settled",
  );
  assert.match(
    page,
    /refetchOnReconnect: !editorDecided,/,
    "nor for a reconnect refetch of a query it no longer reads",
  );
  const draftQuery = page.slice(page.indexOf("function DraftCanvas"), page.indexOf("const retryRemote"));
  assert.match(draftQuery, /refetchOnWindowFocus: true,[\s\S]*?\}\);/, "the draft keeps refetching on focus");
  assert.match(draftQuery, /refetchOnReconnect: true,/, "and on reconnect, which is how it recovers");
  assert.match(
    read("canvas-opening.ts"),
    /if \(previous\.kind === "edit"\) return previous;/,
    "a decided editor never turns back into an error or a reader",
  );
  const opening = read("canvas-opening.ts");
  assert.match(opening, /return answer\.value\.access === "edit"\s*\? \{ kind: "edit" \}/, "edit opens the draft");
  assert.match(opening, /\{ kind: "read", access: answer\.value\.access, published: answer\.value \}/);
  const chosen = page.slice(page.indexOf("const opening ="), page.indexOf("function DraftCanvas"));
  assert.match(
    chosen,
    /shownOpening\.kind === "edit"\)\s*return\s*\(?\s*<DraftCanvas/,
    "edit renders the draft container",
  );
  assert.match(chosen, /shownOpening\.kind === "read"[\s\S]*<PublishedCanvas/, "read renders the published container");
  const publishedPanel = page.slice(page.indexOf("function PublishedCanvas"), page.indexOf("function CanvasNotice"));
  assert.match(publishedPanel, /<ReadingCanvas/, "read mode renders ReadingCanvas");
  assert.doesNotMatch(publishedPanel, /<EditingCanvas/, "read mode never renders the editor");
  const draftPanel = page.slice(page.indexOf("function DraftCanvas"), page.indexOf("function PublishedCanvas"));
  assert.match(draftPanel, /<EditingCanvas/, "edit mode renders EditingCanvas");
  assert.doesNotMatch(draftPanel, /<ReadingCanvas/, "edit mode never renders the reader");
  assert.doesNotMatch(page, /Open viewer/, "a reader is no longer bounced to the old viewer");
  assert.doesNotMatch(page, /artifact\/\$\{encodeURIComponent\(artifactId\)\}/);
  assert.match(
    loaders,
    /queryKey: queryKeys\.artifact\.published\(params\.artifactId\),\s*queryFn: \(\) => getPublishedScene\(params\.artifactId\)/,
    "the canvas route prefetches the published read",
  );
  assert.match(router, /loader: prefetchScene,/);
  const loader = loaders.slice(loaders.indexOf("async function prefetchScene"), loaders.length);
  assert.match(loader, /canvasOpeningOf\(published\)\.kind !== "edit"/, "only an editor also prefetches the draft");
  assert.ok(
    loader.indexOf("published(params.artifactId)") < loader.indexOf("scene(params.artifactId)"),
    "the published read comes before the draft so a reader never asks for a draft it cannot read",
  );
  assert.match(
    page,
    /queryKey: queryKeys\.artifact\.published\(artifactId, route\.revision\)/,
    "the page reads the published key, including a pinned revision",
  );
});
