import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createServer } from "vite";

import type { ArtifactControls } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { SceneFrame } from "@artiflow/domain/scene";
import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";

import { canvasTopControlsOf } from "../apps/dashboard/src/canvas/canvas-access.ts";
import { canvasPlayBarItems } from "../apps/dashboard/src/canvas/canvas-play-tools.ts";
import {
  presentFrameOf,
  presentPageFramesOf,
  presentScaleOf,
  presentStepOf,
} from "../apps/dashboard/src/canvas/canvas-present.ts";
import { canvasSearch, parseCanvasSearch, presentMigrationOf } from "../apps/dashboard/src/lib/route-search.ts";
import { radixSsrPlugin } from "./helpers/radix-ssr-plugin.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  plugins: [radixSsrPlugin()],
  ssr: {
    noExternal: ["@radix-ui/react-dropdown-menu", "@radix-ui/react-popover", "@radix-ui/react-tooltip"],
  },
  server: { middlewareMode: true },
  logLevel: "silent",
});

let playModule: Record<string, unknown>;
let commentsModule: Record<string, unknown>;
let actionBarModule: Record<string, unknown>;
let topBarModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
let toastModule: Record<string, unknown>;
try {
  playModule = await server.ssrLoadModule("/src/canvas/stage/PlayMode.tsx");
  commentsModule = await server.ssrLoadModule("/src/canvas/scene-comments.tsx");
  actionBarModule = await server.ssrLoadModule("/src/components/chrome/action-bar.tsx");
  topBarModule = await server.ssrLoadModule("/src/canvas/chrome/TopBar.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  toastModule = await server.ssrLoadModule("/src/components/ui/toast.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const PlayMode = playModule.PlayMode as ComponentType<Record<string, unknown>>;
const playFixedLayoutOf = playModule.playFixedLayoutOf as (
  stage: { w: number; h: number },
  frame: { w: number; h: number },
  full: boolean,
) => { scale: number; top: string };
const SceneComments = commentsModule.SceneComments as ComponentType<{ value: unknown; children?: ReactNode }>;
const ActionBar = actionBarModule.ActionBar as ComponentType<Record<string, unknown>>;
const TopBar = topBarModule.TopBar as ComponentType<Record<string, unknown>>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;
const ToastProvider = toastModule.ToastProvider as ComponentType<{ children?: ReactNode }>;

const artboard = (id: string, mode: "fluid" | "fixed", page = "page-1"): SceneFrame =>
  ({
    id,
    name: `Board ${id}`,
    x: 0,
    y: 0,
    w: 1280,
    h: 800,
    page,
    nodes: [],
    html: "<h1>Board</h1>",
    mode,
  }) as unknown as SceneFrame;

const STATUS = {
  state: "saved",
  icon: "check",
  hot: false,
  title: "Saved and published",
  text: "Everyone with access sees this version.",
  actions: [],
  opensItself: false,
};

const pinsValue = (patch: Record<string, unknown> = {}) => ({
  kind: "canvas",
  permission: { create: true, reply: true, resolve: true },
  selecting: false,
  setSelecting: () => {},
  pickEpoch: 0,
  expirePicks: () => {},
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
  layoutKey: "play:1280",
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

const playMarkup = (patch: Record<string, unknown> = {}, pins: Record<string, unknown> = {}) => {
  const client = new QueryClient();
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        SceneComments,
        { value: pinsValue(pins) },
        createElement(PlayMode, {
          frame: artboard("board-a", "fluid"),
          designId: "artifact-1",
          systemSignature: "",
          width: 1280,
          onWidth: () => {},
          hasPrevious: false,
          hasNext: true,
          onStep: () => {},
          onRestart: () => {},
          full: false,
          onFullToggle: () => {},
          published: false,
          publishedRevision: null,
          onExit: () => {},
          ...patch,
        }),
      ),
    ),
  );
};

const playFacts = {
  comparing: false,
  oldVersion: false,
  frames: 3,
  looseNodes: 0,
  playable: true,
  anchorable: true,
  playing: true,
  step: { index: 0, total: 3 },
  fixedWidth: false,
};

const controlsFor = (access: ArtifactAccess = "owner", patch: Record<string, unknown> = {}): ArtifactControls =>
  canvasTopControlsOf({ ...playFacts, role: access, agentWorking: false, ...patch });

const barMarkup = (patch: Record<string, unknown> = {}) => {
  const items = canvasPlayBarItems({
    controls: controlsFor(),
    width: 1280,
    index: 0,
    total: 3,
    full: false,
    picking: false,
    composing: false,
    onRestart: () => {},
    onStep: () => {},
    onWidth: () => {},
    onFullToggle: () => {},
    onComment: () => {},
    ...patch,
  });
  return renderToStaticMarkup(
    createElement(TooltipProvider, null, createElement(ActionBar, { label: "Tools", items, placement: "float" })),
  );
};

const buttonLabels = (html: string): string[] =>
  [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((match) => match[1] ?? "");

const buttonTag = (html: string, label: string): string =>
  [...html.matchAll(/<button[^>]*>/g)].map((match) => match[0]).find((tag) => tag.includes(`aria-label="${label}"`)) ??
  "";

const topBarMarkup = (playing: boolean) => {
  const client = new QueryClient();
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        TooltipProvider,
        null,
        createElement(
          ToastProvider,
          null,
          createElement(
            SceneComments,
            { value: pinsValue() },
            createElement(TopBar, {
              artifactId: "artifact-1",
              documentTitle: "Café Norte",
              revisionNumber: 2,
              canDelete: true,
              controls: controlsFor("owner", { playing }),
              status: STATUS,
              statusActions: {},
              oldVersion: false,
              revisionsOpen: false,
              onToggleRevisions: () => {},
              onReturnRevisions: () => {},
              onPlay: () => {},
              playing,
              onExit: () => {},
              onReload: () => {},
              onRenamed: () => {},
              viewerHref: "/artifact/artifact-1",
            }),
          ),
        ),
      ),
    ),
  );
};

test("a legacy focus link and a present link open Play on that frame and keep the width", () => {
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "board-a", width: "390" }), {
    view: "play",
    frame: "board-a",
    width: 390,
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "board-a" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus", frame: "board-a", width: "999" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ present: "board-a" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(parseCanvasSearch({ present: "board-a", width: 390 }), {
    view: "play",
    frame: "board-a",
    width: 390,
  });
  assert.deepEqual(parseCanvasSearch({ view: "focus" }), {});
  assert.deepEqual(parseCanvasSearch({ present: "  board-a  " }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  for (const bogus of ["", "   ", 3, null, true, ["board-a"]]) {
    assert.deepEqual(parseCanvasSearch({ present: bogus }), {}, JSON.stringify(bogus));
  }
  assert.deepEqual(canvasSearch({ view: "play", frame: "board-a", width: 390 }), {
    view: "play",
    frame: "board-a",
    width: 390,
  });
  assert.deepEqual(canvasSearch({}), {}, "leaving Play leaves nothing in the URL");
  assert.deepEqual(parseCanvasSearch(canvasSearch({ view: "play", frame: "board-a" })), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.equal(JSON.stringify(canvasSearch({ view: "play", frame: "board-a" })).includes("focus"), false);
  assert.deepEqual(presentMigrationOf({ present: "board-a" }), {
    view: "play",
    frame: "board-a",
    width: DEFAULT_ARTBOARD_VIEWPORT,
  });
  assert.deepEqual(presentMigrationOf({ present: "board-a", view: "focus", frame: "board-b", width: "390" }), {
    view: "play",
    frame: "board-b",
    width: 390,
  });
  assert.equal(presentMigrationOf({}), null);
});

test("the presented artboard and its page steps come from the scene frames", () => {
  const frames = [artboard("a", "fluid"), artboard("b", "fluid"), artboard("c", "fixed", "page-3")];
  assert.equal(presentFrameOf(frames, "b")?.id, "b");
  assert.equal(presentFrameOf(frames, null), null);
  assert.equal(presentFrameOf(frames, "missing"), null);
  assert.deepEqual(
    presentPageFramesOf(frames, "b", "page-1").map((frame) => frame.id),
    ["a", "b"],
  );
  assert.deepEqual(
    presentPageFramesOf(frames, "c", "page-1").map((frame) => frame.id),
    ["c"],
  );
  assert.deepEqual(presentPageFramesOf(frames, "missing", "page-1"), []);
  const pageFrames = [artboard("one", "fluid"), artboard("two", "fluid"), artboard("three", "fluid")];
  assert.equal(presentStepOf(pageFrames, "two", 1), "three");
  assert.equal(presentStepOf(pageFrames, "two", -1), "one");
  assert.equal(presentStepOf(pageFrames, "three", 1), null, "the last artboard has no next one");
  assert.equal(presentStepOf(pageFrames, "one", -1), null);
  assert.equal(presentStepOf(pageFrames, "zzz", 1), null);
  assert.equal(presentStepOf([], "one", 1), null);
});

test("the artboard keeps its size or fits the stage like the old presentation", () => {
  assert.equal(presentScaleOf({ w: 1440, h: 900 }, { w: 390, h: 600 }), 1, "a smaller artboard keeps its size");
  assert.equal(presentScaleOf({ w: 400, h: 400 }, { w: 200, h: 200 }), 1);
  const fitted = presentScaleOf({ w: 1000, h: 800 }, { w: 390, h: 844 });
  assert.ok(fitted < 1 && fitted > 0, "an artboard taller than the viewport shrinks to fit");
  assert.equal(presentScaleOf({ w: 1000, h: 800 }, { w: 2000, h: 1600 }), Math.min(936 / 2000, 736 / 1600));
  assert.equal(presentScaleOf({ w: 0, h: 0 }, { w: 390, h: 844 }), 1, "an unmeasured stage never scales to zero");
});

test("PlayMode renders the stage, the fluid artboard and the phone frame reflow", () => {
  const fluid = playMarkup();
  assert.match(fluid, /data-play-stage=""/);
  assert.match(fluid, /role="region"/);
  assert.match(fluid, /aria-label="Playing Board board-a"/);
  assert.match(fluid, /data-full="false"/);
  assert.match(fluid, /class="canvas-play-artboard"/);
  assert.match(fluid, /data-fluid="true"/);
  assert.match(fluid, /data-width="1280"/);
  assert.match(fluid, /class="canvas-play-scene"/);
  const phone = playMarkup({ width: 390 });
  assert.match(phone, /data-width="390"/);
  assert.match(phone, /canvas-play-artboard/);
});

test("PlayMode keeps the fixed artboard sizing and toggles full screen", () => {
  const fixed = playMarkup({ frame: artboard("board-fixed", "fixed"), full: false });
  assert.match(fixed, /data-fluid="false"/);
  assert.match(fixed, /style="[^"]*width:1280px;height:800px/);
  assert.match(fixed, /style="[^"]*top:calc\(50% - 16px\)/);
  assert.match(fixed, /style="[^"]*transform:translate\(-50%, -50%\) scale\(1\)/);
  const full = playMarkup({ frame: artboard("board-fixed", "fixed"), full: true });
  assert.match(full, /data-full="true"/);
  assert.match(full, /style="[^"]*top:50%/);
});

test("a fixed artboard keeps 32 px above and 64 px below the tools while not full screen", () => {
  const stage = { w: 1280, h: 748 };
  const frame = { w: 1280, h: 800 };
  const play = playFixedLayoutOf(stage, frame, false);
  assert.equal(play.scale, (748 - 32 - 64) / 800);
  assert.equal(play.top, "calc(50% - 16px)", "the 32/64 region centres 16 px above the stage centre");
  const height = frame.h * play.scale;
  const centre = stage.h * 0.5 - 16;
  assert.equal(centre - height / 2 - 32, 0, "32 px kept free above the artboard");
  assert.equal(stage.h - (centre + height / 2) - 64, 0, "64 px kept free below the artboard for the tools");
  const widthBound = playFixedLayoutOf({ w: 500, h: 748 }, { w: 1000, h: 800 }, false);
  assert.equal(widthBound.scale, (500 - 64) / 1000);
  const phone = playFixedLayoutOf({ w: 1280, h: 748 }, { w: 390, h: 600 }, false);
  assert.equal(phone.scale, 1, "a fixed artboard smaller than the region keeps its size");
  const full = playFixedLayoutOf(stage, frame, true);
  assert.equal(full.scale, presentScaleOf(stage, frame), "full screen keeps the 32 px padding on every side");
  assert.equal(full.top, "50%", "full screen centres in the whole stage");
});

test("PlayMode draws the shared pins, draft marker and frozen ring while commenting", () => {
  const idle = playMarkup(
    {},
    {
      pins: [{ id: "thread-1", frameId: "board-a", number: 2, left: 10, top: 20 }],
      artboardPins: { "board-a": [{ id: "thread-2", number: 3, left: 30, top: 40 }] },
    },
  );
  assert.match(idle, /class="scene-comment-pin"/);
  assert.match(idle, /aria-label="Comment thread 2"/);
  assert.match(idle, /aria-label="Comment thread 3"/);
  assert.equal(idle.includes("data-frozen"), false);
  const picking = playMarkup({}, { selecting: true });
  assert.match(picking, /data-frozen="true"/);
  assert.match(picking, /class="canvas-play-artboard frozen"/);
  const draft = playMarkup(
    {},
    {
      draft: {
        frameId: "board-a",
        left: 12,
        top: 14,
        label: "Canvas",
        anchor: { kind: "board-point", boardId: "board-a", x: 12, y: 14 },
      },
    },
  );
  assert.match(draft, /data-frozen="true"/);
  assert.match(draft, /class="scene-comment-marker"/);
  assert.match(draft, /data-scene-draft=""/);
});

test("the top bar shows the X Exit while playing and the Play button otherwise", () => {
  const playing = topBarMarkup(true);
  const exit = buttonTag(playing, "Exit");
  assert.match(exit, /aria-label="Exit"/);
  assert.match(playing, /Exit\u2003Esc/);
  assert.equal(playing.includes('aria-label="Play"'), false);
  const idle = topBarMarkup(false);
  assert.match(idle, /aria-label="Play"/);
  assert.equal(idle.includes('aria-label="Exit"'), false);
});

test("the play tools bar renders restart, steps with counter, widths, full screen and comment", () => {
  const html = barMarkup();
  assert.match(html, /role="toolbar"/);
  assert.match(html, /aria-label="Tools"/);
  assert.deepEqual(buttonLabels(html), [
    "Restart from the first screen",
    "Previous screen",
    "Next screen",
    "Phone width",
    "Desktop width",
    "Full screen",
    "Add comment",
  ]);
  assert.match(html, /tabular-nums/);
  assert.match(html, />1 \/ 3</);
  assert.match(html, /Restart from the first screen\u2003R/);
  assert.match(html, /Next screen\u2003→/);
  assert.match(html, /Full screen\u2003F/);
  assert.match(html, /Add comment\u2003C/);
  const previous = buttonTag(html, "Previous screen");
  assert.match(previous, /aria-disabled="true"/);
  assert.equal(/\sdisabled(?:\s|=|>)/.test(previous), false, "blocked tools keep aria-disabled, never disabled");
  assert.match(html, /This is the first one/);
  assert.equal(buttonTag(html, "Next screen").includes("aria-disabled"), false);
  const phone = buttonTag(html, "Phone width");
  assert.match(phone, /@max-\[681px\]:hidden/);
  assert.match(buttonTag(html, "Desktop width"), /@max-\[681px\]:hidden/);
  assert.equal((html.match(/@max-\[681px\]:hidden/g) ?? []).length, 3, "both widths and their separator hide narrow");
  assert.match(html, /<span aria-hidden="true" class="[^"]*@max-\[681px\]:hidden/);
  const comment = buttonTag(html, "Add comment");
  assert.match(comment, /data-scene-comment-toggle=""/);
  assert.equal(comment.includes('aria-pressed="true"'), false);
});

test("the play tools bar shows end reasons, fixed widths, pressed widths and full screen state", () => {
  const last = barMarkup({ controls: controlsFor("owner", { step: { index: 2, total: 3 } }), index: 2 });
  assert.match(buttonTag(last, "Next screen"), /aria-disabled="true"/);
  assert.match(last, /This is the last one/);
  assert.match(last, />3 \/ 3</);
  assert.equal(buttonTag(last, "Previous screen").includes("aria-disabled"), false);
  assert.match(last, /Previous screen\u2003←/);
  const fixed = barMarkup({ controls: controlsFor("owner", { fixedWidth: true }), width: 390 });
  assert.match(buttonTag(fixed, "Phone width"), /aria-disabled="true"/);
  assert.match(buttonTag(fixed, "Desktop width"), /aria-disabled="true"/);
  assert.match(fixed, /This screen has a fixed width/);
  assert.equal(fixed.includes('aria-pressed="true"'), false, "a fixed artboard marks neither width pressed");
  const phone = barMarkup({ width: 390 });
  assert.match(buttonTag(phone, "Phone width"), /aria-pressed="true"/);
  assert.equal(buttonTag(phone, "Desktop width").includes('aria-pressed="true"'), false);
  const desktop = barMarkup({ width: 1280 });
  assert.match(buttonTag(desktop, "Desktop width"), /aria-pressed="true"/);
  const full = barMarkup({ full: true });
  assert.deepEqual(buttonLabels(full).includes("Leave full screen"), true);
  assert.match(full, /Leave full screen\u2003F/);
  const picking = barMarkup({ picking: true });
  assert.match(buttonTag(picking, "Add comment"), /aria-pressed="true"/);
  const viewer = barMarkup({ controls: controlsFor("reader") });
  assert.equal(buttonLabels(viewer).includes("Add comment"), false, "a viewer has no Add comment");
});
