import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (path: string): string =>
  readFileSync(new URL(`../apps/dashboard/src/canvas/${path}`, import.meta.url), "utf8");

test("the tool pill offers exactly the visible tools and nothing hidden", () => {
  const pill = source("chrome/ToolPill.tsx");
  assert.match(pill, /VISIBLE_TOOLS\.map\(/, "the pill renders the visible list instead of a hand-written menu");
  assert.doesNotMatch(
    pill,
    /onTool\("(select|hand|artboard|note|pencil)"\)/,
    "no tool is hard-coded into the pill markup",
  );
  assert.match(pill, /pressed=\{tool === id\}/, "the active tool is the pressed one");
  assert.match(pill, /onClick=\{\(\) => onTool\(id\)\}/, "a tool press reports the tool it picked");
});

test("the tool pill carries undo and redo wired to the history steps", () => {
  const pill = source("chrome/ToolPill.tsx");
  assert.match(pill, /icon="undo"[\s\S]*?onClick=\{undo\}/, "the undo button walks the history back");
  assert.match(pill, /icon="redo"[\s\S]*?onClick=\{redo\}/, "the redo button walks the history forward");
  assert.match(
    pill,
    /disabledReason=\{readOnly \? "This design is read only" : !canUndo \? "Nothing to undo" : undefined\}/,
    "undo explains why it cannot be pressed instead of disappearing",
  );
  assert.match(pill, /!canRedo \? "Nothing to redo" : undefined/, "redo explains why it cannot be pressed");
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

test("the tool shortcuts return to select through the dismiss stack", () => {
  const shortcuts = source("hooks/useCanvasShortcuts.ts");
  assert.match(
    shortcuts,
    /useDismissLayer\(enabled && tool !== "select", \(\) => setTool\("select"\), DISMISS_LEVEL\.panel\);/,
    "escape goes back to select as one more layer of the one stack that owns escape",
  );
  assert.equal(
    shortcuts.includes('event.key === "Escape"'),
    false,
    "the tool shortcuts register no second escape handler",
  );
});
