import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { resetViewerCommentsAssetCache, viewerActionsAssets } from "../apps/api/src/viewer/assets.ts";

const SRC = "../apps/dashboard/src";
const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const exists = (path: string): boolean => existsSync(new URL(path, import.meta.url));

test("the signed-in actions island is gone and its bundle is no longer built", () => {
  assert.equal(exists(`${SRC}/viewer-actions.tsx`), false, "no island manages an artifact from the page any more");
  const vite = read("../apps/dashboard/vite.config.ts");
  assert.doesNotMatch(vite, /viewer-actions/, "the retired island is not a build input");
  assert.match(
    vite,
    /"viewer-comments": fileURLToPath\(new URL\("\.\/src\/viewer-comments\.tsx", import\.meta\.url\)\)/,
  );
});

test("the shared page still mounts the comments island read-only", () => {
  const island = read(`${SRC}/viewer-comments.tsx`);
  assert.match(island, /<HtmlFrameComments/, "an element page keeps its comments");
  assert.match(island, /<CommentThreadMargin/, "a text page keeps its comment margin");
  assert.match(island, /canComment=\{false\}/, "the page it is mounted on never offers commenting");
  assert.match(
    island,
    /transport=\{\{ reload: \(\) => Promise\.resolve\(\{ canComment: false, threads \}\) \}\}/,
    "its only transport member replays the frozen threads the page was served",
  );
  for (const write of [
    /manageRequest/,
    /\bfetch\(/,
    /transport\./,
    /commenting=/,
    /onCommentingChange=/,
    /endpoints/,
    /canResolve/,
    /\/api\//,
  ]) {
    assert.doesNotMatch(island, write, `${String(write)} is a write path the signed-in viewer owned`);
  }
  assert.match(island, /export function mountViewerComments\(\)/);
  assert.match(island, /export function mountViewerCommentsInFrame\(\)/);
  assert.match(
    island,
    /if \(config\?\.mode === "element"\) mountViewerCommentsInFrame\(\);\n\s+else mountViewerComments\(\);/,
  );
});

test("the frame transport still serves the in-app viewer, whose writes the page supplies", () => {
  const transport = read(`${SRC}/html-frame-transport.ts`);
  assert.match(transport, /export type HtmlFrameReader = \{\n  reload: /, "reading is never optional");
  assert.match(transport, /export type HtmlFrameWriter = \{/);
  for (const member of ["create", "reply", "resolve", "remove"]) {
    assert.match(transport, new RegExp(`^  ${member}:`, "m"), `${member} is typed, not optional`);
  }
  assert.match(transport, /export type HtmlFrameTransport = HtmlFrameReader & Partial<HtmlFrameWriter>/);
  const comments = read(`${SRC}/html-frame-comments.tsx`);
  assert.match(comments, /const writer = useMemo<HtmlFrameWriter \| null>\(/, "the writer is narrowed once");
  assert.match(comments, /const next = await transport\.reload\(\);/, "a page that cannot write still reads");
  assert.match(comments, /allowed && writer !== null/, "no writer, no resolve, reply or delete control");
  assert.doesNotMatch(comments, /\w+!\s*[,)(]/, "no non-null assertion stands in for the narrowed writer");
  const view = read(`${SRC}/view/HtmlViewPage.tsx`);
  assert.match(view, /transport=\{frameTransport\}/, "the signed-in viewer still supplies every write");
});

test("the retired actions bundle resolves to its own entry and serves nothing without one", () => {
  const scratch = mkdtempSync(join(tmpdir(), "viewer-actions-assets-"));
  const manifest = (entries: Record<string, { file: string }>): void => {
    mkdirSync(join(scratch, ".vite"), { recursive: true });
    writeFileSync(join(scratch, ".vite", "manifest.json"), JSON.stringify(entries));
  };
  try {
    resetViewerCommentsAssetCache();
    manifest({ "src/viewer-comments.tsx": { file: "assets/comments.js" } });
    const logged: string[] = [];
    const production = viewerActionsAssets({ ARTIFLOW_DASHBOARD_DIST: scratch, NODE_ENV: "production" }, (message) =>
      logged.push(message),
    );
    assert.deepEqual(production, { script: "", styles: [], dev: false }, "a build without the entry ships no script");
    assert.match(logged[0] ?? "", /no actions bundle/, "the missing entry is named once");
    resetViewerCommentsAssetCache();
    manifest({
      "src/viewer-comments.tsx": { file: "assets/comments.js" },
      "src/viewer-actions.tsx": { file: "assets/actions.js" },
    });
    assert.equal(
      viewerActionsAssets({ ARTIFLOW_DASHBOARD_DIST: scratch }).script,
      "/assets/actions.js",
      "its own entry is its own chunk, never the comment bundle",
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    resetViewerCommentsAssetCache();
  }
});
