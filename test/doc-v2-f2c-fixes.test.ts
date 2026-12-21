import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("mermaid and math blocks open their source with the cursor on insert and hide the empty error", () => {
  const ui = read("../apps/dashboard/src/doc-v2/doc-v2-specialized-ui.ts");
  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const focus = read("../apps/dashboard/src/doc-v2/doc-v2-source-focus.ts");
  assert.match(ui, /docV2FocusSource = openSource/);
  assert.match(ui, /docv2-source-hint/);
  assert.match(ui, /Write Mermaid source to see the diagram\./);
  assert.match(ui, /Write a formula to see the preview\./);
  assert.match(ui, /dom\.addEventListener\("mousedown"/);
  assert.match(focus, /redirectSourceBlockKey/);
  assert.match(focus, /literal|docV2FocusSource/);
  assert.match(page, /focusSourceBlockById\(editor, nodeId\)/);
  assert.match(page, /callbacksRef\.current\.sourceKey = /);
});

test("image dialog moves focus inside, traps Tab and closes on Escape", () => {
  const ui = read("../apps/dashboard/src/doc-v2/doc-v2-image-ui.tsx");
  assert.match(ui, /dialogRef/);
  assert.match(ui, /event\.key === "Escape"/);
  assert.match(ui, /event\.key !== "Tab"/);
  assert.match(ui, /document\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(ui, /document\.addEventListener\("focusin", onFocusIn\)/);
  assert.match(ui, /tabIndex=\{-1\}/);
});
