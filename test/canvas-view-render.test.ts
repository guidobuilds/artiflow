import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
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
  CANVAS_STILL_LOADING_REASON,
  canvasArrangeOf,
  canvasControlsOf,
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
import { radixSsrPlugin } from "./helpers/radix-ssr-plugin.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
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
let inspectorModule: Record<string, unknown>;
let stageModule: Record<string, unknown>;
let headerModule: Record<string, unknown>;
let elementModule: Record<string, unknown>;
let shimPagesModule: Record<string, unknown>;
let shimTooltipModule: Record<string, unknown>;
let pageModule: Record<string, unknown>;
let commentsModule: Record<string, unknown>;
let toastModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
try {
  barModule = await server.ssrLoadModule("/src/canvas/chrome/CanvasBar.tsx");
  zoomModule = await server.ssrLoadModule("/src/canvas/chrome/ZoomControl.tsx");
  pagesModule = await server.ssrLoadModule("/src/canvas/chrome/PagesPanel.tsx");
  inspectorModule = await server.ssrLoadModule("/src/canvas/inspector/SelectionInspector.tsx");
  stageModule = await server.ssrLoadModule("/src/canvas/stage/CanvasStage.tsx");
  pageModule = await server.ssrLoadModule("/src/canvas/CanvasEditorPage.tsx");
  commentsModule = await server.ssrLoadModule("/src/canvas/scene-comments.tsx");
  toastModule = await server.ssrLoadModule("/src/components/ui/toast.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  headerModule = await shimServer.ssrLoadModule("/src/canvas/stage/ArtboardHeader.tsx");
  elementModule = await shimServer.ssrLoadModule("/src/canvas/stage/ElementBar.tsx");
  shimPagesModule = await shimServer.ssrLoadModule("/src/canvas/chrome/PagesPanel.tsx");
  shimTooltipModule = await shimServer.ssrLoadModule("/src/components/ui/tooltip.tsx");
} catch (error) {
  await server.close();
  await shimServer.close();
  throw error;
}

after(async () => {
  await server.close();
  await shimServer.close();
});

const CanvasBar = barModule.CanvasBar as ComponentType<Record<string, unknown>>;
const ZoomControl = zoomModule.ZoomControl as ComponentType<Record<string, unknown>>;
const PagesPanel = pagesModule.PagesPanel as ComponentType<Record<string, unknown>>;
const SelectionInspector = inspectorModule.SelectionInspector as ComponentType<Record<string, unknown>>;
const CanvasEmptyState = stageModule.CanvasEmptyState as ComponentType<Record<string, unknown>>;
const ArtboardHeader = headerModule.ArtboardHeader as ComponentType<Record<string, unknown>>;
const ElementBar = elementModule.ElementBar as ComponentType<Record<string, unknown>>;
const ShimPagesPanel = shimPagesModule.PagesPanel as ComponentType<Record<string, unknown>>;
const ShimTooltipProvider = shimTooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;
const CanvasLoading = pageModule.CanvasLoading as ComponentType<Record<string, unknown>>;
const SceneComments = commentsModule.SceneComments as ComponentType<{ value: unknown; children?: ReactNode }>;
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
  assert.equal(canvasKeyActionOf({ key: "v", target: typing }, editable, true), null);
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

test("a multi-selection inspector renders the Arrange section with the count, actions and blocked reason", () => {
  const enabled = withProvider(
    createElement(SelectionInspector, {
      title: "Selection",
      count: 2,
      control: { kind: "enabled" },
      onBringToFront: () => {},
      onSendToBack: () => {},
      onDelete: () => {},
      onClose: () => {},
    }),
  );
  assert.match(enabled, /aria-label="Arrange"/);
  assert.match(enabled, />Arrange</);
  assert.match(enabled, />2 selected</);
  assert.deepEqual(buttonLabels(enabled), [
    "Close",
    "Bring selection to front",
    "Send selection to back",
    "Delete selection",
  ]);
  for (const label of ["Bring selection to front", "Send selection to back", "Delete selection"])
    assert.equal(buttonTag(enabled, label).includes('aria-disabled="true"'), false);
  const blocked = withProvider(
    createElement(SelectionInspector, {
      title: "Frame A",
      count: 3,
      control: { kind: "blocked", reason: CANVAS_LOCKED_REASON },
      onBringToFront: () => {},
      onSendToBack: () => {},
      onDelete: () => {},
      onClose: () => {},
    }),
  );
  assert.match(blocked, />3 selected</);
  assert.match(blocked, />Frame A</);
  for (const label of ["Bring selection to front", "Send selection to back", "Delete selection"])
    assert.equal(buttonTag(blocked, label).includes('aria-disabled="true"'), true);
  assert.equal(/\sdisabled(?:\s|=|>)/.test(blocked), false);
  const absent = withProvider(
    createElement(SelectionInspector, {
      title: "Selection",
      count: 2,
      control: { kind: "absent" },
      onBringToFront: () => {},
      onSendToBack: () => {},
      onDelete: () => {},
      onClose: () => {},
    }),
  );
  assert.equal(absent.includes('aria-label="Arrange"'), false);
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

const oldVersionHeader = (editEnabled: boolean, writeReason: string | null = OLD_VERSION_REASON) =>
  withShim(
    createElement(ArtboardHeader, {
      controls: canvasControlsOf({ access: "edit", readOnly: false }),
      name: "Board",
      width: 400,
      scale: 1,
      shown: true,
      selected: true,
      locked: false,
      live: false,
      ready: true,
      writeReason: editEnabled ? null : writeReason,
      pageId: "page-1",
      pages: [
        { id: "page-1", name: "Web" },
        { id: "page-2", name: "Mobile" },
      ],
      onFocus: () => {},
      onInteract: () => {},
      onPresent: () => {},
      onToggleLock: () => {},
      onMoveToPage: () => {},
      onExport: () => {},
    }),
  );

const elementBarMarkup = (writeReason: string | null, busy = false) =>
  withShim(
    createElement(ElementBar, {
      controls: canvasControlsOf({ access: "edit", readOnly: false }),
      tag: "div",
      left: 10,
      top: 20,
      anchor: "above",
      inverse: 1,
      busy,
      writeReason,
      canSelectParent: false,
      canEditText: true,
      onSelectParent: () => {},
      onEditText: () => {},
      onInsert: () => {},
      onStructure: () => {},
    }),
  );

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

test("an old version keeps the header and element bar blocked with the version sentence", () => {
  const header = oldVersionHeader(false);
  const lock = tagBefore(header, "Lock position", "div");
  assert.match(lock, /aria-disabled="true"/);
  assert.equal(hasNativeDisabled(lock), false, "Lock position is not natively disabled");
  const move = tagBefore(header, "Mobile", "div");
  assert.match(move, /aria-disabled="true"/);
  assert.equal(hasNativeDisabled(move), false, "Move to page is not natively disabled");
  assert.equal(header.includes(OLD_VERSION_REASON), true);
  const editable = oldVersionHeader(true);
  const freeLock = tagBefore(editable, "Lock position", "div");
  assert.equal(freeLock.includes("aria-disabled"), false, "an enabled version leaves Lock free");
  assert.equal(editable.includes(OLD_VERSION_REASON), false);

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
