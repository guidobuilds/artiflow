import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { docEditorSource } from "./helpers/doc-source.ts";
import { dashboardCss } from "./helpers/dashboard-css.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const HEADER = "../apps/dashboard/src/doc/doc-header.tsx";
const VIEWPORT = "../apps/dashboard/src/doc/doc-viewport-hooks.ts";

test("Doc header edits the artifact title, shares and focuses new documents", () => {
  const header = read(HEADER);
  const page = docEditorSource();
  assert.match(header, /aria-label="Document title"/);
  assert.match(header, /renameArtifact\(artifactId, next\)/);
  assert.match(header, /<ShareWindow/);
  assert.match(header, /input\.focus\(\{ preventScroll: true \}\);\s*input\.select\(\)/);
  assert.match(page, /<DocHeader/);
  assert.match(page, /autoFocusTitle=\{autoFocusTitle\}/);
  assert.match(page, /onTitleRenamed=/);
  assert.match(header, /onTitleEnter\?\.\(\)/);
  assert.match(page, /onTitleEnter=\{focusEditorFromTitle\}/);
  assert.match(page, /scheduleTitleRename\(candidate, nextHeading\.nodeId\)/);
  assert.match(page, /returnFocus=\{editorFocusRef\}/);
  for (const file of [
    "doc-header.tsx",
    "doc-insert-dialogs.tsx",
    "doc-mention-menu.tsx",
    "doc-mode-selector.tsx",
    "doc-selection-bar.tsx",
    "doc-slash-menu.tsx",
    "doc-table-menu.tsx",
    "doc-toolbar.tsx",
    "doc-viewport-hooks.ts",
  ]) {
    assert.ok(page.includes(`from "./${file}"`), `the editor page imports ${file}`);
  }
});

test("reading mode hides editing chrome and exposes a readonly document", () => {
  const page = docEditorSource();
  assert.match(page, /\{readOnlyView \? null : \(/);
  assert.match(page, /\{!readOnlyView && gutterTop !== null && gutterBlockId !== null \? \(/);
  assert.match(page, /editorAriaAttributes\(readOnlyView\)/);
  assert.match(page, /dom\.setAttribute\("role", attributes\.role \?\? "textbox"\)/);
});

test("cursor and hover are separate and multiselect stays visible and dismissible", () => {
  const page = docEditorSource();
  assert.match(
    page,
    /const gutterBlockId = hoverBlockId \?\? activeBlockId \?\? \(touchInput \? firstBlockId : null\);/,
  );
  assert.match(page, /if \(typeof nodeId === "string" && nodeId !== hoverBlockId\) setHoverBlockId\(nodeId\);/);
  assert.doesNotMatch(page, /setActiveBlockId\(nodeId\)/);
  assert.match(page, /data-selected-block/);
  assert.match(page, /event\.key !== "Escape"/);
  assert.match(page, /setSelectedBlocks\(\[\]\);\s*setSelectionAnchor\(null\);/);
});

test("slash menu filters and navigates with the keyboard, replacing the empty paragraph", () => {
  const page = docEditorSource();
  assert.match(page, /filterSlashItems\(current\.query\)/);
  assert.match(page, /event\.key === "ArrowDown" \|\| event\.key === "ArrowUp"/);
  assert.match(page, /event\.key === "Enter"/);
  assert.match(page, /event\.key === "Backspace"/);
  assert.match(page, /insertBlockAfter\(state, afterId, kind, \{[\s\S]*?replaceEmpty: true,[\s\S]*?\}\)/);
  assert.match(page, /<DocSlashMenu/);
  assert.match(page, /focusNew: true/);
});

test("gutter drags move blocks with a drop indicator and opens actions on release", () => {
  const page = docEditorSource();
  assert.match(page, /applyDocNodeIds\(updated, next\)/);
  assert.match(page, /onHandlePointerDown/);
  assert.match(page, /onHandlePointerMove/);
  assert.match(page, /onHandlePointerEnd/);
  assert.match(page, /data-testid="doc-drop-indicator"/);
  assert.match(page, /setHandleMenuOpen\(true\)/);
  assert.match(page, /moveBlocksToIndex\(state, info\.ids, drop\.insertionIndex\)/);
  assert.doesNotMatch(page, /onDragStart=/);
});

test("local undo history survives remote state and groups edits", () => {
  const page = docEditorSource();
  const eventStart = page.indexOf('if (event.type === "state")');
  assert.ok(eventStart >= 0);
  const eventEnd = page.indexOf('if (event.type === "ack")', eventStart);
  const stateHandler = page.slice(eventStart, eventEnd);
  assert.match(stateHandler, /coordinator\.handleStateEvent\(event\.state\)/);
  assert.equal(stateHandler.includes("historyRef.current.clear()"), false);
  assert.equal(stateHandler.includes("pastRef"), false);
  const remoteStart = page.indexOf("onEditorState: (next) => {");
  assert.ok(remoteStart >= 0);
  const remoteHandler = page.slice(remoteStart, page.indexOf("onChange:", remoteStart));
  assert.equal(remoteHandler.includes("historyRef.current.clear()"), false);
  assert.equal(page.includes("pastRef"), false);
  assert.match(page, /new DocLocalHistory\(\)/);
  assert.match(page, /historyRef\.current\.record\(/);
});

test("mobile controls fit the viewport and expose a bottom action panel", () => {
  const css = dashboardCss();
  assert.equal(css.includes("left: -30px"), false);
  assert.match(css, /\.doc-editor-content \{[\s\S]*font-size: 16px;[\s\S]*line-height: 26px;/);
  assert.match(css, /\.doc-editor-content h4 \{\s*font-size: 20px;/);
  assert.match(css, /\.doc-scroll-menu \{[\s\S]*overflow-y: auto;[\s\S]*overscroll-behavior: contain;/);
  assert.match(css, /\.doc-scroll-menu \{[\s\S]*max-height: var\(--radix-dropdown-menu-content-available-height/);
  assert.match(css, /@media \(max-width: 680px\) \{[\s\S]*\.doc-stage \{[\s\S]*padding: 14px 20px 28px;/);
  assert.equal(css.includes("\n  .doc-gutter-insert {\n    display: none;"), false);
  assert.equal(css.includes(".doc-status-label {\n    display: none;"), false);
  assert.match(css, /@media \(max-width: 900px\) \{[\s\S]*\.doc-editor-content table \{[\s\S]*overflow-x: auto;/);
  assert.match(
    css,
    /@media \(max-width: 640px\) \{[\s\S]*\.doc-selection-bar \{[\s\S]*position: fixed;[\s\S]*bottom: 0;/,
  );
  const header = read(HEADER);
  const viewport = read(VIEWPORT);
  assert.match(header, /showLabel/);
  assert.match(header, /label={`Menu: \$\{title\}`}/);
  assert.match(header, /narrow && compactMenu !== undefined/);
  assert.match(header, /doc-title-menu/);
  assert.match(header, /compactMenu/);
  assert.match(viewport, /useTouchInput/);
  const page = docEditorSource();
  assert.match(
    page,
    /const gutterBlockId = hoverBlockId \?\? activeBlockId \?\? \(touchInput \? firstBlockId : null\);/,
  );
  assert.match(page, /if \(event\.pointerType === "touch"\) return;/);
  assert.match(page, /className="doc-scroll-menu"/);
});
