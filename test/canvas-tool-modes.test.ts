import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import type { SceneFrame } from "@artiflow/domain/scene";

import {
  CANVAS_LOCKED_REASON,
  CANVAS_NOTHING_TO_REDO_REASON,
  CANVAS_NOTHING_TO_UNDO_REASON,
} from "../apps/dashboard/src/canvas/canvas-access.ts";
import { canvasBarItems, VISIBLE_TOOLS, type CanvasBarInput } from "../apps/dashboard/src/canvas/canvas-tools.ts";
import { DISMISS_LEVEL } from "../apps/dashboard/src/components/ui/dismiss-stack.ts";

const source = (path: string): string =>
  readFileSync(new URL(`../apps/dashboard/src/canvas/${path}`, import.meta.url), "utf8");

const frame: SceneFrame = { id: "frame-1", name: "Board", x: 0, y: 0, w: 400, h: 300, nodes: [] };

const input = (patch: Partial<CanvasBarInput> = {}): CanvasBarInput => ({
  controls: artifactControlsOf({
    access: "owner",
    artifact: "canvas",
    entry: "app",
    phase: "ready",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  }),
  tool: "select",
  frame,
  canUndo: true,
  canRedo: true,
  picking: false,
  composing: false,
  lock: null,
  stageReady: true,
  ...patch,
});

const actionsOf = (patch: Partial<CanvasBarInput> = {}) =>
  canvasBarItems(input(patch)).flatMap((item) => (item.type === "action" ? [item] : []));

const controlOf = (id: string, patch: Partial<CanvasBarInput> = {}) =>
  actionsOf(patch).find((item) => item.id === id)?.control ?? { kind: "absent" };

test("the tools bar offers exactly the visible tools as pressed modes and the add actions once", () => {
  for (const tool of VISIBLE_TOOLS) {
    const pressed = actionsOf({ tool })
      .filter((item) => item.value.pressed === true)
      .map((item) => item.value.label);
    const expected = tool === "select" ? "Select" : tool === "hand" ? "Move around" : null;
    if (expected !== null) assert.deepEqual(pressed, [expected], `${tool} is the pressed tool`);
    else assert.equal(pressed.length, 1, `${tool} is the one pressed tool`);
  }
  const ids = actionsOf().map((item) => item.id);
  assert.deepEqual(ids, ["undo", "redo", "select", "pan", "artboard", "note", "pencil", "text", "rect", "comment"]);
  const text = actionsOf().find((item) => item.id === "text");
  assert.equal(text?.value.label, "Text");
  assert.equal(text?.value.shortcut, "T");
  assert.equal(text?.value.pressed, undefined, "Text is an immediate add, not a persistent draw mode");
  const rect = actionsOf().find((item) => item.id === "rect");
  assert.equal(rect?.value.label, "Rectangle");
  assert.equal(rect?.value.pressed, undefined);
});

test("undo and redo follow history and explain why they cannot be pressed", () => {
  assert.equal(controlOf("undo").kind, "enabled");
  assert.equal(controlOf("redo").kind, "enabled");
  assert.deepEqual(controlOf("undo", { canUndo: false }), { kind: "blocked", reason: CANVAS_NOTHING_TO_UNDO_REASON });
  assert.deepEqual(controlOf("redo", { canRedo: false }), { kind: "blocked", reason: CANVAS_NOTHING_TO_REDO_REASON });
  assert.deepEqual(controlOf("undo", { canUndo: false, lock: CANVAS_LOCKED_REASON }), {
    kind: "blocked",
    reason: CANVAS_LOCKED_REASON,
  });
  const undo = actionsOf().find((item) => item.id === "undo");
  const redo = actionsOf().find((item) => item.id === "redo");
  assert.equal(undo?.value.shortcut, "⌘Z");
  assert.equal(redo?.value.shortcut, "⇧⌘Z");
  const readOnly = canvasBarItems(
    input({
      controls: artifactControlsOf({
        access: "reader",
        artifact: "canvas",
        entry: "app",
        phase: "ready",
        playing: false,
        agentWorking: false,
        step: null,
        fixedWidth: false,
      }),
    }),
  ).flatMap((item) => (item.type === "action" ? [item.id] : []));
  assert.deepEqual(readOnly, ["select", "pan"], "a viewer gets neither history action");
});

test("the stage tells the gestures which tool is active before the next press", () => {
  const stage = source("stage/CanvasStage.tsx");
  assert.match(stage, /data-tool=\{tool\}/, "the stage publishes the active tool for the cursor");
  assert.match(
    stage,
    /useLayoutEffect\(\(\) => claimTool\(tool\), \[claimTool, tool\]\);/,
    "the gesture handlers know the tool before the browser can deliver a press",
  );
  assert.match(
    stage,
    /onDoubleClick=\{\s*tool === "select" \? \(event\) => startTextEditAt\(event, entry\) : undefined\s*\}/,
    "only the select tool opens the text editor on a double click",
  );
});

test("a press outside the select tool never reaches the frame drag or the interior", () => {
  const gestures = source("hooks/useStageGestures.ts");
  const frameDown = /const startFrameDrag =[\s\S]*?const onFrameDragMove/.exec(gestures)?.[0];
  assert.ok(frameDown, "the frame press still owns one handler");
  assert.equal(
    frameDown.indexOf('delegateTool("onPointerDown", event)') < frameDown.indexOf("startInteriorPress(event, entry)"),
    true,
    "the active tool is asked before the frame claims the press",
  );
  assert.equal(
    frameDown.indexOf('delegateTool("onPointerDown", event)') < frameDown.indexOf("if (startGroupDrag(event, entry))"),
    true,
    "a creation tool never starts a group drag under the frame",
  );
  assert.match(
    gestures,
    /if \(activeTool\.current === "select"\) return false;/,
    "the select tool keeps the gestures it already had",
  );
  assert.match(gestures, /hand: \{[\s\S]*?onPointerDown: \(\) => handPress\(event\)/, "the hand tool pans the view");
});

test("the tool shortcuts return to select through the dismiss stack at their own level", () => {
  const shortcuts = source("hooks/useCanvasShortcuts.ts");
  assert.match(
    shortcuts,
    /useDismissLayer\(enabled && tool !== "select", \(\) => onTool\("select"\), DISMISS_LEVEL\.tool\);/,
    "escape goes back to select as one more layer of the one stack that owns escape",
  );
  assert.equal(
    shortcuts.includes('event.key === "Escape"'),
    false,
    "the tool shortcuts register no second escape handler",
  );
  assert.equal(DISMISS_LEVEL.selection < DISMISS_LEVEL.tool, true, "the tool sits above the selection");
  assert.equal(DISMISS_LEVEL.tool < DISMISS_LEVEL.interaction, true, "the tool sits below Interact");
  assert.equal(DISMISS_LEVEL.tool < DISMISS_LEVEL.panel, true, "the tool is not registered at the panel level");
});
