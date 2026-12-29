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

const elementBar = (): string => between(canvasEditorSource(), "export function ElementBar(", "\n}\n");

const popoverSource = (): string =>
  readFileSync(new URL("../apps/dashboard/src/components/ui/popover.tsx", import.meta.url), "utf8");

test("the element bar starts as one icon on the selection anchor", () => {
  const bar = elementBar();
  assert.match(bar, /const label = `Element actions for \$\{tag\}`;/, "the label names the selected element");
  assert.match(bar, /const \[open, setOpen\] = useState\(false\);/, "the bar starts collapsed");
  assert.match(
    bar,
    /label=\{label\}\s*floating\s*className="canvas-element-bar"\s*data-anchor=\{anchor\}\s*aria-busy=\{busy\}\s*style=\{\{ left, top, "--canvas-interior-inverse": String\(inverse\) \} as CSSProperties\}/,
    "the collapsed bar keeps the anchor, the position and the scale compensation of the old bar",
  );
  assert.equal((bar.match(/icon="more"/g) ?? []).length, 1, "the collapsed bar shows a single icon");
  assert.match(
    bar,
    /trigger=\{<ToolbarButton label=\{label\} icon="more" pressed=\{open\} size="sm" \/>\}/,
    "the icon is the panel trigger and reports its own expanded state",
  );
  assert.doesNotMatch(bar, /title=/, "no native title tooltips");
});

test("the icon toggles the full action bar inside one floating panel", () => {
  const bar = elementBar();
  const panel = between(bar, "<Popover", "</Popover>");
  assert.match(panel, /open=\{open\}\s*onOpenChange=\{setOpen\}/, "the icon toggles the panel and closes it again");
  assert.match(
    panel,
    /side=\{anchor === "above" \? "top" : "bottom"\}/,
    "the panel opens on the side the anchor already leaves free",
  );
  for (const label of ["Select parent", "Edit text", "Insert", "Duplicate", "Delete"]) {
    assert.match(panel, new RegExp(`label="${label}"`), `${label} stays available in the panel`);
  }
  assert.match(panel, /INTERIOR_INSERT_ACTIONS\.map/, "the Insert menu offers every insert action");
  assert.equal(panel.includes('label="Comment"'), false, "the comment action left the bar for the edit toolbar");
  assert.match(
    bar,
    /<\/Popover>\s*<\/Toolbar>\s*\);/,
    "the panel lives inside the anchored bar, so the stage keeps handing the position through props",
  );
});

test("the bar and the panel keep the pointer from dropping the selection", () => {
  const bar = elementBar();
  assert.equal(
    (bar.match(/onPointerDown=\{\(event\) => event\.stopPropagation\(\)\}/g) ?? []).length,
    2,
    "the collapsed bar and the panel both stop the pointer",
  );
  const panel = between(bar, "<Popover", "</Popover>");
  assert.match(
    panel,
    /onPointerDown=\{\(event\) => event\.stopPropagation\(\)\}/,
    "a click inside the panel never reaches the stage selection",
  );
});

test("the panel closes on Escape and outside clicks and gives the focus back", () => {
  const bar = elementBar();
  const panel = between(bar, "<Popover", "</Popover>");
  assert.match(panel, /ref=\{panelRef\}/, "the panel holds its own node");
  assert.match(panel, /tabIndex=\{-1\}/, "the panel can take the focus from the icon");
  assert.match(
    bar,
    /useEffect\(\(\) => \{\s*if \(open\) panelRef\.current\?\.focus\(\{ preventScroll: true \}\);\s*\}, \[open\]\);/,
    "opening the panel moves the focus into it",
  );
  const popover = popoverSource();
  assert.match(
    popover,
    /useDismissLayer\(open, \(\) => setOpen\(false\), useFloatingDismissLevel\(DISMISS_LEVEL\.popover\)\)/,
    "Escape closes",
  );
  assert.match(popover, /PopoverPrimitive\.Trigger asChild/, "the trigger owns aria-expanded and aria-haspopup");
  assert.match(popover, /sideOffset = 6/, "the panel stays glued to its icon");
});

test("a new selection collapses the bar again", () => {
  const bar = elementBar();
  assert.match(bar, /const identity = `\$\{tag\}\|\$\{left\}\|\$\{top\}`;/, "the identity follows the selected box");
  assert.match(
    bar,
    /if \(shown !== identity\) \{\s*setShown\(identity\);\s*setOpen\(false\);\s*\}/,
    "a different element starts collapsed",
  );
  const guarded = bar.indexOf("if (!controls.elementBar) return null;");
  assert.ok(
    guarded > bar.indexOf("const [shown, setShown] = useState(identity);"),
    "the state is built before the gate",
  );
});

test("the shortcuts keep working without opening the panel", () => {
  const bar = elementBar();
  assert.doesNotMatch(bar, /addEventListener|useCanvasShortcuts/, "the bar owns no keyboard shortcut");
  const page = canvasEditorSource();
  assert.match(page, /interiorStructureRef\.current\("duplicate"\);/, "duplicate answers the shortcut outside the bar");
  assert.match(
    page,
    /if \(event\.key === "Delete" \|\| event\.key === "Backspace"\) \{/,
    "delete answers the shortcut outside the bar",
  );
});
