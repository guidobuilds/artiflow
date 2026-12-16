import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  PAGE_ZOOM_DEFAULT,
  PAGE_ZOOM_KEY,
  PAGE_ZOOM_MAX,
  PAGE_ZOOM_MIN,
  PAGE_ZOOM_STEP,
  canZoomIn,
  canZoomOut,
  clampPageZoom,
  nextPageZoom,
  pageZoomLabel,
  parsePageZoom,
  readPageZoom,
  writePageZoom,
} from "../apps/dashboard/src/document-page.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const page = read("../apps/dashboard/src/EditorPage.tsx");
const toolbar = read("../apps/dashboard/src/components/editor/formatting-toolbar.tsx");
const control = read("../apps/dashboard/src/components/editor/page-zoom-control.tsx");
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

test("the toolbar carries the zoom control and suggestions at the end", () => {
  assert.match(toolbar, /pageZoom: number/);
  assert.match(toolbar, /onPageZoomChange: \(zoom: number\) => void/);
  assert.match(toolbar, /<PageZoomControl zoom=\{pageZoom\} onChange=\{onPageZoomChange\} \/>/);
  assert.ok(
    toolbar.indexOf("<PageZoomControl") < toolbar.indexOf("<SuggestionToggle"),
    "the suggestions button moved after the zoom control",
  );
});

test("the shared toolbar keeps every existing control and its grouped layout", () => {
  assert.match(toolbar, /<div role="toolbar" aria-label="Document formatting" className="editor-formatting">/);
  assert.match(toolbar, /toolbarGroups\.map/);
  assert.match(toolbar, /aria-pressed=\{entry\.active \? !!active\?\.\[entry\.command\] : undefined\}/);
  assert.match(toolbar, /aria-label="Block type"/);
  assert.match(toolbar, /aria-label="Table actions"/);
  assert.match(toolbar, /const blocked = readOnly \|\| !editor \|\| editor\.isDestroyed;/);
  assert.match(icons, /plus: <path d="M12 4v16M4 12h16" \/>/);
  assert.match(
    icons,
    /aria-label=\{label\} \{\.\.\.props\} className=\{`editor-icon \$\{props\.className \?\? ""\}`\}/,
  );
  assert.match(
    styles,
    /\.editor-formatting-group \+ \.editor-formatting-group \{[^}]*border-left: 1px solid var\(--line\);/,
  );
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
  assert.match(page, /const next: Record<string, number> = \{\};/);
});

test("the control exposes a minus, a reset value and a plus", () => {
  assert.match(control, /role="group" aria-label="Page zoom" className="editor-zoom"/);
  assert.match(
    control,
    /icon="minus"\s+label="Zoom out"\s+disabled=\{!canZoomOut\(zoom\)\}\s+onClick=\{\(\) => onChange\(nextPageZoom\(zoom, -1\)\)\}/,
  );
  assert.match(
    control,
    /icon="plus"\s+label="Zoom in"\s+disabled=\{!canZoomIn\(zoom\)\}\s+onClick=\{\(\) => onChange\(nextPageZoom\(zoom, 1\)\)\}/,
  );
  assert.match(
    control,
    /<button\s+type="button"\s+className="editor-zoom-value"\s+title="Reset page zoom"\s+aria-label=\{`Reset page zoom \(\$\{pageZoomLabel\(zoom\)\}\)`\}\s+onClick=\{\(\) => onChange\(PAGE_ZOOM_DEFAULT\)\}\s*>\s*\{pageZoomLabel\(zoom\)\}\s*<\/button>/,
  );
  assert.match(icons, /minus: <path d="M4 12h16" \/>/);
  assert.match(styles, /\.editor-zoom \{[^}]*display: flex;[^}]*margin-left: auto;/);
  assert.match(styles, /\.editor-zoom-value \{[^}]*font-variant-numeric: tabular-nums;/);
});
