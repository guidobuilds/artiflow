import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const DIALOG = "../apps/dashboard/src/components/artifact-rename-dialog.tsx";
const HTML_VIEW = "../apps/dashboard/src/view/HtmlViewPage.tsx";
const EDITOR = "../apps/dashboard/src/EditorPage.tsx";
const TOP_BAR = "../apps/dashboard/src/canvas/chrome/TopBar.tsx";
const CANVAS_VIEW = "../apps/dashboard/src/canvas/hooks/useCanvasView.ts";
const CANVAS_WORKSPACE = "../apps/dashboard/src/canvas/canvas-workspace.tsx";
const ARTIFACT_API = "../apps/dashboard/src/artifact-api.ts";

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

test("HtmlViewPage imports the shared dialog instead of defining its own", () => {
  const source = read(HTML_VIEW);
  assert.match(source, /import \{ ArtifactRenameDialog \} from "@\/components\/artifact-rename-dialog\.tsx";/);
  assert.match(source, /<ArtifactRenameDialog/);
  assert.equal(source.includes("function RenameDialog({"), false, "the local dialog is gone");
  assert.equal(source.includes("<RenameDialog"), false);
});

test("the HTML viewer keeps its rename behaviour on the shared dialog", () => {
  const source = read(HTML_VIEW);
  const usage = block(source, "<ArtifactRenameDialog", "/>");
  assert.match(usage, /id=\{artifactId\}/);
  assert.match(usage, /title=\{title\}/);
  assert.match(usage, /onClose=\{\(\) => setPanel\("none"\)\}/);
  assert.match(usage, /setTitleOverride\(next\);/);
  assert.match(usage, /queryKey: queryKeys\.artifact\.detail\(artifactId\)/);
});

test("the document editor offers Rename… in its top bar menu", () => {
  const source = read(EDITOR);
  const menu = block(source, "menu={{", "status={");
  assert.match(menu, /<MenuItem icon="pencil" onClick=\{\(\) => setRenameOpen\(true\)\}>\s*Rename…\s*<\/MenuItem>/);
  assert.match(source, /const \[renameOpen, setRenameOpen\] = useState\(false\);/);
  assert.match(source, /const \[title, setTitle\] = useState\(initial\.title\);/);
  assert.match(source, /<ArtifactTopBar\s+title=\{title\}/);
});

test("the document editor renders the shared dialog and refreshes the artifact detail", () => {
  const source = read(EDITOR);
  const usage = block(source, "{renameOpen ? (", "onSaved={(next) => {");
  assert.match(usage, /<ArtifactRenameDialog/);
  assert.match(usage, /id=\{initial\.artifactId\}/);
  assert.match(usage, /title=\{title\}/);
  const saved = block(source, "onSaved={(next) => {", ")}");
  assert.match(saved, /setTitle\(next\);/);
  assert.match(saved, /setRenameOpen\(false\);/);
  assert.match(saved, /queryKeys\.artifact\.detail\(initial\.artifactId\)/);
});

test("the document rename path stays metadata only", () => {
  const source = read(EDITOR);
  const saved = block(source, "onSaved={(next) => {", ")}");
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

test("the design top bar offers Rename… and routes it through the panel state", () => {
  const source = read(TOP_BAR);
  assert.match(source, /<MenuItem icon="pencil" onClick=\{\(\) => setPanel\("rename"\)\}>\s*Rename…\s*<\/MenuItem>/);
  assert.match(source, /setPanel: \(panel: "share" \| "rename" \| "delete"\) => void;/);
});

test("the canvas view keeps a rename panel next to share and delete", () => {
  const source = read(CANVAS_VIEW);
  assert.match(source, /readonly panel: "share" \| "rename" \| "delete" \| null;/);
  assert.match(source, /readonly setPanel: Dispatch<SetStateAction<"share" \| "rename" \| "delete" \| null>>;/);
  assert.match(source, /useState<"share" \| "rename" \| "delete" \| null>\(null\)/);
});

test("the canvas workspace renders the shared dialog and refreshes the artifact detail", () => {
  const source = read(CANVAS_WORKSPACE);
  assert.match(source, /import \{ ArtifactRenameDialog \} from "\.\.\/components\/artifact-rename-dialog\.tsx";/);
  const usage = block(source, '{panel === "rename" ? (', "/>");
  assert.match(usage, /<ArtifactRenameDialog/);
  assert.match(usage, /id=\{artifactId\}/);
  assert.match(usage, /title=\{documentTitle\}/);
  assert.match(usage, /onClose=\{\(\) => setPanel\(null\)\}/);
  assert.match(usage, /void client\.invalidateQueries\(\{ queryKey: queryKeys\.artifact\.detail\(artifactId\) \}\);/);
});
