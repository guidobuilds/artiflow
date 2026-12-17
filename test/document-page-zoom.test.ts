import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  PAGE_ZOOM_DEFAULT,
  PAGE_ZOOM_KEY,
  PAGE_ZOOM_MAX,
  PAGE_ZOOM_MIN,
  PAGE_ZOOM_STEP,
  PAGE_VIEW_ZOOM_KEY,
  canZoomIn,
  canZoomOut,
  clampPageZoom,
  fitPageZoom,
  nextPageZoom,
  pageZoomLabel,
  parsePageZoom,
  readPageZoom,
  writePageZoom,
  zoomStepBlockedReason,
} from "../apps/dashboard/src/document-page.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const page = read("../apps/dashboard/src/EditorPage.tsx");
const bar = read("../apps/dashboard/src/components/editor/document-bar.tsx");
const barItems = read("../apps/dashboard/src/components/editor/document-bar-items.ts");
const zoomItems = read("../apps/dashboard/src/components/chrome/page-zoom-bar-items.ts");
const zoomBar = read("../apps/dashboard/src/components/chrome/page-zoom-bar.tsx");
const icons = read("../apps/dashboard/src/components/ui/icon.tsx");
const styles = read("../apps/dashboard/src/styles/globals.css");

const store = () => {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
  };
};

test("the page zoom runs from 80% to 160% in 10% steps and starts at 100%", () => {
  assert.equal(PAGE_ZOOM_KEY, "artiflow:document-page-zoom");
  assert.equal(PAGE_ZOOM_MIN, 0.8);
  assert.equal(PAGE_ZOOM_MAX, 1.6);
  assert.equal(PAGE_ZOOM_STEP, 0.1);
  assert.equal(PAGE_ZOOM_DEFAULT, 1);
});

test("a zoom outside the range is held at the nearest end and rounded to two decimals", () => {
  assert.equal(clampPageZoom(PAGE_ZOOM_DEFAULT), 1);
  assert.equal(clampPageZoom(0.2), PAGE_ZOOM_MIN);
  assert.equal(clampPageZoom(-4), PAGE_ZOOM_MIN);
  assert.equal(clampPageZoom(9), PAGE_ZOOM_MAX);
  assert.equal(clampPageZoom(1.23456), 1.23);
  assert.equal(clampPageZoom(Number.NaN), PAGE_ZOOM_DEFAULT);
  assert.equal(clampPageZoom(Number.POSITIVE_INFINITY), PAGE_ZOOM_DEFAULT);
  assert.equal(clampPageZoom(Number.NEGATIVE_INFINITY), PAGE_ZOOM_DEFAULT);
});

test("a step moves one 10% level and stops at both ends", () => {
  assert.equal(nextPageZoom(1, 1), 1.1);
  assert.equal(nextPageZoom(1, -1), 0.9);
  assert.equal(nextPageZoom(1.5, 1), PAGE_ZOOM_MAX);
  assert.equal(nextPageZoom(0.9, -1), PAGE_ZOOM_MIN);
  assert.equal(nextPageZoom(PAGE_ZOOM_MAX, 1), PAGE_ZOOM_MAX, "the top level cannot grow");
  assert.equal(nextPageZoom(PAGE_ZOOM_MIN, -1), PAGE_ZOOM_MIN, "the bottom level cannot shrink");
  const climbed: number[] = [];
  let zoom = PAGE_ZOOM_MIN;
  for (let index = 0; index < 16; index += 1) {
    climbed.push(zoom);
    zoom = nextPageZoom(zoom, 1);
  }
  assert.deepEqual(climbed, [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.6, 1.6, 1.6, 1.6, 1.6, 1.6, 1.6]);
});

test("the label reads as a whole percentage", () => {
  assert.equal(pageZoomLabel(1), "100%");
  assert.equal(pageZoomLabel(0.8), "80%");
  assert.equal(pageZoomLabel(1.6), "160%");
  assert.equal(pageZoomLabel(1.05), "105%");
  assert.equal(pageZoomLabel(0.85), "85%");
});

test("stored values parse back to a supported zoom and anything else is the default", () => {
  assert.equal(parsePageZoom(null), PAGE_ZOOM_DEFAULT);
  assert.equal(parsePageZoom(""), PAGE_ZOOM_DEFAULT);
  assert.equal(parsePageZoom("   "), PAGE_ZOOM_DEFAULT);
  assert.equal(parsePageZoom("wide"), PAGE_ZOOM_DEFAULT);
  assert.equal(parsePageZoom("120%"), PAGE_ZOOM_DEFAULT);
  assert.equal(parsePageZoom("1.2"), 1.2);
  assert.equal(parsePageZoom(" 0.9 "), 0.9);
  assert.equal(parsePageZoom("0.1"), PAGE_ZOOM_MIN, "a stale value below the range clamps up");
  assert.equal(parsePageZoom("4"), PAGE_ZOOM_MAX, "a stale value above the range clamps down");
});

test("the zoom survives a reload through the storage writer and reader", () => {
  const storage = store();
  assert.equal(readPageZoom(storage), PAGE_ZOOM_DEFAULT, "nothing stored starts at 100%");
  assert.equal(writePageZoom(storage, 1.3), true);
  assert.equal(storage.entries.get(PAGE_ZOOM_KEY), "1.3", "the stored value is the bare number");
  assert.equal(readPageZoom(storage), 1.3);
  assert.equal(writePageZoom(storage, 5), true);
  assert.equal(storage.entries.get(PAGE_ZOOM_KEY), "1.6", "the writer stores the clamped zoom");
  assert.equal(readPageZoom(storage), PAGE_ZOOM_MAX);
  assert.equal(writePageZoom(storage, 0), true);
  assert.equal(storage.entries.get(PAGE_ZOOM_KEY), "0.8");
  assert.equal(readPageZoom(storage), PAGE_ZOOM_MIN);
});

test("a blocked storage keeps the zoom at its default and reports the failed write", () => {
  const throwing = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(readPageZoom(throwing), PAGE_ZOOM_DEFAULT);
  assert.equal(writePageZoom(throwing, 1.4), false);
  assert.equal(readPageZoom(null), PAGE_ZOOM_DEFAULT);
  assert.equal(readPageZoom(undefined), PAGE_ZOOM_DEFAULT);
  assert.equal(writePageZoom(null, 1.4), true);
  assert.equal(writePageZoom(undefined, 1.4), true);
});

test("the ends of the range disable the matching step", () => {
  assert.equal(canZoomIn(1), true);
  assert.equal(canZoomOut(1), true);
  assert.equal(canZoomIn(1.5), true);
  assert.equal(canZoomOut(0.9), true);
  assert.equal(canZoomIn(PAGE_ZOOM_MAX), false);
  assert.equal(canZoomOut(PAGE_ZOOM_MIN), false);
  assert.equal(canZoomIn(9), false, "an out of range zoom cannot grow");
  assert.equal(canZoomOut(-1), false, "an out of range zoom cannot shrink");
});

test("the shell reads the stored zoom, owns the write and scales the page through one variable", () => {
  assert.match(page, /const pageZoomStorage = useRef\(browserPageZoomStorage\(\)\)/);
  assert.match(page, /useState\(\(\) => readPageZoom\(pageZoomStorage\.current\)\)/);
  assert.match(
    page,
    /const changePageZoom = useCallback\(\(next: number\) => \{[\s\S]*?const clamped = clampPageZoom\(next\);[\s\S]*?writePageZoom\(pageZoomStorage\.current, clamped\);[\s\S]*?\}, \[\]\)/,
  );
  assert.equal(
    (page.match(/writePageZoom\(pageZoomStorage\.current, clamped\)/g) ?? []).length,
    1,
    "a single writer keeps the page and the stored value in sync",
  );
  assert.match(
    page,
    /className="document-editor"\s+style=\{\{ "--doc-page-zoom": String\(pageZoom\) \} as CSSProperties\}/,
  );
  assert.match(page, /pageZoom=\{pageZoom\}\s+onPageZoomChange=\{changePageZoom\}/);
  assert.match(page, /<DocumentEditor[\s\S]*?pageZoom=\{pageZoom\}/);
  assert.match(
    page,
    /\[measureAnchors, comments\.list, state\.text, showResolved, pageZoom\]/,
    "the anchors re-measure when the page scales",
  );
  assert.equal(page.includes("localStorage"), false, "the shell only reaches storage through the module");
});

test("the page zoom fits the largest step whose column fits the stage with 24 px at each side", () => {
  assert.equal(fitPageZoom(1280), PAGE_ZOOM_MAX);
  assert.equal(fitPageZoom(1000), 1.4);
  assert.equal(fitPageZoom(800), 1.1);
  assert.equal(fitPageZoom(700), 0.9);
  assert.equal(fitPageZoom(660), 0.9);
  assert.equal(fitPageZoom(641), 0.8);
  assert.equal(fitPageZoom(390), PAGE_ZOOM_MIN);
  assert.equal(fitPageZoom(0), PAGE_ZOOM_MIN);
  for (const width of [390, 500, 660, 700, 800, 1000, 1280, 1600]) {
    const chosen = fitPageZoom(width);
    assert.ok(PAGE_ZOOM_MIN <= chosen && chosen <= PAGE_ZOOM_MAX);
    assert.equal(Math.round(chosen * 10), chosen * 10, `${width} lands on a step`);
    if (chosen < PAGE_ZOOM_MAX) assert.ok(660 * (chosen + 0.1) > width - 48, `${width} cannot grow a step`);
  }
});

test("the zoom steps are grey at their ends with their own reasons", () => {
  assert.equal(zoomStepBlockedReason(1, -1), null);
  assert.equal(zoomStepBlockedReason(1, 1), null);
  assert.equal(zoomStepBlockedReason(PAGE_ZOOM_MIN, -1), "This is the smallest size");
  assert.equal(zoomStepBlockedReason(PAGE_ZOOM_MAX, 1), "This is the largest size");
  assert.equal(zoomStepBlockedReason(PAGE_ZOOM_MIN, 1), null);
  assert.equal(zoomStepBlockedReason(PAGE_ZOOM_MAX, -1), null);
});

test("the bar carries the zoom dock and suggestions at the end", () => {
  assert.match(bar, /<ActionBar label="Tools" items=\{items\} placement="float"/);
  assert.match(zoomBar, /<ActionBar label="Page zoom" items=\{items\} placement="dock-right"/);
  assert.match(barItems, /action\("suggestions"/);
  assert.ok(
    barItems.indexOf('action("suggestions"') < barItems.indexOf('action("comment"'),
    "Add comment is the last item of the bar",
  );
  assert.match(page, /<PageZoomBar[\s\S]*?onlyPercentage=\{panel\.panel !== null\}/);
  assert.match(page, /dockRight=\{zoomDock\}/);
  assert.match(page, /tools=\{\s*<DocumentBar/);
  assert.match(page, /controls\.zoom\.kind === "absent" \? null/);
});

test("the shared toolbar keeps every bar control through the shared pieces", () => {
  const commands = read("../apps/dashboard/src/editor-markdown.ts");
  assert.match(bar, /from "@\/components\/chrome\/action-bar\.tsx"/);
  assert.match(bar, /from "@\/components\/ui\/dropdown-menu\.tsx"/);
  assert.match(bar, /const keepSelection = \(event: MouseEvent<HTMLButtonElement>\) => event\.preventDefault\(\);/);
  assert.match(bar, /side="top"/, "bar menus open upwards");
  assert.match(bar, /render: \(button\) =>/, "the menu triggers reuse the action bar button");
  assert.match(bar, /onMouseDown: keepSelection/);
  for (const id of [
    "undo",
    "redo",
    "text-style",
    "bold",
    "italic",
    "strike",
    "code",
    "bullet-list",
    "numbered-list",
    "task-list",
    "link",
    "image",
    "table",
    "suggestions",
    "comment",
  ])
    assert.ok(barItems.includes(`action("${id}"`) || barItems.includes(`"${id}"`), `the bar names ${id}`);
  for (const label of ["Text style", "Suggestions", "Add comment"])
    assert.ok(barItems.includes(`label: "${label}"`), `the bar labels ${label}`);
  for (const shortcut of ['"⌘Z"', '"⇧⌘Z"', '"⌘B"', '"⌘I"', '"⌘K"'])
    assert.ok(commands.includes(`shortcut: ${shortcut}`), `the command table lists the shortcut ${shortcut}`);
  assert.match(barItems, /shortcut: "C"/);
  assert.match(icons, /plus: <path d="M12 4v16M4 12h16" \/>/);
  assert.match(
    icons,
    /aria-label=\{label\} \{\.\.\.props\} className=\{`editor-icon \$\{props\.className \?\? ""\}`\}/,
  );
  assert.equal(styles.includes(".editor-formatting"), false, "the old formatting toolbar styles are gone");
  assert.equal(styles.includes(".editor-block-type"), false);
});

test("the shell keeps the shared panel preference and the earlier anchor dependencies", () => {
  const hook = readFileSync(
    new URL("../apps/dashboard/src/components/chrome/use-artifact-panel.ts", import.meta.url),
    "utf8",
  );
  assert.match(hook, /writeCommentsVisible\(storageRef\.current, next === "comments"\)/);
  assert.match(hook, /initialArtifactPanel\(/);
  assert.match(page, /useArtifactPanel\(\{ commentStorage: commentStorage\.current \}\)/);
  assert.match(page, /<ArtifactFrame\b/, "the document is drawn by the shared frame");
  assert.match(page, /panel=\{panelNode\}/, "the shell hands the frame its one panel");
  assert.match(page, /const measureAnchors = useCallback\(\(\) => \{/);
  assert.match(page, /const tops: Record<string, number> = \{\};/);
});

test("the zoom dock exposes minus, the reset value, plus and fit", () => {
  assert.match(zoomItems, /id: "zoom-out"/);
  assert.match(zoomItems, /label: "Zoom out", icon: "minus", shortcut: "⌘−"/);
  assert.match(zoomItems, /label: "Back to 100%", text: pageZoomLabel\(input\.zoom\)/);
  assert.match(zoomItems, /label: "Zoom in", icon: "plus", shortcut: "⌘\+"/);
  assert.match(zoomItems, /label: "Fit to screen", icon: "min", shortcut: "1"/);
  assert.match(zoomBar, /min-w-11/);
  assert.match(zoomBar, /w-\[47\.2px\]/);
  assert.match(zoomBar, /min-w-\[47\.2px\]/);
  assert.match(zoomBar, /if \(id === "zoom-fit"\) return onFit;/);
  assert.match(icons, /minus: <path d="M4 12h16" \/>/);
  assert.equal(styles.includes(".editor-zoom"), false, "the old inline zoom styles are gone");
});

test("the shared zoom keeps the document and the page keys apart", () => {
  assert.notEqual(PAGE_VIEW_ZOOM_KEY, PAGE_ZOOM_KEY);
  const storage = store();
  assert.equal(writePageZoom(storage, 1.3), true);
  assert.equal(storage.entries.get(PAGE_ZOOM_KEY), "1.3");
  assert.equal(writePageZoom(storage, 0.9, PAGE_VIEW_ZOOM_KEY), true);
  assert.equal(storage.entries.get(PAGE_VIEW_ZOOM_KEY), "0.9");
  assert.equal(readPageZoom(storage), 1.3);
  assert.equal(readPageZoom(storage, PAGE_VIEW_ZOOM_KEY), 0.9);
  writePageZoom(storage, 1.5, PAGE_VIEW_ZOOM_KEY);
  assert.equal(readPageZoom(storage), 1.3, "writing the page zoom leaves the document zoom alone");
  assert.equal(readPageZoom(storage, PAGE_VIEW_ZOOM_KEY), 1.5);
});
