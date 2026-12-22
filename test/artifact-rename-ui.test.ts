import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { canvasWorkspaceSource } from "./helpers/canvas-source.ts";
import { docEditorSource } from "./helpers/doc-source.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const DIALOG = "../apps/dashboard/src/components/chrome/artifact-rename-dialog.tsx";
const HTML_VIEW = "../apps/dashboard/src/html/HtmlViewPage.tsx";
const HTML_VIEW_FILES = [
  "HtmlViewPage.tsx",
  "html-notice.tsx",
  "html-refresh.ts",
  "use-page-conflict.ts",
  "use-page-document.ts",
  "use-page-draft.ts",
  "use-page-keys.ts",
  "use-page-shortcuts.ts",
  "use-page-zoom.ts",
].map((name) => `../apps/dashboard/src/html/${name}`);
const EDITOR = "../apps/dashboard/src/doc/EditorPage.tsx";
const TOP_BAR = "../apps/dashboard/src/canvas/chrome/TopBar.tsx";
const CANVAS_WORKSPACE = "../apps/dashboard/src/canvas/canvas-workspace.tsx";
const SHARED_BAR = "../apps/dashboard/src/components/chrome/artifact-top-bar.tsx";
const ARTIFACT_MENU = "../apps/dashboard/src/components/chrome/artifact-menu.tsx";
const ARTIFACT_API = "../apps/dashboard/src/lib/artifact-api.ts";

const block = (source: string, from: string, to: string): string => {
  const start = source.indexOf(from);
  assert.notEqual(start, -1, `${from} is present`);
  const end = source.indexOf(to, start);
  assert.notEqual(end, -1, `${to} follows ${from}`);
  return source.slice(start, end);
};

test("the rename dialog is a shared component that patches artifact metadata only", () => {
  const source = read(DIALOG);
  assert.match(source, /export function ArtifactRenameDialog\(\{/);
  assert.match(
    source,
    /id: string;\n  title: string;\n  onClose: \(\) => void;\n  onSaved: \(title: string\) => void;/,
  );
  assert.match(source, /const state = renameState\(title, value\);/);
  assert.match(source, /const notice = renameNotice\(state\);/);
  assert.match(source, /void renameArtifact\(id, value\.trim\(\)\)\.then\(\(result\) => \{/);
  assert.match(source, /const \[busy, setBusy\] = useState\(false\);/);
  assert.match(source, /const \[error, setError\] = useState<string \| null>\(null\);/);
  assert.match(source, /<DialogTitle>Rename artifact<\/DialogTitle>/);
  assert.match(source, /autoFocus/);
  assert.match(source, /onSaved\(result\.value\.title\);/);
  assert.equal(
    source.includes("editor-api") || source.includes("suggestions-api") || source.includes("document-api"),
    false,
    "the dialog writes metadata, never the document body",
  );
});

test("ArtifactTopBar owns the shared rename dialog and the views keep none", () => {
  const bar = read(SHARED_BAR);
  assert.match(bar, /import \{ ArtifactRenameDialog \} from "@\/components\/chrome\/artifact-rename-dialog\.tsx";/);
  assert.match(bar, /<ArtifactRenameDialog/);
  const usage = block(bar, "<ArtifactRenameDialog", "/>");
  assert.match(usage, /id=\{artifactId\}/);
  assert.match(usage, /title=\{title\}/);
  for (const page of [...HTML_VIEW_FILES, EDITOR, TOP_BAR]) {
    assert.equal(read(page).includes("<ArtifactRenameDialog"), false, `${page} keeps no dialog of its own`);
  }
  assert.equal(
    canvasWorkspaceSource().includes("<ArtifactRenameDialog"),
    false,
    "the canvas workspace keeps no dialog of its own",
  );
});

test("the HTML viewer delegates rename to the shared menu and keeps its title override", () => {
  const source = read(HTML_VIEW);
  assert.match(source, /const \[titleOverride, setTitleOverride\] = useState<string \| null>\(null\);/);
  assert.match(source, /const title = titleOverride \?\? detailValue\.title \?\? "Untitled page";/);
  assert.match(source, /onRenamed=\{setTitleOverride\}/);
  for (const file of HTML_VIEW_FILES) {
    assert.equal(read(file).includes('panel === "rename"'), false, "the local rename panel is gone");
  }
});

test("the document editor offers Rename through the shared menu and tracks the renamed title", () => {
  const editor = docEditorSource();
  const wrapper = read(EDITOR);
  const menu = read(ARTIFACT_MENU);
  const bar = read(SHARED_BAR);
  assert.match(menu, />\s*Rename\s*</);
  assert.match(menu, /controls\.rename/);
  assert.match(bar, /onRename=\{\(\) => \{\s*setOpenWindow\(null\);\s*setRenameOpen\(true\);/);
  assert.match(editor, /const \[displayTitle, setDisplayTitle\] = useState\(title\);/);
  assert.match(editor, /title=\{displayTitle\}/);
  assert.match(editor, /onTitleRenamed=\{\(nextTitle\) => \{/);
  assert.match(wrapper, /<DocEditorPage/);
  assert.match(wrapper, /title=\{detail\.title \?\? structured\.title\}/);
});

test("the rename handler updates the title and refreshes the artifact detail", () => {
  const bar = read(SHARED_BAR);
  const saved = block(bar, "onSaved={(next) => {", "        />");
  assert.match(saved, /setRenameOpen\(false\);/);
  assert.match(saved, /onRenamed\(next\);/);
  assert.match(saved, /queryKeys\.artifact\.detail\(artifactId\)/);
});

test("the rename path stays metadata only", () => {
  const bar = read(SHARED_BAR);
  const saved = block(bar, "onSaved={(next) => {", "        />");
  for (const mutation of ["Autosave", "saveDocument", "documentView(", "setBlock", "updateBlock", "insertBlocks"]) {
    assert.equal(saved.includes(mutation), false, `the rename handler does not call ${mutation}`);
  }
  const api = read(ARTIFACT_API);
  assert.match(
    api,
    /manageRequest\(`\/api\/artifacts\/\$\{encodeURIComponent\(artifactId\)\}\/metadata`, "PATCH", titleOf,/,
    "renameArtifact patches the artifact metadata",
  );
});

test("the design top bar uses the shared rename menu and title state", () => {
  const topbar = read(TOP_BAR);
  const menu = read(ARTIFACT_MENU);
  assert.match(menu, />\s*Rename\s*</, "the shared menu offers Rename");
  assert.match(menu, /onSelect=\{onRename\}/);
  assert.match(topbar, /<ArtifactTopBar\b/);
  assert.match(topbar, /onRenamed=\{onRenamed\}/);
  assert.doesNotMatch(topbar, /Share…|Rename…|Delete…/, "the view keeps no copies of the menu items");
});

test("the canvas workspace delegates rename and share and delete to the shared bar", () => {
  const source = read(CANVAS_WORKSPACE);
  const all = canvasWorkspaceSource();
  assert.match(source, /onRenamed=\{setTitleOverride\}/);
  assert.equal(all.includes("ArtifactRenameDialog"), false);
  assert.equal(all.includes("ShareModal"), false);
  assert.equal(all.includes("DeleteModal"), false);
  assert.doesNotMatch(all, /planned rename|panel === "rename"|panel === "share"|panel === "delete"/);
});
