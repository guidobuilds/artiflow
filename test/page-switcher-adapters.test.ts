import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const between = (text: string, start: string, end: string): string => {
  const at = text.indexOf(start);
  const to = at < 0 ? -1 : text.indexOf(end, at + start.length);
  assert.ok(at >= 0 && to > at, `still carries ${start} up to ${end}`);
  return text.slice(at, to);
};

const documentTabs = () => source("apps/dashboard/src/components/editor/document-tabs.tsx");
const editorPage = () => source("apps/dashboard/src/EditorPage.tsx");
const css = () => source("apps/dashboard/src/styles/globals.css");

test("the document tabs are the shared switcher, pinned the same way inside the canvas", () => {
  const page = documentTabs();
  const editor = editorPage();
  assert.doesNotMatch(editor, /editor-tabbar|DocumentTabs\b/, "the horizontal tab bar is gone");
  assert.doesNotMatch(editor, /className="editor-tablist"/);
  assert.match(page, /import \{ PageSwitcher, type PageSwitcherItem \}/);
  assert.match(page, /export function DocumentTabSwitcher\(/);
  assert.match(page, /label="Document tabs"/);
  assert.match(page, /createLabel="New tab"/);
  assert.match(page, /const PINNED_KEY = "artiflow:doc-tabs-pinned";/, "the pinned choice survives the session");
  assert.match(page, /window\.localStorage\.setItem\(PINNED_KEY, String\(pinned\)\)/);
  assert.equal((editor.match(/<DocumentTabSwitcher\b/g) ?? []).length, 1, "one switcher serves the document");
  const shell = between(editor, "function DocumentShell", "function DocumentEditor");
  assert.ok(
    shell.indexOf("<DocumentTabSwitcher") < shell.indexOf("{ready ? ("),
    "the tab list renders above the per-tab branch, so loading never removes it",
  );
  assert.match(
    shell,
    /<DocumentTabSwitcher\s+artifactId=\{initial\.artifactId\}/,
    "tabs sit on the page, not in a bar",
  );
  assert.match(
    shell,
    /readOnly=\{!canEdit \|\| live\.readOnly\}/,
    "a read-only document keeps the switcher but loses its actions",
  );
  const canvas = between(editor, '<div className="editor-canvas" ref={canvasRef}>', "{editor ? (");
  assert.doesNotMatch(canvas, /DocumentTabSwitcher/, "the keyed canvas no longer owns the tab list");
});

test("export moves to the document actions while the tab rules stay with the tabs", () => {
  const editor = editorPage();
  const page = documentTabs();
  const shell = between(editor, "function DocumentShell", "function DocumentEditor");
  assert.match(
    shell,
    /<ArtifactTopBar\s+artifactId=\{initial\.artifactId\}/,
    "the shared bar owns the document chrome",
  );
  assert.match(shell, /exportTab=\{tabId\}/, "export works on the current tab");
  assert.doesNotMatch(editor, /ExportMenu/, "the editor keeps no export menu of its own");
  assert.doesNotMatch(page, /export function ExportMenu/, "the tab module no longer owns export");
  const menu = source("apps/dashboard/src/components/chrome/artifact-menu.tsx");
  assert.match(menu, /EXPORT_OFFERINGS\.map/, "the shared menu lists the export formats");
  assert.match(
    page,
    /tab\.tabId === DEFAULT_TAB_ID \? "The main tab cannot be deleted\." : "A document keeps at least one tab\."/,
    "the main tab and the last tab stay undeletable",
  );
  assert.match(page, /if \(canDeleteTab\(tab, count\)\) return null;/);
  assert.match(page, /<TabDeleteDialog\b/, "deleting a tab still confirms first");
  const shared = source("apps/dashboard/src/components/chrome/artifact-top-bar.tsx");
  assert.match(shared, /exportUrl\(artifactId, format, exportTab\)/, "export keeps the offering URLs");
});

test("the stylesheet drops the old tab bar and canvas page rows for the shared switcher", () => {
  const styles = css();
  for (const dead of [
    ".editor-tabbar {",
    ".editor-tablist {",
    ".editor-tab {",
    ".canvas-page-row {",
    ".canvas-page-line {",
    ".canvas-pages-head {",
  ])
    assert.equal(styles.includes(dead), false, `the stylesheet no longer draws ${dead}`);
  assert.match(
    styles,
    /\.editor-page-switcher \{[^}]*position: absolute;[^}]*top: 12px;[^}]*left: 12px;/,
    "the document switcher floats in the page corner",
  );
  assert.match(
    styles,
    /\.editor-chrome-page \{[^}]*position: relative;[^}]*grid-template-columns: minmax\(0, var\(--doc-page-width\)\) 28px;[^}]*padding: clamp\(44px, 7vh, 88px\) var\(--doc-page-gutter\) 0;/,
    "the shell row reuses the canvas columns and keeps the original top gap",
  );
  assert.match(
    styles,
    /\.editor-chrome\.editor-margin-open \.editor-chrome-page \{[^}]*grid-template-columns: minmax\(0, var\(--doc-page-width\)\) 300px;\s*column-gap: 24px;/,
    "the shell row follows the open comment rail",
  );
  assert.match(
    styles,
    /\.document-editor:has\(\.editor-panel-open\) \{[^}]*--doc-page-panel: 320px;/,
    "and the open side panel narrows the page measure instead of the columns",
  );
  assert.match(
    styles,
    /\.editor-canvas \{[^}]*padding: 0 var\(--doc-page-gutter\) 120px;/,
    "the shell row owns the top gap once, so the text column does not move",
  );
  assert.match(
    styles,
    /@media \(max-width: 800px\) \{\s*\.document-editor \{\s*--doc-page-gutter: 24px;[\s\S]{0,900}?\.editor-page-switcher \{\s*position: static;/,
    "a narrow screen puts the switcher back in the flow above the text",
  );
  assert.match(
    styles,
    /\.canvas-pages-panel \{[^}]*top: 12px;[^}]*left: 12px;[^}]*max-height:/,
    "the canvas keeps its floating corner",
  );
});

test("switching tabs navigates the router instead of reloading the page", () => {
  const page = documentTabs();
  assert.doesNotMatch(page, /window\.location\.assign\(withTab/, "a tab switch is never a page load");
  assert.doesNotMatch(page, /window\.location\.search/, "the switcher reads no ambient query string");
  assert.match(page, /const navigate = useNavigate\(\);/);
  assert.match(
    page,
    /void navigate\(\{ to: "\/edit\/\$artifactId", params: \{ artifactId \}, search: editorTabSearch\(tabId\) \}\);/,
  );
  assert.equal((page.match(/openTab\(/g) ?? []).length, 3, "creating, selecting and deleting-to-main all route");
  assert.match(page, /await refresh\(\);\s*openTab\(draft\.tabId\);/, "a new tab is listed before it opens");
  assert.equal(page.includes("window.location.assign"), false, "the tab module never leaves the app");
  assert.match(
    source("apps/dashboard/src/components/chrome/artifact-top-bar.tsx"),
    /window\.location\.assign\(exportUrl\(artifactId, format, exportTab\)\)/,
  );
});
