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

test("the document tabs are the shared dock, opened the same way inside the frame", () => {
  const page = documentTabs();
  const editor = editorPage();
  assert.doesNotMatch(editor, /editor-tabbar|DocumentTabs\b/, "the horizontal tab bar is gone");
  assert.doesNotMatch(editor, /className="editor-tablist"/);
  assert.match(
    page,
    /import \{ NavDock, type NavFocusRequest, type NavFocusTarget, type NavRowItem \} from "@\/components\/chrome\/nav-dock\.tsx";/,
  );
  assert.doesNotMatch(page, /PageSwitcher/, "the document panel no longer draws its own rows");
  assert.match(page, /export function DocumentTabSwitcher\(/);
  assert.match(page, /label="Document tabs"/);
  assert.match(page, /buttonLabel="Tabs"/);
  assert.match(page, /buttonIcon="doc"/);
  assert.match(page, /createLabel="Add tab"/);
  assert.match(page, /const PINNED_KEY = "artiflow:doc-tabs-pinned";/, "the open choice survives the session");
  assert.match(page, /window\.localStorage\.setItem\(PINNED_KEY, String\(open\)\)/);
  assert.match(page, /icon: "doc"/, "every tab row carries the doc icon");
  assert.equal((editor.match(/<DocumentTabSwitcher\b/g) ?? []).length, 1, "one switcher serves the document");
  const body = editor.slice(editor.indexOf("function DocumentEditor"));
  assert.ok(
    body.indexOf("<DocumentTabSwitcher") < body.indexOf("editor-workspace"),
    "the tab list renders as the left dock of the frame",
  );
  assert.match(body, /dockLeft=\{tabsDock\}/, "tabs live in the frame dock");
  assert.match(body, /<DocumentTabSwitcher\s+artifactId=\{initial\.artifactId\}/);
  assert.match(
    body,
    /readOnly=\{!canEdit \|\| readOnly\}/,
    "a read-only document keeps the switcher but loses its actions",
  );
  assert.match(body, /canAddTab=\{controls\.addPage\.kind === "enabled"\}/, "Add tab follows addPage");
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

test("the stylesheet drops the old tab bar and page corner for the dock", () => {
  const styles = css();
  for (const dead of [
    ".editor-tabbar {",
    ".editor-tablist {",
    ".editor-tab {",
    ".canvas-page-row {",
    ".canvas-page-line {",
    ".canvas-pages-head {",
    ".editor-page-switcher {",
    ".editor-chrome-page {",
    ".editor-formatting {",
    ".editor-zoom {",
    ".editor-block-type {",
    ".selection-bubble {",
    ".page-switcher-error {",
    ".page-switcher {",
    ".page-switcher-panel {",
    ".canvas-pages-panel {",
    ".canvas-pill {",
    ".canvas-zoom {",
    ".canvas-dock {",
  ])
    assert.equal(styles.includes(dead), false, `the stylesheet no longer draws ${dead}`);
  for (const deadVariable of [
    "--doc-page-gutter",
    "--doc-page-min",
    "--doc-page-max",
    "--doc-page-base",
    "--doc-page-fit",
    "--doc-page-width",
    "--doc-page-font",
  ])
    assert.equal(styles.includes(deadVariable), false, `the stylesheet no longer defines ${deadVariable}`);
  assert.match(
    styles,
    /\.editor-canvas \{[^}]*width: min\(calc\(660px \* var\(--doc-page-zoom\)\), calc\(100% - 48px\)\);[^}]*margin-inline: auto;[^}]*padding: 52px 0 120px;/,
    "the column is centred with the design measures",
  );
  assert.match(
    styles,
    /@container \(max-width: 680px\) \{\s*\.editor-canvas \{\s*width: min\(calc\(660px \* var\(--doc-page-zoom\)\), calc\(100% - 40px\)\);\s*padding-top: 32px;/,
    "a narrow frame keeps 20 px at each side and the shorter top gap",
  );
  assert.match(
    source("apps/dashboard/src/components/chrome/nav-dock.tsx"),
    /absolute bottom-\[74px\] left-4 z-\[25\] flex max-h-\[calc\(100dvh-134px\)\] w-\[230px\] flex-col rounded-\[13px\] border border-line-strong bg-bg-raised p-\[6px\] shadow-bar @max-\[681px\]:bottom-\[82px\] @max-\[681px\]:left-3/,
    "the shared dock sits in the left corner over the stage",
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
