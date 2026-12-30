import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { canvasEditorSource } from "./helpers/canvas-source.ts";

const between = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `${start} is present`);
  const to = text.indexOf(end, from);
  assert.notEqual(to, -1, `${end} closes ${start}`);
  return text.slice(from, to + end.length);
};

const source = canvasEditorSource();
const elementBar = (): string => between(source, "export function ElementBar(", "\n}\n");
const selectionBar = (): string => between(source, "export function SelectionBar(", "\n}\n");
const selectionBarSection = (): string => between(source, "const LABEL: Record<", "\n  return (\n");
const placement = (): string => between(source, "export function useBarPlacement(", "\n}\n");

test("ElementBar is a thin element adapter around SelectionBar and keeps writeReason", () => {
  const bar = elementBar();
  assert.match(bar, /writeReason: string \| null;/);
  assert.match(bar, /selectionBarOf\(\{/);
  assert.match(bar, /<SelectionBar\b/);
  assert.equal(bar.includes("Popover"), false, "the old popover is gone");
  assert.equal(bar.includes('icon="more"'), false, "the element bar no longer hides every action behind an ellipsis");
  assert.equal(bar.includes("useState"), false, "the adapter owns no collapse state");
});

test("SelectionBar draws one toolbar from the model with the approved labels, icons and shortcuts", () => {
  const bar = selectionBar();
  const section = selectionBarSection();
  for (const text of [
    '"Edit text"',
    '"Insert"',
    '"Duplicate"',
    '"Select parent"',
    '"Delete"',
    '"Properties"',
    '"Lock artboard"',
    '"Move to page"',
    '"Copy link to this artboard"',
    '"Download PNG"',
    '"Bring to front"',
    '"Send to back"',
    '"More"',
  ]) {
    assert.equal(section.includes(text), true, `${text} is rendered`);
  }
  assert.match(section, /(?:"edit-text"|edit-text): "pencil"/);
  assert.match(section, /(?:"select-parent"|select-parent): "parent"/);
  assert.match(section, /(?:"delete"|delete): "trash"/);
  assert.match(section, /(?:"properties"|properties): "sliders"/);
  assert.match(section, /(?:"lock"|lock): "lock"/);
  assert.match(section, /(?:"copy-link"|copy-link): "link"/);
  assert.match(section, /(?:"download"|download): "down"/);
  assert.match(section, /(?:"front"|front): "front"/);
  assert.match(section, /(?:"back"|back): "back"/);
  assert.match(section, /shortcutOf/);
  assert.match(section, /id === "edit-text"\s*\?\s*"Enter"/);
  assert.match(section, /id === "delete"\s*\?\s*"Del"/);
  assert.match(section, /id === "properties"\s*\?\s*"I"/);
  assert.match(bar, /aria-controls=\{action.id === "properties" \? PROPERTIES_PANEL_ID : undefined\}/);
  assert.match(bar, /Actions for \$\{model.count\} selected items/);
  assert.match(bar, /\{model.count\} selected/);
  assert.match(bar, /LEFT_ORDER|SELECTION_LEAVE_ORDER\[model.kind\]/);
  assert.equal(bar.includes("INTERIOR_INSERT_ACTIONS.map"), true, "Insert lists the shared insert actions");
  assert.match(bar, /DropdownMenuRadioGroup/, "Move to page marks the current page");
  assert.match(bar, /\[1, 2\] as const/, "Download offers 1x and 2x");
  assert.match(bar, /aria-busy=\{busy \? true : undefined\}/);
});

test("the bar keeps pointer and double click to itself and starts hidden until placed", () => {
  const bar = selectionBar();
  assert.match(bar, /onPointerDown: \(event: PointerEvent<HTMLDivElement>\) => event\.stopPropagation\(\)/);
  assert.match(bar, /onDoubleClick: \(event: MouseEvent<HTMLDivElement>\) => event\.stopPropagation\(\)/);
  assert.match(bar, /style: \{ visibility: "hidden" as const \}/);
  assert.match(bar, /inert: placementSide === null \? true : undefined/);
  assert.match(bar, /useDismissLayer\(focusInside, handlers\.onFocusStage, DISMISS_LEVEL\.selectionBar\)/);
  assert.match(bar, /key=\{action\.id\}/, "actions are keyed by id so focus stays on the same action");
  assert.equal(source.includes("const source = canvasEditorSource();"), false, "no copied rule is inserted");
});

test("the bar locates itself inside the stage and hides when placement is missing", () => {
  const hook = placement();
  assert.match(hook, /placeSelectionBar\(\{/);
  assert.match(hook, /MutationObserver/);
  assert.match(hook, /ResizeObserver/);
  assert.match(hook, /visualViewport/);
  assert.match(hook, /requestAnimationFrame/);
  assert.match(hook, /elementElement\.style\.visibility = "hidden"/);
  assert.match(hook, /elementElement\.inert = true/);
  assert.match(hook, /elementElement\.style\.visibility = "visible"/);
  assert.match(hook, /\[data-artifact-frame\]/);
  assert.match(source, /if \(selection === null \|\| barRect|if \(hiddenRef\.current \|\| current === null/);
});

test("the stage mounts the selection bar and text toolbar before the scaled surface and leaves the overlay alone", () => {
  const stage = source.slice(source.indexOf("export function CanvasStage("));
  assert.match(stage, /selectionBar = null/);
  const root = between(stage, 'className="canvas-stage"', "{hasSurface ? (");
  const selectionAt = root.indexOf("{selectionBar}");
  const textAt = root.indexOf("<InteriorTextToolbar");
  assert.notEqual(selectionAt, -1, "the selection bar is a direct stage child");
  assert.notEqual(textAt, -1, "the text toolbar is a direct stage child");
  assert.ok(selectionAt < textAt, "the selection bar comes first");
  assert.match(source, /className="canvas-surface"/);
  assert.equal(
    source.includes("<ElementBar\n                  controls={controls}"),
    false,
    "the element bar is no longer inside the scaled surface",
  );
  assert.match(source, /showHandles=\{overlaySelectedBox !== null && !textEditingHere && !selectionLocked\}/);
});

test("the text toolbar keeps style, bold and done fixed and moves the rest through More", () => {
  const toolbar = readFileSync(
    new URL("../apps/dashboard/src/canvas/interior-text-toolbar.tsx", import.meta.url),
    "utf8",
  );
  const hook = readFileSync(
    new URL("../apps/dashboard/src/canvas/hooks/useActionOverflow.ts", import.meta.url),
    "utf8",
  );
  assert.match(toolbar, /useBarPlacement\(\{ stage, element: shellRef, selection \}\)/);
  assert.match(toolbar, /useActionOverflow\(\{/);
  assert.match(toolbar, /leaveOrder: SELECTION_LEAVE_ORDER\.text/);
  assert.match(hook, /selectionOverflowOf\(\{/);
  assert.match(hook, /ResizeObserver/);
  assert.match(hook, /stageWidth/);
  assert.match(hook, /narrow/);
  assert.match(toolbar, /const TEXT_ACTIONS/);
  assert.match(toolbar, /DropdownMenuCheckboxItem/);
  assert.match(toolbar, /DropdownMenuSub/);
  assert.match(toolbar, /label="Done"/);
  assert.match(toolbar, /showLabel=\{!narrow\}/);
  assert.match(toolbar, /returnFocus: colorReturnRef/);
  assert.match(toolbar, /returnFocus: linkReturnRef/);
  assert.match(toolbar, /BUTTON_TOUCH/);
});

test("the gestures publish one dragging boolean while a drag or resize is under way", () => {
  const gestures = between(source, "export function useStageGestures(", "\nexport type StageGestures");
  assert.match(gestures, /const \[dragging, setDragging\] = useState\(false\);/);
  assert.match(gestures, /setDragging\(true\)/);
  assert.match(gestures, /setDragging\(false\)/);
  assert.match(source, /dragging,\s*\n\s*noteEdit,/);
  assert.match(source, /hidden=\{gestures\.dragging \|\| interior\.interiorMoveOffset !== null\}/);
});

test("Enter starts text editing from the shortcut hook, never from the bar itself", () => {
  const shortcuts = source.slice(source.indexOf("export function useCanvasShortcuts("));
  assert.match(shortcuts, /event\.key === "Enter"/);
  assert.match(shortcuts, /enterTargetBlocked\(event\.target\)/);
  assert.match(shortcuts, /canvasFocused\(event\.target\)/);
  assert.match(shortcuts, /beginTextEdit\(interiorSelection\.hit\)/);
  assert.equal(elementBar().includes("addEventListener|useCanvasShortcuts"), false);
  assert.match(source, /interiorStructureRef\.current\("duplicate"\)/);
  assert.match(source, /event\.key === "Delete" \|\| event\.key === "Backspace"/);
});
