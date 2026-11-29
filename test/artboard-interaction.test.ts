import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  frameIsInteractive,
  interactionHeldOn,
  interactionToggle,
  selectionLeavesInteraction,
  type ArtboardInteraction,
} from "../apps/dashboard/src/artboard-interaction.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const cardSource = (): string => {
  const text = source("../apps/dashboard/src/artboard-frame.tsx");
  const start = text.indexOf("export function ArtboardCard");
  const end = text.indexOf("type OverrideField");
  assert.ok(start >= 0 && end > start, "ArtboardCard is the first component of the module");
  return text.slice(start, end);
};

const cssBlock = (selector: string): string => {
  const css = source("../apps/dashboard/src/styles/globals.css");
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `the canvas styles ${selector}`);
  return css.slice(start, css.indexOf("}", start));
};

const page = "page-1";
const view = (frameId: string | null, pageId: string | null = page) => ({ frameId, pageId });

test("an artboard takes no pointer and no focus until someone asks for it", () => {
  const card = cardSource();
  assert.match(card, /data-interactive=\{live \? "true" : "false"\}/);
  assert.match(card, /tabIndex=\{live \? 0 : -1\}/);
  assert.match(cssBlock(".canvas-artboard-preview"), /pointer-events: none/);
  assert.match(cssBlock('.canvas-artboard[data-interactive="true"]'), /pointer-events: auto/);
  assert.equal(frameIsInteractive(null, "frame-1"), false, "nothing is interactive by default");
});

test("Interact turns exactly one artboard into a live page", () => {
  const first = interactionToggle(null, view("frame-1"));
  assert.deepEqual(first, { frameId: "frame-1", pageId: page });
  assert.equal(frameIsInteractive(first, "frame-1"), true);
  assert.equal(frameIsInteractive(first, "frame-2"), false, "the other artboards keep selecting and dragging");

  const second = interactionToggle(first, view("frame-2"));
  assert.deepEqual(second, { frameId: "frame-2", pageId: page });
  assert.equal(frameIsInteractive(second, "frame-1"), false, "only one artboard is live at a time");
  assert.equal(frameIsInteractive(second, "frame-2"), true);
});

test("Back to editing gives the artboard back to the canvas", () => {
  const live: ArtboardInteraction | null = interactionToggle(null, view("frame-1"));
  assert.equal(interactionToggle(live, view("frame-1")), null, "the same artboard exits the mode");
  assert.equal(frameIsInteractive(interactionToggle(live, view("frame-1")), "frame-1"), false);
});

test("changing the artboard or the page leaves the mode", () => {
  const live = interactionToggle(null, view("frame-1"));
  assert.equal(interactionHeldOn(live, view("frame-1")), live, "the same view keeps it");
  assert.equal(interactionHeldOn(live, view("frame-2")), null, "another artboard exits the mode");
  assert.equal(interactionHeldOn(live, view("frame-1", "page-2")), null, "another page exits the mode");
  assert.equal(interactionHeldOn(null, view("frame-1")), null);
});

test("an artboard that is not the active frame cannot be made live", () => {
  assert.equal(interactionToggle(null, view(null)), null);
  assert.equal(frameIsInteractive(interactionToggle(null, view(null)), "frame-1"), false);
});

test("the live artboard never drags the frame and the idle one never eats the click", () => {
  const card = cardSource();
  assert.match(card, /onPointerDown=\{\(event\) => \{\s*if \(live\) event\.stopPropagation\(\);/);
  assert.equal(
    /onPointerDown=\{\(event\) => event\.stopPropagation\(\)\}[\s\S]{0,80}<iframe/.test(card),
    false,
    "the frame keeps the click while the artboard is not live",
  );
  assert.equal(card.includes("draggable="), false, "the artboard is never a drag handle");
});

test("the mode change keeps the artboard document alive", () => {
  const card = cardSource();
  assert.equal(card.split("<iframe").length - 1, 1, "the card renders one frame in both modes");
  assert.match(card, /srcDoc=\{srcDoc\}/, "the composed document is set once and does not follow the mode");
  assert.equal(card.includes("key={live"), false, "no remount by mode");
  assert.equal(card.includes("allow-same-origin"), false);
  assert.match(card, /sandbox="allow-scripts"/);
});

test("the exit control sits right after the artboard and says what it does", () => {
  const card = cardSource();
  const exit = card.indexOf("Back to editing");
  const start = card.indexOf("<iframe");
  assert.ok(start >= 0 && exit > start, "the exit control follows the artboard in the tab order");
  assert.match(card, /aria-pressed=\{live\}/);
  assert.match(card, /\{live \? "Back to editing" : "Interact"\}/, "the idle control is labelled Interact");
  assert.match(
    cssBlock('.canvas-artboard[data-interactive="true"] .canvas-artboard-interact'),
    /background: var\(--accent\)/,
  );
});

test("the pick page keeps its own clicks until the selector mode is on", () => {
  const bridge = source("../apps/api/src/viewer/selection-bridge-script.ts");
  assert.match(
    bridge,
    /const onClick = \(event\) => \{\s*if \(!selecting\) return;/,
    "a click is only taken in selector mode",
  );
  assert.match(bridge, /selecting = on && ALLOW_SELECT;/, "selector mode needs the container to ask for it");
});

test("entering from an artboard that is not the active one selects it and keeps it live", () => {
  const pageSource = source("../apps/dashboard/src/CanvasEditorPage.tsx");
  const at = pageSource.indexOf("onInteractionToggle={() => {");
  assert.ok(at >= 0, "the card asks the editor to toggle the mode");
  const handler = pageSource.slice(at, at + 700);
  assert.match(handler, /showFrame\(entry\.id\);/, "the artboard that enters becomes the active one");
  assert.ok(
    handler.indexOf("showFrame(entry.id)") < handler.indexOf("interactionToggle("),
    "the selection lands before the mode so the inspector follows it",
  );
  assert.match(
    handler,
    /if \(interaction !== null && interaction\.frameId === entry\.id\) \{\s*setInteraction\(null\);\s*return;/,
  );
  const entered = interactionToggle(null, view("frame-2"));
  assert.deepEqual(entered, { frameId: "frame-2", pageId: page }, "the pressed artboard is the one that goes live");
  assert.equal(frameIsInteractive(entered, "frame-2"), true);
});

test("selecting any other artboard leaves the mode", () => {
  const live = interactionToggle(null, view("frame-1"));
  assert.equal(selectionLeavesInteraction(live, "frame-1"), false, "the live artboard itself stays live");
  assert.equal(selectionLeavesInteraction(live, "frame-2"), true, "any other artboard closes it");
  assert.equal(selectionLeavesInteraction(null, "frame-2"), false, "nothing to leave when the mode is off");
  const pageSource = source("../apps/dashboard/src/CanvasEditorPage.tsx");
  assert.match(
    pageSource,
    /if \(selectionLeavesInteraction\(interaction, entry\.id\)\) setInteraction\(null\);\n\s*frameDragged\.current = false;/,
    "pressing another artboard on the canvas closes the mode, even if it was already the active one",
  );
});

test("no effect reopens the mode by itself", () => {
  const pageSource = source("../apps/dashboard/src/CanvasEditorPage.tsx");
  assert.equal(pageSource.match(/interactionToggle\(/g)?.length, 1, "only the control turns the mode on");
  const effects: string[] = [];
  let current: string[] | null = null;
  for (const line of pageSource.split("\n")) {
    if (/^\s*useEffect\(/.test(line)) current = [];
    if (current !== null) current.push(line);
    if (current !== null && /^\s*\}, \[/.test(line)) {
      effects.push(current.join("\n"));
      current = null;
    }
  }
  const calls = effects.join("\n").match(/setInteraction\([^\n]*/g) ?? [];
  assert.ok(calls.length > 0, "an effect holds the mode");
  for (const call of calls) {
    assert.ok(
      call.startsWith("setInteraction(null)") || call.startsWith("setInteraction((current) => interactionHeldOn("),
      `an effect may only hold or clear the mode, not open it: ${call}`,
    );
  }
  assert.equal(
    effects.some((block) => block.includes("interactionToggle(")),
    false,
    "no effect can put an artboard back into the mode",
  );
});

test("the canvas keeps its own way out on screen", () => {
  const pageSource = source("../apps/dashboard/src/CanvasEditorPage.tsx");
  assert.match(pageSource, /className="canvas-artboard-exit" data-artboard-exit=/);
  assert.match(
    pageSource,
    /className="canvas-artboard-exit-action" onClick=\{\(\) => setInteraction\(null\)\}/,
    "the canvas-level exit closes the mode directly",
  );
  const block = cssBlock(".canvas-artboard-exit");
  assert.match(block, /position: absolute/);
  assert.match(block, /bottom: 68px/, "it stays off the artboard, above the canvas toolbar");
  assert.equal(block.includes("canvas-frames-panel"), false);
  const card = cardSource();
  assert.match(card, /sandbox="allow-scripts"/);
  assert.equal(card.includes("allow-same-origin"), false);
});

test("Escape leaves the mode before it clears anything else", () => {
  const pageSource = source("../apps/dashboard/src/CanvasEditorPage.tsx");
  const escape = pageSource.indexOf('if (event.key === "Escape") {');
  assert.ok(escape >= 0, "the editor handles Escape");
  const branch = pageSource.slice(escape, pageSource.indexOf("const delta", escape));
  assert.match(branch, /if \(interaction !== null\) \{\s*setInteraction\(null\);\s*return;/);
  assert.ok(
    branch.indexOf("if (interaction !== null)") < branch.indexOf("setSelected([])"),
    "the mode exits before the selection is cleared",
  );
});
