import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, surfaceLayout, validateScene, type Scene } from "@artiflow/domain/scene";
import { diffSceneOperations, type SceneOperation } from "@artiflow/domain/scene-operations";

import { BLANK_ARTBOARD_HTML, addArtboardFrame, nextArtboardName } from "../apps/dashboard/src/canvas/scene-api.ts";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

const source = (path: string): string =>
  readFileSync(new URL(`../apps/dashboard/src/canvas/${path}`, import.meta.url), "utf8");

const accepted = (input: unknown): Scene => {
  const result = validateScene(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at ${result.path}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const pageScene = (frames: readonly Record<string, unknown>[]): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: frames.map((frame) => ({ page: FIXTURE_PAGE.id, ...frame })),
  }) as unknown as Scene;

const emptyPageScene = (): Scene => ({ formatVersion: SCENE_FORMAT_VERSION, pages: [FIXTURE_PAGE], frames: [] });

const added = (scene: Scene, input: { x: number; y: number; w: number; h: number; page?: string | null }): Scene =>
  addArtboardFrame(scene, { id: "artboard-new", name: nextArtboardName(scene), ...input });

const created = (next: Scene): Record<string, unknown> => {
  const frame = next.frames.find((entry) => entry.id === "artboard-new");
  assert.ok(frame, "the artboard is appended to the scene");
  return frame as unknown as Record<string, unknown>;
};

test("a drawn artboard is an empty inline HTML frame with the drawn size and position", () => {
  const next = added(emptyPageScene(), { x: 120, y: 80, w: 420, h: 260, page: FIXTURE_PAGE.id });
  const frame = created(next);
  assert.equal(frame.html, BLANK_ARTBOARD_HTML);
  assert.equal(frame.mode, "fixed");
  assert.equal(frame.page, FIXTURE_PAGE.id);
  assert.deepEqual([frame.x, frame.y, frame.w, frame.h], [120, 80, 420, 260]);
  assert.equal("nodes" in frame, false, "an inline HTML frame carries no nodes");
  assert.equal(accepted(next).frames.length, 1, "the domain accepts the empty artboard");
});

test("the empty artboard is a well formed HTML document with an empty body", () => {
  assert.equal(BLANK_ARTBOARD_HTML, '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
});

test("the artboard name is the lowest free Artboard number in the scene", () => {
  assert.equal(nextArtboardName(emptyPageScene()), "Artboard 1");
  const named = (name: string): Record<string, unknown> => ({
    id: `id-${name}`,
    name,
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    nodes: [],
  });
  assert.equal(nextArtboardName(pageScene([named("Artboard 1")])), "Artboard 2");
  assert.equal(nextArtboardName(pageScene([named("Artboard 2")])), "Artboard 1");
  assert.equal(nextArtboardName(pageScene([named("Artboard 1"), named("Artboard 3")])), "Artboard 2");
  assert.equal(nextArtboardName(pageScene([named("Home")])), "Artboard 1");
});

test("the drawn size is clamped to the minimum artboard size and rounded to integers", () => {
  const tiny = created(added(emptyPageScene(), { x: 4.6, y: 9.2, w: 3, h: 12 }));
  assert.deepEqual([tiny.x, tiny.y, tiny.w, tiny.h], [5, 9, 32, 32]);

  const fractional = created(added(emptyPageScene(), { x: 10.4, y: 20.6, w: 200.5, h: 100.4 }));
  assert.deepEqual([fractional.x, fractional.y, fractional.w, fractional.h], [10, 21, 201, 100]);
});

test("the active page is left out of the frame when the scene has no pages", () => {
  const noPages = { formatVersion: SCENE_FORMAT_VERSION, frames: [] } as unknown as Scene;
  const frame = created(added(noPages, { x: 0, y: 0, w: 100, h: 100, page: null }));
  assert.equal("page" in frame, false);
});

test("a new artboard reaches the server as one add_frame carrying the HTML", () => {
  const before = pageScene([{ id: "frame-1", name: "Home", x: 300, y: 200, w: 400, h: 300, nodes: [] }]);
  const after = added(before, { x: 0, y: 0, w: 1280, h: 800, page: FIXTURE_PAGE.id });
  const added_frames = diffSceneOperations(before, after).filter(
    (operation): operation is Extract<SceneOperation, { op: "add_frame" }> => operation.op === "add_frame",
  );
  assert.equal(added_frames.length, 1, "the diff adds exactly one frame");
  const landed = added_frames[0]?.frame;
  assert.ok(landed, "the added frame is the one the diff reports");
  assert.equal(landed.id, "artboard-new");
  assert.equal((landed as unknown as Record<string, unknown>).html, BLANK_ARTBOARD_HTML);
});

test("inserting over stacked frames stores the stacked positions instead of collapsing them", () => {
  const stacked = pageScene([
    { id: "frame-1", name: "Home", x: 0, y: 0, w: 400, h: 300, nodes: [] },
    { id: "frame-2", name: "About", x: 0, y: 0, w: 400, h: 200, nodes: [] },
  ]);
  const beforeLayout = surfaceLayout(stacked.frames);
  const next = accepted(added(stacked, { x: 900, y: 100, w: 300, h: 200, page: FIXTURE_PAGE.id }));
  const frameOf = (id: string) => next.frames.find((frame) => frame.id === id) ?? { x: -1, y: -1 };
  assert.deepEqual(
    [frameOf("frame-1").x, frameOf("frame-1").y, frameOf("frame-2").x, frameOf("frame-2").y],
    [0, 0, 0, 340],
    "each existing frame keeps the place the stacked layout drew it in",
  );
  const afterLayout = surfaceLayout(next.frames);
  assert.deepEqual(
    beforeLayout.placements,
    afterLayout.placements.filter((placement) => placement.frameId !== "artboard-new"),
    "the frames do not move visually when the new artboard lands",
  );
  assert.deepEqual(afterLayout.origin, { x: 0, y: 0 }, "the surface still starts where the stacked column started");
});

test("inserting over frames that already store their places leaves them untouched", () => {
  const placed = pageScene([
    { id: "frame-1", name: "Home", x: 0, y: 0, w: 400, h: 300, nodes: [] },
    { id: "frame-2", name: "About", x: 500, y: 0, w: 400, h: 300, nodes: [] },
  ]);
  const next = added(placed, { x: 0, y: 400, w: 300, h: 200, page: FIXTURE_PAGE.id });
  assert.deepEqual(next.frames[0], placed.frames[0], "an unstacked frame keeps its own object");
  assert.deepEqual(next.frames[1], placed.frames[1]);
});

test("a single frame page is not treated as a stacked column", () => {
  const single = pageScene([{ id: "frame-1", name: "Home", x: 60, y: 40, w: 400, h: 300, nodes: [] }]);
  const next = added(single, { x: 700, y: 40, w: 300, h: 200, page: FIXTURE_PAGE.id });
  assert.deepEqual([next.frames[0]?.x, next.frames[0]?.y], [60, 40]);
});

test("the artboard tool draws a draft rectangle and turns back into the select tool", () => {
  const gestures = source("hooks/useStageGestures.ts");
  assert.match(gestures, /artboard: artboardPress\(event\)/, "the artboard tool owns its own press handler");
  assert.match(gestures, /const \[tool, setTool\] = useState<CanvasTool>\("select"\)/);
  assert.match(gestures, /setArtboardSelected\(id\);/, "a new artboard is selected");
  assert.match(gestures, /showFrame\(id\);/, "a new artboard is shown");
  assert.match(gestures, /setTool\("select"\);/, "the tool returns to select after a draw");
  assert.match(
    gestures,
    /event\.currentTarget\.setPointerCapture\(event\.pointerId\);/,
    "the draw captures the pointer",
  );
  assert.match(gestures, /screenToScene\(/, "the drawn rectangle is taken to scene coordinates");
  assert.match(gestures, /ARTBOARD_CLICK_SLOP/, "a click is told apart from a drag");
});

test("the stage paints the draft rectangle and offers the empty state button to editors", () => {
  const stage = source("stage/CanvasStage.tsx");
  assert.match(stage, /className="canvas-artboard-draft"/, "the draft rectangle is painted in the stage");
  assert.match(stage, /data-testid="canvas-artboard-draft"/);
  assert.match(stage, /Draw an artboard to start/, "the editable empty state names the action");
  assert.match(stage, /Or ask your agent to make it\./);
  assert.match(stage, /Nothing here yet/, "the read-only empty state keeps its wording");
  assert.match(stage, /It shows up here as soon as someone adds it\./);
  assert.match(stage, /<CanvasEmptyState readOnly=\{readOnly\} onAddArtboard=\{\(\) => onTool\("artboard"\)\} \/>/);
  assert.match(stage, /onClick=\{onAddArtboard\}/, "the heading arms the artboard tool");
});

test("the empty state button answers clicks even though the empty state does not", () => {
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  const empty = /\.canvas-empty \{[\s\S]*?\n\}/.exec(css)?.[0] ?? "";
  assert.match(empty, /pointer-events: none;/, "the empty state still lets the stage own the press");
  const button = /\.canvas-empty-action \{[\s\S]*?\n\}/.exec(css)?.[0] ?? "";
  assert.match(button, /pointer-events: auto;/, "the heading takes the click back");
  assert.match(css, /\.canvas-artboard-draft \{[\s\S]*?\n\}/, "the draft rectangle has its own look");
});

test("the workspace takes the tool from the gestures and tells them the active page", () => {
  const workspace = source("canvas-workspace.tsx");
  assert.match(workspace, /const \{ tool, setTool, claimPage \} = gestures;/, "one tool state owns the stage");
  assert.match(
    workspace,
    /useLayoutEffect\(\(\) => claimPage\(page\?\.id \?\? null\), \[claimPage, page\?\.id\]\);/,
    "the gestures know the page before the next press",
  );
  assert.match(workspace, /onTool=\{onTool\}/, "the stage and the tools bar switch the same tool");
});
