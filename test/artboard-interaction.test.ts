import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  frameIsInteractive,
  interactionHeldOn,
  interactionToggle,
  selectionLeavesInteraction,
  type ArtboardInteraction,
} from "../apps/dashboard/src/canvas/artboard-interaction.ts";
import { DISMISS_LEVEL } from "../apps/dashboard/src/components/ui/dismiss-stack.ts";
import { canvasCommentSource, canvasEditorSource, canvasTreeSource } from "./helpers/canvas-source.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const between = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `the source still carries ${start}`);
  const to = text.indexOf(end, from + start.length);
  return text.slice(from, to < 0 ? undefined : to);
};

const cardSource = (): string => {
  const text = source("../apps/dashboard/src/canvas/artboard-frame.tsx");
  const start = text.indexOf("export function ArtboardCard");
  assert.ok(start >= 0, "the module still exports ArtboardCard");
  return text.slice(start);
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

test("the artboard header toggles Interact and says what it does", () => {
  const header = source("../apps/dashboard/src/canvas/stage/ArtboardHeader.tsx");
  assert.match(header, /label=\{live \? "Back to editing" : "Interact"\}/, "the idle control is labelled Interact");
  assert.match(header, /icon="interact"/, "the control shows its icon instead of the label");
  assert.equal(header.includes("showLabel"), false, "no header action spends header width on text");
  assert.match(header, /pressed=\{live\}/);
  assert.match(header, /shortcut=\{live \? "Esc" : undefined\}/, "the live control names its shortcut");
  assert.equal(cardSource().includes("Back to editing"), false, "the card lays no control over the artboard");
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
  const pageSource = canvasEditorSource();
  assert.match(pageSource, /onInteract=\{\(\) => toggleInteraction\(entry\.id\)\}/, "the header asks the editor");
  const handler = between(pageSource, "const toggleInteraction = (frameId: string) => {", "\n  };");
  assert.match(handler, /showFrame\(frameId\);/, "the artboard that enters becomes the active one");
  assert.ok(
    handler.indexOf("showFrame(frameId)") < handler.indexOf("interactionToggle("),
    "the selection lands before the mode so the inspector follows it",
  );
  assert.match(
    handler,
    /if \(interaction !== null && interaction\.frameId === frameId\) \{\s*setInteraction\(null\);\s*return;/,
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
  const pageSource = canvasEditorSource();
  assert.match(
    pageSource,
    /if \(selectionLeavesInteraction\(interaction, entry\.id\)\) setInteraction\(null\);\n\s*frameDragged\.current = false;/,
    "pressing another artboard on the canvas closes the mode, even if it was already the active one",
  );
});

test("no effect reopens the mode by itself", () => {
  const pageSource = canvasEditorSource();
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
  const pageSource = canvasEditorSource();
  assert.match(pageSource, /className="canvas-artboard-exit" role="status" data-artboard-exit=/);
  const banner = between(pageSource, 'className="canvas-artboard-exit"', "</div>");
  assert.match(banner, /label="Back to editing"/);
  assert.match(banner, /shortcut="Esc"/, "the banner names its shortcut");
  assert.match(banner, /onClick=\{\(\) => setInteraction\(null\)\}/, "the canvas-level exit closes the mode directly");
  const block = cssBlock(".canvas-artboard-exit");
  assert.match(block, /position: absolute/);
  assert.match(block, /top: 12px/, "it sits at the top of the canvas, off the artboard");
  assert.equal(block.includes("canvas-frames-panel"), false);
  const card = cardSource();
  assert.match(card, /sandbox="allow-scripts"/);
  assert.equal(card.includes("allow-same-origin"), false);
});

test("Escape leaves the mode before it clears anything else", () => {
  const pageSource = canvasEditorSource();
  assert.match(
    pageSource,
    /useDismissLayer\(interaction !== null, \(\) => setInteraction\(null\), DISMISS_LEVEL\.interaction\);/,
    "Interact is a layer of its own",
  );
  assert.match(
    pageSource,
    /useDismissLayer\(\s*selected\.length > 0 \|\| marquee !== null \|\| \(artboardSelected !== null && interiorSelection === null\),\s*clearSelection,\s*DISMISS_LEVEL\.selection,\s*\);/,
  );
  assert.equal(pageSource.includes('event.key === "Escape"'), false, "the stack is the only Escape owner");
});

test("commenting from an element closes in the order the layers stack", () => {
  const layer = canvasCommentSource();
  const card = source("../apps/dashboard/src/components/comments/comment-thread-card.tsx");
  const field = source("../apps/dashboard/src/components/comments/comment-field.tsx");
  const panel = source("../apps/dashboard/src/components/chrome/artifact-panel.tsx");
  assert.ok(
    DISMISS_LEVEL.commentField > DISMISS_LEVEL.commentPick &&
      DISMISS_LEVEL.commentPick > DISMISS_LEVEL.popover &&
      DISMISS_LEVEL.popover > DISMISS_LEVEL.panel,
    "a comment being written closes before picking, a bar window, then the panel",
  );
  assert.match(
    card,
    /useDismissLayer\(true, onClose, DISMISS_LEVEL\.panel\);/,
    "the public thread card closes at panel level",
  );
  assert.match(field, /useDismissLayer\(mode === "new" \|\| !empty, cancel, DISMISS_LEVEL\.commentField\);/);
  assert.match(panel, /useDismissLayer\(true, onClose, DISMISS_LEVEL\.panel\);/);
  const chrome = between(canvasTreeSource(), "export function SceneCommentChrome", "\n}\n");
  assert.match(
    chrome,
    /useDismissLayer\(\s*pins\?\.selecting === true && pins\.openId === null && pins\.draft === null,\s*\(\) => pins\?\.setSelecting\(false\),\s*DISMISS_LEVEL\.commentPick,\s*\);/,
    "picking a point closes after a draft and before a bar window or the panel",
  );
  assert.equal(layer.includes('event.key === "Escape"'), false, "the canvas never reads Escape itself");
  assert.equal(
    canvasTreeSource().includes('event.key === "Escape"'),
    false,
    "the stack stays the only Escape owner anywhere in the canvas",
  );
  assert.match(
    layer,
    /useEffect\(\(\) => \{\s*setDraft\(null\);\s*setNotice\(null\);\s*\}, \[frameId\]\);/,
    "another artboard drops the draft it was writing",
  );
  assert.match(
    layer,
    /const ended = pickingBefore\.current && !picking;/,
    "and the end of the shared mode drops the draft it left behind",
  );
  assert.equal(layer.includes("setOpenId"), false, "the interior layer keeps no open-thread state of its own");
});
