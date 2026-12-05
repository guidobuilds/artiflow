import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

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
  assert.match(island, /transport=\{\{\}\}/, "and no write endpoint reaches the frame transport");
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
  for (const member of ["reload", "create", "reply", "resolve", "remove"]) {
    assert.match(transport, new RegExp(`^  ${member}\\?:`, "m"), `${member} is optional, so a read-only page omits it`);
  }
  const comments = read(`${SRC}/html-frame-comments.tsx`);
  assert.match(comments, /if \(read === undefined\) return;/, "a page without a reader neither fetches nor fails");
  assert.match(comments, /allowed && transport\.resolve !== undefined/, "no resolver, no resolve control");
  assert.match(comments, /allowed && transport\.reply !== undefined/);
  assert.match(comments, /allowed && transport\.remove !== undefined/);
  const view = read(`${SRC}/view/HtmlViewPage.tsx`);
  assert.match(view, /transport=\{frameTransport\}/, "the signed-in viewer still supplies every write");
});
