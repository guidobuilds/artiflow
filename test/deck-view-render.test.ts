import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { artifactControlsOf, type ArtifactControls, type ControlState } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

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

let barModule: Record<string, unknown>;
let commentsModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
let deckModule: Record<string, unknown>;
let toastModule: Record<string, unknown>;
try {
  barModule = await server.ssrLoadModule("/src/deck/deck-bar.tsx");
  commentsModule = await server.ssrLoadModule("/src/canvas/scene-comments.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  deckModule = await server.ssrLoadModule("/src/deck/DeckPage.tsx");
  toastModule = await server.ssrLoadModule("/src/components/ui/toast.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const DeckBar = barModule.DeckBar as ComponentType<Record<string, unknown>>;
const DeckZoomBar = barModule.DeckZoomBar as ComponentType<Record<string, unknown>>;
const DeckSlidesDock = barModule.DeckSlidesDock as ComponentType<Record<string, unknown>>;
const DeckLoadingView = deckModule.DeckLoadingView as ComponentType<Record<string, unknown>>;
const SceneComments = commentsModule.SceneComments as ComponentType<{ value: unknown; children?: ReactNode }>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;
const ToastProvider = toastModule.ToastProvider as ComponentType<{ children?: ReactNode }>;

const withProvider = (node: ReactNode) => renderToStaticMarkup(createElement(TooltipProvider, null, node));

const controlsFor = (
  access: ArtifactAccess,
  phase: "ready" | "loading" | "empty" | "old-version" | "compare" = "ready",
  patch: Partial<Parameters<typeof artifactControlsOf>[0]> = {},
): ArtifactControls =>
  artifactControlsOf({
    access,
    artifact: "deck",
    entry: "app",
    phase,
    playing: false,
    agentWorking: false,
    step: phase === "ready" || phase === "old-version" ? { index: 1, total: 3 } : null,
    fixedWidth: false,
    ...patch,
  });

const pinsValue = (patch: Record<string, unknown> = {}) => ({
  kind: "deck",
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

const within = (node: ReactNode, pins: Record<string, unknown> | null = pinsValue()) =>
  withProvider(pins === null ? node : createElement(SceneComments, { value: pins }, node));

const barMarkup = (
  controls: ArtifactControls,
  patch: { index?: number; total?: number; pins?: Record<string, unknown> | null; full?: boolean } = {},
) =>
  within(
    createElement(DeckBar, {
      controls,
      index: patch.index ?? 1,
      total: patch.total ?? 3,
      onStep: () => {},
      full: patch.full,
      onFullToggle: () => {},
    }),
    patch.pins === undefined ? pinsValue() : patch.pins,
  );

const buttonLabels = (html: string): string[] =>
  [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((match) => match[1] ?? "");

const buttonTag = (html: string, label: string): string =>
  [...html.matchAll(/<button[^>]*>/g)].map((match) => match[0]).find((tag) => tag.includes(`aria-label="${label}"`)) ??
  "";

const separatorsOf = (html: string): number => (html.match(/h-5 w-px/g) ?? []).length;

test("the tools bar renders previous, the counter, next and comment in order", () => {
  const html = barMarkup(controlsFor("owner"));
  assert.match(html, /role="toolbar"/);
  assert.match(html, /aria-label="Tools"/);
  assert.deepEqual(buttonLabels(html), ["Previous slide", "Next slide", "Add comment"]);
  assert.match(html, />2 \/ 3</);
  assert.equal(separatorsOf(html), 1);
  assert.equal(/\sdisabled(?:\s|=|>)/.test(html), false, "buttons stay focusable with aria-disabled");
  assert.match(buttonTag(html, "Add comment"), /data-scene-comment-toggle=""/);
  assert.equal(buttonTag(html, "Add comment").includes('aria-pressed="true"'), false);
  assert.equal(buttonTag(html, "Previous slide").includes('aria-disabled="true"'), false);
  assert.equal(buttonTag(html, "Next slide").includes('aria-disabled="true"'), false);
});

test("first, last and single slides keep both arrows grey with their own reason", () => {
  const first = barMarkup(controlsFor("owner", "ready", { step: { index: 0, total: 3 } }), { index: 0, total: 3 });
  assert.match(buttonTag(first, "Previous slide"), /aria-disabled="true"/);
  assert.equal(buttonTag(first, "Next slide").includes('aria-disabled="true"'), false);
  assert.match(first, /This is the first one/);
  assert.match(first, />1 \/ 3</);
  const last = barMarkup(controlsFor("owner", "ready", { step: { index: 2, total: 3 } }), { index: 2, total: 3 });
  assert.match(buttonTag(last, "Next slide"), /aria-disabled="true"/);
  assert.match(last, /This is the last one/);
  assert.match(last, />3 \/ 3</);
  const single = barMarkup(controlsFor("owner", "ready", { step: { index: 0, total: 1 } }), { index: 0, total: 1 });
  assert.match(buttonTag(single, "Previous slide"), /aria-disabled="true"/);
  assert.match(buttonTag(single, "Next slide"), /aria-disabled="true"/);
  assert.match(single, /This is the first one/);
  assert.match(single, /This is the last one/);
  assert.match(single, />1 \/ 1</);
});

test("roles and phases follow the controls table and keep blocked comments grey", () => {
  for (const access of ["owner", "editor", "commenter"] as const) {
    const ready = barMarkup(controlsFor(access));
    assert.deepEqual(buttonLabels(ready), ["Previous slide", "Next slide", "Add comment"], `${access} ready`);
    const oldVersion = barMarkup(controlsFor(access, "old-version"));
    assert.deepEqual(buttonLabels(oldVersion), ["Previous slide", "Next slide", "Add comment"], `${access} old`);
    assert.match(buttonTag(oldVersion, "Add comment"), /aria-disabled="true"/, `${access} old grey comment`);
    for (const phase of ["empty", "loading"] as const) {
      const html = barMarkup(controlsFor(access, phase), { pins: null, index: -1, total: 0 });
      assert.deepEqual(buttonLabels(html), ["Add comment"], `${access}/${phase}`);
      assert.match(buttonTag(html, "Add comment"), /aria-disabled="true"/, `${access}/${phase} grey comment`);
      assert.equal(separatorsOf(html), 0, `${access}/${phase} leaves no dangling separator`);
      assert.equal(html.includes(" / "), false, `${access}/${phase} omits the counter`);
    }
  }
  const ownerOld = barMarkup(controlsFor("owner", "old-version"));
  assert.match(ownerOld, /Go back to the current version to comment/);
  for (const phase of ["empty", "loading"] as const) {
    const html = barMarkup(controlsFor("owner", phase), { pins: null, index: -1, total: 0 });
    assert.match(html, /There’s nothing to comment on yet/);
  }
  for (const phase of ["ready", "old-version"] as const) {
    const viewer = barMarkup(controlsFor("reader", phase));
    assert.deepEqual(buttonLabels(viewer), ["Previous slide", "Next slide"], `viewer ${phase}`);
    assert.equal(separatorsOf(viewer), 0);
    assert.equal(viewer.includes("Add comment"), false);
  }
  for (const phase of ["empty", "loading"] as const) {
    const viewer = barMarkup(controlsFor("reader", phase), { pins: null, index: -1, total: 0 });
    assert.equal(viewer.includes('role="toolbar"'), false, `viewer ${phase} gets no bar`);
  }
});

test("comment permission pending blocks with One moment and a denied permission hides only an enabled action", () => {
  const pending = barMarkup(controlsFor("owner"), {
    pins: pinsValue({ permission: { create: false, reply: false, resolve: false }, status: "loading" }),
  });
  assert.match(buttonTag(pending, "Add comment"), /aria-disabled="true"/);
  assert.match(pending, /One moment/);
  const denied = barMarkup(controlsFor("owner"), {
    pins: pinsValue({ permission: { create: false, reply: false, resolve: false }, status: "ready" }),
  });
  assert.deepEqual(buttonLabels(denied), ["Previous slide", "Next slide"]);
  const oldPending = barMarkup(controlsFor("owner", "old-version"), {
    pins: pinsValue({ permission: { create: false, reply: false, resolve: false }, status: "loading" }),
  });
  assert.deepEqual(buttonLabels(oldPending), ["Previous slide", "Next slide", "Add comment"]);
  assert.match(oldPending, /Go back to the current version to comment/);
});

test("a draft locks slide changes with its reason while the comment action stays", () => {
  const html = barMarkup(controlsFor("owner"), {
    pins: pinsValue({ draft: { frameId: "slide-1", left: 0, top: 0, label: "", anchor: {} } }),
  });
  assert.match(buttonTag(html, "Previous slide"), /aria-disabled="true"/);
  assert.match(buttonTag(html, "Next slide"), /aria-disabled="true"/);
  assert.match(html, /Send or cancel your comment first/);
  assert.equal(buttonTag(html, "Add comment").includes('aria-disabled="true"'), false);
  assert.equal(buttonLabels(html).length, 3);
});

test("comment picking shows Add comment pressed with the single toggle attribute", () => {
  const html = barMarkup(controlsFor("owner"), { pins: pinsValue({ selecting: true }) });
  assert.match(buttonTag(html, "Add comment"), /aria-pressed="true"/);
  assert.match(buttonTag(html, "Add comment"), /data-scene-comment-toggle=""/);
  assert.equal((html.match(/data-scene-comment-toggle/g) ?? []).length, 1);
});

test("the slide zoom dock renders minus, percentage, plus and fit with bound reasons", () => {
  const render = (zoom: number, control: ControlState = { kind: "enabled" }, onlyPercentage = false) =>
    within(
      createElement(DeckZoomBar, {
        zoom,
        control,
        onlyPercentage,
        onChange: () => {},
        onFit: () => {},
      }),
    );
  const middle = render(100);
  assert.match(middle, /role="toolbar"/);
  assert.match(middle, /aria-label="Slide zoom"/);
  assert.deepEqual(buttonLabels(middle), ["Zoom out", "Back to 100%", "Zoom in", "Fit to screen"]);
  assert.match(middle, />100%</);
  assert.equal((middle.match(/<button/g) ?? []).length, 4);
  assert.equal(/\sdisabled(?:\s|=|>)/.test(middle), false);
  assert.match(middle, /right-4/);
  const small = render(50);
  assert.match(buttonTag(small, "Zoom out"), /aria-disabled="true"/);
  assert.equal(buttonTag(small, "Zoom in").includes('aria-disabled="true"'), false);
  assert.match(small, /This is the smallest size/);
  assert.match(small, />50%</);
  const large = render(150);
  assert.match(buttonTag(large, "Zoom in"), /aria-disabled="true"/);
  assert.equal(buttonTag(large, "Zoom out").includes('aria-disabled="true"'), false);
  assert.match(large, /This is the largest size/);
  const compact = render(110, { kind: "enabled" }, true);
  assert.deepEqual(buttonLabels(compact), ["Back to 100%"]);
  assert.match(compact, />110%</);
  const absent = render(100, { kind: "absent" });
  assert.equal(absent.includes('role="toolbar"'), false);
});

test("the slides dock is read-only, lists real numbered names and marks the selected slide", () => {
  const frames = [
    { id: "slide-1", name: "Portada" },
    { id: "slide-2", name: "Un título muy largo que se recorta con puntos suspensivos" },
  ];
  const base = {
    navigator: { kind: "enabled" } as const,
    frames,
    activeId: "slide-2",
    open: false,
    onOpenChange: () => {},
    onSelect: () => {},
    onAfterSelect: () => {},
    composing: false,
  };
  const closed = withProvider(createElement(DeckSlidesDock, base));
  assert.deepEqual(buttonLabels(closed), ["Slides"]);
  assert.match(closed, /aria-expanded="false"/);
  assert.equal(closed.includes('role="listbox"'), false);
  const open = withProvider(createElement(DeckSlidesDock, { ...base, open: true }));
  assert.match(open, /role="listbox"/);
  assert.match(open, /aria-label="Slides"/);
  assert.equal((open.match(/role="option"/g) ?? []).length, 2);
  assert.match(open, /1 {2}Portada/);
  assert.match(open, /2 {2}Un título muy largo/);
  assert.match(open, /aria-selected="true"[^>]*data-page-id="slide-2"|data-page-id="slide-2"[^>]*aria-selected="true"/);
  assert.equal((open.match(/aria-selected="true"/g) ?? []).length, 1);
  assert.equal(open.includes("Actions for"), false, "no rename, delete or drag menu");
  assert.equal(open.includes("Add page"), false);
  assert.equal(open.includes(">Creation<"), false);
  const absent = withProvider(createElement(DeckSlidesDock, { ...base, navigator: { kind: "absent" } }));
  assert.equal(absent, "");
});

test("the loading shell shows Deck, the loading status, the placeholder and a grey comment for a known role", () => {
  const client = new QueryClient();
  const render = (access: "owner" | "reader") =>
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          ToastProvider,
          null,
          createElement(DeckLoadingView, {
            artifactId: "deck-1",
            detailValue: {
              id: "deck-1",
              title: "Mi deck",
              kind: "deck",
              revision: null,
              canEdit: access === "owner",
              capabilities: { share: access === "owner", delete: access === "owner" },
              access,
            },
            revision: null,
          }),
        ),
      ),
    );
  const owner = render("owner");
  assert.match(owner, />Deck</);
  assert.match(owner, /Loading deck…/);
  assert.match(owner, /aria-busy="true"/);
  assert.match(
    owner,
    /aria-label="Add comment"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Add comment"/,
  );
  assert.match(owner, /There’s nothing to comment on yet/);
  assert.match(owner, /aria-label="Play"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Play"/);
  assert.equal(owner.includes('aria-label="Slides"'), false, "no slides dock while loading");
  assert.equal(owner.includes('aria-label="Slide zoom"'), false, "no zoom dock while loading");
  const viewer = render("reader");
  assert.equal(viewer.includes("Add comment"), false, "an unknown or viewer role assumes nothing");
  assert.equal(viewer.includes('role="toolbar"'), false);
});

test("the play bar keeps Previous, counter, Next, Full screen and one comment toggle with no exit button", () => {
  const playing = controlsFor("owner", "ready", { playing: true });
  const html = barMarkup(playing);
  assert.match(html, /role="toolbar"/);
  assert.deepEqual(buttonLabels(html), ["Previous slide", "Next slide", "Full screen", "Add comment"]);
  assert.match(html, />2 \/ 3</);
  assert.equal(separatorsOf(html), 2);
  assert.equal((html.match(/data-scene-comment-toggle/g) ?? []).length, 1);
  assert.equal(html.includes("Exit presentation"), false);
  assert.equal(buttonTag(html, "Full screen").includes('aria-disabled="true"'), false);
  const leaving = barMarkup(playing, { full: true });
  assert.deepEqual(buttonLabels(leaving), ["Previous slide", "Next slide", "Leave full screen", "Add comment"]);
  const edges = barMarkup(controlsFor("owner", "ready", { playing: true, step: { index: 0, total: 1 } }), {
    index: 0,
    total: 1,
  });
  assert.match(buttonTag(edges, "Previous slide"), /aria-disabled="true"/);
  assert.match(buttonTag(edges, "Next slide"), /aria-disabled="true"/);
  assert.match(edges, /This is the first one/);
  assert.match(edges, /This is the last one/);
  assert.equal(/\sdisabled(?:\s|=|>)/.test(edges), false);
  const picking = barMarkup(playing, { pins: pinsValue({ selecting: true }) });
  assert.match(buttonTag(picking, "Add comment"), /aria-pressed="true"/);
  const viewer = barMarkup(controlsFor("reader", "ready", { playing: true }));
  assert.deepEqual(buttonLabels(viewer), ["Previous slide", "Next slide", "Full screen"]);
  assert.equal(separatorsOf(viewer), 1);
  const old = barMarkup(controlsFor("owner", "old-version", { playing: true }));
  assert.match(buttonTag(old, "Add comment"), /aria-disabled="true"/);
  assert.match(old, /Go back to the current version to comment/);
});
