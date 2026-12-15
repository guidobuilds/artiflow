import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const rail = read("../apps/dashboard/src/components/comments/comment-margin-rail.tsx");
const page = read("../apps/dashboard/src/EditorPage.tsx");
const styles = read("../apps/dashboard/src/styles/globals.css");
const viewer = read("../apps/dashboard/src/viewer-comments.tsx");
const panel = read("../apps/api/src/viewer/chrome/panel.ts");

const canvasCss = styles.slice(styles.indexOf(".editor-canvas {"), styles.indexOf(".comment-margin-rail {"));
const railCss = styles.slice(styles.indexOf(".comment-margin-rail {"), styles.indexOf(".editor-side-panel {"));
const narrow = styles.slice(styles.lastIndexOf("@media (max-width: 800px)"));

test("the rail is a controlled container: the caller owns visibility and its persistence", () => {
  assert.match(rail, /export function CommentMarginRail\(\{ visible, onVisibleChange, children, className \}/);
  assert.match(rail, /onClick=\{\(\) => onVisibleChange\(!visible\)\}/);
  assert.equal(rail.includes("localStorage"), false, "the rail never touches storage itself");
  assert.equal(rail.includes("readCommentsVisible"), false);
  assert.match(page, /<CommentMarginRail\s+visible=\{commentsVisible\}\s+onVisibleChange=\{revealComments\}/);
});

test("the topbar toggle and the rail chevron share one state and one persistence write", () => {
  assert.match(
    page,
    /const revealComments = useCallback\(\(next: boolean\) => \{[\s\S]*writeCommentsVisible\(commentStorage\.current, next\)/,
  );
  assert.equal(
    (page.match(/writeCommentsVisible\(commentStorage\.current, next\)/g) ?? []).length,
    1,
    "a single writer keeps both controls in sync",
  );
  assert.match(
    page,
    /comments=\{\{\s+open: commentsVisible,\s+count: reported\?\.openThreads \?\? 0,\s+controls: "document-comments",\s+onToggle: \(\) => revealComments\(!commentsVisible\),/,
    "the topbar comments slot routes through it",
  );
  assert.match(
    page,
    /openThreads: openThreadCount\(comments\.list\.comments\)/,
    "the tab editor reports its open count to the shell",
  );
  const control = read("../apps/dashboard/src/components/comments/comment-topbar-control.tsx");
  assert.match(control, /onClick=\{\(\) => onVisibleChange\(!visible\)\}/);
  assert.equal(control.includes("localStorage"), false, "the control stays a controlled component");
});

test("the chevron is one round button that is reachable and labelled in both states", () => {
  assert.match(rail, /className="comment-margin-rail-toggle"/);
  assert.match(rail, /type="button"/);
  assert.match(rail, /aria-label=\{visible \? "Hide comments" : "Show comments"\}/);
  assert.match(rail, /aria-expanded=\{visible\}/);
  assert.equal(rail.includes("onKeyDown"), false, "no raw Escape listener in the rail");
  assert.match(railCss, /\.comment-margin-rail-toggle \{[^}]*width: 28px;[^}]*height: 28px;/);
  assert.match(railCss, /\.comment-margin-rail-toggle \{[^}]*border-radius: 999px;/);
  assert.match(railCss, /\.comment-margin-rail-line \{[^}]*width: 1px;[^}]*background: var\(--line\);/);
  assert.match(railCss, /\.comment-margin-rail-edge \{[^}]*width: 16px;/);
});

test("the line and the chevron stay invisible until the comment rail is hovered or focused", () => {
  assert.match(railCss, /\.comment-margin-rail-line \{[^}]*opacity: 0;/);
  assert.match(railCss, /\.comment-margin-rail-toggle \{[^}]*opacity: 0;/);
  assert.match(
    railCss,
    /\.comment-margin-rail:hover \.comment-margin-rail-line,\n\.comment-margin-rail:focus-within \.comment-margin-rail-line \{\n  opacity: 1;/,
  );
  assert.match(
    railCss,
    /\.comment-margin-rail:hover \.comment-margin-rail-toggle,\n\.comment-margin-rail:focus-within \.comment-margin-rail-toggle \{\n  opacity: 1;/,
  );
  assert.match(railCss, /\.comment-margin-rail-toggle:focus-visible \{[^}]*opacity: 1;/);
  assert.equal(
    railCss.includes(".comment-margin-rail-collapsed .comment-margin-rail-toggle"),
    false,
    "leaving the hover hides the chevron even while the rail is collapsed",
  );
});

test("a hidden chevron never swallows a click meant for a card", () => {
  assert.match(railCss, /\.comment-margin-rail-edge \{[^}]*pointer-events: none;/);
  assert.match(railCss, /\.comment-margin-rail-toggle \{[^}]*pointer-events: none;/);
  assert.match(
    railCss,
    /\.comment-margin-rail:hover \.comment-margin-rail-toggle,\n\.comment-margin-rail:focus-within \.comment-margin-rail-toggle \{\n  opacity: 1;\n  pointer-events: auto;/,
  );
  assert.match(railCss, /\.comment-margin-rail-toggle:focus-visible \{\n  opacity: 1;\n  pointer-events: auto;/);
});

test("the chevron fades and slides in from the document side", () => {
  assert.match(railCss, /\.comment-margin-rail-toggle \{[^}]*transform: translateX\(-4px\);/);
  assert.match(
    railCss,
    /\.comment-margin-rail-toggle \{[^}]*transition:\n    opacity 140ms var\(--ease\),\n    transform 140ms var\(--ease\);/,
  );
  assert.match(
    railCss,
    /\.comment-margin-rail:hover \.comment-margin-rail-toggle[\s\S]*?transform: translateX\(0\);/,
    "the revealed chevron settles at its resting position",
  );
});

test("without a hover-capable pointer the line and the chevron are always visible", () => {
  assert.match(
    railCss,
    /@media \(hover: none\) \{\n  \.comment-margin-rail-line,\n  \.comment-margin-rail-toggle \{\n    opacity: 1;\n    pointer-events: auto;/,
  );
});

test("hiding collapses the rail and flips the chevron, never the document", () => {
  assert.match(rail, /visible \? "comment-margin-rail-open" : "comment-margin-rail-collapsed"/);
  assert.match(railCss, /\.comment-margin-rail-collapsed \.comment-margin-rail-body \{[^}]*display: none;/);
  assert.match(
    railCss,
    /\.comment-margin-rail-collapsed \.comment-margin-rail-chevron \{[^}]*transform: rotate\(90deg\);/,
  );
  assert.match(railCss, /\.comment-margin-rail-chevron \{[^}]*transform: rotate\(-90deg\);/);
});

test("the chevron stays centred in the visible rail while the document scrolls", () => {
  assert.match(railCss, /\.comment-margin-rail-toggle \{[^}]*position: sticky;/);
  assert.match(railCss, /\.comment-margin-rail-toggle \{[^}]*top: calc\(50dvh - 14px\);/);
  assert.equal(railCss.includes("margin-top: 2px"), false, "nothing pins the chevron to the top of the rail");
});

test("the gutter to the right of the rail is part of its hover target", () => {
  assert.match(
    railCss,
    /\.comment-margin-rail::after \{[^}]*left: 100%;[^}]*right: calc\(-1 \* clamp\(24px, 6vw, 88px\)\);/,
    "the hover strip starts at the rail edge, so it never covers the thread cards or the composer",
  );
});

test("the text and the rail form one centred unit of the page measure plus 24px plus 300px", () => {
  assert.match(
    canvasCss,
    /\.editor-canvas \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, var\(--doc-page-width\)\) 28px;[^}]*justify-content: center;/,
  );
  assert.match(
    canvasCss,
    /\.editor-workspace\.editor-margin-open \.editor-canvas \{[^}]*grid-template-columns: minmax\(0, var\(--doc-page-width\)\) 300px;[^}]*column-gap: 24px;/,
  );
  assert.match(styles, /\.document-editor:has\(\.editor-panel-open\) \{[^}]*--doc-page-panel: 320px;/);
  assert.match(page, /<CommentMarginRail[\s\S]*className="editor-docs-rail"/);
  assert.match(narrow, /\.editor-docs-rail \{\s*grid-column: 1;/);
  assert.match(narrow, /\.comment-margin-rail-edge \{[^}]*display: none;/);
});

test("the viewer mounts the same rail so its document column collapses too", () => {
  assert.match(viewer, /<CommentMarginRail\s+visible=\{state\.visible\}/);
  assert.match(panel, /\.viewer-comments\{display:flex;min-width:0;padding:0\}/);
  assert.match(panel, /\.viewer-comments \.comment-margin-rail\{width:300px;margin-left:24px\}/);
  assert.match(panel, /\.viewer-comments \.comment-margin-rail-collapsed\{width:28px\}/);
  assert.match(panel, /\.docshell\{grid-template-columns:minmax\(0,56rem\) auto;justify-content:center\}/);
});
