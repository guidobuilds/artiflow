import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const switcher = () => source("apps/dashboard/src/components/ui/page-switcher.tsx");
const css = () => source("apps/dashboard/src/styles/globals.css");

test("the shared page switcher exposes one props contract for both documents and design pages", () => {
  const page = switcher();
  assert.match(page, /export type PageSwitcherItem = \{ id: string; name: string; meta\?: string \};/);
  for (const prop of [
    "label: string",
    "items: PageSwitcherItem[]",
    "activeId: string | null",
    "onSelect: (id: string) => void",
    "onCreate?: () => void",
    "createLabel: string",
    "onRename?: (id: string, name: string) => void",
    "onMove?: (id: string, delta: -1 | 1) => void",
    "onDelete?: (id: string) => void",
    "removeBlocked?: (id: string) => string | null",
    "readOnly?: boolean",
    "pinned: boolean",
    "onPinnedChange: (pinned: boolean) => void",
    "children?: ReactNode",
    "className?: string",
  ])
    assert.equal(page.includes(prop), true, `the contract names ${prop}`);
  assert.match(page, /export function PageSwitcher\(/);
  for (const call of [/fetch\(/, /tabs-api/, /scene-api/, /useQuery/])
    assert.doesNotMatch(page, call, "the switcher renders; it never reaches for data");
});

test("the switcher is a listbox with pointer and keyboard selection", () => {
  const page = switcher();
  assert.match(page, /role="listbox"\s+aria-label=\{label\}/, "the list names itself with the caller label");
  assert.match(page, /role="option"\s+aria-selected=\{current\}/, "every row is a selectable option");
  assert.match(page, /aria-current=\{current \? "page" : undefined\}/, "the active row is the current page");
  assert.match(page, /onClick=\{\(\) => select\(item\.id\)\}/, "a row selects on click");
  for (const key of ["ArrowDown", "ArrowUp", "Home", "End"])
    assert.equal(page.includes(`event.key === "${key}"`), true, `the list handles ${key}`);
  assert.match(page, /if \(event\.key !== "Enter" && event\.key !== " "\) return;/, "Enter and Space activate the row");
  assert.match(
    page,
    /aria-haspopup="listbox"\s+aria-expanded=\{open\}/,
    "the unpinned pill announces the list it opens",
  );
});

test("the switcher picks the dismiss level it belongs to instead of listening for Escape", () => {
  const page = switcher();
  assert.match(page, /useDismissLayer\(popoverOpen, closeList, DISMISS_LEVEL\.popover\)/);
  assert.match(page, /useDismissLayer\(true, \(\) => settle\(null\), DISMISS_LEVEL\.rename\)/);
  assert.doesNotMatch(
    page,
    /addEventListener\("keydown"|event\.key === "Escape"/,
    "the shared dismiss stack owns Escape",
  );
});

test("pinning moves the same list from a pill to the page, and reads are read-only", () => {
  const page = switcher();
  assert.match(page, /pinned \? \(\s*<div className="page-switcher-panel">/);
  assert.match(page, /<Switch checked=\{pinned\} aria-label="Show on page" onCheckedChange=\{onPinnedChange\}/);
  assert.match(page, /const showCreate = !readOnly && onCreate !== undefined;/);
  assert.match(
    page,
    /const actions = !readOnly && \(onRename !== undefined \|\| onMove !== undefined \|\| onDelete !== undefined\);/,
    "a read-only page can switch but not reorganise",
  );
  assert.match(page, /disabled=\{blocked !== null\}/, "a blocked removal keeps its reason on the item");
  assert.match(page, /<p className="page-switcher-note">\{blocked\}<\/p>/);
  assert.match(page, /\{children\}/, "the caller can append sections under the list");
});

test("the stylesheet draws the pill, the popover and the pinned panel", () => {
  const styles = css();
  for (const rule of [
    ".page-switcher-pill {",
    ".page-switcher-popover {",
    ".page-switcher-panel {",
    ".page-switcher-list {",
    ".page-switcher-option {",
    ".page-switcher-rename {",
    ".page-switcher-note {",
    ".page-switcher-create {",
  ])
    assert.equal(styles.includes(rule), true, `the stylesheet draws ${rule}`);
  assert.match(
    styles,
    /\.page-switcher-panel \{[^}]*flex-direction: column;/,
    "the shared panel stacks its head, list and footer",
  );
  const activeRow = styles.slice(styles.indexOf('.page-switcher-option[data-active="true"] {'));
  assert.doesNotMatch(
    activeRow.slice(0, activeRow.indexOf("\n}\n")),
    /accent/,
    "the active page is neutral; the accent stays with the canvas selection",
  );
});

test("the switcher floats over the page and the sheet keeps its own top gap", () => {
  const styles = css();
  assert.match(
    styles,
    /\.editor-page-switcher \{[^}]*position: absolute;[^}]*top: 12px;[^}]*left: 12px;/,
    "the compact pill floats in the page corner again",
  );
  assert.match(
    styles,
    /\.page-switcher-popover \{[^}]*position: absolute;[^}]*top: calc\(100% \+ 6px\);[^}]*z-index: 12;/,
    "the open menu is a transient overlay anchored under the pill",
  );
  assert.match(
    styles,
    /\.editor-chrome-page \{[^}]*padding: clamp\(44px, 7vh, 88px\) var\(--doc-page-gutter\) 0;/,
    "the sheet starts at the original top gap, with no reserved band",
  );
  assert.doesNotMatch(styles, /--tabs-popover-space/);
  assert.doesNotMatch(styles, /\.editor-chrome-page:has\(\.page-switcher-popover\)/);
});

test("the open menu is transient: outside pointer down, scroll and Escape close it", () => {
  const page = switcher();
  assert.match(page, /document\.addEventListener\("pointerdown", outside, true\)/);
  assert.match(page, /window\.addEventListener\("scroll", outside, \{ capture: true, passive: true \}\)/);
  assert.match(page, /if \(event\.target instanceof Node && rootRef\.current\?\.contains\(event\.target\)\) return;/);
  assert.match(page, /useDismissLayer\(popoverOpen, closeList, DISMISS_LEVEL\.popover\)/);
});
