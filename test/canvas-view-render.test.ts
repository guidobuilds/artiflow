import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import { createServer, type Plugin } from "vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { artifactControlsOf, type ArtifactControls, type ControlState } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame } from "@artiflow/domain/scene";

import {
  CANVAS_ADD_FRAME_REASON,
  CANVAS_INLINE_FRAME_REASON,
  CANVAS_LOCKED_REASON,
  CANVAS_NOTHING_TO_COMMENT_REASON,
  CANVAS_NOTHING_TO_REDO_REASON,
  CANVAS_NOTHING_TO_SHOW_REASON,
  CANVAS_NOTHING_TO_UNDO_REASON,
  CANVAS_PREVIEW_FAILED_REASON,
  CANVAS_STILL_LOADING_REASON,
  canvasArrangeOf,
  canvasControlsOf,
  canvasDownloadOf,
  canvasLockedReason,
  canvasPageActionsOf,
  canvasPhaseOf,
  canvasTopControlsOf,
} from "../apps/dashboard/src/canvas/canvas-access.ts";
import {
  canvasBarFew,
  canvasBarItems,
  canvasKeyActionOf,
  type CanvasBarInput,
  type CanvasBarItem,
} from "../apps/dashboard/src/canvas/canvas-tools.ts";
import { navigationShortcutOf } from "../apps/dashboard/src/canvas/canvas-navigation.ts";
import { zoomBarItems, zoomMenuItems } from "../apps/dashboard/src/canvas/canvas-zoom.ts";
import { addTextNode, bringToFront, removeNode, sendToBack } from "../apps/dashboard/src/canvas/scene-api.ts";
import { pickBodyOf } from "./helpers/artboard-pick.ts";
import { selectionBarOf } from "../apps/dashboard/src/canvas/selection-actions.ts";
import type { ArtboardCommands } from "../apps/dashboard/src/canvas/hooks/useArtboardCommands.ts";
import { radixSsrPlugin } from "./helpers/radix-ssr-plugin.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const require = createRequire(new URL("../apps/dashboard/package.json", import.meta.url));
const { chromium } = require("@playwright/test") as {
  chromium: { launch: () => Promise<HarnessBrowser>; executablePath: () => string };
};
const NO_BROWSER_REASON = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";
const HARNESS_CACHE_DIR = fileURLToPath(new URL(`../node_modules/.vite-harness-${process.pid}`, import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

const shimServer = await createServer({
  configFile,
  appType: "custom",
  plugins: [radixSsrPlugin()],
  ssr: {
    noExternal: ["@radix-ui/react-dropdown-menu", "@radix-ui/react-popover", "@radix-ui/react-tooltip"],
  },
  server: { middlewareMode: true },
  logLevel: "silent",
});

let barModule: Record<string, unknown>;
let zoomModule: Record<string, unknown>;
let pagesModule: Record<string, unknown>;
let inspectorPanelModule: Record<string, unknown>;
let propertyEditsModule: Record<string, unknown>;
let interiorModule: Record<string, unknown>;
let stagePillModule: Record<string, unknown>;
let stageModule: Record<string, unknown>;
let overlayModule: Record<string, unknown>;
let headerModule: Record<string, unknown>;
let elementModule: Record<string, unknown>;
let selectionBarModule: Record<string, unknown>;
let shimPagesModule: Record<string, unknown>;
let shimTooltipModule: Record<string, unknown>;
let pageModule: Record<string, unknown>;
let commentsModule: Record<string, unknown>;
let framePinsModule: Record<string, unknown>;
let pinDraftsModule: Record<string, unknown>;
let toastModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
try {
  barModule = await server.ssrLoadModule("/src/canvas/chrome/CanvasBar.tsx");
  zoomModule = await server.ssrLoadModule("/src/canvas/chrome/ZoomControl.tsx");
  pagesModule = await server.ssrLoadModule("/src/canvas/chrome/PagesPanel.tsx");
  stageModule = await server.ssrLoadModule("/src/canvas/stage/CanvasStage.tsx");
  overlayModule = await server.ssrLoadModule("/src/canvas/stage/SelectionOverlay.tsx");
  pageModule = await server.ssrLoadModule("/src/canvas/CanvasEditorPage.tsx");
  commentsModule = await server.ssrLoadModule("/src/canvas/scene-comments.tsx");
  framePinsModule = await server.ssrLoadModule("/src/canvas/scene-frame-pins.tsx");
  pinDraftsModule = await server.ssrLoadModule("/src/canvas/scene-pin-drafts.ts");
  interiorModule = await server.ssrLoadModule("/src/canvas/interior-comments.tsx");
  stagePillModule = await server.ssrLoadModule("/src/components/chrome/stage-pill.tsx");
  toastModule = await server.ssrLoadModule("/src/components/ui/toast.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  headerModule = await shimServer.ssrLoadModule("/src/canvas/stage/ArtboardHeader.tsx");
  elementModule = await shimServer.ssrLoadModule("/src/canvas/stage/ElementBar.tsx");
  selectionBarModule = await shimServer.ssrLoadModule("/src/canvas/stage/SelectionBar.tsx");
  inspectorPanelModule = await shimServer.ssrLoadModule("/src/canvas/inspector/InspectorPanel.tsx");
  propertyEditsModule = await shimServer.ssrLoadModule("/src/canvas/property-edits.ts");
  shimPagesModule = await shimServer.ssrLoadModule("/src/canvas/chrome/PagesPanel.tsx");
  shimTooltipModule = await shimServer.ssrLoadModule("/src/components/ui/tooltip.tsx");
} catch (error) {
  await server.close();
  await shimServer.close();
  throw error;
}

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
    rmSync(HARNESS_CACHE_DIR, { recursive: true, force: true });
  }
  await server.close();
  await shimServer.close();
});

const CanvasBar = barModule.CanvasBar as ComponentType<Record<string, unknown>>;
const ZoomControl = zoomModule.ZoomControl as ComponentType<Record<string, unknown>>;
const PagesPanel = pagesModule.PagesPanel as ComponentType<Record<string, unknown>>;
const CanvasEmptyState = stageModule.CanvasEmptyState as ComponentType<Record<string, unknown>>;
const SelectionOverlay = overlayModule.SelectionOverlay as ComponentType<Record<string, unknown>>;
const ArtboardHeader = headerModule.ArtboardHeader as ComponentType<Record<string, unknown>>;
const ElementBar = elementModule.ElementBar as ComponentType<Record<string, unknown>>;
const SelectionBar = selectionBarModule.SelectionBar as ComponentType<Record<string, unknown>>;
const InspectorPanel = inspectorPanelModule.InspectorPanel as ComponentType<Record<string, unknown>>;
const PropertyEditsProvider = propertyEditsModule.PropertyEditsProvider as ComponentType<{
  value: unknown;
  children?: ReactNode;
}>;
const createPropertyEdits = propertyEditsModule.createPropertyEdits as () => unknown;
const InteriorCommentLayer = interiorModule.InteriorCommentLayer as ComponentType<Record<string, unknown>>;
const StagePill = stagePillModule.StagePill as ComponentType<Record<string, unknown>>;
const ShimPagesPanel = shimPagesModule.PagesPanel as ComponentType<Record<string, unknown>>;
const ShimTooltipProvider = shimTooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;
const CanvasLoading = pageModule.CanvasLoading as ComponentType<Record<string, unknown>>;
const SceneComments = commentsModule.SceneComments as ComponentType<{ value: unknown; children?: ReactNode }>;
const FrameScenePins = framePinsModule.FrameScenePins as ComponentType<Record<string, unknown>>;
const sceneFrameDraftAt = pinDraftsModule.sceneFrameDraftAt as (input: {
  pins: Record<string, unknown>;
  frame: SceneFrame;
  point: { readonly x: number; readonly y: number };
}) => unknown;
const toggleSceneCommenting = commentsModule.toggleSceneCommenting as (pins: unknown) => void;
const ToastProvider = toastModule.ToastProvider as ComponentType<{ children?: ReactNode }>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const withProvider = (node: ReactNode) => renderToStaticMarkup(createElement(TooltipProvider, null, node));

const controlsFor = (
  access: ArtifactAccess,
  phase: "ready" | "loading" | "empty" | "old-version" | "compare",
  patch: Partial<Parameters<typeof artifactControlsOf>[0]> = {},
): ArtifactControls =>
  artifactControlsOf({
    access,
    artifact: "canvas",
    entry: "app",
    phase,
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
    ...patch,
  });

const nodeFrame = (id: string): SceneFrame => ({ id, name: id, x: 0, y: 0, w: 400, h: 300, nodes: [] });
const inlineFrame = (id: string): SceneFrame =>
  ({
    id,
    name: id,
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    nodes: [],
    html: "<div>hi</div>",
    mode: "free",
  }) as unknown as SceneFrame;

const barInput = (patch: Partial<CanvasBarInput> = {}): CanvasBarInput => ({
  controls: controlsFor("owner", "ready"),
  tool: "select",
  frame: nodeFrame("frame-1"),
  canUndo: false,
  canRedo: false,
  picking: false,
  composing: false,
  lock: null,
  stageReady: true,
  ...patch,
});

const pinsValue = (patch: Record<string, unknown> = {}) => ({
  kind: "canvas",
  permission: { create: true, reply: true, resolve: true },
  selecting: false,
  setSelecting: () => {},
  threads: [],
  panelThreads: [],
  placements: {},
  status: "ready",
  pins: [],
  orphans: [],
  artboardPins: {},
  reportArtboardPins: () => {},
  interiorPins: [],
  interiorChanged: new Set<string>(),
  interiorFrameId: null,
  openId: null,
  openThread: () => {},
  closeThread: () => {},
  draft: null,
  interiorComposing: false,
  setInteriorComposing: () => {},
  beginDraft: () => {},
  cancelDraft: () => {},
  submitDraft: async () => null,
  createThread: async () => null,
  reply: async () => null,
  resolveThread: async () => null,
  removeThread: async () => null,
  refresh: async () => {},
  busy: false,
  notice: null,
  layoutKey: "",
  revisionId: "",
  showResolved: false,
  setShowResolved: () => {},
  commentCount: 0,
  commentsOpen: false,
  openComments: () => {},
  toggleComments: () => {},
  closeComments: () => {},
  ...patch,
});

const barMarkup = (patch: Record<string, unknown> = {}, pins: Record<string, unknown> = {}) =>
  withProvider(
    createElement(
      SceneComments,
      { value: pinsValue(pins) },
      createElement(CanvasBar, {
        controls: barInput().controls,
        tool: "select",
        onTool: () => {},
        canUndo: false,
        canRedo: false,
        undo: () => {},
        redo: () => {},
        add: () => {},
        frame: nodeFrame("frame-1"),
        ...patch,
      }),
    ),
  );

const buttonLabels = (html: string): string[] =>
  [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((match) => match[1] ?? "");

const buttonTag = (html: string, label: string): string =>
  [...html.matchAll(/<button[^>]*>/g)].map((match) => match[0]).find((tag) => tag.includes(`aria-label="${label}"`)) ??
  "";

const separatorsOf = (html: string): number => (html.match(/h-5 w-px/g) ?? []).length;

const actionsOf = (items: readonly CanvasBarItem[]) =>
  items.flatMap((item) => (item.type === "action" ? [{ id: item.id, control: item.control }] : []));

const controlOf = (items: readonly CanvasBarItem[], id: string): ControlState =>
  actionsOf(items).find((entry) => entry.id === id)?.control ?? { kind: "absent" };

test("the tools bar lists undo, redo | select, pan | the five edit tools | add comment in that order", () => {
  const html = barMarkup();
  assert.match(html, /role="toolbar"/);
  assert.match(html, /aria-label="Tools"/);
  assert.deepEqual(buttonLabels(html), [
    "Undo",
    "Redo",
    "Select",
    "Move around",
    "Artboard",
    "Note",
    "Pencil",
    "Text",
    "Rectangle",
    "Add comment",
  ]);
  assert.equal(separatorsOf(html), 3, "the three separators between the four groups");
  assert.equal(/\sdisabled(?:\s|=|>)/.test(html), false, "blocked buttons keep aria-disabled, never disabled");
  for (const shortcut of ["⌘Z", "⇧⌘Z", "V", "H", "A", "N", "P", "T", "R", "C"]) {
    const items = canvasBarItems(barInput());
    const value = items.flatMap((item) =>
      item.type === "action" ? [{ label: item.value.label, shortcut: item.value.shortcut }] : [],
    );
    assert.equal(
      value.some((entry) => entry.shortcut === shortcut),
      true,
      `one action names ${shortcut}`,
    );
  }
  const items = canvasBarItems(barInput());
  assert.equal(controlOf(items, "undo").kind, "blocked");
  assert.equal(controlOf(items, "redo").kind, "blocked");
  assert.deepEqual(controlOf(items, "undo"), { kind: "blocked", reason: CANVAS_NOTHING_TO_UNDO_REASON });
  assert.deepEqual(controlOf(items, "redo"), { kind: "blocked", reason: CANVAS_NOTHING_TO_REDO_REASON });
  assert.equal(controlOf(items, "select").kind, "enabled");
  assert.equal(controlOf(items, "pan").kind, "enabled");
  assert.equal(controlOf(items, "artboard").kind, "enabled");
  assert.equal(controlOf(items, "comment").kind, "enabled");
  const fewEditor = canvasBarFew(items);
  assert.equal(fewEditor, false, "the editor bar is thirteen items");
  const commenter = canvasBarItems(barInput({ controls: controlsFor("commenter", "ready", { agentWorking: true }) }));
  assert.deepEqual(
    commenter.flatMap((item) => (item.type === "action" ? [item.id] : ["|"])),
    ["select", "pan", "|", "comment"],
  );
  assert.equal(canvasBarFew(commenter), true, "a short bar marks fewTools");
});

test("each role and phase renders only its actions and never paints a forbidden action grey", () => {
  const editable = ["owner", "editor"] as const;
  const phases = ["ready", "empty", "loading", "old-version"] as const;
  for (const access of editable) {
    for (const phase of phases) {
      const controls = controlsFor(access, phase);
      const ready = phase === "ready";
      const html = barMarkup({
        controls,
        stageReady: phase !== "loading",
        canUndo: ready,
        canRedo: ready,
        frame: phase === "empty" ? null : nodeFrame("frame-1"),
      });
      assert.deepEqual(buttonLabels(html), [
        "Undo",
        "Redo",
        "Select",
        "Move around",
        "Artboard",
        "Note",
        "Pencil",
        "Text",
        "Rectangle",
        "Add comment",
      ]);
      const items = canvasBarItems(
        barInput({
          controls,
          stageReady: phase !== "loading",
          canUndo: ready,
          canRedo: ready,
          frame: phase === "empty" ? null : nodeFrame("frame-1"),
        }),
      );
      const creation = phase === "ready" || phase === "empty";
      for (const id of ["undo", "redo", "comment"]) {
        assert.equal(controlOf(items, id).kind, ready ? "enabled" : "blocked", `${access}/${phase} ${id}`);
      }
      for (const id of ["artboard", "note", "pencil"]) {
        assert.equal(controlOf(items, id).kind, creation ? "enabled" : "blocked", `${access}/${phase} ${id}`);
      }
      if (phase === "empty") {
        assert.deepEqual(controlOf(items, "text"), { kind: "blocked", reason: CANVAS_ADD_FRAME_REASON });
        assert.deepEqual(controlOf(items, "rect"), { kind: "blocked", reason: CANVAS_ADD_FRAME_REASON });
        assert.deepEqual(controlOf(items, "undo"), { kind: "blocked", reason: CANVAS_NOTHING_TO_UNDO_REASON });
        assert.deepEqual(controlOf(items, "comment"), { kind: "blocked", reason: CANVAS_NOTHING_TO_COMMENT_REASON });
      } else if (!ready) {
        for (const id of ["text", "rect"]) {
          assert.deepEqual(controlOf(items, id), {
            kind: "blocked",
            reason: phase === "loading" ? CANVAS_STILL_LOADING_REASON : "You’re viewing an old version",
          });
        }
      }
      assert.equal(buttonTag(html, "Select").includes('aria-disabled="true"'), phase === "loading");
      assert.equal(buttonTag(html, "Artboard").includes('aria-disabled="true"'), !creation);
    }
  }
  for (const phase of phases) {
    const commenter = barMarkup({
      controls: controlsFor("commenter", phase),
      stageReady: phase !== "loading",
      frame: phase === "empty" || phase === "loading" ? null : nodeFrame("frame-1"),
    });
    assert.deepEqual(buttonLabels(commenter), ["Select", "Move around", "Add comment"]);
    assert.equal(separatorsOf(commenter), 1);
    const commenterItems = canvasBarItems(
      barInput({ controls: controlsFor("commenter", phase), stageReady: phase !== "loading" }),
    );
    if (phase === "old-version") {
      assert.deepEqual(controlOf(commenterItems, "comment"), {
        kind: "blocked",
        reason: "Go back to the current version to comment",
      });
    }
    if (phase === "loading" || phase === "empty") {
      assert.deepEqual(controlOf(commenterItems, "comment"), {
        kind: "blocked",
        reason: CANVAS_NOTHING_TO_COMMENT_REASON,
      });
    }
    const viewer = barMarkup({
      controls: controlsFor("reader", phase),
      stageReady: phase !== "loading",
      frame: null,
    });
    assert.deepEqual(buttonLabels(viewer), ["Select", "Move around"]);
    const viewerItems = canvasBarItems(
      barInput({ controls: controlsFor("reader", phase), stageReady: phase !== "loading", frame: null }),
    );
    assert.deepEqual(controlOf(viewerItems, "comment"), { kind: "absent" });
    assert.deepEqual(controlOf(viewerItems, "artboard"), { kind: "absent" });
    if (phase === "loading") {
      assert.deepEqual(controlOf(viewerItems, "select"), { kind: "blocked", reason: CANVAS_STILL_LOADING_REASON });
      assert.deepEqual(controlOf(viewerItems, "pan"), { kind: "blocked", reason: CANVAS_STILL_LOADING_REASON });
    }
  }
});

test("an agent working never locks the canvas tools", () => {
  const items = canvasBarItems(barInput({ controls: controlsFor("owner", "ready", { agentWorking: true }) }));
  assert.equal(controlOf(items, "artboard").kind, "enabled");
  assert.equal(controlOf(items, "text").kind, "enabled");
  assert.equal(controlOf(items, "comment").kind, "enabled");
});

test("the bar narrows enabled actions with the frame, the stage and a temporary lock without overwriting a reason", () => {
  const empty = canvasBarItems(barInput({ frame: null, controls: controlsFor("owner", "empty") }));
  assert.deepEqual(controlOf(empty, "text"), { kind: "blocked", reason: CANVAS_ADD_FRAME_REASON });
  assert.deepEqual(controlOf(empty, "rect"), { kind: "blocked", reason: CANVAS_ADD_FRAME_REASON });
  assert.equal(controlOf(empty, "artboard").kind, "enabled", "an artboard can be drawn with no frame");
  const inline = canvasBarItems(barInput({ frame: inlineFrame("frame-1") }));
  assert.deepEqual(controlOf(inline, "text"), { kind: "blocked", reason: CANVAS_INLINE_FRAME_REASON });
  assert.deepEqual(controlOf(inline, "rect"), { kind: "blocked", reason: CANVAS_INLINE_FRAME_REASON });
  assert.equal(controlOf(inline, "note").kind, "enabled", "notes still land on the canvas");
  const loading = canvasBarItems(barInput({ controls: controlsFor("owner", "loading"), stageReady: false }));
  assert.deepEqual(controlOf(loading, "select"), { kind: "blocked", reason: CANVAS_STILL_LOADING_REASON });
  assert.deepEqual(controlOf(loading, "text"), { kind: "blocked", reason: CANVAS_STILL_LOADING_REASON });
  const locked = canvasBarItems(barInput({ lock: CANVAS_LOCKED_REASON, canUndo: true, canRedo: true }));
  for (const id of ["undo", "redo", "artboard", "text", "rect"])
    assert.deepEqual(controlOf(locked, id), { kind: "blocked", reason: CANVAS_LOCKED_REASON });
  assert.equal(controlOf(locked, "select").kind, "enabled");
  assert.equal(controlOf(locked, "comment").kind, "enabled");
  const oldLocked = canvasBarItems(
    barInput({ controls: controlsFor("owner", "old-version"), lock: CANVAS_LOCKED_REASON }),
  );
  assert.deepEqual(controlOf(oldLocked, "artboard"), {
    kind: "blocked",
    reason: "You’re viewing an old version",
  });
  const emptyBar = barMarkup({ controls: controlsFor("reader", "empty"), frame: null, stageReady: true });
  assert.deepEqual(buttonLabels(emptyBar), ["Select", "Move around"], "a reader empty canvas keeps the pair");
  const loadingBar = barMarkup({ controls: controlsFor("reader", "loading"), frame: null, stageReady: false });
  assert.equal(buttonTag(loadingBar, "Select").includes('aria-disabled="true"'), true);
  assert.equal(buttonTag(loadingBar, "Move around").includes('aria-disabled="true"'), true);
});

test("pressed states follow the tool and the comment mode", () => {
  const select = barMarkup({ tool: "select" });
  assert.match(buttonTag(select, "Select"), /aria-pressed="true"/);
  assert.equal(buttonTag(select, "Artboard").includes('aria-pressed="true"'), false);
  const artboard = barMarkup({ tool: "artboard" });
  assert.match(buttonTag(artboard, "Artboard"), /aria-pressed="true"/);
  assert.equal(buttonTag(artboard, "Select").includes('aria-pressed="true"'), false);
  const picking = barMarkup({ tool: "select" }, { selecting: true });
  assert.match(buttonTag(picking, "Add comment"), /aria-pressed="true"/);
  assert.match(buttonTag(picking, "Add comment"), /data-scene-comment-toggle=""/);
  assert.equal(buttonTag(picking, "Select").includes('aria-pressed="true"'), false);
  const composing = barMarkup({}, { draft: { frameId: "frame-1", left: 0, top: 0, label: "", anchor: {} } });
  assert.match(buttonTag(composing, "Add comment"), /aria-pressed="true"/);
  const idle = barMarkup({});
  assert.equal(buttonTag(idle, "Add comment").includes('aria-pressed="true"'), false);
  assert.match(buttonTag(idle, "Add comment"), /data-scene-comment-toggle=""/);
});

test("choosing a comment picks the one toggle helper, which drops the draft and closes the thread", () => {
  const calls: string[] = [];
  const pins = {
    selecting: false,
    cancelDraft: () => calls.push("cancelDraft"),
    closeThread: () => calls.push("closeThread"),
    setSelecting: (next: boolean) => calls.push(`selecting:${next}`),
  };
  toggleSceneCommenting(pins);
  assert.deepEqual(calls, ["cancelDraft", "closeThread", "selecting:true"]);
  calls.length = 0;
  toggleSceneCommenting({ ...pins, selecting: true });
  assert.deepEqual(calls, ["cancelDraft", "closeThread", "selecting:false"]);
});

test("keyboard dispatch uses the same enabled actions: P prefers Pencil, then Play", () => {
  const editable = canvasBarItems(barInput({ frame: nodeFrame("frame-1") }));
  assert.deepEqual(canvasKeyActionOf({ key: "p" }, editable, true), { kind: "tool", tool: "pencil" });
  assert.deepEqual(canvasKeyActionOf({ key: "v" }, editable, true), { kind: "tool", tool: "select" });
  assert.deepEqual(canvasKeyActionOf({ key: "h" }, editable, true), { kind: "tool", tool: "hand" });
  assert.deepEqual(canvasKeyActionOf({ key: "a" }, editable, true), { kind: "tool", tool: "artboard" });
  assert.deepEqual(canvasKeyActionOf({ key: "n" }, editable, true), { kind: "tool", tool: "note" });
  assert.deepEqual(canvasKeyActionOf({ key: "t" }, editable, true), { kind: "add", node: "text" });
  assert.deepEqual(canvasKeyActionOf({ key: "r" }, editable, true), { kind: "add", node: "rect" });
  assert.deepEqual(canvasKeyActionOf({ key: "c" }, editable, true), { kind: "comment" });
  const reader = canvasBarItems(barInput({ controls: controlsFor("reader", "ready"), frame: nodeFrame("frame-1") }));
  assert.deepEqual(canvasKeyActionOf({ key: "p" }, reader, true), { kind: "play" });
  assert.equal(canvasKeyActionOf({ key: "p" }, reader, false), null, "no play when Play is blocked");
  assert.deepEqual(canvasKeyActionOf({ key: "v" }, reader, true), { kind: "tool", tool: "select" });
  assert.equal(canvasKeyActionOf({ key: "c" }, reader, true), null);
  assert.equal(canvasKeyActionOf({ key: "t" }, reader, true), null);
  const empty = canvasBarItems(barInput({ controls: controlsFor("owner", "empty"), frame: null }));
  assert.equal(canvasKeyActionOf({ key: "t" }, empty, true), null, "Text has no target in an empty canvas");
  const inline = canvasBarItems(barInput({ frame: inlineFrame("frame-1") }));
  assert.equal(canvasKeyActionOf({ key: "r" }, inline, true), null, "Rectangle is blocked on an inline frame");
  assert.equal(canvasKeyActionOf({ key: "p", repeat: true }, editable, true), null, "a held key adds nothing");
  assert.equal(canvasKeyActionOf({ key: "c", repeat: true }, editable, true), null);
  assert.equal(canvasKeyActionOf({ key: "v", metaKey: true }, editable, true), null);
  assert.equal(canvasKeyActionOf({ key: "v", altKey: true }, editable, true), null);
  assert.equal(canvasKeyActionOf({ key: "v", shiftKey: true }, editable, true), null);
  assert.equal(canvasKeyActionOf({ key: "v", isComposing: true }, editable, true), null);
  assert.equal(canvasKeyActionOf({ key: "v", defaultPrevented: true }, editable, true), null);
  const typing = { closest: (selector: string) => (selector.includes("input") ? {} : null) };
  const combobox = { closest: (selector: string) => (selector.includes('role="combobox"') ? {} : null) };
  assert.equal(canvasKeyActionOf({ key: "v", target: typing }, editable, true), null);
  assert.equal(canvasKeyActionOf({ key: "v", target: combobox }, editable, true), null);
  assert.equal(canvasKeyActionOf({ key: "z", metaKey: true }, editable, true), null, "history keys are not tool keys");
});

test("zoom shortcuts add plain 1, ctrl or cmd minus and plus, and keep the shifted forms", () => {
  const press = (init: Record<string, unknown>) => ({
    key: "",
    defaultPrevented: false,
    isComposing: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...init,
  });
  assert.deepEqual(navigationShortcutOf(press({ key: "1", code: "Digit1" })), { kind: "zoom", target: "fit" });
  assert.deepEqual(navigationShortcutOf(press({ key: "!", code: "Digit1", shiftKey: true })), {
    kind: "zoom",
    target: "fit",
  });
  assert.deepEqual(navigationShortcutOf(press({ key: '"', code: "Digit2", shiftKey: true })), {
    kind: "zoom",
    target: "selection",
  });
  assert.deepEqual(navigationShortcutOf(press({ key: "0", code: "Digit0", metaKey: true })), {
    kind: "zoom",
    target: "actual",
  });
  assert.deepEqual(navigationShortcutOf(press({ key: "0", code: "Digit0", ctrlKey: true })), {
    kind: "zoom",
    target: "actual",
  });
  assert.deepEqual(navigationShortcutOf(press({ key: "-", ctrlKey: true })), { kind: "zoom", target: "out" });
  assert.deepEqual(navigationShortcutOf(press({ key: "-", metaKey: true })), { kind: "zoom", target: "out" });
  assert.deepEqual(navigationShortcutOf(press({ key: "+", ctrlKey: true })), { kind: "zoom", target: "in" });
  assert.deepEqual(navigationShortcutOf(press({ key: "=", ctrlKey: true })), { kind: "zoom", target: "in" });
  assert.deepEqual(navigationShortcutOf(press({ key: "=", metaKey: true })), { kind: "zoom", target: "in" });
  assert.equal(navigationShortcutOf(press({ key: "-" })), null, "plain minus does nothing");
  assert.equal(navigationShortcutOf(press({ key: "=" })), null);
  assert.equal(navigationShortcutOf(press({ key: "?" })), null, "the shared title owns the shortcuts key");
  assert.equal(navigationShortcutOf(press({ key: "1", code: "Digit1", altKey: true })), null);
  assert.equal(navigationShortcutOf(press({ key: "1", code: "Digit1", ctrlKey: true })), null);
  assert.equal(navigationShortcutOf(press({ key: "0" })), null, "a press without a code is not a zoom");
  assert.equal(navigationShortcutOf(press({ key: "1", defaultPrevented: true })), null);
  assert.equal(navigationShortcutOf(press({ key: "-", ctrlKey: true, isComposing: true })), null);
  assert.deepEqual(navigationShortcutOf(press({ key: "ArrowRight" })), { kind: "step", delta: 1 });
  assert.deepEqual(navigationShortcutOf(press({ key: "PageUp" })), { kind: "step", delta: -1 });
});

test("the zoom dock renders the percentage and the fit button and shrinks to only the percentage", () => {
  const props = {
    zoomLevel: 100,
    fitted: true,
    viewport: { w: 1000, h: 800 },
    zoomAt: () => {},
    setFitted: () => {},
    zoomTo: () => {},
    fitBox: () => {},
    selectionBox: null,
    control: { kind: "enabled" } as ControlState,
  };
  const html = withProvider(createElement(ZoomControl, props));
  assert.match(html, /role="toolbar"/);
  assert.match(html, /aria-label="Canvas zoom"/);
  assert.deepEqual(buttonLabels(html), ["Zoom out", "Zoom level, 100%", "Zoom in", "Fit to screen"]);
  assert.match(html, />100%</);
  assert.match(buttonTag(html, "Fit to screen"), /aria-pressed="true"/);
  assert.equal((html.match(/<button/g) ?? []).length, 4, "the menu trigger is the percentage button itself");
  assert.equal(html.includes("<button"), true);
  const compact = withProvider(createElement(ZoomControl, { ...props, onlyPercentage: true }));
  assert.deepEqual(buttonLabels(compact), ["Zoom level, 100%"]);
  const absent = renderToStaticMarkup(
    createElement(TooltipProvider, null, createElement(ZoomControl, { ...props, control: { kind: "absent" } })),
  );
  assert.equal(absent.includes('role="toolbar"'), false, "no zoom dock when the control is absent");
  assert.match(html, /group-data-\[panel=true\]\/frame:right-\[336px\]|right-4/, "the dock keeps the right placement");
  assert.equal(html.includes("flex h-9 min-w-9") || html.includes("h-9 min-w-9"), true, "the dock uses 36px buttons");
});

test("the zoom bar and its menu offer the presets, fit and selection inside the real bounds", () => {
  const items = zoomBarItems({ zoomLevel: 42, fitted: false, control: { kind: "enabled" }, onlyPercentage: false });
  assert.deepEqual(
    items.map((item) => item.id),
    ["zoom-out", "zoom-level", "zoom-in", "zoom-fit"],
  );
  assert.equal(items[1]?.value.label, "Zoom level, 42%");
  assert.equal(items[1]?.value.text, "42%");
  assert.equal(items[3]?.value.label, "Fit to screen");
  assert.equal(items[3]?.value.shortcut, "1");
  assert.deepEqual(
    zoomBarItems({ zoomLevel: 42, fitted: false, control: { kind: "enabled" }, onlyPercentage: true }).map((i) => i.id),
    ["zoom-level"],
  );
  assert.deepEqual(
    zoomBarItems({ zoomLevel: 42, fitted: false, control: { kind: "absent" }, onlyPercentage: false }),
    [],
  );
  const menu = zoomMenuItems({ selectionBox: null });
  assert.deepEqual(
    menu.map((item) => item.label),
    ["25%", "50%", "100%", "200%", "Fit to screen", "Zoom to selection"],
  );
  assert.equal(menu.find((item) => item.label === "Zoom to selection")?.disabled, true);
  assert.equal(
    zoomMenuItems({ selectionBox: { x: 0, y: 0, w: 100, h: 100 } }).find((item) => item.label === "Zoom to selection")
      ?.disabled,
    false,
  );
});

test("content precedence is compare, old version, frames or loose nodes, then empty", () => {
  const base = {
    comparing: false,
    oldVersion: false,
    frames: 0,
    looseNodes: 0,
    playable: false,
    anchorable: false,
  };
  assert.equal(canvasPhaseOf({ ...base, comparing: true, oldVersion: true, frames: 2 }), "compare");
  assert.equal(canvasPhaseOf({ ...base, oldVersion: true, frames: 2 }), "old-version");
  assert.equal(canvasPhaseOf({ ...base, looseNodes: 1 }), "ready", "loose nodes are content");
  assert.equal(canvasPhaseOf({ ...base, frames: 1 }), "ready");
  assert.equal(canvasPhaseOf(base), "empty");
});

test("the top controls follow the role, phase and only narrow the play and comment reasons", () => {
  const facts = { comparing: false, oldVersion: false, frames: 1, looseNodes: 0, playable: true, anchorable: true };
  const owner = canvasTopControlsOf({ ...facts, role: "owner", agentWorking: false });
  assert.equal(owner.edit.kind, "enabled");
  assert.equal(owner.play.kind, "enabled");
  assert.equal(owner.comment.kind, "enabled");
  assert.equal(owner.zoom.kind, "enabled");
  const nodeOnly = canvasTopControlsOf({ ...facts, playable: false, role: "owner", agentWorking: false });
  assert.deepEqual(nodeOnly.play, { kind: "blocked", reason: CANVAS_NOTHING_TO_SHOW_REASON }, "node-only has no Play");
  assert.equal(nodeOnly.comment.kind, "enabled", "a node-only frame still anchors comments");
  const looseOnly = canvasTopControlsOf({
    ...facts,
    frames: 0,
    looseNodes: 2,
    playable: false,
    anchorable: false,
    role: "owner",
    agentWorking: false,
  });
  assert.equal(canvasPhaseOf({ ...facts, frames: 0, looseNodes: 2 }), "ready", "a blank page keeps the other pages");
  assert.deepEqual(looseOnly.comment, { kind: "blocked", reason: CANVAS_NOTHING_TO_COMMENT_REASON });
  const oldOwner = canvasTopControlsOf({ ...facts, oldVersion: true, role: "owner", agentWorking: false });
  assert.deepEqual(oldOwner.edit, { kind: "blocked", reason: "You’re viewing an old version" });
  assert.equal(oldOwner.share.kind, "enabled", "the owner keeps artifact management in an old version");
  const viewer = canvasTopControlsOf({ ...facts, role: "reader", agentWorking: false });
  assert.equal(viewer.edit.kind, "absent");
  assert.equal(viewer.comment.kind, "absent");
  assert.equal(viewer.zoom.kind, "enabled");
  const commenter = canvasTopControlsOf({ ...facts, role: "commenter", agentWorking: false });
  assert.equal(commenter.edit.kind, "absent");
  assert.equal(commenter.comment.kind, "enabled");
  const comparing = canvasTopControlsOf({ ...facts, comparing: true, role: "owner", agentWorking: false });
  assert.equal(comparing.comment.kind, "blocked");
  assert.equal(comparing.returnToCurrent.kind, "enabled");
});

test("page actions follow edit permission, the version lock and the session lock", () => {
  const ownerReady = canvasPageActionsOf(controlsFor("owner", "ready"), false);
  assert.equal(ownerReady.visible, true);
  assert.equal(ownerReady.create.kind, "enabled");
  assert.equal(ownerReady.blocked, null);
  const ownerLocked = canvasPageActionsOf(controlsFor("owner", "ready"), true);
  assert.equal(ownerLocked.visible, true);
  assert.deepEqual(ownerLocked.create, { kind: "blocked", reason: CANVAS_LOCKED_REASON });
  assert.equal(ownerLocked.blocked, CANVAS_LOCKED_REASON);
  const ownerOld = canvasPageActionsOf(controlsFor("owner", "old-version"), false);
  assert.equal(ownerOld.visible, true, "an editor role keeps the actions in an old version");
  assert.deepEqual(ownerOld.create, { kind: "blocked", reason: "You’re viewing an old version" });
  assert.equal(ownerOld.blocked, "You’re viewing an old version");
  const viewer = canvasPageActionsOf(controlsFor("reader", "ready"), true);
  assert.equal(viewer.visible, false, "a viewer never sees page actions");
  assert.deepEqual(viewer.create, { kind: "absent" });
  const commenter = canvasPageActionsOf(controlsFor("commenter", "ready"), true);
  assert.equal(commenter.visible, false);
});

test("arrange narrows an enabled control when the canvas is locked", () => {
  assert.equal(
    canvasLockedReason({ kind: "blocked", reason: "You’re viewing an old version" }, true),
    "You’re viewing an old version",
    "the domain sentence wins over the temporary lock",
  );
  assert.equal(canvasLockedReason({ kind: "enabled" }, true), CANVAS_LOCKED_REASON);
  assert.equal(canvasLockedReason({ kind: "enabled" }, false), null);
  assert.equal(canvasLockedReason({ kind: "absent" }, true), null);
  assert.deepEqual(canvasArrangeOf({ kind: "enabled" }, false), { kind: "enabled" });
  assert.deepEqual(canvasArrangeOf({ kind: "enabled" }, true), { kind: "blocked", reason: CANVAS_LOCKED_REASON });
  assert.deepEqual(canvasArrangeOf({ kind: "absent" }, true), { kind: "absent" });
  assert.deepEqual(canvasArrangeOf({ kind: "blocked", reason: "You’re viewing an old version" }, true), {
    kind: "blocked",
    reason: "You’re viewing an old version",
  });
});

test("a multi-selection inspector renders the actions with visible labels and blocked reason", () => {
  const frame = {
    id: "frame-1",
    name: "Board",
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    page: "page-1",
    nodes: [
      { id: "a", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000" },
      { id: "b", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000" },
    ],
  } as unknown as SceneFrame;
  const scene: Scene = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Web" }],
    frames: [frame],
    nodes: [],
  };
  const selection = { kind: "nodes", nodes: frame.nodes } as never;
  const inspector = (arrange: ControlState) =>
    withProvider(
      createElement(
        PropertyEditsProvider,
        { value: createPropertyEdits() },
        createElement(InspectorPanel, {
          selection,
          scene,
          access: "edit",
          oldVersion: false,
          locked: false,
          load: { status: "ready" },
          commands: null,
          arrange,
          editScene: () => {},
          onBringToFront: () => {},
          onSendToBack: () => {},
          onDelete: () => {},
        }),
      ),
    );
  const enabled = inspector({ kind: "enabled" });
  assert.match(enabled, />Actions</);
  const actionLabels = buttonLabels(enabled).filter((label) =>
    ["Bring to front", "Send to back", "Delete"].includes(label),
  );
  assert.deepEqual(actionLabels, ["Bring to front", "Send to back", "Delete"]);
  for (const label of ["Bring to front", "Send to back", "Delete"])
    assert.equal(buttonTag(enabled, label).includes('aria-disabled="true"'), false);
  const blocked = inspector({ kind: "blocked", reason: CANVAS_LOCKED_REASON });
  for (const label of ["Bring to front", "Send to back", "Delete"]) {
    assert.equal(buttonTag(blocked, label).includes('aria-disabled="true"'), true);
    assert.equal(hasNativeDisabled(buttonTag(blocked, label)), false);
  }
  assert.equal(blocked.includes(CANVAS_LOCKED_REASON), true);
});

test("the pages dock opens closed, lists the real pages once with counts and keeps its actions by role", () => {
  const controls = canvasControlsOf({ access: "edit", readOnly: false });
  const base = {
    controls,
    topControls: controlsFor("owner", "ready"),
    pages: [
      { id: "page-1", name: "Web" },
      { id: "page-2", name: "Móvil" },
    ],
    currentId: "page-1",
    open: false,
    onOpenChange: () => {},
    itemCount: () => 2,
    removeBlocked: () => null,
    onShow: () => {},
    onCreate: () => {},
    onRename: () => {},
    onMove: () => {},
    onRemove: () => {},
    layers: null,
    guidesKind: null,
    guidesVisible: false,
    onChooseGuides: () => {},
    onToggleGuides: () => {},
    system: createElement("p", null, "system"),
  };
  const closed = withProvider(createElement(PagesPanel, base));
  assert.deepEqual(buttonLabels(closed), ["Pages and layers"]);
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /placement-icon-layers|<svg/);
  assert.equal(closed.includes('role="listbox"'), false, "the list only exists while open");
  const open = withProvider(createElement(PagesPanel, { ...base, open: true }));
  assert.match(open, /aria-label="Pages and layers"/);
  assert.match(open, /role="listbox"/);
  assert.equal((open.match(/role="option"/g) ?? []).length, 2, "each page appears once");
  assert.equal((open.match(/aria-current="page"/g) ?? []).length, 1, "only the current page is marked");
  assert.match(open, /data-page-id="page-1"/);
  assert.match(open, /aria-label="Actions for Web"/);
  assert.match(open, />Add page</);
  assert.match(open, />Alignment guides</);
  assert.match(open, />Design system</);
  const readOnly = withProvider(
    createElement(PagesPanel, {
      ...base,
      open: true,
      controls: canvasControlsOf({ access: "view", readOnly: true }),
      topControls: controlsFor("reader", "ready"),
    }),
  );
  assert.equal(readOnly.includes("Actions for"), false, "a reader cannot reorganise pages");
  assert.equal(readOnly.includes(">Add page<"), false);
  assert.equal(readOnly.includes(">Alignment guides<"), false, "guides stay edit only");
  assert.equal(readOnly.includes(">Design system<"), false);
  const locked = withProvider(
    createElement(PagesPanel, {
      ...base,
      open: true,
      controls: canvasControlsOf({ access: "edit", readOnly: true }),
    }),
  );
  assert.equal(locked.includes('aria-label="Actions for Web"'), true, "the page keeps its actions menu while locked");
  assert.match(locked, />Add page</);
  assert.match(locked, /aria-disabled="true"/);
  assert.match(locked, new RegExp(`title="${CANVAS_LOCKED_REASON}"`));
  const noLayers = withProvider(createElement(PagesPanel, { ...base, open: true }));
  assert.equal(noLayers.includes("canvas-layers-section"), false, "no layers section without rows");
  const withLayers = withProvider(
    createElement(PagesPanel, { ...base, open: true, layers: createElement("p", null, "layer-row") }),
  );
  assert.match(withLayers, /aria-label="Layers"/);
  assert.match(withLayers, /aria-expanded="true"/);
  assert.match(withLayers, /layer-row/);
});

test("zero actions give no bar and a lone action leaves no loose separators", () => {
  const names = [
    "back",
    "menu",
    "status",
    "history",
    "returnToCurrent",
    "people",
    "comments",
    "share",
    "signIn",
    "openInApp",
    "play",
    "rename",
    "copyLink",
    "export",
    "reload",
    "shortcuts",
    "delete",
    "undo",
    "redo",
    "edit",
    "select",
    "pan",
    "suggestions",
    "decideSuggestion",
    "comment",
    "reply",
    "resolve",
    "retryPublish",
    "restoreVersion",
    "viewVersion",
    "compareVersions",
    "navigator",
    "addPage",
    "arrange",
    "download",
    "zoom",
    "previous",
    "next",
    "restart",
    "reloadPage",
    "width",
    "fullScreen",
    "interact",
  ] as const;
  const absent = Object.fromEntries(names.map((name) => [name, { kind: "absent" }])) as unknown as ArtifactControls;
  assert.deepEqual(canvasBarItems(barInput({ controls: absent })), []);
  assert.equal(barMarkup({ controls: absent }), "", "no wrapper bar when nothing is present");
  assert.equal(canvasBarFew([]), false);
  const lone = { ...absent, comment: { kind: "enabled" } } as ArtifactControls;
  const loneItems = canvasBarItems(barInput({ controls: lone }));
  assert.deepEqual(
    loneItems.map((item) => (item.type === "action" ? item.id : "|")),
    ["comment"],
    "loose separators are dropped around the lone action",
  );
  assert.equal(canvasBarFew(loneItems), true);
  assert.equal(separatorsOf(barMarkup({ controls: lone })), 0);
});

test("editing a frame's inline HTML refuses the add so no phantom node is selected", () => {
  const scene = (frame: SceneFrame): Scene => ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Web" }],
    frames: [frame],
    nodes: [],
  });
  const inline = scene(inlineFrame("frame-1"));
  assert.equal(addTextNode(inline, "frame-1", "node-1"), inline, "an inline artboard refuses inline nodes");
  const edit = scene(nodeFrame("frame-1"));
  const added = addTextNode(edit, "frame-1", "node-1");
  assert.notEqual(added, edit);
  assert.equal(added.frames[0]?.nodes.length, 1, "a node frame takes the new text node");
});

test("arrange commands reorder and delete the selection in the one scene", () => {
  const frame: SceneFrame = {
    id: "frame-1",
    name: "Board",
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    nodes: [
      { id: "a", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000" },
      { id: "b", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000" },
      { id: "c", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#111" },
    ],
  };
  const base: Scene = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Web" }],
    frames: [frame],
    nodes: [],
  };
  assert.deepEqual(
    bringToFront(base, ["a"]).frames[0]?.nodes.map((node) => node.id),
    ["b", "c", "a"],
  );
  assert.deepEqual(
    sendToBack(base, ["c"]).frames[0]?.nodes.map((node) => node.id),
    ["c", "a", "b"],
  );
  assert.deepEqual(
    removeNode(removeNode(base, "a"), "b").frames[0]?.nodes.map((node) => node.id),
    ["c"],
  );
});

test("the empty state reads differently for an editor and a reader and offers the artboard tool", () => {
  const editable = renderToStaticMarkup(createElement(CanvasEmptyState, { readOnly: false, onAddArtboard: () => {} }));
  assert.match(editable, /Draw an artboard to start/);
  assert.match(editable, /Or ask your agent to make it\./);
  assert.match(editable, /<button[^>]*type="button"[^>]*>Draw an artboard to start<\/button>/);
  const readOnly = renderToStaticMarkup(createElement(CanvasEmptyState, { readOnly: true, onAddArtboard: () => {} }));
  assert.match(readOnly, /<h2[^>]*>Nothing here yet<\/h2>/);
  assert.match(readOnly, /It shows up here as soon as someone adds it\./);
  assert.equal(readOnly.includes("<button"), false);
  assert.equal(readOnly.includes("Draw an artboard"), false);
});

const OLD_VERSION_REASON = "You’re viewing an old version";

const withShim = (node: ReactNode) => renderToStaticMarkup(createElement(ShimTooltipProvider, null, node));

const headerOf = (interact: ControlState, play: ControlState, ready: boolean, live = false) =>
  withShim(
    createElement(ArtboardHeader, {
      name: "Board",
      width: 400,
      scale: 1,
      selected: true,
      locked: false,
      live,
      ready,
      interact,
      play,
      onSelect: () => {},
      onInteract: () => {},
      onPresent: () => {},
    }),
  );

const commandsOf = (
  arrange: ControlState,
  download: ControlState,
  pending = false,
  patch: Record<string, unknown> = {},
) => ({
  frameId: "frame-1",
  lock: { control: arrange, pressed: false, run: () => {} },
  move: {
    control: arrange,
    pageId: "page-1",
    pages: [
      { id: "page-1", name: "Web" },
      { id: "page-2", name: "Mobile" },
    ],
    run: () => {},
  },
  copyLink: { control: ENABLED, notice: null, run: async () => {} },
  download: { control: download, pending, notice: null, error: null, run: () => {} },
  ...patch,
});

const inspectorOf = (arrange: ControlState, download: ControlState, pending = false, oldVersion = false) => {
  const frame = {
    id: "frame-1",
    name: "Board",
    x: 0,
    y: 0,
    w: 1280,
    h: 800,
    page: "page-1",
    html: "<!doctype html><html><body><p>Hi</p></body></html>",
    mode: "fixed",
  } as unknown as SceneFrame;
  const scene: Scene = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [
      { id: "page-1", name: "Web" },
      { id: "page-2", name: "Mobile" },
    ],
    frames: [frame],
    nodes: [],
  };
  return withShim(
    createElement(
      PropertyEditsProvider,
      { value: createPropertyEdits() },
      createElement(InspectorPanel, {
        selection: { kind: "artboard", frame },
        scene,
        access: "edit",
        oldVersion,
        locked: false,
        load: { status: "ready" },
        arrange,
        editScene: () => {},
        onPlay: () => {},
        commands: {
          frameId: "frame-1",
          lock: { control: arrange, pressed: false, run: () => {} },
          move: {
            control: arrange,
            pageId: "page-1",
            pages: [
              { id: "page-1", name: "Web" },
              { id: "page-2", name: "Mobile" },
            ],
            run: () => {},
          },
          copyLink: { control: { kind: "enabled" }, notice: null, run: async () => {} },
          download: {
            control: download,
            pending,
            notice: null,
            error: null,
            run: () => {},
          },
        },
      }),
    ),
  );
};

const ENABLED: ControlState = { kind: "enabled" };
const BLOCKED_OLD: ControlState = { kind: "blocked", reason: OLD_VERSION_REASON };

const elementTarget = {
  kind: "element",
  key: "element:frame-1:0/1",
  name: "Container",
  title: "Container",
  detail: "Container · Board",
  frameId: "frame-1",
  nodeId: "0/1",
  state: "ready",
} as const;

const barSelection = { x: 10, y: 20, w: 100, h: 40 };

const barHandlers = {
  onEditText: () => {},
  onInsert: () => {},
  onStructure: () => {},
  onSelectParent: () => {},
  onToggleProperties: () => {},
  onBringToFront: () => {},
  onSendToBack: () => {},
  onDelete: () => {},
  onFocusStage: () => {},
};

const elementBarMarkup = (writeReason: string | null, busy = false) =>
  withShim(
    createElement(ElementBar, {
      controls: canvasControlsOf({ access: "edit", readOnly: false }),
      target: elementTarget,
      propertiesControl: ENABLED,
      propertiesVisible: false,
      tool: "select",
      selection: barSelection,
      header: 0,
      hidden: false,
      stage: { current: null },
      busy,
      writeReason,
      canSelectParent: false,
      canEditText: true,
      onSelectParent: () => {},
      onEditText: () => {},
      onInsert: () => {},
      onStructure: () => {},
      onToggleProperties: () => {},
      onFocusStage: () => {},
    }),
  );

const readerCommands = (patch: Partial<ArtboardCommands> = {}): ArtboardCommands => ({
  frameId: "frame-1",
  lock: { control: { kind: "absent" }, pressed: false, run: () => {} },
  move: {
    control: { kind: "absent" },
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

const selectionBarMarkup = (model: unknown, patch: Record<string, unknown> = {}) =>
  withShim(
    createElement(SelectionBar, {
      model,
      stage: { current: null },
      selection: barSelection,
      header: 0,
      hidden: false,
      busy: false,
      commands: null,
      handlers: barHandlers,
      ...patch,
    }),
  );

const artboardBoard = {
  id: "frame-1",
  name: "Board",
  x: 0,
  y: 0,
  w: 400,
  h: 300,
  nodes: [],
} as unknown as SceneFrame;

const artboardBarModel = (patch: Record<string, unknown> = {}) =>
  selectionBarOf({
    target: {
      kind: "artboard",
      key: "artboard:frame-1",
      name: "Board",
      title: "Board",
      detail: "Artboard · Page 1",
      frame: artboardBoard,
    },
    propertiesControl: ENABLED,
    propertiesVisible: false,
    tool: "select",
    canEdit: false,
    arrange: { kind: "absent" },
    writeReason: null,
    busy: false,
    hasText: false,
    hasParent: false,
    textEditing: false,
    artboard: readerCommands(),
    ...patch,
  });

const itemBarModel = (patch: Record<string, unknown> = {}) =>
  selectionBarOf({
    target: {
      kind: "selection",
      key: "selection:a,b,c",
      name: "Orders",
      title: "Orders",
      detail: "3 objects",
      count: 3,
    },
    propertiesControl: ENABLED,
    propertiesVisible: false,
    tool: "select",
    canEdit: true,
    arrange: ENABLED,
    writeReason: null,
    busy: false,
    hasText: false,
    hasParent: false,
    textEditing: false,
    artboard: null,
    ...patch,
  });

const oldVersionPages = () =>
  withShim(
    createElement(ShimPagesPanel, {
      controls: canvasControlsOf({ access: "edit", readOnly: false }),
      topControls: controlsFor("owner", "old-version"),
      pages: [
        { id: "page-1", name: "Web" },
        { id: "page-2", name: "Mobile" },
      ],
      currentId: "page-1",
      open: true,
      onOpenChange: () => {},
      itemCount: () => 2,
      removeBlocked: (id: string) => (id === "page-2" ? "Move or delete what is on this page first." : null),
      onShow: () => {},
      onCreate: () => {},
      onRename: () => {},
      onMove: () => {},
      onRemove: () => {},
      layers: null,
      guidesKind: null,
      guidesVisible: false,
      onChooseGuides: () => {},
      onToggleGuides: () => {},
      system: null,
    }),
  );

const tagBefore = (html: string, marker: string, tagName: string): string => {
  const at = html.indexOf(marker);
  assert.notEqual(at, -1, `${marker} is rendered`);
  const open = html.lastIndexOf(`<${tagName}`, at);
  assert.notEqual(open, -1, `${marker} sits inside a ${tagName}`);
  const end = html.indexOf(">", open);
  return html.slice(open, end + 1);
};

const hasNativeDisabled = (tag: string): boolean => /\sdisabled(?:\s|=|>)/.test(tag);

test("the header keeps Play and Interact enabled when ready and blocks them while not ready", () => {
  const ready = headerOf(ENABLED, ENABLED, true);
  for (const label of ["Select Board", "Interact here", "Play from here"]) {
    const tag = tagBefore(ready, label, "button");
    assert.equal(tag.includes("aria-disabled"), false, `${label} is enabled when ready`);
  }
  const waiting = headerOf(ENABLED, ENABLED, false);
  for (const label of ["Interact here", "Play from here"]) {
    const tag = tagBefore(waiting, label, "button");
    assert.match(tag, /aria-disabled="true"/, `${label} is blocked while not ready`);
    assert.equal(hasNativeDisabled(tag), false, `${label} is not natively disabled`);
  }
  assert.equal(waiting.includes("Not ready yet"), true);

  const old = inspectorOf(BLOCKED_OLD, ENABLED, false, true);
  assert.match(old, />Page</);
  assert.match(old, />Web</);
  assert.match(old, />Lock artboard</);
  assert.match(old, />Not locked</);
  assert.equal(old.includes('role="combobox"'), false, "an old version has no page select");
  assert.equal(old.includes('role="switch"'), false, "an old version has no lock switch");
  assert.equal(old.includes("<input"), false, "an old version has no edit field");
  assert.equal(old.includes(OLD_VERSION_REASON), true);
  assert.equal(old.includes("You’re viewing an old version."), true);
  assert.equal(old.includes(">Go to current version<"), true);
  const download = tagBefore(old, "Download PNG", "button");
  assert.equal(download.includes("aria-disabled"), false, "Export stays available on an old version");
  const play = tagBefore(old, "Play", "button");
  assert.equal(play.includes("aria-disabled"), false, "Play stays available on an old version");
  const editable = inspectorOf(ENABLED, ENABLED);
  const freeLock = tagBefore(editable, 'role="switch"', "button");
  assert.equal(/\sdisabled(?:\s|=|>)/.test(freeLock), false, "an editable version leaves Lock artboard usable");
  const freePage = tagBefore(editable, 'aria-label="Page"', "button");
  assert.match(freePage, /role="combobox"/);
  assert.equal(/\sdisabled(?:\s|=|>)/.test(freePage), false);
  assert.equal(editable.includes("<select"), false, "the inspector keeps no native select");
  assert.match(editable, /role="group" aria-label="Export scale"/);
  assert.match(editable, /aria-pressed="false"[^>]*>1x</);
  assert.match(editable, /aria-pressed="true"[^>]*>2x</);

  const bar = elementBarMarkup(OLD_VERSION_REASON);
  for (const label of ["Edit text", "Insert", "Duplicate", "Delete"]) {
    const tag = buttonTag(bar, label);
    assert.match(tag, /aria-disabled="true"/, `${label} is announced blocked`);
    assert.equal(hasNativeDisabled(tag), false, `${label} is not natively disabled`);
  }
  assert.equal(bar.includes(OLD_VERSION_REASON), true);
  const busy = elementBarMarkup(null, true);
  assert.equal(busy.includes("Working…"), true, "a busy bar keeps the working sentence");
  assert.equal(busy.includes(OLD_VERSION_REASON), false);
});

test("the page menu announces the version lock while the page row stays selectable", () => {
  const html = oldVersionPages();
  const options = [...html.matchAll(/<div[^>]*role="option"[^>]*>/g)].map((match) => match[0]);
  assert.equal(options.length, 2);
  for (const option of options) {
    assert.equal(option.includes("aria-disabled"), false, "the page row stays an option");
    assert.equal(option.includes("title="), false, "the page row carries no lock title");
  }
  const add = tagBefore(html, ">Add page<", "button");
  assert.match(add, /aria-disabled="true"/);
  assert.match(add, new RegExp(`title="${OLD_VERSION_REASON}"`));
  assert.equal(hasNativeDisabled(add), false);
  assert.match(html, new RegExp(`<p[^>]*>${OLD_VERSION_REASON}</p>`), "the menu sentence is the version lock");
  assert.equal(html.includes("Move or delete what is on this page first."), false);
  const rename = tagBefore(html, ">Rename<", "div");
  assert.match(rename, /aria-disabled="true"/);
  assert.equal(hasNativeDisabled(rename), false);
});

test("the element bar renders no second comment action", () => {
  const marks = buttonLabels(elementBarMarkup(null));
  assert.equal(marks.includes("Comment"), false);
  assert.equal(marks.includes("Add comment"), false);
});

test("the rendered header and inspector expose their control states and reasons", () => {
  const live = headerOf(ENABLED, ENABLED, true, true);
  const stop = tagBefore(live, "Stop interacting", "button");
  assert.match(stop, /aria-pressed="true"/);
  assert.match(stop, /aria-label="Stop interacting"/);
  assert.equal(live.includes("Esc"), true, "the live toggle names its escape shortcut");
  const ready = headerOf(ENABLED, ENABLED, true);
  assert.match(ready, /canvas-artboard-name-text[^>]*>Board</);
  assert.equal(ready.includes('aria-label="Play from here"'), true);
  assert.equal(ready.includes("<svg"), true);
  assert.equal(ready.includes('aria-label="Play"'), false, "Play lives in the artboard panel");
  const blocked = headerOf({ kind: "blocked", reason: "Wait for the agent to finish" }, ENABLED, true);
  assert.match(tagBefore(blocked, "Interact here", "button"), /aria-disabled="true"/);
  assert.equal(blocked.includes("Wait for the agent to finish"), true);

  const waiting = inspectorOf(ENABLED, { kind: "blocked", reason: CANVAS_STILL_LOADING_REASON });
  assert.match(tagBefore(waiting, "Download PNG", "button"), /aria-disabled="true"/);
  assert.equal(waiting.includes(CANVAS_STILL_LOADING_REASON), true);
  const failed = inspectorOf(ENABLED, { kind: "blocked", reason: CANVAS_PREVIEW_FAILED_REASON });
  assert.match(tagBefore(failed, "Download PNG", "button"), /aria-disabled="true"/);
  assert.equal(failed.includes(CANVAS_PREVIEW_FAILED_REASON), true);
  assert.notEqual(CANVAS_STILL_LOADING_REASON, CANVAS_PREVIEW_FAILED_REASON);
  const locked = inspectorOf({ kind: "blocked", reason: CANVAS_LOCKED_REASON }, ENABLED);
  const pageSelect = tagBefore(locked, 'aria-label="Page"', "button");
  assert.match(pageSelect, /role="combobox"/);
  assert.match(pageSelect, /\sdisabled(?:\s|=|>)/);
  assert.equal(locked.includes(CANVAS_LOCKED_REASON), true);
  assert.match(tagBefore(locked, 'role="switch"', "button"), /\sdisabled(?:\s|=|>)/);
  assert.match(tagBefore(locked, "Download PNG", "button"), /@max-\[681px\]:h-11/);
  assert.match(tagBefore(locked, 'aria-label="Play"', "button"), /@max-\[681px\]:min-w-11/);
});

test("SelectionBar renders blocked and busy element states with their reasons", () => {
  const target = {
    kind: "element",
    key: "element:frame-1:0/1",
    name: "Container",
    title: "Container",
    detail: "Container · Board",
    frameId: "frame-1",
    nodeId: "0/1",
    state: "ready",
  } as const;
  const model = selectionBarOf({
    target,
    propertiesControl: ENABLED,
    propertiesVisible: false,
    tool: "select",
    canEdit: true,
    arrange: ENABLED,
    writeReason: CANVAS_LOCKED_REASON,
    busy: false,
    hasText: true,
    hasParent: true,
    textEditing: false,
    artboard: null,
  });
  const blocked = selectionBarMarkup(model);
  for (const label of ["Edit text", "Insert", "Duplicate", "Delete"]) {
    const tag = buttonTag(blocked, label);
    assert.match(tag, /aria-disabled="true"/, `${label} is announced blocked`);
    assert.equal(hasNativeDisabled(tag), false);
  }
  assert.equal(blocked.includes(CANVAS_LOCKED_REASON), true);
  for (const label of ["Select parent", "Properties"]) {
    assert.equal(buttonTag(blocked, label).includes("aria-disabled"), false, `${label} stays free`);
  }
  const busyModel = selectionBarOf({
    target,
    propertiesControl: ENABLED,
    propertiesVisible: false,
    tool: "select",
    canEdit: true,
    arrange: ENABLED,
    writeReason: null,
    busy: true,
    hasText: true,
    hasParent: true,
    textEditing: false,
    artboard: null,
  });
  const busy = selectionBarMarkup(busyModel);
  assert.equal(busy.includes("Working…"), true);
  assert.match(buttonTag(busy, "Duplicate"), /aria-disabled="true"/);
  assert.match(buttonTag(busy, "Properties"), /aria-controls="canvas-properties"/);
});

test("SelectionBar renders several items with the visible count first", () => {
  const html = selectionBarMarkup(itemBarModel());
  assert.match(html, /aria-label="Actions for 3 selected items"/);
  const countAt = html.indexOf("3 selected");
  assert.notEqual(countAt, -1);
  assert.ok(countAt < html.indexOf('aria-label="Bring to front"'), "the count comes before the actions");
  const labels = buttonLabels(html);
  for (const label of ["Bring to front", "Send to back", "Delete", "Properties"]) {
    assert.equal(labels.includes(label), true, `${label} is rendered`);
  }
  assert.equal(labels.includes("Edit text"), false);
  assert.equal(labels.includes("Insert"), false);
});

test("SelectionBar renders a reader artboard with copy link, download and properties only", () => {
  const model = artboardBarModel();
  assert.notEqual(model, null);
  const html = selectionBarMarkup(model, { commands: readerCommands() });
  assert.match(html, /aria-label="Actions for Board"/);
  const labels = buttonLabels(html);
  for (const label of ["Copy link to this artboard", "Download PNG", "Properties"]) {
    assert.equal(labels.includes(label), true, `${label} is rendered`);
  }
  assert.equal(labels.includes("Lock artboard"), false);
  assert.equal(labels.includes("Move to page"), false);
  const properties = buttonTag(html, "Properties");
  assert.match(properties, /aria-controls="canvas-properties"/);
  assert.match(properties, /aria-pressed="false"/);
  const open = selectionBarMarkup(artboardBarModel({ propertiesVisible: true }), {
    commands: readerCommands(),
  });
  assert.match(buttonTag(open, "Properties"), /aria-pressed="true"/);
});

test("SelectionBar shows copy link and PNG notices beside the bar only while Properties is closed", () => {
  const commands = readerCommands({ copyLink: { control: ENABLED, notice: "Link copied", run: async () => {} } });
  const closed = selectionBarMarkup(artboardBarModel(), { commands });
  assert.match(closed, /role="status"[^>]*>Link copied</);
  const open = selectionBarMarkup(artboardBarModel({ propertiesVisible: true }), { commands });
  assert.equal(open.includes(">Link copied<"), false);
});

test("the rendered pill and comment catchers follow permission, picking and composing states", () => {
  const pill = renderToStaticMarkup(createElement(StagePill, { label: "You’re using this screen" }));
  assert.match(pill, /role="status"/);
  assert.match(pill, /You’re using this screen/);
  const nodeFrame = {
    id: "node-frame",
    name: "Node frame",
    x: 0,
    y: 0,
    w: 300,
    h: 200,
    nodes: [{ id: "node-1", type: "text", x: 20, y: 20, w: 120, h: 40, text: "Hello" }],
  } as unknown as SceneFrame;
  const sceneCatcher = (patch: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(
        SceneComments,
        { value: pinsValue({ selecting: true, permission: { create: true, reply: true, resolve: true }, ...patch }) },
        createElement(FrameScenePins, { frame: nodeFrame }),
      ),
    );
  assert.equal(sceneCatcher({}).includes("scene-comment-catcher"), true);
  assert.equal(
    sceneCatcher({ permission: { create: false, reply: true, resolve: true }, selecting: false }).includes(
      "scene-comment-catcher",
    ),
    false,
    "a reader or viewer without create permission gets no catcher",
  );
  assert.equal(sceneCatcher({ interiorComposing: true }).includes("scene-comment-catcher"), true);
  const layerMarkup = (patch: Record<string, unknown>, picking = true) =>
    renderToStaticMarkup(
      createElement(
        SceneComments,
        { value: pinsValue(patch) },
        createElement(InteriorCommentLayer, {
          frameId: "board",
          frameW: 400,
          frameH: 300,
          placement: { x: 0, y: 0 },
          scale: 1,
          snapshot: null,
          picking,
          request: null,
          onDone: () => {},
          onPickPoint: () => {},
        }),
      ),
    );
  assert.equal(layerMarkup({}).includes("canvas-comments-catcher"), true);
  assert.equal(layerMarkup({}, false).includes("canvas-comments-catcher"), false);
  assert.equal(
    layerMarkup({ permission: { create: false, reply: true, resolve: true } }).includes("canvas-comments-catcher"),
    false,
  );
  assert.equal(layerMarkup({ interiorComposing: true }).includes("canvas-comments-catcher"), true);
});

test("the rendered editor components narrow editing controls by access", () => {
  const edit = canvasControlsOf({ access: "edit", readOnly: false });
  const view = canvasControlsOf({ access: "view", readOnly: false });
  const ownerBar = barMarkup({ controls: controlsFor("owner", "ready") });
  const readerBar = barMarkup({ controls: controlsFor("reader", "ready") });
  assert.equal(ownerBar.includes('aria-label="Rectangle"'), true);
  assert.equal(readerBar.includes('aria-label="Rectangle"'), false, "a reader bar keeps no editing tool");
  assert.equal(readerBar.includes('aria-label="Add comment"'), false, "a viewer bar keeps no comment tool");
  const pages = withProvider(
    createElement(PagesPanel, {
      controls: view,
      topControls: controlsFor("reader", "ready"),
      pages: [{ id: "page-1", name: "Web" }],
      currentId: "page-1",
      open: true,
      onOpenChange: () => {},
      itemCount: () => 1,
      removeBlocked: () => null,
      onShow: () => {},
      onCreate: () => {},
      onRename: () => {},
      onMove: () => {},
      onRemove: () => {},
      layers: null,
      guidesKind: null,
      guidesVisible: false,
      onChooseGuides: () => {},
      onToggleGuides: () => {},
      system: null,
    }),
  );
  assert.equal(pages.includes("Actions for"), false, "a viewer pages dock keeps no editing actions");
  const elementBarBase = {
    target: elementTarget,
    propertiesControl: ENABLED,
    propertiesVisible: false,
    tool: "select" as const,
    selection: barSelection,
    header: 0,
    hidden: false,
    stage: { current: null },
    busy: false,
    writeReason: null,
    canSelectParent: false,
    canEditText: true,
    onSelectParent: () => {},
    onEditText: () => {},
    onInsert: () => {},
    onStructure: () => {},
    onToggleProperties: () => {},
    onFocusStage: () => {},
  };
  assert.equal(withShim(createElement(ElementBar, { ...elementBarBase, controls: view })), "");
  assert.match(
    withShim(createElement(ElementBar, { ...elementBarBase, controls: edit })),
    /aria-label="Actions for &lt;div&gt;"/,
  );
  const box = { x: 0, y: 0, width: 100, height: 60 };
  const hit = { id: "node-1", tag: "div", role: "box", box, styles: {}, inline: "", children: [] };
  const overlayProps = {
    frameId: "frame-1",
    geometry: {
      outline: box,
      handles: [{ corner: "nw", rect: { x: 0, y: 0, width: 8, height: 8 } }],
      quickBar: { left: 0, top: 0, anchor: "above" },
    },
    inverse: 1,
    selectedBox: { frameId: "frame-1", pageId: "page-1", hit },
    focusBox: { frameId: "frame-1", pageId: "page-1", hit },
    moveOffset: null,
    showHandles: true,
  };
  const readerOverlay = withShim(
    createElement(SelectionOverlay, { ...overlayProps, controls: view }, createElement("button", null, "Edit")),
  );
  assert.equal(readerOverlay.includes("canvas-interior-handle"), false, "a viewer gets no resize handles");
  assert.equal(readerOverlay.includes("Edit"), false, "a viewer gets no element child actions");
  const editorOverlay = withShim(
    createElement(SelectionOverlay, { ...overlayProps, controls: edit }, createElement("button", null, "Edit")),
  );
  assert.equal(editorOverlay.includes("canvas-interior-handle"), true);
  assert.equal(editorOverlay.includes("Edit"), true);
});

test("the download control narrows by preview and snapshot readiness with distinct reasons", () => {
  const enabled: ControlState = { kind: "enabled" };
  assert.deepEqual(canvasDownloadOf(enabled, { preview: "ready", snapshotReady: true }), enabled);
  assert.deepEqual(canvasDownloadOf(enabled, { preview: "loading", snapshotReady: false }), {
    kind: "blocked",
    reason: CANVAS_STILL_LOADING_REASON,
  });
  assert.deepEqual(canvasDownloadOf(enabled, { preview: "ready", snapshotReady: false }), {
    kind: "blocked",
    reason: CANVAS_STILL_LOADING_REASON,
  });
  assert.deepEqual(canvasDownloadOf(enabled, { preview: "unavailable", snapshotReady: false }), {
    kind: "blocked",
    reason: CANVAS_PREVIEW_FAILED_REASON,
  });
  assert.deepEqual(canvasDownloadOf({ kind: "absent" }, { preview: "loading", snapshotReady: false }), {
    kind: "absent",
  });
});

test("the new scene draft protection is limited to canvas while Deck keeps replacing its pick", () => {
  const nodeFrame = {
    id: "node-frame",
    name: "Node frame",
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    nodes: [{ id: "node-1", type: "text", x: 20, y: 20, w: 160, h: 40, text: "Hello" }],
  } as unknown as SceneFrame;
  const draft = {
    frameId: "node-frame",
    left: 10,
    top: 10,
    label: "Canvas",
    anchor: { kind: "board-point", boardId: "node-frame", nodeId: "node-1", x: 10, y: 10 },
  };
  const canvasDraft = sceneFrameDraftAt({
    pins: pinsValue({ kind: "canvas", selecting: true, draft }),
    frame: nodeFrame,
    point: { x: 60, y: 35 },
  });
  assert.equal(canvasDraft, null, "canvas refuses a second draft while a draft is open");
  const deckDraft = sceneFrameDraftAt({
    pins: pinsValue({ kind: "deck", selecting: true, draft }),
    frame: nodeFrame,
    point: { x: 60, y: 35 },
  });
  assert.notEqual(deckDraft, null, "Deck keeps its second-pick replacement behavior");
});

const HARNESS_SOURCE = String.raw`
import { act, createElement, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { interiorNodesOf } from "@artiflow/domain/interior-anchors";
import { SceneComments } from "/src/canvas/scene-comments.tsx";
import { SceneCommentChrome } from "/src/canvas/scene-comment-chrome.tsx";
import { SceneCommentDock } from "/src/canvas/scene-comment-dock.tsx";
import { FrameScenePins } from "/src/canvas/scene-frame-pins.tsx";
import { useSceneComments } from "/src/canvas/hooks/useSceneComments.ts";
import { InteriorCommentLayer } from "/src/canvas/interior-comments.tsx";
import { canvasPickNoticeShownOf } from "/src/canvas/interior-comments.ts";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
import { commentsQuery } from "/src/query/comments.ts";
const calls = { beginDraft: 0, setInteriorComposing: 0, selectArtboard: 0, pickPoint: null };
globalThis.__canvasHarnessCalls = calls;
const pinMode = new URL(location.href).searchParams.get("pin") === "1";
const existingThread = {
  id: "comment-1",
  authorId: "user-1",
  author: { id: "user-1", name: "Ada", image: null },
  anchor: { kind: "board-point", boardId: "node-frame", nodeId: "node-1", x: 0.5, y: 0.5 },
  quotedText: "",
  body: "Existing thread",
  resolvedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  canDelete: false,
  replies: [],
  tabId: null,
};
const initialComments = pinMode ? [existingThread] : [];
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(commentsQuery("artifact-1", "rev-1").queryKey, { ok: true, value: { canComment: true, comments: initialComments } });
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = String(input);
  const method = init && init.method ? init.method : "GET";
  if (url.includes("/api/artifacts/artifact-1/comments")) {
    if (method === "POST") {
      return new Response(JSON.stringify({ id: "comment-1" }), { status: 201, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ canComment: true, comments: initialComments }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return nativeFetch(input, init);
};
const heading = { id: "0/1", tag: "h1", role: "text", text: "Hi", box: { x: 40, y: 24, width: 200, height: 40 }, styles: {}, inline: "", children: [] };
const rootNode = { id: "0", tag: "body", role: "column", box: { x: 0, y: 0, width: 400, height: 300 }, text: "", styles: {}, inline: "", children: [heading] };
const digest = "aaaaaaaaaaaaaaaa";
const snapshot = { root: rootNode, digest, nodes: interiorNodesOf({ root: rootNode, digest, nodes: 0, depth: 0, bytes: 0, truncated: false, truncation: [] }).length, depth: 2, bytes: 1, truncated: false, truncation: [] };
const innerNode = { id: "node-1", type: "rect", x: 20, y: 20, w: 120, h: 60, fill: "#000000" };
const nodeFrame = { id: "node-frame", name: "Node frame", x: 0, y: 0, w: 300, h: 200, page: "page-1", nodes: [innerNode] };
const boardFrame = { id: "board", name: "Board", x: 10, y: 20, w: 400, h: 300, page: "page-1", html: "<!doctype html><html><body><h1>Hi</h1></body></html>", mode: "fixed" };
const scene = { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [nodeFrame], nodes: [] };
const interiorOption = { artboardFrame: boardFrame, interiorSnapshotFrame: null, interiorSnapshot: null, interiorSavedDigest: null };
const draftA = { frameId: "node-frame", left: 50, top: 40, label: "Canvas", anchor: { kind: "board-point", boardId: "node-frame", nodeId: "node-1", x: 50, y: 40 } };
const draftB = { frameId: "node-frame", left: 90, top: 70, label: "Canvas", anchor: { kind: "board-point", boardId: "node-frame", nodeId: "node-1", x: 90, y: 70 } };
const runAct = async (fn) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => { fn(); });
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
};
function App() {
  const [view, setView] = useState({ tx: 30, ty: 20, scale: 1.5 });
  const [request, setRequest] = useState(null);
  const [panel, setPanel] = useState(null);
  const [narrow, setNarrow] = useState(false);
  const [snapshotEnabled, setSnapshotEnabled] = useState(true);
  const [boardId, setBoardId] = useState("board");
  const snapshotReady = snapshotEnabled;
  const serialRef = useRef(0);
  const stageRef = useRef(null);
  const panelController = useMemo(() => ({
    panel,
    open: (name) => setPanel(name),
    toggle: (name) => setPanel((cur) => (cur === name ? null : name)),
    close: () => setPanel(null),
  }), [panel]);
  const sceneComments = useSceneComments({
    artifactId: "artifact-1",
    revisionId: "rev-1",
    scene,
    kind: "canvas",
    layoutKey: String(view.tx) + ":" + String(view.ty) + ":" + String(view.scale),
    panel: panelController,
    showResolved: false,
    onShowResolvedChange: () => {},
    canCreate: true,
    autoResolve: false,
    interior: interiorOption,
    stageRef,
  });
  const setSelecting = sceneComments.setSelecting;
  useEffect(() => { setSelecting(true); }, [setSelecting]);
  const value = useMemo(() => ({
    ...sceneComments,
    beginDraft: (next) => { calls.beginDraft += 1; sceneComments.beginDraft(next); },
    setInteriorComposing: (on) => { calls.setInteriorComposing += 1; sceneComments.setInteriorComposing(on); },
  }), [sceneComments]);
  const showInterior = (point, mode = "shortcut") => {
    serialRef.current += 1;
    setRequest({ serial: serialRef.current, point, frameId: boardId, pickEpoch: sceneComments.pickEpoch, mode });
  };
  const selectArtboard = () => { calls.selectArtboard += 1; };
  const sheetCovered = narrow && panel !== null;
  const showPickNotice = canvasPickNoticeShownOf({ selecting: value.selecting, sceneDraft: value.draft !== null, interiorComposing: value.interiorComposing });
  globalThis.__canvasHarness = {
    openInterior: () => runAct(() => showInterior({ x: 100, y: 40 }, "shortcut")),
    setSnapshotEnabled: (on) => runAct(() => setSnapshotEnabled(on)),
    setSelecting: (on) => runAct(() => value.setSelecting(on)),
    setBoardId: (id) => runAct(() => setBoardId(id)),
    pickInterior: () => runAct(() => showInterior({ x: 100, y: 40 }, "pick")),
    openSceneDraft: () => runAct(() => value.beginDraft(draftA)),
    lateDraft: () => runAct(() => value.beginDraft(draftB)),
    tryInteriorComposing: () => runAct(() => value.setInteriorComposing(true)),
    setView: (next) => runAct(() => setView(next)),
    setPanel: (name) => runAct(() => setPanel(name)),
    setNarrow: (next) => runAct(() => setNarrow(next)),
    state: () => ({ draft: value.draft !== null, interiorComposing: value.interiorComposing, selecting: value.selecting }),
  };
  const transform = "translate(" + view.tx + "px, " + view.ty + "px) scale(" + view.scale + ")";
  return createElement(
    SceneComments,
    { value },
    createElement("div", { inert: sheetCovered ? true : undefined },
      createElement("button", { type: "button", "data-scene-comment-toggle": "", style: { width: "40px", height: "32px" } }, "Add comment"),
    ),
    panel === "comments" ? createElement("aside", { id: "document-comments", "aria-label": "Comments", style: { position: "absolute", right: "0px", top: "0px", width: "320px", height: "600px", background: "#eeeeee" } }, "Comments") : null,
    createElement(SceneCommentDock),
    createElement("div", { ref: stageRef, id: "stage", className: "canvas-stage", style: { position: "absolute", left: "0px", top: "0px", width: "800px", height: "600px", overflow: "hidden" } },
      createElement("div", { className: "canvas-surface", style: { position: "absolute", left: "0px", top: "0px", transformOrigin: "0 0", transform } },
        createElement("div", { "data-frame-id": boardId, style: { position: "absolute", left: "10px", top: "20px", width: "400px", height: "300px" } }),
        createElement("div", { className: "node-frame", onPointerDown: selectArtboard, style: { position: "absolute", left: "450px", top: "20px", width: "300px", height: "200px" } },
          createElement(FrameScenePins, { frame: nodeFrame }),
        ),
        createElement(InteriorCommentLayer, {
          frameId: boardId, frameW: 400, frameH: 300, placement: { x: 10, y: 20 }, scale: view.scale,
          snapshot: snapshotReady ? snapshot : null,
          picking: value.selecting, request,
          onDone: () => {},
          onPickPoint: (point) => { calls.pickPoint = point; showInterior(point, "pick"); },
        }),
      ),
    ),
    createElement(SceneCommentChrome),
    showPickNotice ? createElement("div", { className: "pick-notice" }, "Click where you want to comment") : null,
  );
}
const container = document.getElementById("root");
const root = createRoot(container);
await runAct(() => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(TooltipProvider, null, createElement(App)))));
`;

const CARD_HARNESS_SOURCE = String.raw`
import { act, createElement, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ArtboardCard } from "/src/canvas/artboard-frame.tsx";
import { ArtboardHeader } from "/src/canvas/stage/ArtboardHeader.tsx";
import { DeckSlide } from "/src/deck/DeckStage.tsx";
import { InspectorPanel } from "/src/canvas/inspector/InspectorPanel.tsx";
import { PropertyEditsProvider, createPropertyEdits } from "/src/canvas/property-edits.ts";
import { SceneComments } from "/src/canvas/scene-comments.tsx";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
import { artboardPreviewKeyOf } from "/src/canvas/artboard-preview.ts";
import { canvasDownloadOf } from "/src/canvas/canvas-access.ts";
import { pickBodyOf } from "/__artboard_pick_helper__.ts";
const heldListeners = [];
let holdSceneSelect = false;
const wrappedBy = new WeakMap();
const originalAdd = window.addEventListener.bind(window);
const originalRemove = window.removeEventListener.bind(window);
window.addEventListener = (type, listener, options) => {
  if (type !== "message" || typeof listener !== "function") return originalAdd(type, listener, options);
  let wrapped = wrappedBy.get(listener);
  if (wrapped === undefined) {
    wrapped = (event) => {
      const data = event.data;
      if (holdSceneSelect && data && data.channel === "artiflow-scene-pins" && data.type === "select") {
        heldListeners.push({ listener, event });
        return;
      }
      listener(event);
    };
    wrappedBy.set(listener, wrapped);
  }
  return originalAdd(type, wrapped, options);
};
window.removeEventListener = (type, listener, options) => {
  const target = type === "message" && typeof listener === "function" ? (wrappedBy.get(listener) ?? listener) : listener;
  return originalRemove(type, target, options);
};
const calls = { fetch: [], beginDraft: 0, present: 0, interact: 0, select: 0, export: 0, ready: [], status: [] };
globalThis.__cardCalls = calls;
globalThis.__cardHoldMessages = (hold) => { holdSceneSelect = hold; };
globalThis.__cardHeldMessages = () => heldListeners.length;
globalThis.__cardReleaseMessages = () => {
  holdSceneSelect = false;
  const items = heldListeners.splice(0);
  for (const item of items) item.listener(item.event);
};
const control = { hold: false, fail: false, nextHtml: "", waiters: [] };
globalThis.__cardControl = control;
if (new URL(location.href).searchParams.get("hold") === "1") control.hold = true;
const htmlOne = "<!doctype html><html><body><h1 id=\"hero\">One</h1><p>Same copy</p></body></html>";
const htmlTwo = "<!doctype html><html><body><h1 id=\"hero\">Two</h1><p>Same copy</p></body></html>";
control.nextHtml = htmlOne;
const frames = {
  one: { id: "frame-1", name: "Board one", x: 0, y: 0, w: 400, h: 300, page: "page-1", html: htmlOne, mode: "fixed" },
  two: { id: "frame-1", name: "Board two", x: 0, y: 0, w: 400, h: 300, page: "page-1", html: htmlTwo, mode: "fixed" },
  fail: { id: "frame-fail", name: "Board fail", x: 0, y: 0, w: 400, h: 300, page: "page-1", html: htmlOne, mode: "fixed" },
};
const pickResponse = async (html) => new Response(
  JSON.stringify(await pickBodyOf({ frameId: "frame-1", revisionId: "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70", html })),
  { status: 200, headers: { "content-type": "application/json" } },
);
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.includes("/frames/") && url.includes("/pick")) {
    calls.fetch.push(url);
    if (control.fail || url.includes("/frames/frame-fail/")) {
      return new Response(JSON.stringify({ error: "artboard_unavailable" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      });
    }
    if (control.hold) {
      return new Promise((resolve) => control.waiters.push(() => resolve(pickResponse(control.nextHtml))));
    }
    return pickResponse(control.nextHtml);
  }
  return realFetch(input, init);
};
const runAct = async (fn) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => { fn(); });
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
};
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
function App() {
  const [state, setState] = useState({
    variant: "one",
    published: false,
    publishedRevision: null,
    interactive: false,
    focusOnLive: false,
    selecting: true,
    pickEpoch: 0,
    replaceWhileLoading: true,
  });
  const [ready, setReady] = useState({ ready: false, key: null });
  const [status, setStatus] = useState({ status: "loading", key: null });
  const channelRef = useRef({ current: null });
  const frame = frames[state.variant];
  const currentKey = artboardPreviewKeyOf("design-1", frame, "sys-a", state.published ? state.publishedRevision : null);
  const readyNow = ready.ready && ready.key === currentKey;
  const previewStatus = status.key === currentKey ? status.status : "loading";
  const download = canvasDownloadOf({ kind: "enabled" }, { preview: previewStatus, snapshotReady: readyNow });
  const setSelecting = (on) => setState((s) => (s.selecting === on ? s : { ...s, selecting: on, pickEpoch: s.pickEpoch + 1 }));
  const pins = useMemo(() => ({
    kind: "canvas",
    permission: { create: true, reply: true, resolve: true },
    selecting: state.selecting,
    setSelecting,
    pickEpoch: state.pickEpoch,
    expirePicks: () => setState((s) => ({ ...s, pickEpoch: s.pickEpoch + 1 })),
    threads: [], panelThreads: [], placements: {}, status: "ready",
    pins: [], orphans: [], artboardPins: {}, reportArtboardPins: () => {},
    interiorPins: [], interiorChanged: new Set(), interiorFrameId: null,
    openId: null, openThread: () => {}, closeThread: () => {},
    draft: null, beginDraft: () => { calls.beginDraft += 1; },
    cancelDraft: () => {}, submitDraft: async () => null, createThread: async () => null,
    reply: async () => null, resolveThread: async () => null, removeThread: async () => null,
    refresh: async () => {}, busy: false, notice: null,
    layoutKey: "0:0:1", revisionId: "rev-1", showResolved: false,
    setShowResolved: () => {}, commentCount: 0, commentsOpen: false,
    openComments: () => {}, toggleComments: () => {}, closeComments: () => {},
    interiorComposing: false, setInteriorComposing: () => {},
  }), [state.selecting, state.pickEpoch]);
  globalThis.__cardApi = {
    set: (patch) => runAct(() => setState((s) => ({ ...s, ...patch }))),
    setSelecting: (on) => runAct(() => setSelecting(on)),
    expirePicks: () => runAct(() => setState((s) => ({ ...s, pickEpoch: s.pickEpoch + 1 }))),
    snapshot: () => ({ ready: readyNow, key: currentKey, status: previewStatus, download, channel: channelRef.current !== null, state }),
  };
  const enabled = { kind: "enabled" };
  const blocked = { kind: "blocked", reason: "Not ready yet" };
  if (new URL(location.href).searchParams.get("deck") === "1") {
    const deckFrame = { ...frames.one, nodes: [] };
    const deckScene = { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [deckFrame], nodes: [] };
    return createElement(
      SceneComments,
      { value: pins },
      createElement("button", { type: "button", id: "outside", style: { position: "absolute", right: "0px", top: "0px", width: "120px", height: "40px" } }, "Outside"),
      createElement("div", { id: "card-frame", style: { position: "absolute", left: "0px", top: "0px", width: "400px", height: "300px" } },
        createElement(DeckSlide, { scene: deckScene, frame: deckFrame, designId: "design-1", systemSignature: "sys-a" }),
      ),
    );
  }
  return createElement(
    SceneComments,
    { value: pins },
    createElement(
      TooltipProvider,
      null,
      createElement("button", { type: "button", id: "outside", style: { position: "absolute", right: "0px", top: "0px", width: "120px", height: "40px" } }, "Outside"),
      createElement("div", { id: "card-frame", style: { position: "absolute", left: "0px", top: "0px", width: "400px", height: "300px" } },
        createElement(ArtboardCard, {
          designId: "design-1", frame, systemSignature: "sys-a",
          interactive: state.interactive, focusOnLive: state.focusOnLive, textEditing: false,
          interiorChannel: channelRef, interiorPicking: false,
          published: state.published, publishedRevision: state.publishedRevision,
          replaceWhileLoading: state.replaceWhileLoading,
          onReadyChange: (value, key) => { calls.ready.push([value, key]); setReady({ ready: value, key }); },
          onPreviewStatusChange: (value, key) => { calls.status.push([value, key]); setStatus({ status: value, key }); },
        }),
      ),
      createElement("div", { id: "card-header" },
        createElement(ArtboardHeader, {
          name: frame.name, width: frame.w, scale: 1, selected: true, locked: false, live: state.interactive,
          ready: readyNow, interact: readyNow ? enabled : blocked, play: readyNow ? enabled : blocked,
          onSelect: () => { calls.select += 1; }, onInteract: () => { calls.interact += 1; }, onPresent: () => { calls.present += 1; },
        }),
      ),
      createElement("div", { id: "card-inspector" },
        createElement(
          PropertyEditsProvider,
          { value: createPropertyEdits() },
          createElement(InspectorPanel, {
            selection: { kind: "artboard", frame },
            scene: { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [frame], nodes: [] },
            access: "edit",
            oldVersion: false,
            locked: false,
            load: { status: "ready" },
            arrange: enabled,
            editScene: () => {},
            onPlay: () => {},
            commands: {
              frameId: frame.id,
              lock: { control: enabled, pressed: false, run: () => {} },
              move: { control: enabled, pageId: "page-1", pages: [{ id: "page-1", name: "Page 1" }], run: () => {} },
              copyLink: { control: enabled, notice: null, run: async () => {} },
              download: {
                control: download,
                pending: false,
                notice: null,
                error: null,
                run: () => { if (download.kind === "enabled") calls.export += 1; },
              },
            },
          }),
        ),
      ),
    ),
  );
}
const root = createRoot(document.getElementById("root"));
await runAct(() => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(App))));
`;

const READING_HARNESS_SOURCE = String.raw`
import { act, createElement, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReadingCanvas } from "/src/canvas/canvas-reading.tsx";
import { ToastProvider } from "/src/components/ui/toast.tsx";
import { pickBodyOf } from "/__artboard_pick_helper__.ts";
const calls = { picks: [], writes: [], draft: [], events: [] };
globalThis.__readingCalls = calls;
const heldPicks = [];
let holdNext = false;
const params = new URL(location.href).searchParams;
const slow = params.get("slow") === "1";
const liveMode = params.get("live") === "1";
const mixedMode = params.get("mixed") === "1";
const commenterMode = params.get("commenter") === "1";
if (params.get("css") === "1") await import("/src/styles/globals.css");
const oldServedStyle = "h1 { color: rgb(1, 1, 1); }";
let servedStyle = params.get("style") === "old" ? oldServedStyle : "";
const servedDesignOf = () => (servedStyle === "" ? "" : "<style>" + servedStyle + "</style>");
const revisionId = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const nextRevisionId = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Hi</h1></body></html>';
const slowHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><h1 id="hero" style="margin:20px">Slow board</h1><img src="/__slow_image__" width="1" height="1" alt=""><script>window.addEventListener("load", function () { window.parent.postMessage({ __frameLoaded: true }, "*"); }); window.addEventListener("message", function (event) { var data = event.data; if (data && data.channel === "artiflow-comments" && data.type === "artboard:snapshot") window.parent.postMessage({ __snapshotRequest: true, readyState: document.readyState }, "*"); });</script></body></html>';
const liveHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Live board</h1></body></html>';
const probeScript = (id) =>
  '<script>window.addEventListener("load", function () { window.parent.postMessage({ __frameLoaded: "' + id + '" }, "*"); }); window.addEventListener("message", function (event) { var data = event.data; if (data && data.channel === "artiflow-comments" && data.type === "artboard:snapshot") window.parent.postMessage({ __snapshotRequest: true, readyState: document.readyState }, "*"); });</script>';
const mixedHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><h1 id="hero" style="margin:20px">Mixed board</h1>' + probeScript("frame-2") + '</body></html>';
const unrelatedHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><h1>Unrelated board</h1><img src="/__gate_image__" width="1" height="1" alt="">' + probeScript("frame-3") + '</body></html>';
const digestOf = async (text) => {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
};
const digestA = await digestOf(html);
const digestSlow = await digestOf(slowHtml);
const digestLive = await digestOf(liveHtml);
const liveSources = [];
globalThis.EventSource = class {
  onmessage = null;
  onerror = null;
  close() {}
  constructor() { liveSources.push(this); }
};
window.addEventListener("message", (event) => {
  const data = event.data;
  if (data && data.channel === "artiflow-comments" && data.type === "artboard:ready") calls.events.push("ready");
  if (data && data.__frameLoaded) calls.events.push(data.__frameLoaded === true ? "loaded" : "loaded:" + data.__frameLoaded);
  if (data && data.__snapshotRequest === true) calls.events.push("snapshot:" + data.readyState);
});
const initialHtml = slow ? slowHtml : html;
const mixedFrames = [
  {
    id: "frame-node",
    name: "Node board",
    x: 0,
    y: 0,
    w: 300,
    h: 200,
    page: "page-1",
    nodes: [{ id: "node-1", type: "rect", x: 10, y: 10, w: 60, h: 40, fill: "#000000" }],
  },
  { id: "frame-2", name: "Mixed board", x: 340, y: 0, w: 400, h: 300, page: "page-1", html: mixedHtml, mode: "fixed" },
  { id: "frame-3", name: "Unrelated board", x: 780, y: 0, w: 400, h: 300, page: "page-1", html: unrelatedHtml, mode: "fixed" },
];
const commenterFrames = [
  {
    id: "frame-node",
    name: "Node board",
    x: 0,
    y: 0,
    w: 300,
    h: 200,
    page: "page-1",
    nodes: [{ id: "node-1", type: "text", x: 20, y: 20, w: 140, h: 40, text: "Hello" }],
  },
  { id: "frame-1", name: "Board", x: 340, y: 0, w: 400, h: 300, page: "page-1", html, mode: "fixed" },
  { id: "frame-9", name: "Second board", x: 0, y: 0, w: 400, h: 300, page: "page-2", html, mode: "fixed" },
];
const initialScene = {
  formatVersion: 2,
  pages: commenterMode
    ? [{ id: "page-1", name: "Page 1" }, { id: "page-2", name: "Page 2" }]
    : [{ id: "page-1", name: "Page 1" }],
  frames: mixedMode
    ? mixedFrames
    : commenterMode
      ? commenterFrames
      : [{ id: "frame-1", name: "Board", x: 0, y: 0, w: 400, h: 300, page: "page-1", html: initialHtml, mode: "fixed" }],
  nodes: [],
};
let publishedScene = initialScene;
let liveState = liveMode ? {
  progressSeq: 1,
  shareableSeq: 1,
  generation: {
    sessionId: "session-1",
    artifactId: "design-1",
    tabId: "main",
    kind: "canvas",
    title: "Doc",
    status: "active",
    activity: "working",
    currentIntent: null,
    progressSeq: 1,
    shareableSeq: 1,
    reservations: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastActivityAt: "2026-01-01T00:00:00.000Z",
    closedAt: null,
  },
  shareable: {
    kind: "canvas",
    scene: {
      formatVersion: 2,
      pages: [{ id: "page-1", name: "Page 1" }],
      frames: [
        { id: "frame-1", name: "Board", x: 0, y: 0, w: 400, h: 300, page: "page-1", html, mode: "fixed" },
        { id: "frame-2", name: "Live board", x: 480, y: 0, w: 400, h: 300, page: "page-1", html: liveHtml, mode: "fixed" },
      ],
      nodes: [],
    },
    frames: [
      { frameId: "frame-1", htmlDigest: digestA, origin: "shared" },
      { frameId: "frame-2", htmlDigest: digestLive, origin: "generation" },
    ],
  },
} : null;
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.__nativeFetch = nativeFetch;
const frameHtmlOf = (frameId) => {
  if (liveState !== null && liveState.shareable.kind === "canvas") {
    const frame = liveState.shareable.scene.frames.find((entry) => entry.id === frameId);
    if (frame !== undefined) return frame.html;
  }
  const frame = publishedScene.frames.find((entry) => entry.id === frameId);
  return frame === undefined ? null : frame.html;
};
globalThis.fetch = async (input, init) => {
  const url = String(input);
  const method = init && init.method ? init.method : "GET";
  const path = url.split("?")[0];
  if (path === "/__artboard_pick_body__") return nativeFetch(input, init);
  if (method !== "GET" && url.includes("/api/artifacts/design-1")) calls.writes.push(method + " " + url);
  const parsed = new URL(url, location.href);
  const revision = parsed.searchParams.get("revision");
  if (path.includes("/generation/live")) {
    if (liveState === null)
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify(liveState), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (path.includes("/generation/events"))
    return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
  if (path === "/api/artifacts/design-1")
    return new Response(JSON.stringify({ id: "design-1", title: "Doc", kind: "canvas", revision: null, canEdit: false, access: commenterMode ? "commenter" : "view", capabilities: null }), { status: 200, headers: { "content-type": "application/json" } });
  const pickMatch = /\/api\/artifacts\/design-1\/(published\/)?frames\/([^/]+)\/pick$/.exec(path);
  if (pickMatch !== null) {
    const published = pickMatch[1] !== undefined;
    const frameId = decodeURIComponent(pickMatch[2]);
    if (!published) {
      calls.draft.push(url);
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
    }
    calls.picks.push(url);
    const liveHas = liveState !== null && liveState.shareable.kind === "canvas" && liveState.shareable.scene.frames.some((entry) => entry.id === frameId);
    let frameHtml = null;
    if (revision !== null) {
      const frame = publishedScene.frames.find((entry) => entry.id === frameId);
      if (frame !== undefined) frameHtml = frame.html;
    } else if (liveHas) {
      frameHtml = frameHtmlOf(frameId);
    } else {
      const frame = publishedScene.frames.find((entry) => entry.id === frameId);
      if (frame !== undefined) frameHtml = frame.html;
    }
    if (frameHtml === null || frameHtml === undefined)
      return new Response(JSON.stringify({ error: "unknown_frame" }), { status: 404, headers: { "content-type": "application/json" } });
    const respond = async () =>
      new Response(
        JSON.stringify(await pickBodyOf({ frameId, revisionId: null, html: frameHtml, design: servedDesignOf() })),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    if (published && holdNext) {
      holdNext = false;
      return new Promise((resolve) => heldPicks.push(() => resolve(respond())));
    }
    return respond();
  }
  if (path.endsWith("/api/artifacts/design-1/comments"))
    return new Response(JSON.stringify({ canComment: commenterMode, comments: [] }), { status: 200, headers: { "content-type": "application/json" } });
  if (path.endsWith("/api/artifacts/design-1/revisions"))
    return new Response(JSON.stringify({ revisions: [] }), { status: 200, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
};
const runAct = async (fn) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => { fn(); });
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
};
let applyPublished = () => {};
globalThis.__readingApi = {
  setLive: (snapshot) => { liveState = snapshot; },
  setServedStyle: (css) => { servedStyle = css; },
  holdNextPick: () => { holdNext = true; },
  heldPicks: () => heldPicks.length,
  releaseHeldPicks: () => {
    for (const release of heldPicks.splice(0)) release();
  },
  dropStream: () => {
    for (const source of liveSources.splice(0)) if (typeof source.onerror === "function") source.onerror();
  },
  setPublished: (next) => { publishedScene = next.scene; applyPublished(next); },
  calls: () => calls,
};
const route = { view: "canvas", frame: null, page: null, width: 1280, revision: null, compare: null };
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
function App() {
  const [published, setPublished] = useState({
    scene: initialScene,
    revisionId,
    revisionNumber: 2,
    publishedAt: 1,
  });
  applyPublished = (next) => setPublished(next);
  const [panel, setPanel] = useState(null);
  const controller = useMemo(
    () => ({
      panel,
      open: (name) => setPanel(name),
      toggle: (name) => setPanel((current) => (current === name ? null : name)),
      close: () => setPanel(null),
    }),
    [panel],
  );
  return createElement(
    ToastProvider,
    null,
    createElement(ReadingCanvas, {
      artifactId: "design-1",
      scene: published.scene,
      publishedAt: published.publishedAt,
      refreshPublished: () => {},
      documentTitle: "Doc",
      revisionNumber: published.revisionNumber,
      revisionId: published.revisionId,
      capabilities: null,
      access: commenterMode ? "comment" : "view",
      route,
      panel: controller,
    }),
  );
}
const root = createRoot(document.getElementById("root"));
root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(App)));
`;

type HarnessLocator = {
  readonly waitFor: (options?: { state?: string; timeout?: number }) => Promise<void>;
  readonly fill: (value: string) => Promise<void>;
  readonly click: () => Promise<void>;
  readonly hover: () => Promise<void>;
  readonly inputValue: () => Promise<string>;
  readonly getAttribute: (name: string) => Promise<string | null>;
  readonly getByRole: (role: string, options?: { name?: string | RegExp; exact?: boolean }) => HarnessLocator;
  readonly focus: () => Promise<void>;
  readonly first: () => HarnessLocator;
  readonly count: () => Promise<number>;
};
type HarnessPage = {
  readonly frames: () => {
    readonly url: () => string;
    readonly evaluate: <T>(fn: () => T | Promise<T>) => Promise<T>;
  }[];
  readonly close: () => Promise<void>;
  readonly setViewportSize: (viewport: { readonly width: number; readonly height: number }) => Promise<void>;
  readonly emulateMedia: (options: { readonly reducedMotion?: "reduce" | "no-preference" }) => Promise<void>;
  readonly goto: (url: string, options?: { waitUntil?: string }) => Promise<unknown>;
  readonly locator: (selector: string) => HarnessLocator;
  readonly getByRole: (role: string, options?: { name?: string | RegExp; exact?: boolean }) => HarnessLocator;
  readonly getByText: (text: string) => HarnessLocator;
  readonly evaluate: <T, A = undefined>(fn: (arg: A) => T | Promise<T>, arg?: A) => Promise<T>;
  readonly mouse: {
    readonly click: (x: number, y: number, options?: Record<string, unknown>) => Promise<void>;
    readonly move: (x: number, y: number) => Promise<void>;
    readonly down: (options?: Record<string, unknown>) => Promise<void>;
    readonly up: (options?: Record<string, unknown>) => Promise<void>;
  };
  readonly keyboard: {
    readonly press: (key: string) => Promise<void>;
    readonly type: (text: string) => Promise<void>;
    readonly down: (key: string) => Promise<void>;
    readonly up: (key: string) => Promise<void>;
  };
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

const STYLE_HARNESS_SOURCE = String.raw`
import { createElement, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "/src/styles/tokens.css";
import "/src/styles/globals.css";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
import { Select } from "/src/components/ui/select.tsx";
import { ArtboardHeader } from "/src/canvas/stage/ArtboardHeader.tsx";
const enabled = { kind: "enabled" };
const params = new URL(location.href).searchParams;
const justifyOptions = [
  { value: "", label: "From artboard", separated: true, muted: true },
  { value: "flex-start", label: "flex-start" },
  { value: "center", label: "center" },
  { value: "flex-end", label: "flex-end" },
  { value: "space-between", label: "space-between" },
  { value: "space-around", label: "space-around" },
  { value: "space-evenly", label: "space-evenly" },
];
const selectCalls = { keys: [], shortcuts: [], changes: [] };
function App() {
  const [theme, setTheme] = useState(params.get("theme") ?? "dark");
  const [justify, setJustify] = useState(params.get("value") ?? "space-between");
  globalThis.__styleApi = { setTheme: (next) => setTheme(next) };
  globalThis.__selectApi = {
    state: () => ({ justify, keys: selectCalls.keys, shortcuts: selectCalls.shortcuts, changes: selectCalls.changes }),
  };
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const onKey = (event) => {
      selectCalls.keys.push({ key: event.key, prevented: event.defaultPrevented });
      if (!event.defaultPrevented && (event.key === "/" || event.key === "?")) selectCalls.shortcuts.push(event.key);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return createElement(
    TooltipProvider,
    null,
    createElement(
      "div",
      { id: "select-host", style: { position: "fixed", right: "20px", top: "20px", width: "220px", zIndex: 20 } },
      createElement(Select, {
        label: "Justify content",
        value: justify,
        options: justifyOptions,
        onChange: (next) => {
          selectCalls.changes.push(next);
          setJustify(next);
        },
      }),
    ),
    createElement("div", { id: "stage-box", className: "canvas-stage", style: { position: "absolute", left: "0px", top: "0px", width: "1280px", height: "800px" } },
      createElement("div", { className: "canvas-surface", style: { position: "absolute", left: "0px", top: "0px", transformOrigin: "0 0", transform: "scale(2)" } },
        createElement("div", { id: "zoomed-frame", className: "canvas-frame", style: { left: "20px", top: "80px", width: "400px", height: "300px", "--canvas-interior-inverse": "0.5" } },
          createElement(ArtboardHeader, { name: "Board", width: 400, scale: 2, selected: false, locked: false, live: false, ready: true, interact: enabled, play: enabled, onSelect: () => {}, onInteract: () => {}, onPresent: () => {} }),
        ),
      ),
    ),
    createElement("div", { id: "design-pin-host", className: "canvas-frame", style: { position: "absolute", left: "100px", top: "500px", width: "100px", height: "100px", "--canvas-interior-inverse": "1" } },
      createElement("button", { type: "button", className: "scene-comment-pin", "aria-label": "Design pin", style: { left: "20px", top: "20px" } }, "1"),
    ),
    createElement("div", { id: "deck-pin-host", className: "deck-slide", style: { position: "absolute", left: "300px", top: "500px", width: "100px", height: "100px" } },
      createElement("button", { type: "button", className: "scene-comment-pin", "aria-label": "Deck pin", style: { left: "20px", top: "20px" } }, "1"),
    ),
  );
}
const root = createRoot(document.getElementById("root"));
root.render(createElement(App));
`;

const INSPECTOR_PANEL_HARNESS_SOURCE = String.raw`
import { act, createElement, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "/src/styles/tokens.css";
import "/src/styles/globals.css";
import { PropertiesPanel } from "/src/canvas/inspector/PropertiesPanel.tsx";
import { InspectorPanel } from "/src/canvas/inspector/InspectorPanel.tsx";
import { PropertyEditsProvider, createPropertyEdits } from "/src/canvas/property-edits.ts";
import { propertiesTargetOf } from "/src/canvas/properties-target.ts";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";

const enabled = { kind: "enabled" };
const frame = {
  id: "art-1",
  name: "Trail landing",
  x: 0,
  y: 0,
  w: 390,
  h: 320,
  page: "page-1",
  html: "<!doctype html><html><body><button>Book a ride</button></body></html>",
  mode: "fixed",
};
const scene = { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [frame], nodes: [] };
const box = { x: 0, y: 0, width: 120, height: 40 };
const styles = {
  width: "120px",
  "font-size": "16px",
  "font-weight": "700",
  color: "rgb(17, 34, 51)",
  "text-align": "left",
  "padding-top": "4px",
  "padding-right": "8px",
  "padding-bottom": "12px",
  "padding-left": "16px",
  "background-color": "#ff0000",
  "border-width": "2.77778px",
  "border-style": "solid",
  "border-color": "#112233",
  "border-radius": "4px 8px 4px 4px",
  "box-shadow": "rgb(0, 0, 0) 0px 4px 12px 0px",
  opacity: "0.5",
};
const inline =
  "width: 120px; padding-top: 4px; background-color: #ff0000; border-style: solid; border-color: #112233; border-radius: 4px 8px 4px 4px; box-shadow: 0px 4px 12px #000000; opacity: 0.5";
const snapshotFor = (text) => ({
  root: {
    id: "0",
    tag: "html",
    role: "column",
    box: { x: 0, y: 0, width: 390, height: 320 },
    text: "",
    styles: {},
    inline: "",
    children: [
      {
        id: "0/0",
        tag: "body",
        role: "column",
        box: { x: 0, y: 0, width: 390, height: 320 },
        text: "",
        styles: {},
        inline: "",
        children: [
          {
            id: "0/0/0",
            tag: "button",
            role: "button",
            box,
            text,
            styles,
            inline,
            naming: { text, hasText: true },
            children: [],
          },
        ],
      },
    ],
  },
  digest: "0123456789abcdef",
  nodes: 3,
  depth: 3,
  bytes: 256,
  truncated: false,
  truncation: [],
  devicePixelRatio: 1.8,
});
const elementFor = () => ({
  frameId: "art-1",
  pageId: "page-1",
  hit: { id: "0/0/0", ancestors: ["0", "0/0"], tag: "button", box },
});
const runAct = async (fn) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => {
      fn();
    });
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
};
const patches = [];
const actions = { retry: 0, saved: 0 };
function App() {
  const [selected, setSelected] = useState(false);
  const [text, setText] = useState("Book a ride");
  const [refusal, setRefusal] = useState(null);
  const [propertyEdits] = useState(createPropertyEdits);
  const panelRef = useRef(null);
  const snapshot = snapshotFor(text);
  const element = selected ? elementFor() : null;
  const target = propertiesTargetOf({
    scene,
    frames: scene.frames,
    notes: [],
    selected: [],
    element,
    elementRead: "ready",
    artboardSelected: selected ? null : "art-1",
    snapshot: selected ? snapshot : null,
    artboardName: selected ? "Trail landing" : null,
  });
  const selection = selected
    ? { kind: "element", snapshot, nodeId: "0/0/0" }
    : { kind: "artboard", frame };
  const commands = {
    frameId: "art-1",
    lock: { control: enabled, pressed: false, run: () => {} },
    move: { control: enabled, pageId: "page-1", pages: [{ id: "page-1", name: "Page 1" }], run: () => {} },
    copyLink: { control: enabled, notice: null, run: async () => {} },
    download: { control: enabled, pending: false, notice: null, error: null, run: () => {} },
  };
  globalThis.__inspectorPanelApi = {
    selectElement: () => runAct(() => setSelected(true)),
    setText: (next) => runAct(() => setText(next)),
    setRefusal: (next) => runAct(() => setRefusal(next)),
    actions: () => ({ ...actions }),
    patches: () => patches.slice(),
  };
  return createElement(
    TooltipProvider,
    null,
    createElement(
      "div",
      { "data-artifact-frame": "", style: { position: "relative", width: "100vw", height: "100vh" } },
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
            commands,
            arrange: enabled,
            elementSize: null,
            elementFrameId: selected ? "art-1" : null,
            editScene: () => {},
            liveScene: () => scene,
            interior: {
              interiorWriteRefusal: refusal,
              requestInteriorPatch: (editTarget, ops, meta) => {
                patches.push({ target: editTarget, ops, meta });
              },
              retryInteriorWrite: async () => {
                actions.retry += 1;
                setRefusal(null);
              },
              useSavedInteriorValue: () => {
                actions.saved += 1;
                setRefusal(null);
              },
            },
          }),
        ),
      ),
    ),
  );
}
const root = createRoot(document.getElementById("root"));
await runAct(() => root.render(createElement(App)));
`;

const MENU_HARNESS_SOURCE = String.raw`
import { createElement, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "/src/styles/tokens.css";
import "/src/styles/globals.css";
import { SelectionBar } from "/src/canvas/stage/SelectionBar.tsx";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
import { DropdownMenu, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent, DropdownMenuItem } from "/src/components/ui/dropdown-menu.tsx";
function App() {
  const [picked, setPicked] = useState("");
  globalThis.__menuApi = { state: () => ({ picked }) };
  return createElement(
    TooltipProvider,
    null,
    createElement(
      DropdownMenu,
      {
        label: "Actions",
        trigger: createElement("button", { type: "button", id: "menu-trigger" }, "Open actions"),
      },
      createElement(DropdownMenuItem, { onSelect: () => setPicked("first") }, "First action"),
      createElement(
        DropdownMenuSub,
        null,
        createElement(DropdownMenuSubTrigger, null, "Submenu one"),
        createElement(
          DropdownMenuSubContent,
          { label: "Submenu one" },
          createElement(DropdownMenuItem, { onSelect: () => setPicked("one") }, "One"),
        ),
      ),
      createElement(
        DropdownMenuSub,
        null,
        createElement(DropdownMenuSubTrigger, null, "Submenu two"),
        createElement(
          DropdownMenuSubContent,
          { label: "Submenu two" },
          createElement(DropdownMenuItem, { onSelect: () => setPicked("two") }, "Two"),
        ),
      ),
    ),
  );
}
const barCalls = [];
const barAction = (id, group, pressed) => ({ id, group, control: { kind: "enabled" }, ...(pressed === undefined ? {} : { pressed }) });
const barActions = [barAction("edit-text", 0), barAction("insert", 0), barAction("duplicate", 1), barAction("delete", 1), barAction("properties", 2, false)];
const barHandlers = Object.fromEntries(
  ["onEditText", "onInsert", "onStructure", "onSelectParent", "onToggleProperties", "onBringToFront", "onSendToBack", "onDelete", "onFocusStage"].map(
    (name) => [name, () => barCalls.push(name)],
  ),
);
function BarApp() {
  const stage = useRef(null);
  const [name, setName] = useState("Heading");
  globalThis.__barApi = { setName, calls: () => barCalls.slice() };
  return createElement(
    TooltipProvider,
    null,
    createElement(
      "div",
      { ref: stage, tabIndex: -1, style: { position: "relative", width: 900, height: 600 } },
      createElement(SelectionBar, {
        model: { kind: "element", name, count: null, actions: barActions },
        stage,
        selection: { x: 200, y: 200, w: 300, h: 100 },
        commands: null,
        handlers: barHandlers,
      }),
    ),
  );
}
const root = createRoot(document.getElementById("root"));
root.render(createElement(new URL(location.href).searchParams.has("bar") ? BarApp : App));
`;

const STAGE_HARNESS_SOURCE = String.raw`
import { act, createElement, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { surfaceLayout } from "@artiflow/domain/scene";
import { SceneComments } from "/src/canvas/scene-comments.tsx";
import { useSceneComments } from "/src/canvas/hooks/useSceneComments.ts";
import { canvasControlsOf, canvasTopControlsOf } from "/src/canvas/canvas-access.ts";
import { artboardPreviewKeyOf } from "/src/canvas/artboard-preview.ts";
import { useInteriorSession } from "/src/canvas/hooks/useInteriorSession.ts";
import { useStageGestures } from "/src/canvas/hooks/useStageGestures.ts";
import { interiorOverlayOf } from "/src/canvas/interior-selection.ts";
import { CanvasStage } from "/src/canvas/stage/CanvasStage.tsx";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
import { commentsQuery } from "/src/query/comments.ts";
import { pickBodyOf } from "/__artboard_pick_helper__.ts";
const calls = { picks: [], present: [], interact: [], selects: [] };
globalThis.__stageCalls = calls;
const htmlFor = (id) =>
  id === "board-1"
    ? '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><h1 id="hero" style="margin:20px">Board one</h1></body></html>'
    : '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><h1 id="hero" style="margin:20px">Board two</h1></body></html>';
const baseFrames = [
  { id: "board-1", name: "Board 1", x: 0, y: 0, w: 400, h: 300, page: "page-1", html: htmlFor("board-1"), mode: "fixed" },
  { id: "board-2", name: "Board 2", x: 480, y: 0, w: 400, h: 300, page: "page-1", html: htmlFor("board-2"), mode: "fixed" },
];
const interiorSelected = {
  frameId: "board-1",
  pageId: "page-1",
  hit: { id: "0/1", tag: "h1", role: "text", text: "Board one", box: { x: 30, y: 25, width: 100, height: 20 }, styles: {}, inline: "", children: [] },
};
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(commentsQuery("artifact-1", "rev-1").queryKey, { ok: true, value: { canComment: true, comments: [] } });
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = String(input);
  const path = url.split("?")[0];
  if (path === "/__artboard_pick_body__") return nativeFetch(input, init);
  const method = init && init.method ? init.method : "GET";
  if (path.includes("/api/artifacts/artifact-1/comments")) {
    if (method === "POST")
      return new Response(JSON.stringify({ id: "comment-1" }), { status: 201, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ canComment: true, comments: [] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  const pickMatch = /\/api\/artifacts\/artifact-1\/frames\/([^/]+)\/pick$/.exec(path);
  if (pickMatch !== null) {
    calls.picks.push(url);
    const frameId = decodeURIComponent(pickMatch[1]);
    return new Response(JSON.stringify(await pickBodyOf({ frameId, revisionId: null, html: htmlFor(frameId) })), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
};
const runAct = async (fn) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => { fn(); });
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
};
function App() {
  const stage = useRef(null);
  const [locked, setLocked] = useState(false);
  const frames = useMemo(() => baseFrames.map((entry) => (entry.id === "board-1" ? { ...entry, locked } : entry)), [locked]);
  const scene = useMemo(() => ({ formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames, nodes: [] }), [frames]);
  const layout = useMemo(() => surfaceLayout(frames, []), [frames]);
  const [activeFrame, setActiveFrame] = useState("board-1");
  const [artboardSelected, setArtboardSelected] = useState("board-1");
  const [selected, setSelected] = useState([]);
  const [tool, setTool] = useState("select");
  const [interaction, setInteraction] = useState(null);
  const [marquee, setMarquee] = useState(null);
  const [panel, setPanel] = useState(null);
  const frame = frames.find((entry) => entry.id === activeFrame) ?? null;
  const interiorKey = frame === null ? null : artboardPreviewKeyOf("artifact-1", frame, "", null);
  const interior = useInteriorSession({
    interiorKey,
    frame,
    artboardView: { frameId: frame === null ? null : frame.id, pageId: "page-1" },
    interaction,
    writesSettled: true,
  });
  const panelController = useMemo(
    () => ({
      panel,
      open: (name) => setPanel(name),
      toggle: (name) => setPanel((current) => (current === name ? null : name)),
      close: () => setPanel(null),
    }),
    [panel],
  );
  const sceneComments = useSceneComments({
    artifactId: "artifact-1",
    revisionId: "rev-1",
    scene,
    kind: "canvas",
    layoutKey: "0:0:1",
    panel: panelController,
    showResolved: false,
    onShowResolvedChange: () => {},
    canCreate: true,
    autoResolve: false,
    interior,
    stageRef: stage,
  });
  const controls = canvasControlsOf({ access: "edit", readOnly: false });
  const topControls = canvasTopControlsOf({
    role: "owner",
    agentWorking: false,
    comparing: false,
    oldVersion: false,
    frames: frames.length,
    looseNodes: 0,
    playable: true,
    anchorable: true,
  });
  const placementOf = (id) => {
    const placement = layout.placements.find((entry) => entry.frameId === id);
    return placement === undefined ? { x: 0, y: 0 } : { x: placement.x, y: placement.y };
  };
  const selectArtboard = (id) => {
    calls.selects.push(id);
    setActiveFrame(id);
    setArtboardSelected(id);
  };
  const showFrame = (id) => setActiveFrame(id);
  const gestures = useStageGestures({
    stage,
    scale: 1,
    placementOf,
    view: { x: 0, y: 0 },
    layout,
    visibleNotes: [],
    frame,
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
    interaction,
    setInteraction,
    showFrame,
    freezeView: () => {},
    interior,
  });
  const toggleInteraction = (frameId) => {
    calls.interact.push(frameId);
    if (interaction !== null && interaction.frameId === frameId) {
      setInteraction(null);
      return;
    }
    setActiveFrame(frameId);
    setArtboardSelected(null);
    setInteraction({ frameId, pageId: "page-1" });
  };
  const interiorGeometry = interiorOverlayOf({
    box: interiorSelected.hit.box,
    placement: placementOf("board-1"),
    scale: 1,
  });
  const edits = {
    interiorSelectedBox: interiorSelected,
    interiorFocusBox: interiorSelected,
    interiorGeometry,
    interiorUnit: 1,
  };
  globalThis.__stageApi = {
    state: () => ({
      activeFrame,
      artboardSelected,
      interaction,
      locked,
      selecting: sceneComments.selecting,
      draft: sceneComments.draft !== null,
      interiorComposing: sceneComments.interiorComposing,
      snapshot: interior.interiorSnapshot !== null,
      snapshotFrame: interior.interiorSnapshotFrame,
    }),
    calls: () => calls,
    setFrameLocked: (next) => runAct(() => setLocked(next)),
  };
  return createElement(
    SceneComments,
    { value: sceneComments },
    createElement(
      TooltipProvider,
      null,
      createElement(CanvasStage, {
        stageRef: stage,
        controls,
        topControls,
        hasSurface: true,
        tool,
        onTool: setTool,
        view: { x: 0, y: 0 },
        scale: 1,
        guidesVisible: false,
        scene,
        layout,
        frames,
        placementOf,
        frame,
        artboardSelected,
        interaction,
        readOnly: false,
        writeReason: null,
        onPresent: (id) => calls.present.push(id),
        toggleInteraction,
        selectArtboard,
        nodeMarkup: () => null,
        artifactId: "artifact-1",
        visibleNotes: [],
        interior,
        gestures,
        edits,
        systemSignature: "",
        publishedArtboards: false,
        publishedRevision: null,
        agent: null,
      }),
    ),
  );
}
const root = createRoot(document.getElementById("root"));
root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(App)));
`;

const NATIVE_INSPECT_HARNESS_SOURCE = String.raw`
import { act, createElement, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { frameNodesOf, surfaceLayout } from "@artiflow/domain/scene";
import { ScenePinsSuppressed } from "/src/canvas/scene-comments.tsx";
import { CanvasStage } from "/src/canvas/stage/CanvasStage.tsx";
import { LayersPanel } from "/src/canvas/chrome/LayersPanel.tsx";
import { PropertiesPanel } from "/src/canvas/inspector/PropertiesPanel.tsx";
import { InspectorPanel } from "/src/canvas/inspector/InspectorPanel.tsx";
import { PropertyEditsProvider, createPropertyEdits } from "/src/canvas/property-edits.ts";
import { propertiesTargetOf } from "/src/canvas/properties-target.ts";
import { useInteriorSession } from "/src/canvas/hooks/useInteriorSession.ts";
import { useStageGestures } from "/src/canvas/hooks/useStageGestures.ts";
import { useNodeRenderers } from "/src/canvas/stage/useNodeRenderers.tsx";
import { useArtboardCommands } from "/src/canvas/hooks/useArtboardCommands.ts";
import { useArtboardSelection } from "/src/canvas/hooks/useArtboardSelection.ts";
import { canvasArrangeOf, canvasControlsOf, canvasTopControlsOf } from "/src/canvas/canvas-access.ts";
import { layerRows, locateNode } from "/src/canvas/scene-api.ts";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
const runAct = async (fn) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => { fn(); });
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
};
const mode = new URL(location.href).searchParams.get("mode") ?? "editor";
const configs = {
  editor: { access: "edit", readOnly: false, allowEdits: true, oldVersion: false, locked: false, role: "owner" },
  lockedEditor: { access: "edit", readOnly: false, allowEdits: true, oldVersion: false, locked: true, role: "owner" },
  reader: { access: "view", readOnly: true, allowEdits: false, oldVersion: false, locked: false, role: "reader" },
  commenter: { access: "comment", readOnly: true, allowEdits: false, oldVersion: false, locked: false, role: "commenter" },
  oldVersion: { access: "view", readOnly: true, allowEdits: false, oldVersion: true, locked: false, role: "owner" },
};
const config = configs[mode] ?? configs.editor;
const calls = { updates: 0, commits: 0, edits: 0, lockedAttempts: 0, pans: 0, current: 0, selects: [] };
const frameBase = {
  id: "frame-1",
  name: "Frame",
  x: 0,
  y: 0,
  w: 320,
  h: 240,
  page: "page-1",
  nodes: [
    { id: "rect-1", type: "rect", x: 10, y: 10, w: 60, h: 40, fill: "#ff0000", radius: 2 },
    { id: "rect-2", type: "rect", x: 90, y: 10, w: 60, h: 40, fill: "#00ff00", radius: 6 },
    { id: "text-1", type: "text", x: 10, y: 70, w: 120, h: 30, text: "Hello" },
    { id: "note-1", type: "text", x: 150, y: 70, w: 120, h: 30, text: "Note text", annotation: { kind: "note" } },
    { id: "image-1", type: "image", x: 10, y: 110, w: 80, h: 50, assetId: "asset-1234567890" },
    { id: "path-1", type: "path", x: 110, y: 110, w: 80, h: 50, d: "M0 0L10 10", stroke: "#123456", strokeWidth: 3 },
  ],
};
const looseNodes = [
  { id: "loose-rect", type: "rect", x: 40, y: 280, w: 60, h: 40, fill: "#3366ff" },
  { id: "loose-note", type: "text", x: 140, y: 280, w: 120, h: 40, text: "Loose note", annotation: { kind: "note" } },
];
function App() {
  const stage = useRef(null);
  const panelRef = useRef(null);
  const spaceHeld = useRef(false);
  const [scene, setScene] = useState(() => ({
    formatVersion: 2,
    pages: [
      { id: "page-1", name: "Page 1" },
      { id: "page-2", name: "Page 2" },
    ],
    frames: [{ ...frameBase, locked: config.locked }],
    nodes: looseNodes,
  }));
  const [selected, setSelected] = useState([]);
  const [artboardSelected, setArtboardSelected] = useState(null);
  const [activeFrame, setActiveFrame] = useState("frame-1");
  const [marquee, setMarquee] = useState(null);
  const [interaction, setInteraction] = useState(null);
  const [propertyEdits] = useState(createPropertyEdits);
  const frame = scene.frames.find((entry) => entry.id === activeFrame) ?? scene.frames[0] ?? null;
  const visibleNotes = scene.nodes ?? [];
  const layout = useMemo(() => surfaceLayout(scene.frames, visibleNotes), [scene, visibleNotes]);
  const placementOf = (id) => {
    const placement = layout.placements.find((entry) => entry.frameId === id);
    return placement === undefined ? { x: 0, y: 0 } : { x: placement.x, y: placement.y };
  };
  const interior = useInteriorSession({
    interiorKey: null,
    frame,
    artboardView: { frameId: frame === null ? null : frame.id, pageId: "page-1" },
    interaction,
    writesSettled: true,
  });
  const controls = canvasControlsOf({ access: config.access, readOnly: config.readOnly });
  const topControls = canvasTopControlsOf({
    role: config.role,
    agentWorking: false,
    comparing: false,
    oldVersion: config.oldVersion,
    frames: scene.frames.length,
    looseNodes: visibleNotes.length,
    playable: false,
    anchorable: true,
  });
  const sceneWrites = topControls.edit.kind === "enabled" && !controls.editLocked;
  const arrange = canvasArrangeOf(topControls.arrange, controls.editLocked);
  const showFrame = (id) => setActiveFrame(id);
  const selectArtboard = useArtboardSelection({
    showFrame,
    clearInteriorSelection: interior.clearInteriorSelection,
    stopInteriorText: interior.stopInteriorText,
    setArtboardSelected,
    setInteraction,
  });
  const isSelected = (id) => selected.includes(id);
  const toggle = (id) =>
    setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const selectedNode = selected.length === 1 ? (locateNode(scene, selected[0] ?? "")?.node ?? null) : null;
  const update = () => {
    calls.updates += 1;
  };
  const commitEdit = () => {
    calls.commits += 1;
  };
  const endTextEdit = () => {};
  const onLockedAttempt = () => {
    calls.lockedAttempts += 1;
  };
  const freezeView = () => {};
  const startPan = () => {
    calls.pans += 1;
  };
  const gestures = useStageGestures({
    stage,
    scale: 1,
    placementOf,
    view: { x: 0, y: 0 },
    layout,
    visibleNotes,
    frame,
    readOnly: config.readOnly,
    allowEdits: config.allowEdits,
    sceneWrites,
    endTextEdit,
    isSelected,
    selected,
    setSelected,
    session: { current: null },
    scene,
    update,
    commitEdit,
    spaceHeld,
    startPan,
    panDrag: { current: null },
    onPanMove: () => {},
    endPan: () => {},
    setMarquee,
    setArtboardSelected,
    artboardSelected,
    selectArtboard,
    interaction,
    setInteraction,
    showFrame,
    freezeView,
    interior,
    onLockedAttempt,
  });
  const { layerRow, nodeMarkup } = useNodeRenderers({
    scene,
    isSelected,
    toggle,
    setSelected,
    selectedNode,
    gestures,
    controls,
    layerDrag: false,
    sceneWrites,
    update,
    session: { current: null },
    trackTextEdit: () => {},
    endTextEdit,
    onLockedAttempt,
  });
  const target = propertiesTargetOf({
    scene,
    frames: scene.frames,
    notes: visibleNotes,
    selected,
    element: null,
    elementRead: "ready",
    artboardSelected,
    snapshot: null,
    artboardName: null,
  });
  const inspectorNodes = selected.flatMap((id) => {
    const located = locateNode(scene, id);
    return located === null ? [] : [located.node];
  });
  const selection = inspectorNodes.length > 0
    ? { kind: "nodes", nodes: inspectorNodes }
    : target.kind === "artboard"
      ? { kind: "artboard", frame: target.frame }
      : { kind: "none" };
  const lockedFrame = scene.frames.find((entry) =>
    entry.locked === true &&
    (artboardSelected === entry.id || selected.some((id) => frameNodesOf(entry).some((node) => node.id === id))),
  ) ?? null;
  const inspectorLocked = lockedFrame !== null;
  const editScene = (next) => {
    calls.edits += 1;
    setScene(next);
  };
  const commandFrame = target.kind === "artboard" ? target.frame : lockedFrame;
  const commands = useArtboardCommands({
    frame: commandFrame,
    access: config.access,
    oldVersion: config.oldVersion,
    editLocked: controls.editLocked,
    pages: scene.pages ?? [],
    pageId: commandFrame?.page ?? "page-1",
    revisionId: null,
    previews: {},
    previewKey: null,
    activeArtboardId: null,
    snapshotReady: false,
    exportState: { pending: false, notice: null, error: null },
    onToggleLock: (frameId) => {
      const current = scene.frames.find((entry) => entry.id === frameId);
      if (current === undefined) return;
      editScene({
        ...scene,
        frames: scene.frames.map((entry) => (entry.id === frameId ? { ...entry, locked: entry.locked !== true } : entry)),
      });
    },
    onMoveToPage: () => {},
    onExport: () => {},
  });
  const layerRowList = layerRows({ nodes: frame === null ? [] : frameNodesOf(frame) });
  const looseRowList = layerRows({ nodes: visibleNotes });
  globalThis.__inspectHarness = {
    state: () => ({
      selected: selected.slice(),
      artboardSelected,
      activeFrame,
      locked: scene.frames[0]?.locked === true,
      updates: calls.updates,
      commits: calls.commits,
      edits: calls.edits,
      lockedAttempts: calls.lockedAttempts,
      pans: calls.pans,
      current: calls.current,
      selects: calls.selects.slice(),
    }),
    setFrameLocked: (locked) =>
      runAct(() =>
        setScene((current) => ({
          ...current,
          frames: current.frames.map((entry) => (entry.id === "frame-1" ? { ...entry, locked } : entry)),
        })),
      ),
    setSpaceHeld: (held) => {
      spaceHeld.current = held;
    },
    clear: () =>
      runAct(() => {
        setSelected([]);
        setArtboardSelected(null);
      }),
    resetCalls: () => {
      calls.updates = 0;
      calls.commits = 0;
      calls.edits = 0;
      calls.lockedAttempts = 0;
      calls.pans = 0;
      calls.current = 0;
      calls.selects.splice(0);
    },
  };
  return createElement(
    ScenePinsSuppressed,
    null,
    createElement(
      TooltipProvider,
      null,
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
        frames: scene.frames,
        placementOf,
        frame,
        artboardSelected,
        interaction,
        readOnly: config.readOnly,
        writeReason: null,
        onPresent: () => {},
        toggleInteraction: () => {},
        selectArtboard,
        nodeMarkup,
        artifactId: "artifact-1",
        visibleNotes,
        interior,
        gestures,
        edits: undefined,
        systemSignature: "",
        publishedArtboards: false,
        publishedRevision: null,
        agent: null,
      }),
      createElement(
        "div",
        { id: "layers-host" },
        createElement(LayersPanel, {
          layerDrag: false,
          layerRowList,
          looseRowList,
          layerRow,
          artboard:
            frame === null
              ? null
              : {
                  id: frame.id,
                  name: frame.name,
                  selected: artboardSelected === frame.id,
                  onSelect: () => selectArtboard(frame.id),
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
        "div",
        { id: "inspector-host" },
        createElement(
          PropertyEditsProvider,
          { value: propertyEdits },
          createElement(
            PropertiesPanel,
            { target, panelRef, onClose: () => {}, onLeave: () => {} },
            createElement(InspectorPanel, {
              selection,
              scene,
              access: config.access,
              oldVersion: config.oldVersion,
              locked: inspectorLocked,
              load: { status: "ready" },
              commands,
              arrange,
              editScene,
              liveScene: () => scene,
              onGoToCurrentVersion: () => {
                calls.current += 1;
              },
              onTryAgain: () => {},
              onSelectArtboard: () => {},
              onPlay: () => {},
              onBringToFront: () => {},
              onSendToBack: () => {},
              onDelete: () => {},
              interior,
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

const harnessOf = () => {
  if (sharedHarness !== null) return sharedHarness;
  sharedHarness = (async () => {
    const harnessPlugin: Plugin = {
      name: "canvas-comment-harness",
      resolveId(id) {
        if (id === "/__canvas_harness__.ts") return "\0canvas-harness.ts";
        if (id === "/__canvas_card_harness__.ts") return "\0card-harness.ts";
        if (id === "/__canvas_reading_harness__.ts") return "\0reading-harness.ts";
        if (id === "/__canvas_stage_harness__.ts") return "\0stage-harness.ts";
        if (id === "/__canvas_inspect_harness__.ts") return "\0inspect-harness.ts";
        if (id === "/__canvas_style_harness__.ts") return "\0style-harness.ts";
        if (id === "/__menu_harness__.ts") return "\0menu-harness.ts";
        if (id === "/__canvas_inspector_harness__.ts") return "\0inspector-panel-harness.ts";
        if (id === "/__artboard_pick_helper__.ts") return "\0artboard-pick-helper.ts";
        if (id === "@tanstack/react-router") return "\0react-router-stub.ts";
        return null;
      },
      load(id) {
        if (id === "\0canvas-harness.ts") return HARNESS_SOURCE;
        if (id === "\0card-harness.ts") return CARD_HARNESS_SOURCE;
        if (id === "\0reading-harness.ts") return READING_HARNESS_SOURCE;
        if (id === "\0stage-harness.ts") return STAGE_HARNESS_SOURCE;
        if (id === "\0inspect-harness.ts") return NATIVE_INSPECT_HARNESS_SOURCE;
        if (id === "\0style-harness.ts") return STYLE_HARNESS_SOURCE;
        if (id === "\0menu-harness.ts") return MENU_HARNESS_SOURCE;
        if (id === "\0inspector-panel-harness.ts") return INSPECTOR_PANEL_HARNESS_SOURCE;
        if (id === "\0artboard-pick-helper.ts") {
          return [
            "const pickBodyOf = async (input) => {",
            '  const response = await fetch("/__artboard_pick_body__", {',
            '    method: "POST",',
            '    headers: { "content-type": "application/json" },',
            "    body: JSON.stringify(input),",
            "  });",
            "  return await response.json();",
            "};",
            "export { pickBodyOf };",
          ].join("\n");
        }
        if (id === "\0react-router-stub.ts") return "export const useNavigate = () => () => Promise.resolve();";
        return null;
      },
      configureServer(server) {
        const gatedImages: import("node:http").ServerResponse[] = [];
        server.middlewares.use((req, res, next) => {
          const requestUrl = req.url ?? "";
          const pathname = requestUrl.split("?")[0] ?? "";
          if (pathname === "/__artboard_pick_body__") {
            let raw = "";
            req.on("data", (chunk: string | Uint8Array) => {
              raw += String(chunk);
            });
            req.on("end", () => {
              const input = JSON.parse(raw) as Parameters<typeof pickBodyOf>[0];
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(pickBodyOf(input)));
            });
            return;
          }
          if (pathname === "/__slow_image__") {
            setTimeout(() => {
              res.setHeader("content-type", "image/gif");
              res.end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"));
            }, 1500);
            return;
          }
          if (pathname === "/__gate_image__") {
            gatedImages.push(res);
            return;
          }
          if (pathname === "/__release_gate__") {
            for (const pending of gatedImages.splice(0)) {
              pending.setHeader("content-type", "image/gif");
              pending.end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"));
            }
            res.setHeader("content-type", "text/plain");
            res.end("ok");
            return;
          }
          if (
            pathname !== "/__canvas_comment_harness__" &&
            pathname !== "/__canvas_card_harness__" &&
            pathname !== "/__canvas_reading_harness__" &&
            pathname !== "/__canvas_stage_harness__" &&
            pathname !== "/__canvas_inspect_harness__" &&
            pathname !== "/__canvas_style_harness__" &&
            pathname !== "/__menu_harness__" &&
            pathname !== "/__canvas_inspector_harness__"
          )
            return next();
          res.setHeader("content-type", "text/html");
          const card = pathname === "/__canvas_card_harness__";
          const reading = pathname === "/__canvas_reading_harness__";
          const stageHarness = pathname === "/__canvas_stage_harness__";
          const inspectHarness = pathname === "/__canvas_inspect_harness__";
          const styleHarness = pathname === "/__canvas_style_harness__";
          const menuHarness = pathname === "/__menu_harness__";
          const inspectorHarness = pathname === "/__canvas_inspector_harness__";
          const style = reading
            ? "html,body,#root{height:100%;margin:0;padding:0}.canvas-stage{position:absolute;inset:0}.canvas-frame{position:absolute}.canvas-surface{position:absolute;top:0;left:0;transform-origin:0 0}.canvas-artboard{position:relative;display:block;width:100%;height:100%}.canvas-artboard-header{position:absolute;bottom:100%;left:0;display:flex}.canvas-artboard-actions{display:flex}.canvas-artboard-preview{display:block;border:0}.scene-comment-catcher,.canvas-comments-catcher{position:absolute;inset:0;display:block}"
            : stageHarness
              ? "html,body,#root{height:100%;margin:0;padding:0}.canvas-stage{position:absolute;left:20px;top:60px;width:1400px;height:800px}.canvas-frame{position:absolute}.canvas-surface{position:absolute;top:0;left:0;transform-origin:0 0}.canvas-artboard{position:relative;display:block;width:100%;height:100%;pointer-events:none}.canvas-artboard-preview{display:block;border:0;pointer-events:none}.canvas-artboard-header{position:absolute;bottom:100%;left:0;display:flex;pointer-events:auto}.canvas-artboard-actions{display:flex}.canvas-comment-dock{position:absolute;z-index:11;width:270px}.canvas-comments{position:absolute;pointer-events:none}.canvas-comment-dock textarea{width:100%;height:60px;box-sizing:border-box}"
              : inspectHarness
                ? "html,body{margin:0;padding:0}.canvas-stage{position:fixed;left:0;top:0;width:700px;height:620px;overflow:hidden;touch-action:none;user-select:none;background:#fff}.canvas-surface{position:absolute;top:0;left:0;transform-origin:0 0}.canvas-frame{position:absolute;top:0;left:0;background:#fafafa}.canvas-node{position:absolute;box-sizing:border-box}.canvas-frame:not(.canvas-frame-active) .canvas-node{pointer-events:none}.canvas-node-selected{outline:1px solid #2563eb}#layers-host{position:fixed;left:700px;top:0;width:200px;height:620px;overflow:auto;background:#fff}#inspector-host{position:fixed;left:900px;top:0;width:300px;height:620px;overflow:auto;background:#fff}"
                : styleHarness || inspectorHarness || menuHarness
                  ? "html,body{margin:0;padding:0}"
                  : "html,body{margin:0;padding:0}.canvas-surface{position:absolute}.canvas-comments{position:absolute}.scene-comment-catcher,.canvas-comments-catcher{position:absolute;inset:0;display:block}.scene-comment-marker{position:absolute}.canvas-artboard{position:relative;width:400px;height:300px}.canvas-artboard-preview{display:block;width:400px;height:300px;border:0}";
          const script = card
            ? "/__canvas_card_harness__.ts"
            : reading
              ? "/__canvas_reading_harness__.ts"
              : stageHarness
                ? "/__canvas_stage_harness__.ts"
                : inspectHarness
                  ? "/__canvas_inspect_harness__.ts"
                  : styleHarness
                    ? "/__canvas_style_harness__.ts"
                    : inspectorHarness
                      ? "/__canvas_inspector_harness__.ts"
                      : menuHarness
                        ? "/__menu_harness__.ts"
                        : "/__canvas_harness__.ts";
          const html =
            "<!doctype html><html><head><style>" +
            style +
            '</style></head><body><div id="root"></div><script type="module" src="' +
            script +
            '"></script></body></html>';
          void server.transformIndexHtml(requestUrl, html).then((transformed) => res.end(transformed));
        });
      },
    };
    const server = await createServer({
      configFile,
      plugins: [harnessPlugin],
      cacheDir: HARNESS_CACHE_DIR,
      server: { host: "127.0.0.1", port: 0, strictPort: false },
      logLevel: "silent",
    });
    try {
      await server.listen();
      const browser = await chromium.launch();
      return { browser, server };
    } catch (error) {
      await server.close();
      throw error;
    }
  })();
  return sharedHarness;
};

const openHarness = async (run: (page: HarnessPage) => Promise<void>, query = "") => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_comment_harness__${query}`);
    await page.locator(".node-frame .scene-comment-catcher").waitFor({ timeout: 90_000 });
    await run(page);
  } finally {
    await page.close();
  }
};

const openCardHarness = async (run: (page: HarnessPage) => Promise<void>) => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_card_harness__`);
    await page.locator("#outside").waitFor({ timeout: 90_000 });
    await until(
      () => page.evaluate(() => typeof (globalThis as unknown as { __cardApi?: unknown }).__cardApi === "object"),
      (ready) => ready,
      "the card harness mounts",
    );
    await run(page);
  } finally {
    await page.close();
  }
};

const openDeckHarness = async (run: (page: HarnessPage) => Promise<void>) => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_card_harness__?deck=1&hold=1`);
    await page.locator("#outside").waitFor({ timeout: 90_000 });
    await until(
      () => page.evaluate(() => typeof (globalThis as unknown as { __cardApi?: unknown }).__cardApi === "object"),
      (ready) => ready,
      "the deck harness mounts",
    );
    await run(page);
  } finally {
    await page.close();
  }
};

const installExportProbe = (page: HarnessPage) =>
  page.evaluate(() => {
    const host = globalThis as unknown as {
      __exportProbe?: boolean;
      __exportSvgs?: string[];
      __exportSaves?: string[];
      HTMLImageElement: { prototype: Record<string, unknown> };
      HTMLAnchorElement: { prototype: { click: () => void } };
    };
    if (host.__exportProbe === true) return;
    host.__exportProbe = true;
    host.__exportSvgs = [];
    host.__exportSaves = [];
    const descriptor = Object.getOwnPropertyDescriptor(host.HTMLImageElement.prototype, "src");
    if (descriptor !== undefined && descriptor.set !== undefined && descriptor.get !== undefined) {
      const set = descriptor.set;
      const get = descriptor.get;
      Object.defineProperty(host.HTMLImageElement.prototype, "src", {
        configurable: true,
        get,
        set(this: unknown, value: string) {
          if (typeof value === "string" && value.startsWith("data:image/svg+xml") && value.includes("foreignObject")) {
            host.__exportSvgs?.push(decodeURIComponent(value.slice(value.indexOf(",") + 1)));
          }
          set.call(this, value);
        },
      });
    }
    const originalClick = host.HTMLAnchorElement.prototype.click;
    host.HTMLAnchorElement.prototype.click = function (this: { download?: string }) {
      if (typeof this.download === "string" && this.download !== "") host.__exportSaves?.push(this.download);
      originalClick.call(this);
    };
  });

const exportProbeState = (page: HarnessPage) =>
  page.evaluate(() => {
    const host = globalThis as unknown as { __exportSvgs?: string[]; __exportSaves?: string[] };
    return { svgs: host.__exportSvgs ?? [], saves: host.__exportSaves ?? [] };
  });

const openReadingHarness = async (run: (page: HarnessPage) => Promise<void>, query = "") => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_reading_harness__${query}`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator(".canvas-frame [aria-label^='Select ']").first().waitFor({ timeout: 90_000 });
    await run(page);
  } finally {
    await page.close();
  }
};

const openStageHarness = async (run: (page: HarnessPage) => Promise<void>) => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_stage_harness__`);
    await page.locator(".canvas-frame[data-frame-id='board-1']").waitFor({ timeout: 90_000 });
    await until(
      () => page.evaluate(() => typeof (globalThis as unknown as { __stageApi?: unknown }).__stageApi === "object"),
      (ready) => ready,
      "the stage harness mounts",
    );
    await run(page);
  } finally {
    await page.close();
  }
};

const openInspectHarness = async (
  run: (page: HarnessPage) => Promise<void>,
  options: { readonly mode?: string; readonly touch?: boolean } = {},
) => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage(options.touch === true ? { hasTouch: true } : undefined);
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_inspect_harness__?mode=${options.mode ?? "editor"}`);
    await page.locator(".canvas-frame[data-frame-id='frame-1']").waitFor({ timeout: 90_000 });
    await until(
      () =>
        page.evaluate(
          () => typeof (globalThis as unknown as { __inspectHarness?: unknown }).__inspectHarness === "object",
        ),
      (ready) => ready,
      "the inspect harness mounts",
    );
    await run(page);
  } finally {
    await page.close();
  }
};

const openStyleHarness = async (run: (page: HarnessPage) => Promise<void>) => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_style_harness__`);
    await page.locator("#zoomed-frame .canvas-artboard-header").waitFor({ timeout: 90_000 });
    await run(page);
  } finally {
    await page.close();
  }
};

const openInspectorPanelHarness = async (
  run: (page: HarnessPage) => Promise<void>,
  viewport: { readonly width: number; readonly height: number } = { width: 390, height: 1600 },
) => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  await page.setViewportSize(viewport);
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_inspector_harness__`);
    await page.locator("[data-artifact-frame] section[aria-label='Properties']").waitFor({ timeout: 90_000 });
    await until(
      () =>
        page.evaluate(
          () => typeof (globalThis as unknown as { __inspectorPanelApi?: unknown }).__inspectorPanelApi === "object",
        ),
      (ready) => ready,
      "the inspector harness mounts",
    );
    await run(page);
  } finally {
    await page.close();
  }
};

const selectInspectorElement = async (page: HarnessPage) => {
  await page.evaluate(() =>
    (
      globalThis as unknown as { __inspectorPanelApi: { selectElement: () => Promise<void> } }
    ).__inspectorPanelApi.selectElement(),
  );
  await page.locator('section[aria-label="Properties"] [data-inspector-section="appearance"]').waitFor({
    timeout: 10_000,
  });
};

const openAllAppearanceRows = async (page: HarnessPage) => {
  await page.getByRole("button", { name: "Edit each corner" }).click();
  await page.getByRole("button", { name: "Border details" }).click();
  await page.getByRole("button", { name: "Shadow details" }).click();
};

const evaluateScript = <T>(page: HarnessPage, script: string): Promise<T> =>
  (page.evaluate as unknown as (expression: string) => Promise<T>)(script);

type PanelLayout = {
  readonly panel: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly width: number;
    readonly height: number;
  };
  readonly headerBottom: number;
  readonly firstSectionTop: number;
  readonly bodyScrollWidth: number;
  readonly bodyClientWidth: number;
  readonly gridWidth: number;
  readonly border: CompoundLayout | null;
  readonly radius: CompoundLayout | null;
  readonly shadow: CompoundLayout | null;
  readonly pairs: {
    readonly width: number | null;
    readonly height: number | null;
    readonly top: number | null;
    readonly right: number | null;
  };
  readonly outOfBounds: readonly string[];
  readonly overlaps: readonly string[];
  readonly cutInputs: readonly string[];
};

type CompoundLayout = {
  readonly width: number;
  readonly right: number;
  readonly left: number;
  readonly innerWidth: number | null;
  readonly innerLeft: number | null;
  readonly innerRight: number | null;
  readonly firstTop: number | null;
  readonly secondTop: number | null;
  readonly firstLeft: number | null;
  readonly secondLeft: number | null;
  readonly cornerLabels: readonly string[];
  readonly cornerLabelRects: readonly ({ readonly width: number; readonly height: number } | null)[];
};

const panelLayoutOf = (page: HarnessPage) =>
  evaluateScript<PanelLayout>(
    page,
    String.raw`(() => {
      const boxOf = (rect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height });
      const panel = document.querySelector("section[aria-label='Properties']");
      if (panel === null) throw new Error("Properties panel is missing");
      const panelRect = panel.getBoundingClientRect();
      const header = panel.firstElementChild;
      const firstSection = panel.querySelector("[data-inspector-section]");
      if (header === null || firstSection === null) throw new Error("Properties header or section is missing");
      const body = panel.lastElementChild;
      if (body !== null) body.scrollTop = 0;
      const grid = panel.querySelector(".inspector-property-grid");
      if (grid === null) throw new Error("property grid is missing");
      const gridRect = grid.getBoundingClientRect();
      const rows = Array.from(panel.querySelectorAll("[data-inspector-row]"));
      const rowByLabel = (label) =>
        rows.find((row) => row.querySelector(":scope > div:first-child > span:first-child")?.textContent?.trim() === label) ?? null;
      const compoundOf = (label) => {
        const row = rowByLabel(label);
        if (row === null) return null;
        const rect = row.getBoundingClientRect();
        const inner = row.querySelector(".inspector-property-grid");
        const innerRows = inner === null ? [] : Array.from(inner.querySelectorAll("[data-inspector-row]"));
        const first = innerRows[0]?.getBoundingClientRect() ?? null;
        const second = innerRows[1]?.getBoundingClientRect() ?? null;
        return {
          width: rect.width,
          right: rect.right,
          left: rect.left,
          innerWidth: inner?.getBoundingClientRect().width ?? null,
          innerLeft: inner?.getBoundingClientRect().left ?? null,
          innerRight: inner?.getBoundingClientRect().right ?? null,
          firstTop: first?.top ?? null,
          secondTop: second?.top ?? null,
          firstLeft: first?.left ?? null,
          secondLeft: second?.left ?? null,
          cornerLabels: innerRows.map((entry) => entry.querySelector(":scope > div:first-child > span:first-child")?.textContent?.trim() ?? ""),
          cornerLabelRects: innerRows.map((entry) => {
            const label = entry.querySelector(":scope > div:first-child > span:first-child");
            if (label === null) return null;
            const labelRect = label.getBoundingClientRect();
            return { width: labelRect.width, height: labelRect.height };
          }),
        };
      };
      const inputBox = (label) => {
        const input = panel.querySelector('input[aria-label="' + label + '"]');
        if (input === null) return null;
        return boxOf(input.getBoundingClientRect());
      };
      const outOfBounds = [];
      for (const element of Array.from(panel.querySelectorAll("*"))) {
        if (!(element instanceof HTMLElement) || element.closest(".sr-only") !== null) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const label = element.getAttribute("aria-label") ?? element.textContent?.slice(0, 24) ?? element.tagName;
        if (rect.left < panelRect.left - 0.5 || rect.right > panelRect.right + 0.5)
          outOfBounds.push(label + ": " + rect.left + "-" + rect.right + " outside " + panelRect.left + "-" + panelRect.right);
      }
      const textRects = [];
      const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = node.textContent?.trim() ?? "";
        if (text === "") continue;
        const parent = node.parentElement;
        if (parent === null || parent.closest(".sr-only") !== null) continue;
        const style = getComputedStyle(parent);
        if (style.visibility === "hidden" || style.display === "none") continue;
        if (parent.closest("option") !== null) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        textRects.push({ text, box: boxOf(rect) });
      }
      const overlaps = [];
      for (let first = 0; first < textRects.length; first += 1) {
        const a = textRects[first];
        for (let second = first + 1; second < textRects.length; second += 1) {
          const b = textRects[second];
          const overlapX = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
          const overlapY = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
          if (overlapX > 1 && overlapY > 1)
            overlaps.push(a.text + " overlaps " + b.text + " (" + overlapX.toFixed(1) + "x" + overlapY.toFixed(1) + ")");
        }
      }
      const cutInputs = [];
      for (const input of Array.from(panel.querySelectorAll("input"))) {
        if (input.scrollWidth > input.clientWidth + 1)
          cutInputs.push((input.getAttribute("aria-label") ?? "input") + ": " + input.scrollWidth + " > " + input.clientWidth);
      }
      return {
        panel: boxOf(panelRect),
        headerBottom: header.getBoundingClientRect().bottom,
        firstSectionTop: firstSection.getBoundingClientRect().top,
        bodyScrollWidth: body?.scrollWidth ?? 0,
        bodyClientWidth: body?.clientWidth ?? 0,
        gridWidth: gridRect.width,
        border: compoundOf("Border"),
        radius: compoundOf("Radius"),
        shadow: compoundOf("Shadow"),
        pairs: {
          width: inputBox("W")?.top ?? null,
          height: inputBox("H")?.top ?? null,
          top: inputBox("Top")?.top ?? null,
          right: inputBox("Right")?.top ?? null,
        },
        outOfBounds,
        overlaps,
        cutInputs,
      };
    })()`,
  );

const dockField = '.canvas-comment-dock textarea[aria-label="Comment"]';

const catcherBox = (page: HarnessPage, selector: string) =>
  page.evaluate((query: string) => {
    const element = (
      globalThis as unknown as {
        document: {
          querySelector: (
            query: string,
          ) => { getBoundingClientRect: () => { left: number; top: number; width: number; height: number } } | null;
        };
      }
    ).document.querySelector(query);
    if (element === null) throw new Error("missing catcher");
    return element.getBoundingClientRect();
  }, selector);

const dockBox = (page: HarnessPage) =>
  page.evaluate(() => {
    const element = (
      globalThis as unknown as {
        document: {
          querySelector: (
            query: string,
          ) => { getBoundingClientRect: () => { left: number; top: number; width: number; height: number } } | null;
        };
      }
    ).document.querySelector(".canvas-comment-dock");
    if (element === null) throw new Error("missing dock");
    return element.getBoundingClientRect();
  });

const until = async <T>(read: () => Promise<T>, done: (value: T) => boolean, message: string): Promise<T> => {
  const started = Date.now();
  let last = await read();
  while (!done(last)) {
    if (Date.now() - started > 10_000) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 20));
    last = await read();
  }
  return last;
};

const openMenuHarness = async (run: (page: HarnessPage) => Promise<void>) => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__menu_harness__`);
    await until(
      () => page.evaluate(() => typeof (globalThis as unknown as { __menuApi?: unknown }).__menuApi === "object"),
      (ready) => ready,
      "the menu harness mounts",
    );
    await run(page);
  } finally {
    await page.close();
  }
};

const testBrowser = (name: string, run: () => Promise<void>) => test(name, { skip: NO_BROWSER_REASON }, run);

testBrowser("an interior composer stays in the sibling layout and keeps its draft on another frame press", async () => {
  await openHarness(async (page) => {
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { openInterior: () => Promise<void> } }
      ).__canvasHarness.openInterior(),
    );
    await page.locator(dockField).waitFor();
    const layout = await page.evaluate(() => {
      const document = (
        globalThis as unknown as {
          document: {
            querySelector: (query: string) => {
              parentElement: {
                className: string;
                children: { length: number; [index: number]: { hasAttribute: (name: string) => boolean } };
              } | null;
              closest: (query: string) => unknown;
              getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
            } | null;
          };
        }
      ).document.querySelector(".canvas-comments");
      if (document === null) throw new Error("missing interior layer");
      const frame =
        document.parentElement !== null &&
        Array.prototype.some.call(
          document.parentElement.children,
          (child: { hasAttribute: (name: string) => boolean }) => child.hasAttribute("data-frame-id"),
        );
      const rect = document.getBoundingClientRect();
      return {
        parentClass: document.parentElement?.className ?? "",
        hasFrameSibling: frame,
        frameAncestor: document.closest("[data-frame-id]") !== null,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
    });
    assert.deepEqual(layout, {
      parentClass: "canvas-surface",
      hasFrameSibling: true,
      frameAncestor: false,
      left: 45,
      top: 50,
      width: 600,
      height: 450,
    });
    const field = page.locator(dockField);
    await field.fill("Keep this");
    const catcher = await catcherBox(page, ".node-frame .scene-comment-catcher");
    await page.mouse.click(catcher.left + 60, catcher.top + 40);
    const afterClick = await page.evaluate(() => {
      const view = globalThis as unknown as {
        document: {
          querySelector: (query: string) => { value?: unknown } | null;
          querySelectorAll: (query: string) => { length: number };
        };
        __canvasHarnessCalls: { beginDraft: number; selectArtboard: number };
        __canvasHarness: { state: () => { draft: boolean } };
      };
      const textarea = view.document.querySelector('.canvas-comment-dock textarea[aria-label="Comment"]');
      return {
        beginDraft: view.__canvasHarnessCalls.beginDraft,
        selectArtboard: view.__canvasHarnessCalls.selectArtboard,
        sceneDraft: view.__canvasHarness.state().draft,
        value: textarea === null ? null : textarea.value,
        docks: view.document.querySelectorAll(".canvas-comment-dock").length,
        catcher: view.document.querySelectorAll(".node-frame .scene-comment-catcher").length,
        notice: view.document.querySelectorAll(".scene-comment-notice").length,
        pickNotice: view.document.querySelectorAll(".pick-notice").length,
      };
    });
    assert.deepEqual(afterClick, {
      beginDraft: 0,
      selectArtboard: 0,
      sceneDraft: false,
      value: "Keep this",
      docks: 1,
      catcher: 1,
      notice: 0,
      pickNotice: 0,
    });
    const initial = await dockBox(page);
    assert.equal(Math.round(initial.left), 195);
    assert.equal(Math.round(initial.top), 118);
    await page.evaluate(() =>
      (
        globalThis as unknown as {
          __canvasHarness: { setView: (view: { tx: number; ty: number; scale: number }) => Promise<void> };
        }
      ).__canvasHarness.setView({ tx: -200, ty: -100, scale: 1.2 }),
    );
    const clamped = await until(
      () => dockBox(page),
      (box) => Math.round(box.left) === 8 && Math.round(box.top) === 8,
      "the composer clamps to the stage after pan and zoom",
    );
    assert.equal(Math.round(clamped.left), 8);
    assert.equal(Math.round(clamped.top), 8);
    await page.evaluate(() =>
      (
        globalThis as unknown as {
          __canvasHarness: { setView: (view: { tx: number; ty: number; scale: number }) => Promise<void> };
        }
      ).__canvasHarness.setView({ tx: 600, ty: 400, scale: 1 }),
    );
    await page.evaluate(() => {
      const stage = (
        globalThis as unknown as {
          document: { querySelector: (query: string) => { style: Record<string, string> } | null };
        }
      ).document.querySelector("#stage");
      if (stage === null) throw new Error("missing stage");
      stage.style.width = "500px";
      stage.style.height = "400px";
    });
    const rightBottom = await until(
      () => dockBox(page),
      (box) => box.left + box.width <= 492 && box.top + box.height <= 320,
      "the composer clamps inside the right and bottom stage edges",
    );
    assert.equal(Math.round(rightBottom.left), 222);
    assert.ok(Math.round(rightBottom.top) >= 8);
    await page.evaluate(() => {
      const stage = (
        globalThis as unknown as {
          document: { querySelector: (query: string) => { style: Record<string, string> } | null };
        }
      ).document.querySelector("#stage");
      if (stage === null) throw new Error("missing stage");
      stage.style.width = "700px";
      stage.style.height = "500px";
    });
    const resized = await until(
      () => dockBox(page),
      (box) => Math.round(box.left) === 422,
      "the composer follows a stage resize",
    );
    assert.equal(Math.round(resized.left), 422);
    assert.equal(await page.locator(dockField).inputValue(), "Keep this");
  });
});

testBrowser("surface send, discard and the mobile Comments sheet restore the comment trigger", async () => {
  await openHarness(async (page) => {
    const openInterior = () =>
      page.evaluate(() =>
        (
          globalThis as unknown as { __canvasHarness: { openInterior: () => Promise<void> } }
        ).__canvasHarness.openInterior(),
      );
    await openInterior();
    await page.locator(dockField).waitFor();
    await page.locator(dockField).fill("Keep this");
    await page.locator('.canvas-comment-dock button[aria-label="Discard"]').click();
    await until(
      () =>
        page.evaluate(
          () =>
            (
              globalThis as unknown as {
                document: { querySelectorAll: (q: string) => { length: number } };
              }
            ).document.querySelectorAll(".canvas-comment-dock").length,
        ),
      (count) => count === 0,
      "the discarded composer closes",
    );
    const focusedAfterDiscard = await page.evaluate(() => {
      const active = (
        globalThis as unknown as {
          document: { activeElement: { getAttribute?: (name: string) => string | null } | null };
        }
      ).document.activeElement;
      return active?.getAttribute?.("data-scene-comment-toggle") !== null;
    });
    assert.equal(focusedAfterDiscard, true, "discard returns focus to the comment trigger");
    const catcher = await catcherBox(page, ".node-frame .scene-comment-catcher");
    await page.mouse.click(catcher.left + 60, catcher.top + 40);
    await page.locator("[data-scene-comment-dock]").waitFor();
    const sceneDraft = await page.evaluate(() => {
      const view = globalThis as unknown as {
        __canvasHarnessCalls: { beginDraft: number };
        __canvasHarness: { state: () => { draft: boolean } };
      };
      return { beginDraft: view.__canvasHarnessCalls.beginDraft, draft: view.__canvasHarness.state().draft };
    });
    assert.deepEqual(
      sceneDraft,
      { beginDraft: 1, draft: true },
      "the same click starts a scene draft without a composer",
    );
    await page.keyboard.press("Escape");
    await until(
      () =>
        page.evaluate(
          () =>
            (
              globalThis as unknown as { document: { querySelectorAll: (q: string) => { length: number } } }
            ).document.querySelectorAll("[data-scene-comment-dock]").length,
        ),
      (count) => count === 0,
      "Escape closes the scene draft",
    );
    await openInterior();
    await page.locator(dockField).waitFor();
    await page.locator(dockField).fill("Keep this");
    await page.locator('.canvas-comment-dock button[aria-label="Send"]').click();
    await until(
      () =>
        page.evaluate(
          () =>
            (
              globalThis as unknown as {
                document: { querySelectorAll: (q: string) => { length: number } };
              }
            ).document.querySelectorAll(".canvas-comment-dock").length,
        ),
      (count) => count === 0,
      "the sent composer closes",
    );
    const focusedAfterSend = await page.evaluate(() => {
      const active = (
        globalThis as unknown as {
          document: { activeElement: { getAttribute?: (name: string) => string | null } | null };
        }
      ).document.activeElement;
      return active?.getAttribute?.("data-scene-comment-toggle") !== null;
    });
    assert.equal(focusedAfterSend, true, "a successful send returns focus to the comment trigger");
    await page.evaluate(() =>
      (
        globalThis as unknown as {
          __canvasHarness: { setNarrow: (v: boolean) => Promise<void>; setPanel: (v: string | null) => Promise<void> };
        }
      ).__canvasHarness.setNarrow(true),
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as {
          __canvasHarness: { setPanel: (v: string | null) => Promise<void> };
        }
      ).__canvasHarness.setPanel(null),
    );
    await openInterior();
    await page.locator(dockField).waitFor();
    await page.evaluate(() =>
      (
        globalThis as unknown as {
          __canvasHarness: { setPanel: (v: string | null) => Promise<void> };
        }
      ).__canvasHarness.setPanel("comments"),
    );
    await page.locator(dockField).fill("Keep this");
    await page.locator('.canvas-comment-dock button[aria-label="Discard"]').click();
    await until(
      () =>
        page.evaluate(
          () =>
            (
              globalThis as unknown as {
                document: {
                  querySelectorAll: (q: string) => { length: number };
                  activeElement: { id?: string } | null;
                };
              }
            ).document.querySelectorAll(".canvas-comment-dock").length,
        ),
      (count) => count === 0,
      "the sheet composer closes",
    );
    assert.equal(
      await page.evaluate(
        () =>
          (globalThis as unknown as { document: { activeElement: { id?: string } | null } }).document.activeElement?.id,
      ),
      "document-comments",
      "an inert trigger focuses the Comments sheet",
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as {
          __canvasHarness: { setPanel: (v: string | null) => Promise<void> };
        }
      ).__canvasHarness.setPanel(null),
    );
    assert.equal(
      await until(
        () =>
          page.evaluate(
            () =>
              (
                globalThis as unknown as {
                  document: { activeElement: { getAttribute?: (n: string) => string | null } | null };
                }
              ).document.activeElement?.getAttribute?.("data-scene-comment-toggle") !== null,
          ),
        (focused) => focused,
        "closing the sheet returns focus to the trigger",
      ),
      true,
    );
    await openInterior();
    await page.locator(dockField).waitFor();
    await page.evaluate(() =>
      (
        globalThis as unknown as {
          __canvasHarness: { setPanel: (v: string | null) => Promise<void> };
        }
      ).__canvasHarness.setPanel("comments"),
    );
    await page.locator(dockField).fill("Sheet send");
    await page.locator('.canvas-comment-dock button[aria-label="Send"]').click();
    await until(
      () =>
        page.evaluate(
          () =>
            (
              globalThis as unknown as {
                document: { querySelectorAll: (q: string) => { length: number } };
              }
            ).document.querySelectorAll(".canvas-comment-dock").length,
        ),
      (count) => count === 0,
      "the sheet send closes the composer",
    );
    assert.equal(
      await page.evaluate(
        () =>
          (globalThis as unknown as { document: { activeElement: { id?: string } | null } }).document.activeElement?.id,
      ),
      "document-comments",
      "a sheet send focuses the Comments sheet",
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as {
          __canvasHarness: { setPanel: (v: string | null) => Promise<void> };
        }
      ).__canvasHarness.setPanel(null),
    );
    assert.equal(
      await until(
        () =>
          page.evaluate(
            () =>
              (
                globalThis as unknown as {
                  document: { activeElement: { getAttribute?: (n: string) => string | null } | null };
                }
              ).document.activeElement?.getAttribute?.("data-scene-comment-toggle") !== null,
          ),
        (focused) => focused,
        "closing the sheet after a send returns focus to the trigger",
      ),
      true,
    );
  });
});

testBrowser("scene and interior composers guard each other in both directions and against a late reply", async () => {
  await openHarness(async (page) => {
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { openInterior: () => Promise<void> } }
      ).__canvasHarness.openInterior(),
    );
    await page.locator(dockField).waitFor();
    await page.locator(dockField).fill("Keep this");
    await page.evaluate(() =>
      (globalThis as unknown as { __canvasHarness: { lateDraft: () => Promise<void> } }).__canvasHarness.lateDraft(),
    );
    const withInterior = await page.evaluate(() => {
      const view = globalThis as unknown as {
        __canvasHarnessCalls: { beginDraft: number; setInteriorComposing: number };
        __canvasHarness: { state: () => { draft: boolean; interiorComposing: boolean } };
        document: {
          querySelector: (q: string) => { value?: unknown } | null;
          querySelectorAll: (q: string) => { length: number };
        };
      };
      return {
        sceneDraft: view.__canvasHarness.state().draft,
        value: view.document.querySelector('.canvas-comment-dock textarea[aria-label="Comment"]')?.value ?? null,
        docks: view.document.querySelectorAll(".canvas-comment-dock").length,
        sceneDocks: view.document.querySelectorAll("[data-scene-comment-dock]").length,
      };
    });
    assert.deepEqual(withInterior, { sceneDraft: false, value: "Keep this", docks: 1, sceneDocks: 0 });
    await page.locator('.canvas-comment-dock button[aria-label="Discard"]').click();
    await until(
      () =>
        page.evaluate(
          () =>
            (
              globalThis as unknown as { document: { querySelectorAll: (q: string) => { length: number } } }
            ).document.querySelectorAll(".canvas-comment-dock").length,
        ),
      (count) => count === 0,
      "the interior composer closes",
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { openSceneDraft: () => Promise<void> } }
      ).__canvasHarness.openSceneDraft(),
    );
    await page.locator("[data-scene-comment-dock] textarea").waitFor();
    await page.locator("[data-scene-comment-dock] textarea").fill("Scene keep");
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { openInterior: () => Promise<void> } }
      ).__canvasHarness.openInterior(),
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { tryInteriorComposing: () => Promise<void> } }
      ).__canvasHarness.tryInteriorComposing(),
    );
    const withScene = await until(
      () =>
        page.evaluate(() => {
          const view = globalThis as unknown as {
            __canvasHarness: { state: () => { draft: boolean; interiorComposing: boolean } };
            __canvasHarnessCalls: { pickPoint: unknown };
            document: {
              querySelector: (q: string) => { value?: unknown } | null;
              querySelectorAll: (q: string) => { length: number };
            };
          };
          return {
            state: view.__canvasHarness.state(),
            pickPoint: view.__canvasHarnessCalls.pickPoint,
            value: view.document.querySelector("[data-scene-comment-dock] textarea")?.value ?? null,
            docks: view.document.querySelectorAll(".canvas-comment-dock").length,
            sceneDocks: view.document.querySelectorAll("[data-scene-comment-dock]").length,
          };
        }),
      (value) => value.sceneDocks === 1,
      "the scene draft stays mounted",
    );
    assert.deepEqual(withScene.state, { draft: true, interiorComposing: false, selecting: true });
    assert.equal(withScene.pickPoint, null);
    assert.equal(withScene.value, "Scene keep");
    assert.equal(withScene.docks, 0);
    const interiorCatcher = await catcherBox(page, ".canvas-comments-catcher");
    assert.ok(interiorCatcher.width > 0);
    await page.mouse.click(interiorCatcher.left + 30, interiorCatcher.top + interiorCatcher.height - 30);
    const nodeCatcher = await catcherBox(page, ".node-frame .scene-comment-catcher");
    await page.mouse.click(nodeCatcher.left + 60, nodeCatcher.top + 40);
    const afterGuards = await page.evaluate(() => {
      const view = globalThis as unknown as {
        __canvasHarnessCalls: { beginDraft: number; pickPoint: unknown; selectArtboard: number };
        __canvasHarness: { state: () => { draft: boolean; interiorComposing: boolean } };
        document: {
          querySelector: (q: string) => { value?: unknown } | null;
          querySelectorAll: (q: string) => { length: number };
        };
      };
      return {
        calls: {
          beginDraft: view.__canvasHarnessCalls.beginDraft,
          pickPoint: view.__canvasHarnessCalls.pickPoint,
          selectArtboard: view.__canvasHarnessCalls.selectArtboard,
        },
        state: view.__canvasHarness.state(),
        value: view.document.querySelector("[data-scene-comment-dock] textarea")?.value ?? null,
        docks: view.document.querySelectorAll(".canvas-comment-dock").length,
        sceneDocks: view.document.querySelectorAll("[data-scene-comment-dock]").length,
      };
    });
    assert.deepEqual(afterGuards, {
      calls: { beginDraft: 2, pickPoint: null, selectArtboard: 0 },
      state: { draft: true, interiorComposing: false, selecting: true },
      value: "Scene keep",
      docks: 0,
      sceneDocks: 1,
    });
  });
});

test("the loading frame uses the same bar and frame with a title, role and three skeletons", () => {
  const queryClient = new QueryClient();
  const markup = (role: ArtifactAccess) =>
    withProvider(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ToastProvider, null, createElement(CanvasLoading, { artifactId: "a", title: "Design", role })),
      ),
    );
  const owner = markup("owner");
  assert.match(owner, /data-artifact-frame/);
  assert.match(owner, /data-mode="normal"/);
  assert.match(owner, /aria-labelledby="editor-title"/);
  assert.match(owner, /aria-busy="true"/);
  assert.match(owner, /Loading design…/);
  assert.equal((owner.match(/canvas-loading-frame/g) ?? []).length, 3);
  assert.match(owner, /style="width:70px"/);
  assert.match(owner, /style="width:80px"/);
  assert.match(owner, /style="width:90px"/);
  assert.match(
    owner,
    /<button[^>]*aria-label="Share"[^>]*aria-disabled="true"|<button[^>]*aria-disabled="true"[^>]*aria-label="Share"/,
    "Share waits for the design, because its window would close when the design replaces this frame",
  );
  assert.match(owner, /aria-label="Back to library"/);
  assert.match(owner, />Design</);
  assert.deepEqual(
    buttonLabels(owner).filter((label) => label !== "Back to library"),
    [
      "Menu: Design",
      "Loading",
      "Version history",
      "Comments",
      "Share",
      "Play",
      "Undo",
      "Redo",
      "Select",
      "Move around",
      "Artboard",
      "Note",
      "Pencil",
      "Text",
      "Rectangle",
      "Add comment",
    ],
  );
  assert.equal(owner.includes('aria-label="Canvas zoom"'), false, "no docks while loading");
  assert.equal(owner.includes('aria-label="Pages and layers"'), false);
  const viewer = markup("reader");
  assert.deepEqual(
    buttonLabels(viewer).filter((label) => label !== "Back to library"),
    ["Menu: Design", "Loading", "Version history", "Comments", "Play", "Select", "Move around"],
  );
  assert.equal(/\sdisabled(?:\s|=|>)/.test(owner), false);
});

const cardSnapshot = (page: HarnessPage) =>
  page.evaluate(() =>
    (
      globalThis as unknown as {
        __cardApi: {
          snapshot: () => {
            ready: boolean;
            key: string | null;
            status: string;
            download: { kind: string };
            channel: boolean;
          };
        };
      }
    ).__cardApi.snapshot(),
  );

testBrowser(
  "a slow replacement disables Play, Interact and Download and uses the published preview identity",
  async () => {
    await openCardHarness(async (page) => {
      await until(
        async () => (await cardSnapshot(page)).ready,
        (ready) => ready,
        "the first preview becomes ready",
      );
      const first = await cardSnapshot(page);
      assert.equal(first.channel, true);
      await page.evaluate(() => {
        const view = globalThis as unknown as {
          __cardControl: { hold: boolean; nextHtml: string };
          __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> };
        };
        view.__cardControl.hold = true;
        view.__cardControl.nextHtml = '<!doctype html><html><body><h1 id="hero">Two</h1><p>Same copy</p></body></html>';
      });
      await page.evaluate(() =>
        (
          globalThis as unknown as { __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> } }
        ).__cardApi.set({ variant: "two" }),
      );
      const pending = await until(
        () => cardSnapshot(page),
        (snapshot) => !snapshot.ready && snapshot.status === "loading",
        "the replacement preview loads",
      );
      assert.equal(pending.channel, false, "the superseded channel is cleared while the replacement loads");
      const callsWhileWaiting = await page.evaluate(() => {
        const view = globalThis as unknown as {
          __cardCalls: {
            fetch: string[];
            beginDraft: number;
            present: number;
            interact: number;
            select: number;
            export: number;
          };
          document: { querySelector: (selector: string) => { click: () => void } | null };
        };
        view.document.querySelector('#card-header button[aria-label="Interact here"]')?.click();
        view.document.querySelector('#card-header button[aria-label="Play from here"]')?.click();
        view.document.querySelector('#card-inspector button[aria-label="Download PNG"]')?.click();
        return { ...view.__cardCalls };
      });
      assert.equal(callsWhileWaiting.fetch.length, 2);
      assert.equal(callsWhileWaiting.interact, 0);
      assert.equal(callsWhileWaiting.present, 0);
      assert.equal(callsWhileWaiting.export, 0);
      await page.evaluate(() => {
        const view = globalThis as unknown as {
          __cardControl: { hold: boolean; waiters: (() => void)[] };
        };
        view.__cardControl.hold = false;
        for (const release of view.__cardControl.waiters.splice(0)) release();
      });
      const replaced = await until(
        () => cardSnapshot(page),
        (snapshot) => snapshot.ready && snapshot.key !== first.key,
        "the equal-length replacement becomes ready under a new identity",
      );
      assert.notEqual(replaced.key, first.key);
      assert.equal(replaced.channel, true);
      await page.evaluate(() => {
        const view = globalThis as unknown as {
          document: { querySelector: (selector: string) => { click: () => void } | null };
        };
        view.document.querySelector('#card-header button[aria-label="Interact here"]')?.click();
        view.document.querySelector('#card-header button[aria-label="Play from here"]')?.click();
        view.document.querySelector('#card-inspector button[aria-label="Download PNG"]')?.click();
      });
      const afterReady = await page.evaluate(() => {
        const view = globalThis as unknown as {
          __cardCalls: { interact: number; present: number; export: number };
        };
        return {
          interact: view.__cardCalls.interact,
          present: view.__cardCalls.present,
          export: view.__cardCalls.export,
        };
      });
      assert.deepEqual(afterReady, { interact: 1, present: 1, export: 1 });

      await page.evaluate(() => {
        const view = globalThis as unknown as {
          __cardControl: { nextHtml: string };
          __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> };
        };
        view.__cardControl.nextHtml = '<!doctype html><html><body><h1 id="hero">One</h1><p>Same copy</p></body></html>';
      });
      await page.evaluate(() =>
        (
          globalThis as unknown as {
            __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> };
          }
        ).__cardApi.set({
          variant: "one",
          published: true,
          publishedRevision: "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70",
        }),
      );
      await until(
        () => cardSnapshot(page),
        (snapshot) => snapshot.ready,
        "the first published revision loads",
      );
      const firstPublished = await page.evaluate(() =>
        (
          globalThis as unknown as {
            __cardCalls: { fetch: string[] };
          }
        ).__cardCalls.fetch.filter((url) => url.includes("/published/frames/")),
      );
      assert.equal(
        firstPublished.some((url) => url.includes("revision=8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70")),
        true,
      );
      await page.evaluate(() =>
        (
          globalThis as unknown as { __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> } }
        ).__cardApi.set({ publishedRevision: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11" }),
      );
      await until(
        () => cardSnapshot(page),
        (snapshot) => snapshot.ready,
        "the second published revision loads",
      );
      const publishedUrls = await page.evaluate(() =>
        (
          globalThis as unknown as {
            __cardCalls: { fetch: string[] };
          }
        ).__cardCalls.fetch.filter((url) => url.includes("/published/frames/")),
      );
      assert.equal(
        publishedUrls.some((url) => url.includes("revision=0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11")),
        true,
      );
      assert.equal(
        publishedUrls.every((url) => url.includes("revision=")),
        true,
        "published previews never request the unpinned latest revision",
      );
    });
  },
);

testBrowser("live focus is opt-in for Design Interact and delayed loads never steal outside focus", async () => {
  await openCardHarness(async (page) => {
    await until(
      async () => (await cardSnapshot(page)).ready,
      (ready) => ready,
      "the first preview becomes ready",
    );
    await page.evaluate(() => {
      const view = globalThis as unknown as {
        document: { getElementById: (id: string) => { focus: () => void } | null };
      };
      view.document.getElementById("outside")?.focus();
    });
    await page.evaluate(() => {
      const view = globalThis as unknown as {
        __cardControl: { hold: boolean; nextHtml: string };
        __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> };
      };
      view.__cardControl.hold = true;
      view.__cardControl.nextHtml = '<!doctype html><html><body><h1 id="hero">Two</h1><p>Same copy</p></body></html>';
    });
    await page.evaluate(() =>
      (
        globalThis as unknown as { __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> } }
      ).__cardApi.set({ variant: "two", interactive: true, focusOnLive: false }),
    );
    await until(
      () => cardSnapshot(page),
      (snapshot) => !snapshot.ready,
      "the replacement preview loads",
    );
    await page.evaluate(() => {
      const view = globalThis as unknown as {
        document: { getElementById: (id: string) => { focus: () => void } | null };
      };
      view.document.getElementById("outside")?.focus();
    });
    await page.evaluate(() => {
      const view = globalThis as unknown as {
        __cardControl: { hold: boolean; waiters: (() => void)[] };
      };
      view.__cardControl.hold = false;
      for (const release of view.__cardControl.waiters.splice(0)) release();
    });
    await until(
      () => cardSnapshot(page),
      (snapshot) => snapshot.ready,
      "the non-Design card loads",
    );
    const nonDesignFocus = await page.evaluate(
      () =>
        (globalThis as unknown as { document: { activeElement: { id?: string; tagName?: string } | null } }).document
          .activeElement?.id,
    );
    assert.equal(nonDesignFocus, "outside", "a non-Design card never steals focus when its HTML loads");
    await page.evaluate(() =>
      (
        globalThis as unknown as { __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> } }
      ).__cardApi.set({ focusOnLive: true }),
    );
    const focusedFrame = await until(
      () =>
        page.evaluate(
          () =>
            (globalThis as unknown as { document: { activeElement: { tagName?: string } | null } }).document
              .activeElement?.tagName ?? "",
        ),
      (tag) => tag === "IFRAME",
      "Design Interact focuses the live iframe",
    );
    assert.equal(focusedFrame, "IFRAME");
  });
});

testBrowser("real HTML catcher replies expire after Escape and a frame switch", async () => {
  await openCardHarness(async (page) => {
    await until(
      async () => (await cardSnapshot(page)).ready,
      (ready) => ready,
      "the card preview becomes ready",
    );
    const catcher = await catcherBox(page, ".scene-comment-catcher");
    await page.evaluate(() =>
      (globalThis as unknown as { __cardHoldMessages: (hold: boolean) => void }).__cardHoldMessages(true),
    );
    await page.mouse.click(catcher.left + 100, catcher.top + 50);
    await until(
      () => page.evaluate(() => (globalThis as unknown as { __cardHeldMessages: () => number }).__cardHeldMessages()),
      (count) => count > 0,
      "the iframe bridge reply is queued",
    );
    await page.evaluate(() =>
      (globalThis as unknown as { __cardApi: { setSelecting: (on: boolean) => Promise<void> } }).__cardApi.setSelecting(
        false,
      ),
    );
    await page.evaluate(() => (globalThis as unknown as { __cardReleaseMessages: () => void }).__cardReleaseMessages());
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(
      await page.evaluate(
        () => (globalThis as unknown as { __cardCalls: { beginDraft: number } }).__cardCalls.beginDraft,
      ),
      0,
      "a reply after Escape never opens a draft",
    );
    await page.evaluate(() =>
      (globalThis as unknown as { __cardApi: { setSelecting: (on: boolean) => Promise<void> } }).__cardApi.setSelecting(
        true,
      ),
    );
    await page.evaluate(() =>
      (globalThis as unknown as { __cardHoldMessages: (hold: boolean) => void }).__cardHoldMessages(true),
    );
    await page.mouse.click(catcher.left + 100, catcher.top + 50);
    await until(
      () => page.evaluate(() => (globalThis as unknown as { __cardHeldMessages: () => number }).__cardHeldMessages()),
      (count) => count > 0,
      "the second bridge reply is queued",
    );
    await page.evaluate(() =>
      (globalThis as unknown as { __cardApi: { expirePicks: () => Promise<void> } }).__cardApi.expirePicks(),
    );
    await page.evaluate(() => (globalThis as unknown as { __cardReleaseMessages: () => void }).__cardReleaseMessages());
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(
      await page.evaluate(
        () => (globalThis as unknown as { __cardCalls: { beginDraft: number } }).__cardCalls.beginDraft,
      ),
      0,
      "a reply for a superseded pick session never opens a draft",
    );
    await page.evaluate(() =>
      (globalThis as unknown as { __cardHoldMessages: (hold: boolean) => void }).__cardHoldMessages(false),
    );
    await page.mouse.click(catcher.left + 100, catcher.top + 50);
    await until(
      () =>
        page.evaluate(() => (globalThis as unknown as { __cardCalls: { beginDraft: number } }).__cardCalls.beginDraft),
      (count) => count === 1,
      "a current HTML catcher reply opens the draft",
    );
  });
});

testBrowser("a queued interior pick expires when picking ends or the board changes", async () => {
  await openHarness(async (page) => {
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { setSnapshotEnabled: (on: boolean) => Promise<void> } }
      ).__canvasHarness.setSnapshotEnabled(false),
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { pickInterior: () => Promise<void> } }
      ).__canvasHarness.pickInterior(),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(
      await page.evaluate(
        () =>
          (
            globalThis as unknown as { document: { querySelectorAll: (q: string) => { length: number } } }
          ).document.querySelectorAll(".canvas-comment-dock").length,
      ),
      0,
      "a pick waits for the snapshot",
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { setSelecting: (on: boolean) => Promise<void> } }
      ).__canvasHarness.setSelecting(false),
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { setSnapshotEnabled: (on: boolean) => Promise<void> } }
      ).__canvasHarness.setSnapshotEnabled(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(
      await page.evaluate(
        () =>
          (
            globalThis as unknown as { document: { querySelectorAll: (q: string) => { length: number } } }
          ).document.querySelectorAll(".canvas-comment-dock").length,
      ),
      0,
      "a cancelled pick never opens when its snapshot arrives",
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { setSelecting: (on: boolean) => Promise<void> } }
      ).__canvasHarness.setSelecting(true),
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { setBoardId: (id: string) => Promise<void> } }
      ).__canvasHarness.setBoardId("board-2"),
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { setSnapshotEnabled: (on: boolean) => Promise<void> } }
      ).__canvasHarness.setSnapshotEnabled(false),
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { pickInterior: () => Promise<void> } }
      ).__canvasHarness.pickInterior(),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { setBoardId: (id: string) => Promise<void> } }
      ).__canvasHarness.setBoardId("board-3"),
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { setSnapshotEnabled: (on: boolean) => Promise<void> } }
      ).__canvasHarness.setSnapshotEnabled(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(
      await page.evaluate(
        () =>
          (
            globalThis as unknown as { document: { querySelectorAll: (q: string) => { length: number } } }
          ).document.querySelectorAll(".canvas-comment-dock").length,
      ),
      0,
      "a pick bound to another board never opens after the board changes",
    );
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { pickInterior: () => Promise<void> } }
      ).__canvasHarness.pickInterior(),
    );
    await page.locator(dockField).waitFor();
    assert.equal(
      await page.evaluate(
        () =>
          (
            globalThis as unknown as { document: { querySelectorAll: (q: string) => { length: number } } }
          ).document.querySelectorAll(".canvas-comment-dock").length,
      ),
      1,
    );
  });
});

testBrowser("a non-Design deck card never steals focus when its preview loads", async () => {
  await openDeckHarness(async (page) => {
    await page.evaluate(() => {
      const view = globalThis as unknown as {
        document: {
          getElementById: (id: string) => { focus: () => void } | null;
          querySelector: (selector: string) => unknown;
        };
      };
      view.document.getElementById("outside")?.focus();
      if (view.document.querySelector("#card-frame iframe") !== null)
        throw new Error("the deck preview loaded too early");
    });
    await page.evaluate(() => {
      const view = globalThis as unknown as {
        __cardControl: { hold: boolean; waiters: (() => void)[] };
      };
      view.__cardControl.hold = false;
      for (const release of view.__cardControl.waiters.splice(0)) release();
    });
    await until(
      () =>
        page.evaluate(
          () =>
            (
              globalThis as unknown as {
                document: { querySelector: (selector: string) => unknown };
              }
            ).document.querySelector("#card-frame iframe") !== null,
        ),
      (mounted) => mounted,
      "the deck preview mounts",
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    const active = await page.evaluate(
      () =>
        (
          globalThis as unknown as {
            document: { activeElement: { id?: string; tagName?: string } | null };
          }
        ).document.activeElement?.id ?? "",
    );
    assert.equal(active, "outside", "a non-Design card leaves the person's focus alone when its HTML loads");
  });
});

testBrowser("the export fragment strips scripts and event handlers while keeping styles and markup", async () => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_style_harness__`, { waitUntil: "domcontentloaded" });
    const fragment = await page.evaluate(async () => {
      const modulePath = "/src/canvas/artboard-export-png.ts";
      const loaded = await import(modulePath);
      const fragmentOf = loaded.artboardExportFragmentOf as (
        html: string,
      ) => { readonly css: string; readonly body: string } | null;
      return fragmentOf(
        '<!doctype html><html><head><meta charset="utf-8"><style>h1{color:#111}</style></head><body><h1 id="hero" onclick="boom()">Hi</h1><a href="/x" onmouseover="boom()">Link</a><script data-artiflow-selection="artiflow-comments">window.__bridge = true;</script></body></html>',
      );
    });
    assert.ok(fragment !== null);
    assert.equal(fragment.body.includes("script"), false, "the fragment drops scripts");
    assert.equal(fragment.body.includes("__bridge"), false, "the selection bridge never reaches the SVG");
    assert.equal(fragment.body.includes("onclick"), false, "inline handlers are stripped");
    assert.equal(fragment.body.includes("onmouseover"), false);
    assert.match(fragment.body, /<h1 id="hero">Hi<\/h1>/);
    assert.match(fragment.body, /<a href="\/x">Link<\/a>/);
    assert.equal(fragment.css, "h1{color:#111}");
  } finally {
    await page.close();
  }
});

testBrowser(
  "the reading workspace pins preview and export to the displayed revision of an unpinned viewer",
  async () => {
    await openReadingHarness(async (page) => {
      await page.evaluate(() =>
        (
          globalThis as unknown as {
            document: { querySelector: (selector: string) => { click: () => void } | null };
          }
        ).document
          .querySelector(".canvas-frame [aria-label^='Select ']")
          ?.click(),
      );
      await page
        .getByRole("toolbar", { name: "Properties" })
        .getByRole("button", { name: "Properties", exact: true })
        .click();
      const ready = await until(
        () =>
          page.evaluate(() => {
            const button = (
              globalThis as unknown as {
                document: {
                  querySelector: (selector: string) => { getAttribute: (name: string) => string | null } | null;
                };
              }
            ).document.querySelector('section[aria-label="Properties"] button[aria-label="Download PNG"]');
            return button !== null && button.getAttribute("aria-disabled") !== "true";
          }),
        (state) => state,
        "the reader download becomes ready",
      );
      assert.equal(ready, true);
      await page.evaluate(() =>
        (
          globalThis as unknown as {
            document: { querySelector: (selector: string) => { click: () => void } | null };
          }
        ).document
          .querySelector('section[aria-label="Properties"] button[aria-label="Download PNG"]')
          ?.click(),
      );
      const revisionId = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
      const calls = await until(
        () =>
          page.evaluate(
            () =>
              (
                globalThis as unknown as {
                  __readingCalls: { readonly picks: string[]; readonly writes: string[] };
                }
              ).__readingCalls,
          ),
        (value) => value.picks.length >= 2,
        "the preview and export requests are sent",
      );
      assert.equal(calls.picks.length >= 2, true);
      assert.equal(
        calls.picks.every((url) => url.includes(`/published/frames/frame-1/pick?revision=${revisionId}`)),
        true,
        "both the preview and the export request the displayed published revision",
      );
      assert.equal(
        calls.picks.some((url) => url.includes("/frames/") && !url.includes("/published/frames/")),
        false,
        "the unpinned reader never requests the draft preview",
      );
      assert.deepEqual(calls.writes, [], "reading never writes");
    });
  },
);

testBrowser(
  "a live reader exports the loaded preview and never the newer unpinned styles before publication",
  async () => {
    await openReadingHarness(async (page) => {
      await page.locator(".canvas-frame [aria-label='Select Live board']").waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "Select Live board" }).click();
      await page
        .getByRole("toolbar", { name: "Properties" })
        .getByRole("button", { name: "Properties", exact: true })
        .click();
      const download = page.locator('section[aria-label="Properties"] button[aria-label="Download PNG"]');
      await until(
        () =>
          page.evaluate(() => {
            const doc = (
              globalThis as unknown as {
                document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
              }
            ).document;
            return (
              doc
                .querySelector('section[aria-label="Properties"] button[aria-label="Download PNG"]')
                ?.getAttribute("aria-disabled") !== "true"
            );
          }),
        (ready) => ready,
        "the live-only frame preview and snapshot become ready",
      );
      await installExportProbe(page);
      await page.evaluate(() =>
        (
          globalThis as unknown as {
            __readingApi: { setServedStyle: (css: string) => void };
          }
        ).__readingApi.setServedStyle("h1 { color: rgb(255, 0, 0); }"),
      );
      await download.click();
      const firstExport = await until(
        () => exportProbeState(page),
        (state) => state.saves.length >= 1,
        "the live download saves the loaded preview",
      );
      assert.equal(firstExport.svgs.length >= 1, true);
      assert.equal(
        firstExport.svgs[0]?.includes("rgb(1, 1, 1)"),
        true,
        "the live export keeps the styles of the loaded preview",
      );
      assert.equal(
        firstExport.svgs[0]?.includes("rgb(255, 0, 0)"),
        false,
        "a newer unpinned style never reaches the export with the old snapshot",
      );
      const revisionId = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
      const nextRevisionId = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
      const liveCalls = await until(
        () =>
          page.evaluate(
            () =>
              (globalThis as unknown as { __readingCalls: { picks: string[]; writes: string[]; draft: string[] } })
                .__readingCalls,
          ),
        (value) => value.picks.filter((url) => url.includes("/published/frames/frame-2/pick")).length >= 1,
        "the live-only frame asks for its preview",
      );
      assert.equal(
        liveCalls.picks.every((url) => url.includes("/published/frames/")),
        true,
      );
      const liveOnlyPicks = liveCalls.picks.filter((url) => url.includes("/published/frames/frame-2/pick"));
      assert.equal(liveOnlyPicks.length, 1, "the live export uses the loaded preview without refetching the pick");
      assert.equal(
        liveOnlyPicks.some((url) => url.includes("revision=")),
        false,
        "a live shareable frame uses the published live path",
      );
      assert.equal(
        liveOnlyPicks.some((url) => url.includes(revisionId)),
        false,
      );
      assert.deepEqual(liveCalls.draft, [], "a reader never asks for a draft pick");
      assert.deepEqual(liveCalls.writes, [], "a reader never writes");

      await page.evaluate(() => {
        const api = globalThis as unknown as {
          __readingApi: {
            setLive: (snapshot: unknown) => void;
            dropStream: () => void;
            setPublished: (next: {
              scene: unknown;
              revisionId: string;
              revisionNumber: number;
              publishedAt: number;
            }) => void;
          };
          __readingCalls: { picks: string[] };
        };
        const live = {
          progressSeq: 2,
          shareableSeq: 1,
          generation: {
            sessionId: "session-1",
            artifactId: "design-1",
            tabId: "main",
            kind: "canvas",
            title: "Doc",
            status: "completed",
            activity: "idle",
            currentIntent: null,
            progressSeq: 2,
            shareableSeq: 1,
            reservations: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            lastActivityAt: "2026-01-01T00:00:00.000Z",
            closedAt: "2026-01-01T00:01:00.000Z",
          },
          shareable: {
            kind: "canvas",
            scene: { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [], nodes: [] },
            frames: [],
          },
        };
        api.__readingApi.setLive(live);
        api.__readingApi.dropStream();
        api.__readingApi.setPublished({
          scene: {
            formatVersion: 2,
            pages: [{ id: "page-1", name: "Page 1" }],
            frames: [
              {
                id: "frame-1",
                name: "Board",
                x: 0,
                y: 0,
                w: 400,
                h: 300,
                page: "page-1",
                html: "<!doctype html><html><body><h1>Hi</h1></body></html>",
                mode: "fixed",
              },
              {
                id: "frame-2",
                name: "Live board",
                x: 480,
                y: 0,
                w: 400,
                h: 300,
                page: "page-1",
                html: '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Live board</h1></body></html>',
                mode: "fixed",
              },
            ],
            nodes: [],
          },
          revisionId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
          revisionNumber: 3,
          publishedAt: Date.now() + 60_000,
        });
      });
      const pinned = await until(
        () =>
          page.evaluate(() => (globalThis as unknown as { __readingCalls: { picks: string[] } }).__readingCalls.picks),
        (picks) => picks.some((url) => url.includes(`/published/frames/frame-2/pick?revision=${nextRevisionId}`)),
        "the published frame pins to the new revision",
      );
      const liveCount = liveCalls.picks.filter((url) => url.includes("/published/frames/frame-2/pick")).length;
      const afterPublication = pinned.filter((url) => url.includes("/published/frames/frame-2/pick")).slice(liveCount);
      assert.equal(afterPublication.length > 0, true);
      assert.equal(
        afterPublication.every((url) => url.includes(`/published/frames/frame-2/pick?revision=${nextRevisionId}`)),
        true,
        "after publication every pick is pinned to the displayed revision",
      );
      await until(
        () =>
          page.evaluate(() => {
            const doc = (
              globalThis as unknown as {
                document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
              }
            ).document;
            return (
              doc
                .querySelector('section[aria-label="Properties"] button[aria-label="Download PNG"]')
                ?.getAttribute("aria-disabled") !== "true"
            );
          }),
        (ready) => ready,
        "the published preview and snapshot become ready again",
      );
      await download.click();
      const secondExport = await until(
        () => exportProbeState(page),
        (state) => state.saves.length >= 2,
        "the download after publication saves the published preview",
      );
      assert.equal(
        secondExport.svgs[1]?.includes("rgb(255, 0, 0)"),
        true,
        "the published export uses the newly published styles",
      );
      const finalCalls = await page.evaluate(
        () => (globalThis as unknown as { __readingCalls: { draft: string[]; writes: string[] } }).__readingCalls,
      );
      assert.deepEqual(finalCalls.draft, []);
      assert.deepEqual(finalCalls.writes, []);
    }, "?live=1&style=old");
  },
);

testBrowser(
  "early bridge ready and delayed load keep Play, Interact and Download waiting for the post-load snapshot",
  async () => {
    await openReadingHarness(async (page) => {
      await page.getByRole("button", { name: "Select Board" }).click();
      await page
        .getByRole("toolbar", { name: "Properties" })
        .getByRole("button", { name: "Properties", exact: true })
        .click();
      await page
        .locator('section[aria-label="Properties"] button[aria-label="Download PNG"]')
        .waitFor({ timeout: 10_000 });
      const eventsWhileLoading = await until(
        () =>
          page.evaluate(
            () => (globalThis as unknown as { __readingCalls: { events: string[] } }).__readingCalls.events,
          ),
        (events) => events.includes("ready"),
        "the inline bridge announces ready before the deferred load",
      );
      assert.equal(eventsWhileLoading.includes("loaded"), false, "the iframe load is still deferred");
      assert.equal(
        eventsWhileLoading.some((entry) => entry.startsWith("snapshot:")),
        false,
        "no snapshot is requested before load",
      );
      const blocked = await page.evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
          }
        ).document;
        const attributes = (label: string) =>
          doc
            .querySelector(
              (label === "Download PNG" ? 'section[aria-label="Properties"] ' : "") +
                'button[aria-label="' +
                label +
                '"]',
            )
            ?.getAttribute("aria-disabled") ?? null;
        return {
          interact: attributes("Interact here"),
          play: attributes("Play from here"),
          download: attributes("Download PNG"),
        };
      });
      assert.deepEqual(blocked, { interact: "true", play: "true", download: "true" });
      const events = await until(
        () =>
          page.evaluate(
            () => (globalThis as unknown as { __readingCalls: { events: string[] } }).__readingCalls.events,
          ),
        (all) => all.includes("loaded") && all.some((entry) => entry.startsWith("snapshot:")),
        "the iframe loads and the snapshot is requested afterwards",
      );
      assert.ok(events.indexOf("ready") < events.indexOf("loaded"), "the bridge ready reply preceded the load");
      assert.equal(
        events.filter((entry) => entry.startsWith("snapshot:")).every((entry) => entry === "snapshot:complete"),
        true,
        "every snapshot request happens after the document completed loading",
      );
      await until(
        () =>
          page.evaluate(() => {
            const doc = (
              globalThis as unknown as {
                document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
              }
            ).document;
            const attributes = (label: string) =>
              doc
                .querySelector(
                  (label === "Download PNG" ? 'section[aria-label="Properties"] ' : "") +
                    'button[aria-label="' +
                    label +
                    '"]',
                )
                ?.getAttribute("aria-disabled") ?? null;
            return {
              interact: attributes("Interact here"),
              play: attributes("Play from here"),
              download: attributes("Download PNG"),
            };
          }),
        (state) => state.interact !== "true" && state.play !== "true" && state.download !== "true",
        "all three actions enable after the loaded preview and snapshot are ready",
      );
    }, "?slow=1");
  },
);

testBrowser(
  "a reader selects an already loaded HTML card after a node-only first frame and Download enables",
  async () => {
    await openReadingHarness(async (page) => {
      const eventsOf = () =>
        page.evaluate(() => (globalThis as unknown as { __readingCalls: { events: string[] } }).__readingCalls.events);
      await until(
        eventsOf,
        (events) => events.includes("loaded:frame-2"),
        "the mixed HTML card loads while it is not the active artboard",
      );
      const before = await eventsOf();
      assert.equal(
        before.some((entry) => entry.startsWith("snapshot:")),
        false,
        "an inactive loaded card requests no snapshot",
      );
      await page.getByRole("button", { name: "Select Mixed board" }).click();
      await page
        .getByRole("toolbar", { name: "Properties" })
        .getByRole("button", { name: "Properties", exact: true })
        .click();
      await until(
        eventsOf,
        (events) => events.includes("snapshot:complete"),
        "the already loaded card acquires its snapshot after selection",
      );
      await until(
        () =>
          page.evaluate(() => {
            const doc = (
              globalThis as unknown as {
                document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
              }
            ).document;
            return (
              doc
                .querySelector('section[aria-label="Properties"] button[aria-label="Download PNG"]')
                ?.getAttribute("aria-disabled") !== "true"
            );
          }),
        (ready) => ready,
        "Download enables for the already loaded mixed card",
      );
    }, "?mixed=1");
  },
);

testBrowser("an unrelated card load during an export keeps Download ready and does not cancel the save", async () => {
  await openReadingHarness(async (page) => {
    const eventsOf = () =>
      page.evaluate(() => (globalThis as unknown as { __readingCalls: { events: string[] } }).__readingCalls.events);
    await until(eventsOf, (events) => events.includes("loaded:frame-2"), "the mixed HTML card loads");
    await page.getByRole("button", { name: "Select Mixed board" }).click();
    await page
      .getByRole("toolbar", { name: "Properties" })
      .getByRole("button", { name: "Properties", exact: true })
      .click();
    await until(
      () =>
        page.evaluate(() => {
          const doc = (
            globalThis as unknown as {
              document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
            }
          ).document;
          return (
            doc
              .querySelector('section[aria-label="Properties"] button[aria-label="Download PNG"]')
              ?.getAttribute("aria-disabled") !== "true"
          );
        }),
      (ready) => ready,
      "Download becomes ready",
    );
    await installExportProbe(page);
    const snapshotsBefore = (await eventsOf()).filter((entry) => entry.startsWith("snapshot:")).length;
    assert.equal((await eventsOf()).includes("loaded:frame-3"), false, "the unrelated card is still loading");
    await page.evaluate(() =>
      (globalThis as unknown as { __readingApi: { holdNextPick: () => void } }).__readingApi.holdNextPick(),
    );
    await page.locator('section[aria-label="Properties"] button[aria-label="Download PNG"]').click();
    await until(
      () =>
        page.evaluate(() =>
          (globalThis as unknown as { __readingApi: { heldPicks: () => number } }).__readingApi.heldPicks(),
        ),
      (count) => count >= 1,
      "the export pick is in flight",
    );
    await page.evaluate(() =>
      (globalThis as unknown as { __nativeFetch: (url: string) => Promise<unknown> }).__nativeFetch(
        "/__release_gate__",
      ),
    );
    await until(
      eventsOf,
      (events) => events.includes("loaded:frame-3"),
      "the unrelated card finishes loading during the export",
    );
    const snapshotsDuring = (await eventsOf()).filter((entry) => entry.startsWith("snapshot:")).length;
    assert.equal(
      snapshotsDuring,
      snapshotsBefore,
      "the unrelated card load requests no fresh snapshot for the active card",
    );
    await page.evaluate(() =>
      (globalThis as unknown as { __readingApi: { releaseHeldPicks: () => void } }).__readingApi.releaseHeldPicks(),
    );
    const saved = await until(
      () => exportProbeState(page),
      (state) => state.saves.length >= 1,
      "the export still saves after the unrelated load",
    );
    assert.equal(saved.saves.length, 1);
    const ready = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
        }
      ).document;
      return (
        doc
          .querySelector('section[aria-label="Properties"] button[aria-label="Download PNG"]')
          ?.getAttribute("aria-disabled") !== "true"
      );
    });
    assert.equal(ready, true, "Download stays enabled after the unrelated load");
  }, "?mixed=1");
});

testBrowser("copy link confirmation stays with the artboard it copied", async () => {
  await openReadingHarness(async (page) => {
    await page.evaluate(() => {
      const host = globalThis as unknown as {
        __copies: { text: string; resolve: () => void; reject: () => void }[];
        navigator: { clipboard?: unknown };
      };
      host.__copies = [];
      Object.defineProperty(host.navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: (text: string) =>
            new Promise<void>((resolve, reject) => {
              host.__copies.push({ text, resolve, reject });
            }),
        },
      });
    });
    const inspector = page.locator("section[aria-label='Properties']");
    const titleOf = () =>
      page.evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: { querySelector: (q: string) => { textContent?: string | null } | null };
          }
        ).document;
        return doc.querySelector("section[aria-label='Properties'] h2")?.textContent ?? "";
      });
    const statuses = () =>
      page.evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: { querySelectorAll: (q: string) => Array<{ textContent?: string | null }> };
          }
        ).document;
        return Array.from(doc.querySelectorAll('[role="status"]')).map((node) => node.textContent ?? "");
      });
    const copies = () =>
      page.evaluate(() => (globalThis as unknown as { __copies: { text: string }[] }).__copies.length);
    const resolveCopy = (index: number) =>
      page.evaluate(
        (at: number) => (globalThis as unknown as { __copies: { resolve: () => void }[] }).__copies[at]?.resolve(),
        index,
      );
    const rejectCopy = (index: number) =>
      page.evaluate(
        (at: number) => (globalThis as unknown as { __copies: { reject: () => void }[] }).__copies[at]?.reject(),
        index,
      );

    await page.getByRole("button", { name: "Select Mixed board" }).click();
    await page
      .getByRole("toolbar", { name: "Properties" })
      .getByRole("button", { name: "Properties", exact: true })
      .click();
    await inspector.waitFor({ timeout: 10_000 });
    await until(titleOf, (title) => title === "Mixed board", "the first artboard inspector opens");
    await page.locator('section[aria-label="Properties"] button[aria-label="Copy link"]').click();
    await until(copies, (count) => count === 1, "the first link copy is requested");
    await resolveCopy(0);
    await until(
      statuses,
      (list) => list.some((text) => text.includes("Link copied")),
      "the first artboard shows its confirmation",
    );
    await page.getByRole("button", { name: "Select Unrelated board" }).click();
    await until(titleOf, (title) => title === "Unrelated board", "the second artboard replaces the inspector");
    assert.equal(
      (await statuses()).some((text) => text.includes("Link copied")),
      false,
      "switching artboards clears the previous confirmation",
    );
    await page.locator('section[aria-label="Properties"] button[aria-label="Copy link"]').click();
    await until(copies, (count) => count === 2, "the second link copy starts");
    await page.getByRole("button", { name: "Select Mixed board" }).click();
    await until(titleOf, (title) => title === "Mixed board", "the inspector returns to the first artboard");
    await resolveCopy(1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(
      (await statuses()).some((text) => text.includes("Link copied")),
      false,
      "a late clipboard completion from the other artboard shows nothing",
    );
    await page.locator('section[aria-label="Properties"] button[aria-label="Copy link"]').click();
    await until(copies, (count) => count === 3, "a new copy starts after the outdated one");
    await page.getByRole("button", { name: "Select Unrelated board" }).click();
    await until(titleOf, (title) => title === "Unrelated board", "the inspector moves away again");
    await rejectCopy(2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(
      (await statuses()).some((text) => text.includes("Couldn’t copy the link")),
      false,
      "a late clipboard failure from the other artboard shows nothing",
    );
  }, "?mixed=1");
});

testBrowser("a typed Design draft survives a real pin click", async () => {
  await openHarness(async (page) => {
    await page.locator(".scene-comment-pin").first().waitFor({ timeout: 10_000 });
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { openSceneDraft: () => Promise<void> } }
      ).__canvasHarness.openSceneDraft(),
    );
    const field = page.locator("[data-scene-comment-dock] textarea");
    await field.waitFor({ timeout: 10_000 });
    await field.fill("Keep scene draft");
    await page.evaluate(() => {
      const doc = (
        globalThis as unknown as { document: { querySelector: (q: string) => { click: () => void } | null } }
      ).document;
      doc.querySelector(".scene-comment-pin")?.click();
    });
    const state = await page.evaluate(() => {
      const host = globalThis as unknown as {
        document: {
          querySelector: (q: string) => { value?: string } | null;
          querySelectorAll: (q: string) => { length: number };
        };
        __canvasHarness: { state: () => Record<string, unknown> };
      };
      return {
        state: host.__canvasHarness.state(),
        value: host.document.querySelector("[data-scene-comment-dock] textarea")?.value ?? null,
        docks: host.document.querySelectorAll("[data-scene-comment-dock]").length,
      };
    });
    assert.equal(state.state.draft, true, "the scene draft stays open");
    assert.equal(state.value, "Keep scene draft", "the typed text and original anchor survive the pin");
    assert.equal(state.docks, 1, "only one composer remains");
  }, "?pin=1");
});

testBrowser("a typed shortcut draft survives a real pin click", async () => {
  await openHarness(async (page) => {
    await page.locator(".scene-comment-pin").first().waitFor({ timeout: 10_000 });
    await page.evaluate(() =>
      (
        globalThis as unknown as { __canvasHarness: { openInterior: () => Promise<void> } }
      ).__canvasHarness.openInterior(),
    );
    const field = page.locator('.canvas-comment-dock textarea[aria-label="Comment"]');
    await field.waitFor({ timeout: 10_000 });
    await field.fill("Keep interior draft");
    await page.evaluate(() => {
      const doc = (
        globalThis as unknown as { document: { querySelector: (q: string) => { click: () => void } | null } }
      ).document;
      doc.querySelector(".scene-comment-pin")?.click();
    });
    const state = await page.evaluate(() => {
      const host = globalThis as unknown as {
        document: { querySelector: (q: string) => { value?: string } | null };
        __canvasHarness: { state: () => Record<string, unknown> };
      };
      return {
        state: host.__canvasHarness.state(),
        value: host.document.querySelector('.canvas-comment-dock textarea[aria-label="Comment"]')?.value ?? null,
      };
    });
    assert.equal(state.state.interiorComposing, true, "the interior draft stays open");
    assert.equal(state.value, "Keep interior draft", "the shortcut draft keeps its text and anchor");
  }, "?pin=1");
});

testBrowser("a typed Design draft blocks page navigation with a visible reason", async () => {
  await openReadingHarness(async (page) => {
    await until(
      () =>
        page.evaluate(() => {
          const doc = (
            globalThis as unknown as {
              document: {
                querySelectorAll: (q: string) => Array<{ getAttribute: (n: string) => string | null }>;
              };
            }
          ).document;
          const button = Array.from(doc.querySelectorAll("button")).find(
            (node) => node.getAttribute("aria-label") === "Add comment",
          );
          if (button === undefined) return "missing";
          return button.getAttribute("aria-disabled") ?? "enabled";
        }),
      (state) => state !== "true" && state !== "missing",
      "the commenter Add comment tool becomes available",
    );
    await page.getByRole("button", { name: "Add comment" }).click();
    const catcher = page.locator(".canvas-frame[data-frame-id='frame-node'] .scene-comment-catcher");
    await catcher.waitFor({ timeout: 10_000 });
    const picked = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: {
            querySelector: (q: string) => {
              getBoundingClientRect: () => { left: number; top: number };
              dispatchEvent: (event: unknown) => boolean;
            } | null;
            defaultView: { MouseEvent: new (type: string, init: Record<string, unknown>) => unknown } | null;
          };
        }
      ).document;
      const element = doc.querySelector(".canvas-frame[data-frame-id='frame-node'] .scene-comment-catcher");
      if (element === null) return false;
      const rect = element.getBoundingClientRect();
      element.dispatchEvent(
        new (
          doc.defaultView as { MouseEvent: new (type: string, init: Record<string, unknown>) => unknown }
        ).MouseEvent("click", { bubbles: true, clientX: rect.left + 30, clientY: rect.top + 30 }),
      );
      return true;
    });
    assert.equal(picked, true, "the node frame catcher receives the pick");
    const field = page.locator("[data-scene-comment-dock] textarea");
    await field.waitFor({ timeout: 10_000 });
    await field.fill("Keep this draft");
    await page.getByRole("button", { name: "Pages and layers" }).click();
    const pageTwo = page.locator('[role="option"][data-page-id="page-2"]');
    await pageTwo.waitFor({ timeout: 10_000 });
    const blocked = await pageTwo.getAttribute("aria-disabled");
    assert.equal(blocked, "true");
    await page.evaluate(() => {
      const doc = (
        globalThis as unknown as { document: { querySelector: (q: string) => { click: () => void } | null } }
      ).document;
      doc.querySelector('[role="option"][data-page-id="page-2"]')?.click();
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const after = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: {
            querySelector: (q: string) => { value?: string; getAttribute: (n: string) => string | null } | null;
            body: { textContent?: string | null };
          };
        }
      ).document;
      return {
        value: doc.querySelector("[data-scene-comment-dock] textarea")?.value ?? null,
        pageOneSelected: doc.querySelector('[role="option"][data-page-id="page-1"]')?.getAttribute("aria-selected"),
        pageTwoSelected: doc.querySelector('[role="option"][data-page-id="page-2"]')?.getAttribute("aria-selected"),
        reason: doc.body.textContent?.includes("Finish the comment first") ?? false,
      };
    });
    assert.equal(after.value, "Keep this draft", "the typed draft and anchor survive the blocked page change");
    assert.equal(after.pageOneSelected, "true", "the original page stays active");
    assert.equal(after.pageTwoSelected, "false");
    assert.equal(after.reason, true, "the blocked page option explains its reason");
    const focusable = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
        }
      ).document;
      return doc.querySelector('[role="option"][data-page-id="page-2"]')?.getAttribute("tabindex");
    });
    assert.equal(focusable, "0", "the blocked page option stays focusable for its reason");
  }, "?commenter=1");
});

testBrowser("the reading viewport stays still while Properties opens and closes", async () => {
  await openReadingHarness(async (page) => {
    const readTransform = () =>
      page.evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
          }
        ).document;
        return doc.querySelector(".canvas-surface")?.getAttribute("style") ?? "";
      });
    const readStageBox = () =>
      page.evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: { querySelector: (q: string) => { clientWidth: number; clientHeight: number } | null };
          }
        ).document;
        const node = doc.querySelector(".canvas-stage");
        if (node === null) return null;
        return { width: node.clientWidth, height: node.clientHeight };
      });
    const before = await readTransform();
    const stageBefore = await readStageBox();
    assert.notEqual(stageBefore, null);
    await page.getByRole("button", { name: "Select Board" }).click();
    const inspector = page.locator("section[aria-label='Properties']");
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(await inspector.count(), 0, "selecting an artboard leaves Properties closed");
    await page
      .getByRole("toolbar", { name: "Properties" })
      .getByRole("button", { name: "Properties", exact: true })
      .click();
    await inspector.waitFor({ timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(await readTransform(), before, "opening Properties keeps the viewport transform");
    assert.deepEqual(await readStageBox(), stageBefore, "Properties floats over the stage and never resizes it");
    await page.locator("section[aria-label='Properties'] button[aria-label='Close']").click();
    await inspector.waitFor({ state: "detached", timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(await readTransform(), before, "closing Properties keeps the viewport transform");
    assert.deepEqual(await readStageBox(), stageBefore, "closing Properties leaves the stage bounds alone");
  }, "?css=1");
});

testBrowser("the reader enters Interact from the header and Escape returns focus to that button", async () => {
  await openReadingHarness(async (page) => {
    const interact = page.getByRole("button", { name: "Interact here" });
    await until(
      () => interact.getAttribute("aria-disabled"),
      (state) => state !== "true",
      "the reader stage renders its artboard",
    );
    await interact.click();
    await page.getByText("You’re using this screen").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Stop interacting" }).waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Interact here" }).waitFor({ timeout: 10_000 });
    const state = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: {
            querySelectorAll: (q: string) => Array<{ textContent?: string | null }>;
            activeElement: { getAttribute?: (n: string) => string | null } | null;
          };
        }
      ).document;
      return {
        status: Array.from(doc.querySelectorAll('[role="status"]')).some((node) =>
          node.textContent?.includes("You’re using this screen"),
        ),
        focused: doc.activeElement?.getAttribute?.("aria-label") === "Interact here",
      };
    });
    assert.deepEqual(state, { status: false, focused: true });
    const calls = await page.evaluate(
      () => (globalThis as unknown as { __readingCalls: { writes: string[]; draft: string[] } }).__readingCalls,
    );
    assert.deepEqual(calls.writes, []);
    assert.deepEqual(calls.draft, []);
  });
});

testBrowser("the interior shortcut draft survives a body press on another board without a catcher", async () => {
  await openStageHarness(async (page) => {
    await until(
      () =>
        page.evaluate(() =>
          (
            globalThis as unknown as {
              __stageApi: { state: () => { snapshot: boolean; snapshotFrame: string | null } };
            }
          ).__stageApi.state(),
        ),
      (state) => state.snapshot && state.snapshotFrame === "board-1",
      "the first board snapshot loads",
    );
    const before = await page.evaluate(() => ({
      state: (globalThis as unknown as { __stageApi: { state: () => { selecting: boolean } } }).__stageApi.state(),
      calls: (globalThis as unknown as { __stageApi: { calls: () => { selects: string[] } } }).__stageApi.calls(),
    }));
    assert.equal(before.state.selecting, false, "the shortcut starts without entering pick mode");
    await page.keyboard.press("Control+Alt+M");
    await page.locator(dockField).waitFor({ timeout: 10_000 });
    await page.locator(dockField).fill("Keep this");
    const blocked = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: {
            querySelector: (
              q: string,
            ) => { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null } | null;
            querySelectorAll: (q: string) => { length: number };
          };
        }
      ).document;
      const frame = doc.querySelector('.canvas-frame[data-frame-id="board-2"]');
      const attribute = (label: string) =>
        frame?.querySelector('button[aria-label="' + label + '"]')?.getAttribute("aria-disabled") ?? null;
      return {
        select: attribute("Select Board 2"),
        interact: attribute("Interact here"),
        play: attribute("Play from here"),
        catchers: doc.querySelectorAll(".scene-comment-catcher,.canvas-comments-catcher").length,
      };
    });
    assert.deepEqual(blocked, { select: "true", interact: "true", play: "true", catchers: 0 });
    const box = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: {
            querySelector: (
              q: string,
            ) => { getBoundingClientRect: () => { left: number; top: number; width: number; height: number } } | null;
          };
        }
      ).document;
      const frame = doc.querySelector('.canvas-frame[data-frame-id="board-2"]');
      if (frame === null) throw new Error("the second board is missing");
      const rect = frame.getBoundingClientRect();
      return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    });
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const after = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: {
            querySelector: (q: string) => { value?: string } | null;
            querySelectorAll: (q: string) => { length: number };
          };
        }
      ).document;
      return {
        state: (globalThis as unknown as { __stageApi: { state: () => Record<string, unknown> } }).__stageApi.state(),
        calls: (globalThis as unknown as { __stageApi: { calls: () => { selects: string[] } } }).__stageApi.calls(),
        value: doc.querySelector('.canvas-comment-dock textarea[aria-label="Comment"]')?.value ?? null,
        docks: doc.querySelectorAll(".canvas-comment-dock").length,
      };
    });
    assert.equal(after.state.activeFrame, "board-1", "the body press never changes the selected board while composing");
    assert.equal(after.state.artboardSelected, "board-1");
    assert.equal(after.value, "Keep this", "the typed comment text survives the press");
    assert.equal(after.docks, 1, "only one composer remains");
    assert.deepEqual(after.calls.selects, before.calls.selects, "the blocked press never reaches artboard selection");
    await page.locator('.canvas-frame[data-frame-id="board-2"] button[aria-label="Interact here"]').focus();
    await until(
      () =>
        page.evaluate(() => {
          const doc = (globalThis as unknown as { document: { body: { textContent?: string | null } } }).document;
          return doc.body.textContent?.includes("Finish the comment first") ?? false;
        }),
      (shown) => shown,
      "the blocked header action explains its reason",
    );
    await page.locator('.canvas-comment-dock button[aria-label="Discard"]').click();
    await until(
      () =>
        page.evaluate(() => {
          const doc = (globalThis as unknown as { document: { querySelectorAll: (q: string) => { length: number } } })
            .document;
          return doc.querySelectorAll(".canvas-comment-dock").length;
        }),
      (count) => count === 0,
      "the discarded composer closes",
    );
    const enabled = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
        }
      ).document;
      return (
        doc
          .querySelector('.canvas-frame[data-frame-id="board-2"] button[aria-label="Interact here"]')
          ?.getAttribute("aria-disabled") ?? null
      );
    });
    assert.notEqual(enabled, "true", "the header action becomes available once the draft closes");
    await page.locator('.canvas-frame[data-frame-id="board-2"] button[aria-label="Interact here"]').click();
    const entered = await page.evaluate(() =>
      (
        globalThis as unknown as {
          __stageApi: { state: () => { activeFrame: string; interaction: { frameId: string } | null } };
        }
      ).__stageApi.state(),
    );
    assert.equal(entered.activeFrame, "board-2", "Interact selects the board it enters");
    assert.equal(entered.interaction?.frameId, "board-2");
    await page.locator('.canvas-frame[data-frame-id="board-1"] button[aria-label="Play from here"]').click();
    const playedState = await page.evaluate(() => {
      const api = globalThis as unknown as {
        __stageApi: { state: () => { activeFrame: string }; calls: () => { present: string[] } };
      };
      return { state: api.__stageApi.state(), calls: api.__stageApi.calls() };
    });
    assert.equal(playedState.state.activeFrame, "board-2", "Play from another board never selects it");
    assert.deepEqual(playedState.calls.present, ["board-1"]);
  });
});

testBrowser("Justify content typeahead keeps hyphens and prevents unmatched printable keys while open", async () => {
  await openStyleHarness(async (page) => {
    type SelectState = {
      justify: string;
      keys: { key: string; prevented: boolean }[];
      shortcuts: string[];
      changes: string[];
    };
    const stateOf = () =>
      page.evaluate(
        () =>
          (globalThis as unknown as { __selectApi: { state: () => SelectState } }).__selectApi.state() as SelectState,
      );
    await page.getByRole("combobox", { name: "Justify content" }).click();
    await page.getByRole("listbox", { name: "Justify content" }).waitFor();
    await page.keyboard.type("space-e");
    await page.keyboard.press("Enter");
    await until(
      () => stateOf(),
      (state) => state.justify === "space-evenly",
      "typing space-e chooses space-evenly",
    );
    await page.getByRole("combobox", { name: "Justify content" }).click();
    await page.getByRole("listbox", { name: "Justify content" }).waitFor();
    const before = await stateOf();
    await page.keyboard.type("/?");
    const after = await stateOf();
    assert.equal(after.justify, before.justify, "unmatched printable keys never change the chosen value");
    assert.deepEqual(after.shortcuts, [], "unmatched printable keys never reach page shortcuts");
    assert.deepEqual(
      after.keys.slice(before.keys.length).map((entry) => entry.key),
      ["/", "?"],
    );
    assert.deepEqual(
      after.keys.slice(before.keys.length).map((entry) => entry.prevented),
      [true, true],
    );
  });
});

testBrowser("the zoomed artboard header keeps its screen size inside the scaled surface", async () => {
  await openStyleHarness(async (page) => {
    const boxes = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: {
            getElementById: (id: string) => { getBoundingClientRect: () => { width: number; height: number } } | null;
            querySelector: (q: string) => { getBoundingClientRect: () => { width: number; height: number } } | null;
          };
        }
      ).document;
      const frame = doc.getElementById("zoomed-frame")?.getBoundingClientRect();
      const header = doc.querySelector("#zoomed-frame .canvas-artboard-header")?.getBoundingClientRect();
      if (frame === undefined || header === undefined) throw new Error("the zoomed header is missing");
      return { frame: { width: frame.width }, header: { width: header.width, height: header.height } };
    });
    assert.ok(Math.abs(boxes.header.height - 32) < 1, "the header stays 32 screen pixels high at 200% zoom");
    assert.ok(Math.abs(boxes.header.width - boxes.frame.width) < 2, "the header aligns with the displayed frame width");
  });
});

testBrowser("Design pins follow the theme while Deck keeps its original pin colors and size", async () => {
  await openStyleHarness(async (page) => {
    for (const theme of ["dark", "light"]) {
      await page.evaluate((next: string) => {
        (globalThis as unknown as { __styleApi: { setTheme: (value: string) => void } }).__styleApi.setTheme(next);
      }, theme);
      await until(
        () =>
          page.evaluate(() => {
            const doc = (globalThis as unknown as { document: { documentElement: { dataset: { theme?: string } } } })
              .document;
            return doc.documentElement.dataset.theme ?? "";
          }),
        (value) => value === theme,
        "the theme applies",
      );
      const pins = await page.evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: {
              querySelector: (q: string) => { getBoundingClientRect: () => { width: number; height: number } } | null;
            };
          }
        ).document;
        const styleOf = (
          globalThis as unknown as {
            getComputedStyle: (node: unknown) => { backgroundColor: string; color: string };
          }
        ).getComputedStyle;
        const read = (host: string) => {
          const node = doc.querySelector(`#${host} .scene-comment-pin`);
          if (node === null) throw new Error(`missing pin in ${host}`);
          const style = styleOf(node);
          const rect = node.getBoundingClientRect();
          return { background: style.backgroundColor, color: style.color, width: rect.width, height: rect.height };
        };
        return { design: read("design-pin-host"), deck: read("deck-pin-host") };
      });
      assert.equal(pins.deck.background, "rgb(255, 106, 43)", `Deck pin background stays orange in ${theme}`);
      assert.equal(pins.deck.color, "rgb(23, 11, 5)", `Deck pin foreground stays dark in ${theme}`);
      assert.equal(Math.round(pins.deck.width), 20);
      assert.equal(Math.round(pins.deck.height), 20);
      assert.equal(Math.round(pins.design.width), 28);
      assert.equal(Math.round(pins.design.height), 28);
      if (theme === "dark") {
        assert.equal(pins.design.background, "rgb(255, 106, 43)");
        assert.equal(pins.design.color, "rgb(23, 11, 5)");
      } else {
        assert.equal(pins.design.background, "rgb(250, 90, 30)");
        assert.equal(pins.design.color, "rgb(255, 255, 255)");
      }
    }
  });
});

testBrowser(
  "inspector appearance rows stay inside the panel with aligned pairs at 320, 390 and 200% text",
  async () => {
    const scenarios = [
      { name: "320 px", width: 320, textScale: false },
      { name: "390 px", width: 390, textScale: false },
      { name: "200% text", width: 390, textScale: true },
    ] as const;
    for (const scenario of scenarios) {
      await openInspectorPanelHarness(
        async (page) => {
          await selectInspectorElement(page);
          await openAllAppearanceRows(page);
          if (scenario.textScale) {
            await evaluateScript<void>(
              page,
              String.raw`(() => {
              const panel = document.querySelector("section[aria-label='Properties']");
              if (panel === null) throw new Error("Properties panel is missing");
              const elements = Array.from(panel.querySelectorAll("*")).filter((element) => element instanceof HTMLElement);
              const sizes = elements.map((element) => Number.parseFloat(getComputedStyle(element).fontSize));
              elements.forEach((element, index) => {
                const size = sizes[index] ?? 0;
                if (Number.isFinite(size) && size > 0) element.style.fontSize = (size * 2) + "px";
              });
            })()`,
            );
          }
          const layout = await panelLayoutOf(page);
          assert.ok(
            layout.bodyScrollWidth <= layout.bodyClientWidth + 1,
            `${scenario.name}: body scrolls horizontally ${layout.bodyScrollWidth} > ${layout.bodyClientWidth}`,
          );
          assert.deepEqual(layout.outOfBounds, [], `${scenario.name}: nothing leaves the panel`);
          assert.deepEqual(layout.overlaps, [], `${scenario.name}: no text overlaps`);
          assert.deepEqual(layout.cutInputs, [], `${scenario.name}: no input text is cut`);
          assert.ok(
            layout.firstSectionTop - layout.headerBottom >= 12,
            `${scenario.name}: header gap is ${layout.firstSectionTop - layout.headerBottom}`,
          );
          for (const [name, row] of [
            ["Border", layout.border],
            ["Radius", layout.radius],
            ["Shadow", layout.shadow],
          ] as const) {
            assert.ok(row !== null, `${scenario.name}: ${name} row exists`);
            assert.ok(
              Math.abs(row.width - layout.gridWidth) <= 1,
              `${scenario.name}: ${name} takes the full grid width (${row.width} vs ${layout.gridWidth})`,
            );
            assert.ok(
              row.innerWidth !== null && Math.abs(row.innerWidth - row.width) <= 1,
              `${scenario.name}: ${name} expanded fields take the full row width`,
            );
            assert.ok(
              row.innerLeft !== null &&
                row.innerRight !== null &&
                row.innerLeft >= row.left - 1 &&
                row.innerRight <= row.right + 1,
              `${scenario.name}: ${name} expanded fields stay inside its row`,
            );
            assert.ok(
              row.firstTop !== null && row.secondTop !== null && Math.abs(row.firstTop - row.secondTop) <= 0.5,
              `${scenario.name}: ${name} expanded fields share a top`,
            );
            assert.ok(
              row.firstLeft !== null && row.secondLeft !== null && row.secondLeft > row.firstLeft,
              `${scenario.name}: ${name} expanded fields sit in two columns`,
            );
          }
          assert.deepEqual(layout.radius?.cornerLabels, ["Top left", "Top right", "Bottom right", "Bottom left"]);
          for (const label of layout.radius?.cornerLabelRects ?? []) {
            assert.ok(
              label !== null && label.width > 0 && label.height > 0,
              `${scenario.name}: corner label is visible`,
            );
          }
          assert.ok(
            layout.pairs.width !== null &&
              layout.pairs.height !== null &&
              Math.abs(layout.pairs.width - layout.pairs.height) <= 0.5,
            `${scenario.name}: W (${layout.pairs.width}) and H (${layout.pairs.height}) fields share a top`,
          );
          assert.ok(
            layout.pairs.top !== null &&
              layout.pairs.right !== null &&
              Math.abs(layout.pairs.top - layout.pairs.right) <= 0.5,
            `${scenario.name}: Top (${layout.pairs.top}) and Right (${layout.pairs.right}) fields share a top`,
          );
        },
        { width: scenario.width, height: 1600 },
      );
    }
  },
);

const setInspectorRefusal = async (page: HarnessPage, refusal: unknown) => {
  await page.evaluate(
    (next) =>
      (
        globalThis as unknown as { __inspectorPanelApi: { setRefusal: (value: unknown) => Promise<void> } }
      ).__inspectorPanelApi.setRefusal(next),
    refusal,
  );
};

const refusalFor = (patch: Record<string, unknown>) => ({
  frameId: "art-1",
  nodeId: "0/0/0",
  targetName: "Button “Book a ride”",
  property: "opacity",
  label: "Opacity",
  savedText: "50%",
  savedInline: "",
  reason: "refused",
  stage: "server",
  ...patch,
});

const refusalLayoutOf = (page: HarnessPage, message: string) =>
  evaluateScript<{
    readonly count: number;
    readonly role: string | null;
    readonly id: string | null;
    readonly notice: {
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    } | null;
    readonly grid: {
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    } | null;
    readonly inGrid: boolean;
    readonly field: {
      readonly label: string | null;
      readonly invalid: string | null;
      readonly describedBy: readonly string[];
      readonly top: number;
      readonly bottom: number;
    } | null;
    readonly buttons: readonly { readonly name: string; readonly height: number; readonly width: number }[];
  }>(
    page,
    String.raw`(() => {
      const panel = document.querySelector("section[aria-label='Properties']");
      if (panel === null) throw new Error("Properties panel is missing");
      const boxOf = (element) => {
        if (element === null) return null;
        const rect = element.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      };
      const message = ${JSON.stringify(message)};
      const matches = Array.from(panel.querySelectorAll("p[role='status']")).filter(
        (entry) => entry.textContent === message,
      );
      const paragraph = matches[0] ?? null;
      const notice = paragraph?.parentElement ?? null;
      const grid = notice?.closest(".inspector-property-grid") ?? panel.querySelector(".inspector-property-grid");
      const label = "Opacity";
      const field = panel.querySelector('input[aria-label="' + label + '"]');
      const buttons = Array.from(panel.querySelectorAll("button"))
        .filter((button) => ["Try again", "Use saved value"].includes(button.textContent?.trim() ?? ""))
        .map((button) => ({ name: button.textContent?.trim() ?? "", height: button.getBoundingClientRect().height, width: button.getBoundingClientRect().width }));
      return {
        count: matches.length,
        role: paragraph?.getAttribute("role") ?? null,
        id: paragraph?.getAttribute("id") ?? null,
        notice: boxOf(notice),
        grid: boxOf(grid),
        inGrid: notice !== null && grid !== null && grid.contains(notice),
        field: field === null ? null : {
          label: field.getAttribute("aria-label"),
          invalid: field.getAttribute("aria-invalid"),
          describedBy: (field.getAttribute("aria-describedby") ?? "").split(" ").filter((entry) => entry !== ""),
          top: field.getBoundingClientRect().top,
          bottom: field.getBoundingClientRect().bottom,
        },
        buttons,
      };
    })()`,
  );

type InspectorScrollState = {
  readonly scrollTop: number;
  readonly bodyTop: number;
  readonly bodyBottom: number;
  readonly fieldTop: number;
  readonly fieldBottom: number;
  readonly noticeTop: number;
  readonly noticeBottom: number;
  readonly buttonBottom: number;
  readonly active: string | null;
  readonly pageTop: number;
  readonly pageLeft: number;
  readonly htmlTop: number;
  readonly bodyTopScroll: number;
  readonly frameTop: number;
  readonly otherScrolled: readonly string[];
};

const inspectorScrollStateOf = (page: HarnessPage, message: string) =>
  evaluateScript<InspectorScrollState>(
    page,
    String.raw`(() => {
      const panel = document.querySelector("section[aria-label='Properties']");
      if (panel === null) throw new Error("Properties panel is missing");
      const body = panel.lastElementChild;
      if (!(body instanceof HTMLElement)) throw new Error("Properties body is missing");
      const bodyRect = body.getBoundingClientRect();
      const field = panel.querySelector('input[aria-label="Opacity"]');
      if (!(field instanceof HTMLElement)) throw new Error("Opacity field is missing");
      const fieldRect = field.getBoundingClientRect();
      const matches = Array.from(panel.querySelectorAll("p[role='status']")).filter(
        (entry) => entry.textContent === ${JSON.stringify(message)},
      );
      const notice = matches[0]?.parentElement ?? null;
      const noticeRect = notice?.getBoundingClientRect() ?? null;
      const buttons = Array.from(panel.querySelectorAll("button"))
        .filter((button) => ["Try again", "Use saved value"].includes(button.textContent?.trim() ?? ""))
        .map((button) => button.getBoundingClientRect());
      const scrolling = document.scrollingElement;
      const otherScrolled = Array.from(document.querySelectorAll("*"))
        .filter(
          (element) =>
            element instanceof HTMLElement &&
            element !== body &&
            (element.scrollTop !== 0 || element.scrollLeft !== 0),
        )
        .map(
          (element) =>
            element.tagName +
            ":" +
            (element.getAttribute("aria-label") ?? "") +
            ":" +
            element.scrollTop +
            ":" +
            element.scrollLeft,
        );
      return {
        scrollTop: body.scrollTop,
        bodyTop: bodyRect.top,
        bodyBottom: bodyRect.bottom,
        fieldTop: fieldRect.top,
        fieldBottom: fieldRect.bottom,
        noticeTop: noticeRect?.top ?? 0,
        noticeBottom: noticeRect?.bottom ?? 0,
        buttonBottom: buttons.reduce((max, rect) => Math.max(max, rect.bottom), 0),
        active: document.activeElement?.getAttribute("aria-label") ?? null,
        pageTop: scrolling?.scrollTop ?? 0,
        pageLeft: scrolling?.scrollLeft ?? 0,
        htmlTop: document.documentElement.scrollTop,
        bodyTopScroll: document.body.scrollTop,
        frameTop: document.querySelector("[data-artifact-frame]")?.scrollTop ?? 0,
        otherScrolled,
      };
    })()`,
  );

const placeOpacityAtBottom = async (page: HarnessPage) => {
  await evaluateScript<void>(
    page,
    String.raw`(() => {
      const panel = document.querySelector("section[aria-label='Properties']");
      if (panel === null) throw new Error("Properties panel is missing");
      const body = panel.lastElementChild;
      if (!(body instanceof HTMLElement)) throw new Error("Properties body is missing");
      const field = panel.querySelector('input[aria-label="Opacity"]');
      if (!(field instanceof HTMLElement)) throw new Error("Opacity field is missing");
      const bodyRect = body.getBoundingClientRect();
      const fieldRect = field.getBoundingClientRect();
      body.scrollTop = Math.max(0, body.scrollTop + fieldRect.bottom - bodyRect.bottom + 10);
      field.focus({ preventScroll: true });
    })()`,
  );
  await evaluateScript<void>(
    page,
    "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))))",
  );
};

testBrowser(
  "a refused save sits under its field, names border and shadow colors for assistive technology, and returns focus",
  async () => {
    await openInspectorPanelHarness(async (page) => {
      await selectInspectorElement(page);
      await openAllAppearanceRows(page);
      const names = await evaluateScript<readonly string[]>(
        page,
        String.raw`Array.from(document.querySelectorAll("section[aria-label='Properties'] [aria-label]"))
          .map((element) => element.getAttribute("aria-label"))`,
      );
      for (const label of [
        "Border color",
        "Border color hex",
        "Border color alpha",
        "Shadow color",
        "Shadow color hex",
        "Shadow color alpha",
      ]) {
        assert.equal(names.includes(label), true, `${label} is named for assistive technology`);
      }
      const visibleColorLabels = await evaluateScript<number>(
        page,
        String.raw`Array.from(document.querySelectorAll("section[aria-label='Properties'] [data-inspector-row] > div:first-child > span:first-child"))
          .filter((label) => label.textContent?.trim() === "Color").length`,
      );
      assert.ok(visibleColorLabels >= 3, "the visible label stays Color on text, border and shadow");

      await page.locator('input[aria-label="Opacity"]').focus();
      const message = "Opacity was not saved. The saved value is 50%.";
      await setInspectorRefusal(page, refusalFor({}));
      await page.getByText(message).waitFor({ timeout: 10_000 });
      const state = await refusalLayoutOf(page, message);
      assert.equal(state.count, 1, "the message is announced once");
      assert.equal(state.role, "status");
      assert.ok(state.id !== null && state.id !== "");
      assert.equal(state.field?.label, "Opacity");
      assert.equal(state.field?.invalid, "true");
      assert.equal(state.field?.describedBy.includes(state.id), true, "the field points at the message");
      assert.ok(state.notice !== null && state.grid !== null);
      assert.ok(Math.abs(state.notice.left - state.grid.left) <= 1, "the notice starts at the grid edge");
      assert.ok(Math.abs(state.notice.width - state.grid.width) <= 1, "the notice takes the full grid width");
      assert.ok(state.notice.top >= (state.field?.bottom ?? 0) - 1, "the notice is under the field");
      assert.ok(state.notice.top - (state.field?.bottom ?? 0) <= 80, "the notice is directly under the field");
      for (const name of ["Try again", "Use saved value"]) {
        const button = state.buttons.find((entry) => entry.name === name);
        assert.ok(button !== undefined, `${name} is present`);
        assert.ok(Math.abs(button.height - 44) <= 0.5, `${name} is 44 px high in the bottom sheet`);
      }
      assert.equal(
        await evaluateScript<string | null>(page, `document.activeElement?.getAttribute("aria-label") ?? null`),
        "Opacity",
        "focus does not move when the message appears",
      );

      await page.getByRole("button", { name: "Use saved value" }).click();
      await until(
        () =>
          evaluateScript<{ readonly message: string; readonly active: string | null }>(
            page,
            String.raw`({
              message: document.querySelector("section[aria-label='Properties'] p[role='status']")?.textContent ?? "",
              active: document.activeElement?.getAttribute("aria-label") ?? null,
            })`,
          ),
        (next) => !next.message.includes("Opacity was not saved") && next.active === "Opacity",
        "Use saved value clears the message and focuses the field",
      );

      await page.locator('input[aria-label="Fill hex"]').focus();
      const fillMessage = "Fill was not saved. The saved value is #ff0000.";
      await setInspectorRefusal(
        page,
        refusalFor({ property: "fill", label: "Fill", savedText: "#ff0000", attempted: "#00ff00" }),
      );
      await page.getByText(fillMessage).waitFor({ timeout: 10_000 });
      const fillState = await refusalLayoutOf(page, fillMessage);
      assert.equal(fillState.count, 1);
      assert.ok(fillState.id !== null && fillState.id !== "");
      assert.equal(fillState.field?.label, "Opacity");
      const fillHex = await evaluateScript<{
        readonly invalid: string | null;
        readonly describedBy: readonly string[];
      }>(
        page,
        String.raw`(() => {
          const field = document.querySelector('section[aria-label="Properties"] input[aria-label="Fill hex"]');
          return {
            invalid: field?.getAttribute("aria-invalid") ?? null,
            describedBy: (field?.getAttribute("aria-describedby") ?? "").split(" ").filter((entry) => entry !== ""),
          };
        })()`,
      );
      assert.equal(fillHex.invalid, "true");
      const fillMessageId = await evaluateScript<string | null>(
        page,
        String.raw`Array.from(document.querySelectorAll("section[aria-label='Properties'] p[role='status']"))
          .find((entry) => entry.textContent === "Fill was not saved. The saved value is #ff0000.")?.getAttribute("id") ?? null`,
      );
      assert.ok(fillMessageId !== null && fillHex.describedBy.includes(fillMessageId));
      await page.getByRole("button", { name: "Try again" }).click();
      await until(
        () =>
          evaluateScript<{ readonly present: boolean; readonly active: string | null }>(
            page,
            String.raw`({
              present: Array.from(document.querySelectorAll("section[aria-label='Properties'] p[role='status']"))
                .some((entry) => entry.textContent === "Fill was not saved. The saved value is #ff0000."),
              active: document.activeElement?.getAttribute("aria-label") ?? null,
            })`,
          ),
        (next) => !next.present && next.active === "Fill hex",
        "a successful Try again clears the message and focuses the field",
      );
      const actions = await evaluateScript<{ readonly retry: number; readonly saved: number }>(
        page,
        `globalThis.__inspectorPanelApi.actions()`,
      );
      assert.equal(actions.retry, 1);
      assert.equal(actions.saved, 1);
    });
  },
);

testBrowser(
  "a refusal inside an expanded compound row sits under the failed field and a collapsed one under its row",
  async () => {
    await openInspectorPanelHarness(async (page) => {
      await selectInspectorElement(page);
      const message = "Border was not saved. The saved value is 3px solid #112233.";
      const refusal = refusalFor({
        property: "border",
        label: "Border",
        savedText: "3px solid #112233",
        attempted: {
          width: 3,
          style: "solid",
          color: { hex: "#445566", alpha: 100 },
          sides: ["top", "right", "bottom", "left"],
        },
      });
      await setInspectorRefusal(page, refusal);
      await page.getByText(message).waitFor({ timeout: 10_000 });
      const collapsed = await refusalLayoutOf(page, message);
      assert.equal(collapsed.count, 1);
      assert.ok(collapsed.id !== null && collapsed.id !== "");
      const collapsedGeometry = await evaluateScript<{
        readonly noticeTop: number;
        readonly toggleBottom: number;
        readonly gridWidth: number;
        readonly noticeWidth: number;
      }>(
        page,
        String.raw`(() => {
          const panel = document.querySelector("section[aria-label='Properties']");
          const paragraph = Array.from(panel.querySelectorAll("p[role='status']")).find(
            (entry) => entry.textContent === ${JSON.stringify(message)},
          );
          const notice = paragraph?.parentElement;
          const toggle = panel.querySelector('button[aria-label="Border details"]');
          const grid = panel.querySelector(".inspector-property-grid");
          return {
            noticeTop: notice?.getBoundingClientRect().top ?? 0,
            toggleBottom: toggle?.getBoundingClientRect().bottom ?? 0,
            gridWidth: grid?.getBoundingClientRect().width ?? 0,
            noticeWidth: notice?.getBoundingClientRect().width ?? 0,
          };
        })()`,
      );
      assert.ok(collapsedGeometry.noticeTop >= collapsedGeometry.toggleBottom - 1);
      assert.ok(Math.abs(collapsedGeometry.noticeWidth - collapsedGeometry.gridWidth) <= 1);

      await page.getByRole("button", { name: "Border details" }).click();
      await page.locator('input[aria-label="Border color hex"]').waitFor({ timeout: 10_000 });
      const expanded = await evaluateScript<{
        readonly messageCount: number;
        readonly noticeTop: number;
        readonly colorBottom: number;
        readonly widthTop: number;
        readonly colorInvalid: string | null;
        readonly colorDescribedBy: readonly string[];
        readonly messageId: string | null;
      }>(
        page,
        String.raw`(() => {
          const panel = document.querySelector("section[aria-label='Properties']");
          const paragraphs = Array.from(panel.querySelectorAll("p[role='status']")).filter(
            (entry) => entry.textContent === ${JSON.stringify(message)},
          );
          const paragraph = paragraphs[0] ?? null;
          const notice = paragraph?.parentElement ?? null;
          const color = panel.querySelector('input[aria-label="Border color hex"]');
          const width = panel.querySelector('input[aria-label="Width"]');
          return {
            messageCount: paragraphs.length,
            noticeTop: notice?.getBoundingClientRect().top ?? 0,
            colorBottom: color?.getBoundingClientRect().bottom ?? 0,
            widthTop: width?.getBoundingClientRect().top ?? 0,
            colorInvalid: color?.getAttribute("aria-invalid") ?? null,
            colorDescribedBy: (color?.getAttribute("aria-describedby") ?? "").split(" ").filter((entry) => entry !== ""),
            messageId: paragraph?.getAttribute("id") ?? null,
          };
        })()`,
      );
      assert.equal(expanded.messageCount, 1, "expanding the row does not repeat the message");
      assert.ok(expanded.noticeTop >= expanded.colorBottom - 1, "the notice is under the border color field");
      assert.ok(expanded.noticeTop < expanded.widthTop, "the notice comes before the next border field");
      assert.equal(expanded.colorInvalid, "true");
      assert.ok(expanded.messageId !== null && expanded.colorDescribedBy.includes(expanded.messageId));
    });
  },
);

testBrowser("a refused save notice and its 44 px buttons fit at 320, 390 and 200% text", async () => {
  const scenarios = [
    { name: "320 px", width: 320, textScale: false },
    { name: "390 px", width: 390, textScale: false },
    { name: "200% text", width: 390, textScale: true },
  ] as const;
  for (const scenario of scenarios) {
    await openInspectorPanelHarness(
      async (page) => {
        await selectInspectorElement(page);
        await openAllAppearanceRows(page);
        if (scenario.textScale) {
          await evaluateScript<void>(
            page,
            String.raw`(() => {
              const panel = document.querySelector("section[aria-label='Properties']");
              if (panel === null) throw new Error("Properties panel is missing");
              const elements = Array.from(panel.querySelectorAll("*")).filter((element) => element instanceof HTMLElement);
              const sizes = elements.map((element) => Number.parseFloat(getComputedStyle(element).fontSize));
              elements.forEach((element, index) => {
                const size = sizes[index] ?? 0;
                if (Number.isFinite(size) && size > 0) element.style.fontSize = (size * 2) + "px";
              });
            })()`,
          );
        }
        for (const refusal of [
          refusalFor({}),
          refusalFor({ property: "fill", label: "Fill", savedText: "#ff0000", attempted: "#00ff00" }),
          refusalFor({ property: "text-align", label: "Align", savedText: "left", attempted: "right" }),
          refusalFor({ property: "text", label: "Content", savedText: "Book a ride", attempted: "Book a tour" }),
          refusalFor({
            property: "border",
            label: "Border",
            savedText: "3px solid #112233",
            attempted: {
              width: 3,
              style: "solid",
              color: { hex: "#445566", alpha: 100 },
              sides: ["top", "right", "bottom", "left"],
            },
          }),
          refusalFor({
            property: "radius",
            label: "Radius",
            savedText: "4px 8px 4px 4px",
            attempted: { topLeft: 9, topRight: 8, bottomRight: 4, bottomLeft: 4 },
          }),
          refusalFor({
            property: "shadow",
            label: "Shadow",
            savedText: "0px 4px 12px #000000",
            attempted: { color: { hex: "#000000", alpha: 100 }, x: 1, y: 4, blur: 12 },
          }),
        ]) {
          await setInspectorRefusal(page, refusal);
          const message = `${String(refusal.label)} was not saved. The saved value is ${String(refusal.savedText)}.`;
          await page.getByText(message).waitFor({ timeout: 10_000 });
          const layout = await panelLayoutOf(page);
          assert.ok(
            layout.bodyScrollWidth <= layout.bodyClientWidth + 1,
            `${scenario.name}/${String(refusal.label)}: body scrolls horizontally`,
          );
          assert.deepEqual(
            layout.outOfBounds,
            [],
            `${scenario.name}/${String(refusal.label)}: nothing leaves the panel`,
          );
          assert.deepEqual(layout.overlaps, [], `${scenario.name}/${String(refusal.label)}: no text overlaps`);
          assert.deepEqual(layout.cutInputs, [], `${scenario.name}/${String(refusal.label)}: no input text is cut`);
          const notice = await refusalLayoutOf(page, message);
          assert.equal(notice.count, 1, `${scenario.name}/${String(refusal.label)}: announced once`);
          assert.ok(notice.notice !== null && notice.grid !== null);
          if (refusal.property !== "text")
            assert.equal(notice.inGrid, true, `${scenario.name}/${String(refusal.label)}: notice sits inside the grid`);
          assert.ok(
            Math.abs(notice.notice.width - notice.grid.width) <= 1,
            `${scenario.name}/${String(refusal.label)}: notice takes the full grid width`,
          );
          for (const name of ["Try again", "Use saved value"]) {
            const button = notice.buttons.find((entry) => entry.name === name);
            assert.ok(button !== undefined, `${scenario.name}/${String(refusal.label)}: ${name} is present`);
            assert.ok(
              Math.abs(button.height - 44) <= 0.5,
              `${scenario.name}/${String(refusal.label)}: ${name} is 44 px high (${button.height})`,
            );
          }
        }
      },
      { width: scenario.width, height: 1600 },
    );
  }
});

testBrowser(
  "a refused save scrolls only the Properties scroll area to show the field and whole message on desktop and in the bottom sheet",
  async () => {
    const scenarios = [
      { name: "desktop", viewport: { width: 1280, height: 700 } },
      { name: "bottom sheet", viewport: { width: 390, height: 700 } },
    ] as const;
    for (const scenario of scenarios) {
      await openInspectorPanelHarness(async (page) => {
        await selectInspectorElement(page);
        await placeOpacityAtBottom(page);
        const message = "Opacity was not saved. The saved value is 50%.";
        const before = await inspectorScrollStateOf(page, message);
        assert.equal(before.active, "Opacity");
        await setInspectorRefusal(page, refusalFor({}));
        await page.getByText(message).waitFor({ timeout: 10_000 });
        let previous = await inspectorScrollStateOf(page, message);
        const after = await until(
          async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
            const next = await inspectorScrollStateOf(page, message);
            const stable = next.scrollTop === previous.scrollTop;
            previous = next;
            return { state: next, stable };
          },
          (value) =>
            value.stable &&
            value.state.scrollTop > before.scrollTop &&
            value.state.noticeBottom <= value.state.bodyBottom + 0.5,
          `${scenario.name}: the refusal scrolls into view`,
        ).then((value) => value.state);
        assert.ok(
          after.noticeBottom <= after.bodyBottom + 0.5,
          `${scenario.name}: the whole notice is visible (${after.noticeBottom} vs ${after.bodyBottom})`,
        );
        assert.ok(
          after.noticeBottom >= after.bodyBottom - 2,
          `${scenario.name}: the panel scrolls only the least distance (${after.noticeBottom} vs ${after.bodyBottom})`,
        );
        assert.ok(after.fieldTop >= after.bodyTop - 0.5, `${scenario.name}: the field top stays visible`);
        assert.ok(after.fieldBottom <= after.bodyBottom + 0.5, `${scenario.name}: the field bottom stays visible`);
        assert.ok(after.buttonBottom <= after.bodyBottom + 0.5, `${scenario.name}: both buttons are visible`);
        assert.equal(after.active, "Opacity", `${scenario.name}: focus does not move`);
        assert.equal(after.pageTop, 0, `${scenario.name}: the page does not scroll`);
        assert.equal(after.pageLeft, 0);
        assert.equal(after.htmlTop, 0);
        assert.equal(after.bodyTopScroll, 0);
        assert.equal(after.frameTop, 0, `${scenario.name}: the canvas does not scroll`);
        assert.deepEqual(after.otherScrolled, [], `${scenario.name}: no other scroll container moves`);

        await evaluateScript<void>(
          page,
          String.raw`(() => {
              const panel = document.querySelector("section[aria-label='Properties']");
              const body = panel?.lastElementChild;
              if (body instanceof HTMLElement) body.scrollTop = Math.max(0, body.scrollTop - 60);
            })()`,
        );
        const away = await inspectorScrollStateOf(page, message);
        assert.ok(away.scrollTop < after.scrollTop, `${scenario.name}: the person can scroll away`);
        await page.evaluate(() =>
          (
            globalThis as unknown as { __inspectorPanelApi: { setText: (text: string) => Promise<void> } }
          ).__inspectorPanelApi.setText("Book a tour"),
        );
        await until(
          () =>
            evaluateScript<string>(
              page,
              `(() => document.querySelector("section[aria-label='Properties'] h2")?.textContent ?? "")()`,
            ),
          (text) => text === "Book a tour",
          `${scenario.name}: the panel re-renders`,
        );
        const stayed = await inspectorScrollStateOf(page, message);
        assert.equal(
          stayed.scrollTop,
          away.scrollTop,
          `${scenario.name}: the panel does not scroll again after the person scrolls away`,
        );
      }, scenario.viewport);
    }
  },
);

testBrowser("a refused save reveal has no animation when reduced motion is set", async () => {
  await openInspectorPanelHarness(async (page) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await selectInspectorElement(page);
    await placeOpacityAtBottom(page);
    const message = "Opacity was not saved. The saved value is 50%.";
    const before = await inspectorScrollStateOf(page, message);
    await evaluateScript<void>(
      page,
      String.raw`(() => {
        const state = globalThis;
        state.__refusalScrollCalls = [];
        const proto = Element.prototype;
        state.__originalScrollTo = proto.scrollTo;
        proto.scrollTo = function (...args) {
          const options = args[0];
          if (options !== undefined && typeof options === "object" && options !== null) {
            state.__refusalScrollCalls.push({
              behavior: options.behavior ?? null,
              top: options.top ?? null,
              className: this.className,
              tag: this.tagName,
            });
          }
          return state.__originalScrollTo.apply(this, args);
        };
      })()`,
    );
    await setInspectorRefusal(page, refusalFor({}));
    await page.getByText(message).waitFor({ timeout: 10_000 });
    const after = await inspectorScrollStateOf(page, message);
    const calls = await evaluateScript<
      readonly {
        readonly behavior: string | null;
        readonly top: number | null;
        readonly className: string;
        readonly tag: string;
      }[]
    >(page, "globalThis.__refusalScrollCalls ?? []");
    assert.equal(calls.length, 1, "one scroll is requested");
    assert.equal(calls[0]?.behavior, "instant", "reduced motion scrolls without animation");
    assert.ok(after.scrollTop > before.scrollTop, "the panel scrolls to the notice");
    assert.ok(after.noticeBottom <= after.bodyBottom + 0.5, "the whole notice is visible immediately");
    assert.ok(after.noticeBottom >= after.bodyBottom - 2, "the scroll is the least distance");
  });
});

testBrowser("a refusal for another selection leaves the Properties scroll alone", async () => {
  await openInspectorPanelHarness(async (page) => {
    await selectInspectorElement(page);
    await placeOpacityAtBottom(page);
    const message = "Opacity was not saved. The saved value is 50%.";
    const otherMessage = "Button “Book a ride”: Opacity was not saved. The saved value is 50%.";
    const before = await inspectorScrollStateOf(page, message);
    await setInspectorRefusal(page, refusalFor({ nodeId: "0/0/1" }));
    await page.getByText(otherMessage).waitFor({ timeout: 10_000 });
    await evaluateScript<void>(
      page,
      "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))))",
    );
    const after = await inspectorScrollStateOf(page, otherMessage);
    assert.equal(after.scrollTop, before.scrollTop, "no scroll when the failed field belongs to another selection");
    assert.equal(after.active, "Opacity", "focus does not move");
    assert.equal(after.pageTop, 0);
    assert.equal(after.frameTop, 0);
  });
});

testBrowser(
  "a changed element reading updates the header and status without a new selection announcement",
  async () => {
    await openInspectorPanelHarness(async (page) => {
      assert.equal(await page.getByRole("switch", { name: "Lock artboard" }).count(), 1);
      await selectInspectorElement(page);
      const status = () =>
        evaluateScript<string>(
          page,
          `document.querySelector('section[aria-label="Properties"] p[role="status"].sr-only')?.textContent ?? ""`,
        );
      await until(status, (text) => text === "Button “Book a ride”", "the first reading announces");
      await page.evaluate(() =>
        (
          globalThis as unknown as { __inspectorPanelApi: { setText: (text: string) => Promise<void> } }
        ).__inspectorPanelApi.setText("Book a tour"),
      );
      const after = await evaluateScript<{ readonly heading: string; readonly status: string }>(
        page,
        `(() => ({
        heading: document.querySelector('section[aria-label="Properties"] h2')?.textContent ?? "",
        status: document.querySelector('section[aria-label="Properties"] p[role="status"].sr-only')?.textContent ?? "",
      }))()`,
      );
      assert.equal(after.heading, "Book a tour");
      assert.equal(after.status, "Button “Book a tour”");
    });
  },
);

testBrowser("changing another border part writes the resolved width and never names a tag", async () => {
  await openInspectorPanelHarness(async (page) => {
    await selectInspectorElement(page);
    await page.getByText("3px solid #112233").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Border details" }).click();
    await page.getByRole("combobox", { name: "Style" }).click();
    await page.getByRole("option", { name: "dashed" }).click();
    const patches = await page.evaluate(() =>
      (
        globalThis as unknown as {
          __inspectorPanelApi: {
            patches: () => {
              readonly target: { readonly name: string };
              readonly ops: readonly {
                readonly kind: string;
                readonly name?: string;
                readonly value?: string | null;
              }[];
            }[];
          };
        }
      ).__inspectorPanelApi.patches(),
    );
    const last = patches.at(-1);
    assert.ok(last !== undefined, "the border edit reached the interior session");
    assert.equal(last.target.name, "Button “Book a ride” in Trail landing");
    assert.deepEqual(
      last.ops.filter((op) => op.kind === "inline-style"),
      [
        { kind: "inline-style", name: "border-width", value: "3px" },
        { kind: "inline-style", name: "border-style", value: "dashed" },
        { kind: "inline-style", name: "border-color", value: "#112233" },
      ],
    );
  });
});

testBrowser("a non-Design card keeps its previous iframe while uncached replacement content loads", async () => {
  await openCardHarness(async (page) => {
    await until(
      async () => (await cardSnapshot(page)).ready,
      (ready) => ready,
      "the first preview becomes ready",
    );
    await page.evaluate(() => {
      const view = globalThis as unknown as {
        __cardControl: { hold: boolean; nextHtml: string };
        __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> };
      };
      view.__cardControl.hold = true;
      view.__cardControl.nextHtml = '<!doctype html><html><body><h1 id="hero">Two</h1><p>Same copy</p></body></html>';
      view.__cardApi.set({ replaceWhileLoading: false });
    });
    await page.evaluate(() => {
      const doc = (globalThis as unknown as { document: { querySelector: (q: string) => unknown } }).document;
      const frame = doc.querySelector("#card-frame iframe");
      if (frame === null) throw new Error("the first iframe is missing");
      (globalThis as unknown as { __firstIframe?: unknown }).__firstIframe = frame;
    });
    await page.evaluate(() =>
      (
        globalThis as unknown as { __cardApi: { set: (patch: Record<string, unknown>) => Promise<void> } }
      ).__cardApi.set({ variant: "two" }),
    );
    await until(
      () =>
        page.evaluate(
          () =>
            (globalThis as unknown as { __cardCalls: { fetch: string[] } }).__cardCalls.fetch.filter((url) =>
              url.includes("frame-1"),
            ).length,
        ),
      (count) => count >= 2,
      "the replacement pick is requested and held",
    );
    const during = await page.evaluate(() => {
      const doc = (
        globalThis as unknown as {
          document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
        }
      ).document;
      const frame = doc.querySelector("#card-frame iframe");
      return {
        mounted: frame !== null,
        same: frame === (globalThis as unknown as { __firstIframe?: unknown }).__firstIframe,
        keepsOldContent: frame?.getAttribute("srcdoc")?.includes("One") ?? false,
      };
    });
    assert.deepEqual(during, { mounted: true, same: true, keepsOldContent: true });
    await page.evaluate(() => {
      const view = globalThis as unknown as {
        __cardControl: { hold: boolean; waiters: (() => void)[] };
      };
      view.__cardControl.hold = false;
      for (const release of view.__cardControl.waiters.splice(0)) release();
    });
    await until(
      () =>
        page.evaluate(() => {
          const doc = (
            globalThis as unknown as {
              document: { querySelector: (q: string) => { getAttribute: (n: string) => string | null } | null };
            }
          ).document;
          return doc.querySelector("#card-frame iframe")?.getAttribute("srcdoc")?.includes("Two") ?? false;
        }),
      (loaded) => loaded,
      "the replacement content loads into the kept iframe",
    );
    const after = await page.evaluate(() => {
      const doc = (globalThis as unknown as { document: { querySelector: (q: string) => unknown } }).document;
      const frame = doc.querySelector("#card-frame iframe");
      return {
        mounted: frame !== null,
        same: frame === (globalThis as unknown as { __firstIframe?: unknown }).__firstIframe,
      };
    });
    assert.deepEqual(
      after,
      { mounted: true, same: true },
      "the shared card never tears down its iframe for uncached content",
    );
  });
});

type InspectMode = "reader" | "commenter" | "oldVersion" | "lockedEditor" | "editor";

type InspectLayout = "N1" | "N2" | "N3" | "N3a" | "N4" | "N5" | "N6" | "N7";

type InspectState = {
  readonly selected: readonly string[];
  readonly artboardSelected: string | null;
  readonly activeFrame: string | null;
  readonly locked: boolean;
  readonly updates: number;
  readonly commits: number;
  readonly edits: number;
  readonly lockedAttempts: number;
  readonly pans: number;
  readonly current: number;
  readonly selects: readonly string[];
};

type InspectControl = { readonly label: string; readonly disabled: boolean };

type InspectPanel = {
  readonly sections: readonly string[];
  readonly text: string;
  readonly inputs: readonly InspectControl[];
  readonly switches: readonly InspectControl[];
  readonly comboboxes: readonly InspectControl[];
  readonly buttons: readonly InspectControl[];
};

const inspectState = (page: HarnessPage) =>
  page.evaluate(() =>
    (globalThis as unknown as { __inspectHarness: { state: () => InspectState } }).__inspectHarness.state(),
  );

const inspectCall = (page: HarnessPage, method: string, ...args: unknown[]) =>
  page.evaluate(
    (input: { readonly method: string; readonly args: readonly unknown[] }) => {
      const api = (globalThis as unknown as { __inspectHarness: Record<string, (...values: unknown[]) => unknown> })
        .__inspectHarness;
      api[input.method]?.(...input.args);
    },
    { method, args },
  );

const inspectPanel = (page: HarnessPage) =>
  page.evaluate(() => {
    const doc = (
      globalThis as unknown as {
        document: {
          querySelector: (query: string) => {
            readonly textContent: string | null;
            querySelectorAll: (query: string) => ArrayLike<{
              getAttribute: (name: string) => string | null;
              hasAttribute: (name: string) => boolean;
              textContent: string | null;
            }>;
          } | null;
        };
      }
    ).document;
    const panel = doc.querySelector("[data-artifact-floating-panel]");
    if (panel === null) throw new Error("missing panel");
    const disabledOf = (node: {
      hasAttribute: (name: string) => boolean;
      getAttribute: (name: string) => string | null;
    }) => node.hasAttribute("disabled") || node.getAttribute("aria-disabled") === "true";
    const controls = (query: string) =>
      Array.from(panel.querySelectorAll(query)).map((node) => ({
        label: node.getAttribute("aria-label") ?? (node.textContent ?? "").trim(),
        disabled: disabledOf(node),
      }));
    return {
      sections: Array.from(panel.querySelectorAll("[data-inspector-section]")).map(
        (node) => node.getAttribute("data-inspector-section") ?? "",
      ),
      text: panel.textContent ?? "",
      inputs: controls("input, textarea, select"),
      switches: controls('[role="switch"]'),
      comboboxes: controls('[role="combobox"]'),
      buttons: controls("button"),
    };
  });

const inspectBox = (page: HarnessPage, selector: string) =>
  page.evaluate((query: string) => {
    const doc = (
      globalThis as unknown as {
        document: {
          querySelector: (
            q: string,
          ) => { getBoundingClientRect: () => { left: number; top: number; width: number; height: number } } | null;
        };
      }
    ).document;
    const element = doc.querySelector(query);
    if (element === null) throw new Error("missing " + query);
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }, selector);

const inspectClickFrame = async (page: HarnessPage) => {
  const box = await inspectBox(page, '.canvas-frame[data-frame-id="frame-1"]');
  await page.mouse.click(box.left + box.width - 20, box.top + box.height - 20);
};

const inspectClickNode = async (page: HarnessPage, id: string, options: { readonly shift?: boolean } = {}) => {
  const box = await inspectBox(page, `[data-node-id="${id}"]`);
  if (options.shift === true) await page.keyboard.down("Shift");
  await page.mouse.click(box.left + box.width / 2, box.top + box.height / 2);
  if (options.shift === true) await page.keyboard.up("Shift");
};

const inspectDrag = async (page: HarnessPage, x: number, y: number) => {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y + 12);
  await page.mouse.up();
};

const inspectLayerRow = async (page: HarnessPage, label: string) => {
  await page.evaluate((text: string) => {
    const doc = (
      globalThis as unknown as {
        document: {
          querySelectorAll: (query: string) => ArrayLike<{
            textContent: string | null;
            click: () => void;
          }>;
        };
      }
    ).document;
    const rows = Array.from(doc.querySelectorAll('[aria-label="Artboard layers"] [role="button"]'));
    const row = rows.find((node) => (node.textContent ?? "").trim() === text);
    if (row === undefined) throw new Error("missing layer row " + text);
    row.click();
  }, label);
};

const INSPECT_LAYOUTS: readonly {
  readonly layout: InspectLayout;
  readonly selection: readonly string[];
  readonly targets: readonly string[];
  readonly sections: readonly string[];
  readonly actions: readonly string[];
  readonly keyInput?: string;
}[] = [
  { layout: "N1", selection: [], targets: [], sections: ["size", "arrange"], actions: [] },
  {
    layout: "N2",
    selection: ["rect-1"],
    targets: ["rect-1"],
    sections: ["position", "appearance"],
    actions: ["Bring to front", "Send to back", "Delete"],
    keyInput: "Radius",
  },
  {
    layout: "N3",
    selection: ["text-1"],
    targets: ["text-1"],
    sections: ["content", "typography", "position"],
    actions: ["Delete"],
    keyInput: "Content",
  },
  {
    layout: "N3a",
    selection: ["note-1"],
    targets: ["note-1"],
    sections: ["content", "typography", "annotation", "position"],
    actions: ["Delete"],
    keyInput: "Content",
  },
  {
    layout: "N4",
    selection: ["image-1"],
    targets: ["image-1"],
    sections: ["image", "position"],
    actions: ["Bring to front", "Send to back", "Delete"],
  },
  {
    layout: "N5",
    selection: ["path-1"],
    targets: ["path-1"],
    sections: ["stroke", "position"],
    actions: ["Delete"],
    keyInput: "Stroke width",
  },
  {
    layout: "N6",
    selection: ["rect-1", "rect-2"],
    targets: ["rect-1", "rect-2"],
    sections: ["appearance"],
    actions: ["Bring to front", "Send to back", "Delete"],
    keyInput: "Radius",
  },
  {
    layout: "N7",
    selection: ["rect-1", "text-1"],
    targets: ["rect-1", "text-1"],
    sections: ["summary"],
    actions: ["Bring to front", "Send to back", "Delete"],
  },
];

const selectInspectLayout = async (page: HarnessPage, row: (typeof INSPECT_LAYOUTS)[number]) => {
  await inspectClickFrame(page);
  for (const [index, id] of row.targets.entries()) await inspectClickNode(page, id, { shift: index > 0 });
};

const assertInspectControls = (mode: InspectMode, row: (typeof INSPECT_LAYOUTS)[number], panel: InspectPanel) => {
  const label = `${mode}/${row.layout}`;
  const editMode = mode === "editor" || mode === "lockedEditor";
  const readOnlyMode = mode === "reader" || mode === "commenter";
  const oldVersionMode = mode === "oldVersion";
  const sections = [
    ...row.sections.filter((section) => !(readOnlyMode && row.layout === "N1" && section === "arrange")),
    ...(editMode && row.actions.length > 0 ? ["actions"] : []),
  ];
  assert.deepEqual(panel.sections, sections, `${label} sections`);
  if (readOnlyMode) {
    assert.equal(panel.text.includes("Arrange"), false, `${label} has no Arrange section`);
    assert.equal(panel.text.includes("You’re viewing an old version."), false, `${label} has no old version notice`);
    assert.equal(panel.text.includes("This artboard is locked."), false, `${label} has no locked notice`);
    assert.equal(panel.inputs.length, 0, `${label} has no edit field`);
    assert.equal(panel.switches.length, 0, `${label} has no switch`);
    assert.equal(panel.comboboxes.length, 0, `${label} has no select`);
    for (const action of row.actions) {
      assert.equal(
        panel.buttons.some((button) => button.label === action),
        false,
        `${label} hides ${action}`,
      );
    }
    if (row.layout === "N1") assert.match(panel.text, /Frame · Page 1/, `${label} keeps the page name`);
    return;
  }
  if (oldVersionMode) {
    assert.equal(panel.text.includes("You’re viewing an old version."), true, `${label} keeps the reason`);
    assert.equal(panel.text.includes("Go to current version"), true, `${label} keeps Go to current version`);
    assert.equal(panel.text.includes("This artboard is locked."), false, `${label} has no locked notice`);
    assert.equal(panel.inputs.length, 0, `${label} has no edit field`);
    assert.equal(panel.switches.length, 0, `${label} has no switch`);
    assert.equal(panel.comboboxes.length, 0, `${label} has no select`);
    assert.equal(panel.sections.includes("actions"), false, `${label} has no actions section`);
    for (const action of row.actions) {
      assert.equal(
        panel.buttons.some((button) => button.label === action),
        false,
        `${label} hides ${action}`,
      );
    }
    if (row.layout === "N1") {
      assert.equal(panel.text.includes("Arrange"), true, `${label} keeps Arrange`);
      assert.equal(panel.text.includes("Page 1"), true, `${label} shows the page value`);
      assert.equal(panel.text.includes("Lock artboard"), true, `${label} shows Lock artboard`);
      assert.equal(panel.text.includes("Not locked"), true, `${label} shows the lock value`);
    }
    return;
  }
  if (mode === "lockedEditor") {
    assert.equal(panel.text.includes("This artboard is locked."), true, `${label} keeps the locked notice`);
    assert.equal(
      panel.buttons.some((button) => button.label === "Unlock artboard"),
      true,
      `${label} keeps Unlock`,
    );
  } else {
    assert.equal(panel.text.includes("This artboard is locked."), false, `${label} has no locked notice`);
    assert.equal(
      panel.buttons.some((button) => button.label === "Unlock artboard"),
      false,
      `${label} has no Unlock`,
    );
  }
  for (const action of row.actions) {
    const button = panel.buttons.find((entry) => entry.label === action);
    assert.ok(button !== undefined, `${label} has ${action}`);
    assert.equal(button.disabled, mode === "lockedEditor", `${label} ${action} disabled state`);
  }
  if (row.layout === "N1") {
    const page = panel.comboboxes.find((entry) => entry.label === "Page");
    assert.ok(page !== undefined, `${label} has the Page select`);
    assert.equal(page.disabled, mode === "lockedEditor", `${label} Page disabled state`);
    assert.equal(panel.switches.length, 1, `${label} has the Lock artboard switch`);
    return;
  }
  if (row.keyInput === undefined) {
    assert.equal(panel.inputs.length, 0, `${label} has no edit field`);
    return;
  }
  const input = panel.inputs.find((entry) => entry.label === row.keyInput);
  assert.ok(input !== undefined, `${label} has ${row.keyInput}`);
  assert.equal(input.disabled, mode === "lockedEditor", `${label} ${row.keyInput} disabled state`);
};

const testInspectBrowser = (name: string, run: () => Promise<void>) =>
  test(name, { skip: NO_BROWSER_REASON, timeout: 60_000 }, run);

testInspectBrowser(
  "every role selects the same native object by click, sends no inspection write and shows the same controls",
  async () => {
    const modes: readonly InspectMode[] = ["reader", "commenter", "oldVersion", "lockedEditor", "editor"];
    for (const mode of modes) {
      await openInspectHarness(
        async (page) => {
          for (const row of INSPECT_LAYOUTS) {
            await inspectCall(page, "resetCalls");
            await selectInspectLayout(page, row);
            const expectedSelection = row.selection;
            const state = await until(
              () => inspectState(page),
              (value) =>
                value.selected.join(",") === expectedSelection.join(",") &&
                (row.layout !== "N1" || value.artboardSelected === "frame-1"),
              `${mode}/${row.layout} selects ${expectedSelection.join(",")}`,
            );
            assert.deepEqual(state.selected, expectedSelection, `${mode}/${row.layout} selection`);
            if (row.layout === "N1") assert.equal(state.artboardSelected, "frame-1");
            const panel = await inspectPanel(page);
            assertInspectControls(mode, row, panel);
            await inspectCall(page, "resetCalls");
            if (row.layout === "N1") {
              const frameBox = await inspectBox(page, '.canvas-frame[data-frame-id="frame-1"]');
              await inspectDrag(page, frameBox.left + frameBox.width - 20, frameBox.top + frameBox.height - 20);
            } else {
              const first = row.targets[0] as string;
              const box = await inspectBox(page, `[data-node-id="${first}"]`);
              await inspectDrag(page, box.left + box.width / 2, box.top + box.height / 2);
            }
            const afterDrag = await inspectState(page);
            if (mode === "editor") {
              assert.ok(afterDrag.updates > 0, `${mode}/${row.layout} editor drag updates`);
              assert.ok(afterDrag.commits > 0, `${mode}/${row.layout} editor drag commits`);
            } else {
              assert.equal(afterDrag.updates, 0, `${mode}/${row.layout} drag sends no update`);
              assert.equal(afterDrag.commits, 0, `${mode}/${row.layout} drag sends no commit`);
              assert.equal(afterDrag.edits, 0, `${mode}/${row.layout} drag sends no edit`);
            }
          }
          for (const entry of ["loose-rect", "loose-note"]) {
            await inspectClickFrame(page);
            await inspectClickNode(page, entry);
            const loose = await until(
              () => inspectState(page),
              (value) => value.selected.length === 1 && value.selected[0] === entry,
              `${mode} selects ${entry}`,
            );
            assert.deepEqual(loose.selected, [entry], `${mode} loose selection`);
          }
          await inspectClickFrame(page);
          await inspectLayerRow(page, "Rectangle 1");
          const layered = await until(
            () => inspectState(page),
            (value) => value.selected.join(",") === "rect-1",
            `${mode} selects a layer row`,
          );
          assert.deepEqual(layered.selected, ["rect-1"], `${mode} layer selection`);
        },
        { mode },
      );
    }
  },
);

testInspectBrowser("touch selects the frame and then the object and note for every role", async () => {
  const modes: readonly InspectMode[] = ["reader", "commenter", "oldVersion", "lockedEditor", "editor"];
  for (const mode of modes) {
    await openInspectHarness(
      async (page) => {
        const frameBox = await inspectBox(page, '.canvas-frame[data-frame-id="frame-1"]');
        await page.touchscreen.tap(frameBox.left + frameBox.width - 20, frameBox.top + frameBox.height - 20);
        const frameState = await until(
          () => inspectState(page),
          (value) => value.artboardSelected === "frame-1",
          `${mode} touch selects the frame`,
        );
        assert.deepEqual(frameState.selected, [], `${mode} frame selection`);
        const nodeBox = await inspectBox(page, '[data-node-id="rect-1"]');
        await page.touchscreen.tap(nodeBox.left + nodeBox.width / 2, nodeBox.top + nodeBox.height / 2);
        const objectState = await until(
          () => inspectState(page),
          (value) => value.selected.join(",") === "rect-1",
          `${mode} touch selects the rectangle`,
        );
        assert.deepEqual(objectState.selected, ["rect-1"], `${mode} touch object selection`);
        const noteBox = await inspectBox(page, '[data-node-id="loose-note"]');
        await page.touchscreen.tap(noteBox.left + noteBox.width / 2, noteBox.top + noteBox.height / 2);
        const noteState = await until(
          () => inspectState(page),
          (value) => value.selected.join(",") === "loose-note",
          `${mode} touch selects the note`,
        );
        assert.deepEqual(noteState.selected, ["loose-note"], `${mode} touch note selection`);
      },
      { mode, touch: true },
    );
  }
});

testInspectBrowser("a locked native artboard hides the object handles and restores them after Unlock", async () => {
  await openInspectHarness(
    async (page) => {
      await inspectClickNode(page, "rect-1");
      await until(
        () => inspectState(page),
        (value) => value.selected.join(",") === "rect-1",
        "the rectangle is selected",
      );
      const counts = () =>
        page.evaluate(() => {
          const doc = (
            globalThis as unknown as {
              document: {
                querySelector: (query: string) => unknown;
                querySelectorAll: (query: string) => ArrayLike<unknown>;
              };
            }
          ).document;
          return {
            outline: doc.querySelector(".canvas-node-selected") !== null,
            handles: Array.from(doc.querySelectorAll("[data-handle]")).length,
          };
        });
      assert.deepEqual(await counts(), { outline: true, handles: 3 });
      await inspectCall(page, "setFrameLocked", true);
      await until(counts, (value) => value.handles === 0, "locking hides the native handles");
      assert.deepEqual(await counts(), { outline: true, handles: 0 });
      await inspectCall(page, "setFrameLocked", false);
      await until(counts, (value) => value.handles === 3, "unlocking restores the native handles");
      assert.deepEqual(await counts(), { outline: true, handles: 3 });
      assert.deepEqual((await inspectState(page)).selected, ["rect-1"], "the selection survives Unlock");
    },
    { mode: "editor" },
  );
});

testInspectBrowser(
  "a locked HTML artboard keeps the interior outline and restores its handles after Unlock",
  async () => {
    await openStageHarness(async (page) => {
      const counts = () =>
        page.evaluate(() => {
          const doc = (
            globalThis as unknown as {
              document: { querySelectorAll: (query: string) => ArrayLike<unknown> };
            }
          ).document;
          return {
            outline: Array.from(doc.querySelectorAll(".canvas-interior-outline")).length,
            handles: Array.from(doc.querySelectorAll(".canvas-interior-handle")).length,
          };
        });
      await until(counts, (value) => value.handles === 4, "the HTML selection starts with four handles");
      assert.deepEqual(await counts(), { outline: 1, handles: 4 });
      await page.evaluate(() =>
        (
          globalThis as unknown as { __stageApi: { setFrameLocked: (locked: boolean) => Promise<void> } }
        ).__stageApi.setFrameLocked(true),
      );
      await until(counts, (value) => value.handles === 0, "locking hides the HTML handles");
      assert.deepEqual(await counts(), { outline: 1, handles: 0 });
      await page.evaluate(() =>
        (
          globalThis as unknown as { __stageApi: { setFrameLocked: (locked: boolean) => Promise<void> } }
        ).__stageApi.setFrameLocked(false),
      );
      await until(counts, (value) => value.handles === 4, "unlocking restores the HTML handles");
      assert.deepEqual(await counts(), { outline: 1, handles: 4 });
    });
  },
);

testBrowser("two submenus in one menu open one at a time", async () => {
  await openMenuHarness(async (page) => {
    const state = () =>
      page.evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: {
              querySelectorAll: (selector: string) => Iterable<{ getAttribute: (name: string) => string | null }>;
            };
          }
        ).document;
        return {
          menus: Array.from(doc.querySelectorAll('[role="menu"]')).map((node) => ({
            label: node.getAttribute("aria-label"),
            state: node.getAttribute("data-state"),
          })),
        };
      });
    await page.getByRole("button", { name: "Open actions" }).click();
    await until(
      async () => (await state()).menus.some((menu) => menu.label === "Actions" && menu.state === "open"),
      (ready) => ready,
      "the menu opens",
    );
    await page.getByRole("menuitem", { name: "Submenu one" }).hover();
    await until(
      async () => (await state()).menus.some((menu) => menu.label === "Submenu one" && menu.state === "open"),
      (ready) => ready,
      "the first submenu opens",
    );
    await page.getByRole("menuitem", { name: "Submenu two" }).hover();
    await until(
      async () => {
        const open = (await state()).menus.filter((menu) => menu.state === "open" && menu.label?.startsWith("Submenu"));
        return open.length === 1 && open[0]?.label === "Submenu two";
      },
      (ready) => ready,
      "the second submenu opens and the first closes",
    );
    const open = await state();
    assert.deepEqual(
      open.menus.filter((menu) => menu.state === "open").map((menu) => menu.label),
      ["Actions", "Submenu two"],
      "only one submenu is open in the menu",
    );
    await page.getByRole("menuitem", { name: "Two", exact: true }).click();
    const picked = await page.evaluate(
      () => (globalThis as unknown as { __menuApi: { state: () => { picked: string } } }).__menuApi.state().picked,
    );
    assert.equal(picked, "two");
  });
});

test(
  "a late name changes the bar label and keeps the focused button, its actions and its handlers quiet",
  { skip: NO_BROWSER_REASON },
  async () => {
    const shared = await harnessOf();
    const address = shared.server.httpServer?.address();
    if (address === null || address === undefined || typeof address === "string")
      throw new Error("the harness server has no port");
    const page = await shared.browser.newPage();
    type Bar = {
      readonly getAttribute: (name: string) => string | null;
      readonly querySelector: (selector: string) => Bar | null;
      readonly querySelectorAll: (selector: string) => Iterable<Bar>;
      readonly focus: () => void;
    };
    type Host = {
      readonly document: { readonly activeElement: unknown; readonly querySelector: (selector: string) => Bar | null };
      readonly __barApi: { readonly setName: (name: string) => void; readonly calls: () => string[] };
      __held?: unknown;
    };
    const read = () =>
      page.evaluate(() => {
        const host = globalThis as unknown as Host;
        const toolbar = host.document.querySelector("[data-selection-bar] [role='toolbar']");
        return {
          label: toolbar?.getAttribute("aria-label") ?? null,
          actions: [...(toolbar?.querySelectorAll("[data-selection-action]") ?? [])].map((button) =>
            button.getAttribute("data-selection-action"),
          ),
          focused: host.__held !== undefined && host.document.activeElement === host.__held,
          calls: host.__barApi.calls(),
        };
      });
    try {
      await page.goto(`http://127.0.0.1:${address.port}/__menu_harness__?bar=1`);
      await page.getByRole("toolbar", { name: "Actions for Heading", exact: true }).waitFor({ timeout: 90_000 });
      await page.evaluate(() => {
        const host = globalThis as unknown as Host;
        const button = host.document.querySelector("[data-selection-bar] [data-selection-action='duplicate']");
        button?.focus();
        host.__held = button;
      });
      const before = await read();
      assert.equal(before.focused, true);
      assert.deepEqual(before.actions, ["edit-text", "insert", "duplicate", "delete", "properties"]);
      const next = "Heading “Ride the ridge”";
      await page.evaluate((name: string) => (globalThis as unknown as Host).__barApi.setName(name), next);
      const after = await until(read, (state) => state.label !== before.label, "the late name reaches the bar");
      assert.equal(after.label, `Actions for ${next}`);
      assert.equal(after.focused, true, "the same button node stays mounted and focused");
      assert.deepEqual(after.actions, before.actions);
      assert.deepEqual(after.calls, []);
    } finally {
      await page.close();
    }
  },
);
