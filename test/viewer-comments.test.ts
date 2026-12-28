import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compileFunction } from "node:vm";

import {
  assetsScripts,
  resetViewerCommentsAssetCache,
  viewerCommentsAsset,
  viewerCommentsAssets,
} from "../apps/api/src/viewer/assets.ts";
import { viewerCommentsConfig } from "../apps/api/src/viewer/comments-data.ts";
import { wrapperPage } from "../apps/api/src/viewer/html.ts";
import { shellScript } from "../apps/api/src/viewer/shell-script.ts";
import { viewportAnchor } from "../apps/dashboard/src/html/viewer-thread-sync.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const exportedPolicy = (
  source: string,
  name: string,
): ((visible: boolean, floatingHost: boolean) => Record<string, unknown>) => {
  const start = source.indexOf(`export function ${name}(`);
  assert.notEqual(start, -1, `${name} is exported from the comments margin`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    if (source[index] === "{") depth++;
    else if (source[index] === "}") depth--;
    if (depth !== 0) continue;
    const run = compileFunction(source.slice(open + 1, index), ["visible", "floatingHost"]);
    return (visible: boolean, floatingHost: boolean) => run(visible, floatingHost) as Record<string, unknown>;
  }
  throw new Error(`${name} has no body`);
};

test("a comment delete sends the JSON content type its route demands", () => {
  const api = read("../apps/dashboard/src/lib/comments-api.ts");
  assert.match(api, /manageRequest\(`\$\{path\(id\)\}\/\$\{encodeURIComponent\(commentId\)\}`, "DELETE", confirmed\)/);
  const client = read("../apps/dashboard/src/lib/auth-client.ts");
  assert.match(
    client,
    /headers: \{ "content-type": "application\/json"/,
    "a cookie mutation without JSON is refused with 415",
  );
  assert.match(client, /credentials: "same-origin"/);
});

const source = "# Pricing\n\nThe second paragraph target text.\n\nAnother target text later.\n";

const row = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: "c1",
  authorId: "u1",
  authorName: "Ann",
  authorImage: null,
  anchor: { kind: "text-range", startLine: 3, startCol: 22, endLine: 3, endCol: 33, quotedText: "target text" },
  body: "hi",
  parentId: null,
  resolvedAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  ...overrides,
});

const endpoints = { comments: "/c", resolve: "/c", deleteComment: "/c" };

test("the viewer asset prefers an explicit override and otherwise finds the manifest entry", () => {
  resetViewerCommentsAssetCache();
  assert.equal(viewerCommentsAsset({ ARTIFLOW_VIEWER_COMMENTS_ASSET: "/x.js" }), "/x.js");
  resetViewerCommentsAssetCache();
  const dir = mkdtempSync(join(tmpdir(), "viewer-asset-"));
  try {
    mkdirSync(join(dir, ".vite"), { recursive: true });
    writeFileSync(
      join(dir, ".vite", "manifest.json"),
      JSON.stringify({ "src/viewer-comments.tsx": { file: "assets/viewer-comments-abc.js" } }),
    );
    assert.equal(viewerCommentsAsset({ ARTIFLOW_DASHBOARD_DIST: dir }), "/assets/viewer-comments-abc.js");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    resetViewerCommentsAssetCache();
  }
});

test("production without a manifest serves no bundle and says so", () => {
  resetViewerCommentsAssetCache();
  const dir = mkdtempSync(join(tmpdir(), "viewer-asset-prod-"));
  const logged: string[] = [];
  try {
    const assets = viewerCommentsAssets({ ARTIFLOW_DASHBOARD_DIST: dir, NODE_ENV: "production" }, (message) =>
      logged.push(message),
    );
    assert.deepEqual(assets, { script: "", styles: [], dev: false }, "no dev preamble ever reaches production");
    assert.equal(logged.length, 1);
    assert.match(logged[0]!, /no comment bundle/);
    assert.equal(logged[0]!.includes(dir), true, "the log names the manifest it looked for");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    resetViewerCommentsAssetCache();
  }
});

test("a missing manifest outside production falls back to the dev entry", () => {
  resetViewerCommentsAssetCache();
  const dir = mkdtempSync(join(tmpdir(), "viewer-asset-empty-"));
  try {
    assert.equal(
      viewerCommentsAsset({ ARTIFLOW_DASHBOARD_DIST: dir, NODE_ENV: "development" }),
      "/src/viewer-comments.tsx",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    resetViewerCommentsAssetCache();
  }
});

const writeManifest = (dir: string, file: string): void => {
  mkdirSync(join(dir, ".vite"), { recursive: true });
  writeFileSync(
    join(dir, ".vite", "manifest.json"),
    JSON.stringify({ "src/viewer-comments.tsx": { file }, "src/other-entry.tsx": { file: "assets/other.js" } }),
  );
};

test("two instances never share a memo slot", () => {
  resetViewerCommentsAssetCache();
  const first = mkdtempSync(join(tmpdir(), "viewer-asset-a-"));
  const second = mkdtempSync(join(tmpdir(), "viewer-asset-b-"));
  try {
    writeManifest(first, "assets/a.js");
    writeManifest(second, "assets/b.js");
    assert.equal(viewerCommentsAssets({ ARTIFLOW_DASHBOARD_DIST: first }).script, "/assets/a.js");
    assert.equal(
      viewerCommentsAssets({ ARTIFLOW_DASHBOARD_DIST: second }).script,
      "/assets/b.js",
      "a second build is looked up in its own manifest, not in the first one's memo",
    );
    assert.equal(viewerCommentsAssets({ ARTIFLOW_DASHBOARD_DIST: first }).script, "/assets/a.js", "and back again");
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
    resetViewerCommentsAssetCache();
  }
});

test("a memoised manifest is not re-read until the cache is reset", () => {
  resetViewerCommentsAssetCache();
  const dir = mkdtempSync(join(tmpdir(), "viewer-asset-memo-"));
  try {
    writeManifest(dir, "assets/first.js");
    assert.equal(viewerCommentsAssets({ ARTIFLOW_DASHBOARD_DIST: dir }).script, "/assets/first.js");
    writeManifest(dir, "assets/second.js");
    assert.equal(
      viewerCommentsAssets({ ARTIFLOW_DASHBOARD_DIST: dir }).script,
      "/assets/first.js",
      "the entry is memoised, not re-read on every page",
    );
    resetViewerCommentsAssetCache();
    assert.equal(
      viewerCommentsAssets({ ARTIFLOW_DASHBOARD_DIST: dir }).script,
      "/assets/second.js",
      "and the reset makes the lookup read the manifest again",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    resetViewerCommentsAssetCache();
  }
});

test("the dev preamble reaches a page once, and a production page carries none", () => {
  resetViewerCommentsAssetCache();
  const dir = mkdtempSync(join(tmpdir(), "viewer-asset-preamble-"));
  const refresh = { plan: { kind: "reload" as const, metaUrl: "/api/artifacts/a1" }, revisionNumber: 1, sha256: "aaa" };
  try {
    const dev = viewerCommentsAssets({ ARTIFLOW_DASHBOARD_DIST: dir, NODE_ENV: "development" });
    assert.deepEqual(dev, { script: "/src/viewer-comments.tsx", styles: [], dev: true }, "no bundle, dev entry");
    assert.equal(
      (assetsScripts(dev).match(/@react-refresh/g) ?? []).length,
      1,
      "the preamble belongs to the asset set",
    );
    const page = wrapperPage("<p>x</p>", "anonymous", refresh, {
      nonce: "n1",
      bridge: "",
      config: {},
      assets: dev,
    });
    assert.equal((page.match(/@react-refresh/g) ?? []).length, 1, "a dev page ships the preamble exactly once");
    assert.equal((page.match(/@vite\/client/g) ?? []).length, 1, "and one vite client");
    assert.equal(
      (page.match(/<script type="module" src="\/src\/viewer-comments\.tsx"><\/script>/g) ?? []).length,
      1,
      "with the entry mounted once",
    );
    resetViewerCommentsAssetCache();
    const prod = viewerCommentsAssets({ ARTIFLOW_DASHBOARD_DIST: dir, NODE_ENV: "production" }, () => undefined);
    assert.equal(prod.dev, false);
    const production = wrapperPage("<p>x</p>", "anonymous", refresh, {
      nonce: "n1",
      bridge: "",
      config: {},
      assets: prod,
    });
    assert.equal(/react-refresh/.test(production), false, "production never ships the dev preamble");
    assert.equal(production.includes("/@vite/client"), false, "nor the vite client");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    resetViewerCommentsAssetCache();
  }
});

test("the config reports staleness, occurrence and the viewer's own permissions", () => {
  const config = viewerCommentsConfig({
    artifactId: "a1",
    source,
    rows: [row(), row({ id: "c2", authorId: "u2", anchor: { ...row().anchor, quotedText: "gone text" } })],
    viewerId: "u1",
    canComment: false,
    canDeleteOwn: true,
    deleteAny: false,
    endpoints,
  });
  assert.equal(config.canComment, false);
  assert.equal(config.canResolve, false);
  assert.equal(config.threads[0]?.stale, false);
  assert.equal(config.threads[0]?.canDelete, true, "the viewer may delete their own comment");
  assert.equal(config.threads[1]?.stale, true, "a changed quote is flagged stale");
  assert.equal(config.threads[1]?.canDelete, false, "and not somebody else's");
  assert.deepEqual(config.threads[0]?.author, { id: "u1", name: "Ann", image: null });
});

test("a block anchor pins at the one place its quote appears in the published source", () => {
  const config = viewerCommentsConfig({
    artifactId: "a1",
    source,
    rows: [
      row({ anchor: { kind: "block", blockId: "paragraph-1-9f2c", offset: 4, quotedText: "second paragraph" } }),
      row({ id: "c2", anchor: { kind: "block", blockId: "paragraph-9-0", offset: 0, quotedText: "absent text" } }),
    ],
    viewerId: null,
    canComment: false,
    canDeleteOwn: false,
    deleteAny: false,
    endpoints,
  });
  assert.equal(config.threads[0]?.quotedText, "second paragraph");
  assert.equal(config.threads[0]?.stale, false, "the quote is found in the published source");
  assert.equal(config.threads[0]?.occurrence, 0);
  assert.equal(config.threads[1]?.quotedText, "", "a quote the published source does not hold stays unpinned");
  assert.equal(config.threads[1]?.occurrence, 0);
});

test("the owner may delete a thread somebody else wrote", () => {
  const config = viewerCommentsConfig({
    artifactId: "a1",
    source,
    rows: [row({ id: "c2", authorId: "u2" })],
    viewerId: "u1",
    canComment: true,
    canDeleteOwn: true,
    deleteAny: true,
    endpoints,
  });
  assert.equal(config.threads[0]?.canDelete, true, "owning the artifact outranks authorship of the comment");
});

test("the second identical quote keeps its own occurrence index", () => {
  const config = viewerCommentsConfig({
    artifactId: "a1",
    source,
    rows: [row({ anchor: { ...row().anchor, startLine: 5, startCol: 9, endLine: 5, endCol: 20 } })],
    viewerId: null,
    canComment: false,
    canDeleteOwn: false,
    deleteAny: false,
    endpoints,
  });
  assert.equal(config.threads[0]?.occurrence, 1, "the later quote is the second occurrence");
});

test("a public link builds a read-only config whose endpoints cannot mutate", () => {
  const config = viewerCommentsConfig({
    artifactId: "a1",
    source,
    rows: [row()],
    viewerId: null,
    canComment: false,
    canDeleteOwn: false,
    deleteAny: false,
    endpoints: { comments: "/share/t/comments", resolve: "", deleteComment: "" },
  });
  assert.equal(config.canComment, false);
  assert.equal(config.canResolve, false);
  assert.equal(config.threads[0]?.canDelete, false);
  assert.equal(config.threads[0]?.canResolve, false);
});

test("the shared viewer loads comments for a reader but refuses writes", () => {
  const prepare = read("../apps/api/src/viewer/prepare.ts");
  assert.match(
    prepare,
    /const shared = await commentDocument\(db, viewerId, artifactId, "shared"\)/,
    "the access level is read for the viewer, never for an owner",
  );
  assert.match(
    prepare,
    /list: threads\s*\?\s*async \(\) => commentsOnTab\(await listComments\(db, artifactId, true\), MAIN_TAB_ID\)\s*:\s*async \(\) => \[\]/,
    "the threads are read for a served page and never for an embed, whose permissions do not need them",
  );
  assert.match(
    prepare,
    /!input\.embed && request\.kind !== "bearer"/,
    "a bearer read never loads threads and an embed skips them too",
  );
  assert.match(prepare, /canComment: loaded\.canComment/);
  assert.match(
    prepare,
    /import \{ loadViewerComments, type ViewerCommentLoad \} from "\.\/comments-degrade\.ts"/,
    "a comment-store failure degrades instead of failing the document",
  );
  for (const route of ["library", "sharing"] as const) {
    const source = read(`../apps/api/src/routes/${route}.ts`);
    assert.equal(/loadViewerComments/.test(source), false, `the ${route} route no longer builds the loader`);
    assert.equal(/commentDocument\(/.test(source), false, `the ${route} route no longer reads the access level itself`);
  }
});

test("the owner config advertises the list endpoint and the public config does not", () => {
  const prepare = read("../apps/api/src/viewer/prepare.ts");
  assert.match(prepare, /list: `\/artifact\/\$\{artifactId\}\/comments`/);
  const sharing = read("../apps/api/src/routes/sharing.ts");
  assert.equal(/list:/.test(sharing), false);
  const config = viewerCommentsConfig({
    artifactId: "a1",
    source,
    rows: [row()],
    viewerId: null,
    canComment: false,
    canDeleteOwn: false,
    deleteAny: false,
    endpoints: { comments: "/share/t/comments", resolve: "", deleteComment: "" },
  });
  assert.equal("list" in config.endpoints, false);
  const owner = viewerCommentsConfig({
    artifactId: "a1",
    source,
    rows: [row()],
    viewerId: "u1",
    canComment: true,
    canDeleteOwn: true,
    deleteAny: false,
    endpoints: { ...endpoints, list: "/artifact/a1/comments" },
  });
  assert.equal(owner.endpoints.list, "/artifact/a1/comments");
});

test("the comments list route is registered before the artifact catch-all and gates through one function", () => {
  const library = read("../apps/api/src/routes/library.ts");
  const route = library.indexOf('app.get("/artifact/:id/comments"');
  assert.notEqual(route, -1);
  assert.ok(route < library.indexOf('app.all("/artifact/*", methodNotAllowed)'), "the route precedes the catch-all");
  const body = library.slice(route, library.indexOf("if (options.deletion)"));
  assert.match(body, /commentsListGate\(\{ bearerPresent, sessionUserId: viewerId, artifact: row \}\)/);
  assert.match(body, /if \(gate\.kind === "unauthorized"\) return c\.json\(\{ error: "unauthorized" \}, 401\)/);
  assert.match(body, /if \(gate\.kind === "not_found"\) return c\.json\(\{ error: "not_found" \}, 404\)/);
  assert.match(body, /c\.header\("cache-control", "no-store"\)/);
  assert.match(body, /return c\.json\(\{ canComment: config\.canComment, threads: config\.threads \}\)/);
  assert.equal(
    body.includes('headers.has("authorization")) return'),
    false,
    "the header is captured and the 401 rule lives in commentsListGate, pinned by test/library-comments-gate.test.ts",
  );
});

test("the public viewer only reads comments while the link option is on", () => {
  const prepare = read("../apps/api/src/viewer/prepare.ts");
  assert.match(
    prepare,
    /if \(!request\.showComments \|\| viewerFor\(artifact\.kind\) === "scene"\) return \{ kind: "none" \}/,
    "no option, no plan: the rows are never read",
  );
  assert.match(
    prepare,
    /const rows = commentsOnTab\(await listComments\(input\.db, artifactId, true\), input\.commentsTabId \?\? MAIN_TAB_ID\)/,
  );
  assert.match(prepare, /canComment: false/);
  assert.match(prepare, /comments: `\/share\/\$\{token\}\/comments`/);
  const sharing = read("../apps/api/src/routes/sharing.ts");
  assert.equal(/viewerCommentsConfig\(/.test(sharing), false, "the share route builds no comment config of its own");
});

test("the share dialog offers the show-comments option and persists it with the link patch", () => {
  const modal = read("../apps/dashboard/src/share/share-content.tsx");
  const publicLink = read("../apps/dashboard/src/share/public-link.ts");
  const client = read("../apps/dashboard/src/lib/auth-client.ts");
  assert.match(modal, /Show comments/);
  assert.match(modal, /checked=\{activeLink\.showComments\}/);
  assert.match(publicLink, /setLinkShowComments\(artifactId, activeLink\.id, showComments\)/);
  assert.match(client, /export const setLinkShowComments/);
  assert.match(client, /"PATCH"/);
  assert.match(client, /showComments: value\.showComments === true/, "the row defaults to off");
  assert.match(
    modal,
    /const commentsOffered = kind === undefined \|\| !rendersScene\(kind\);/,
    "a kind that renders a scene never offers the flag",
  );
  assert.match(modal, /\{publicOn && activeLink && commentsOffered \? \(/, "and the option stays hidden there");
  assert.match(modal, /import \{[^}]*\brendersScene\b[^}]*\} from "@artiflow\/domain\/kinds";/);
});

test("the shared page anchors marks with the framed viewer's one coordinate system and reveals the opened thread", () => {
  const viewer = read("../apps/dashboard/src/viewer-comments.tsx");
  const frame = read("../apps/dashboard/src/html/html-frame-comments.tsx");
  const both = viewer + frame;
  assert.equal(both.includes("shell.scrollTop"), false, "the markdown viewer never adds the scroll offset");
  assert.match(viewer, /anchorOffsets\(entries, origin\)/);
  assert.equal(both.includes("Math.max(0, Math.round(y"), false, "anchors above the margin are not clamped");
  assert.match(frame, /frame\.getBoundingClientRect\(\)\.top - \(shelf\?\.getBoundingClientRect\(\)\.top \?\? 0\)/);
  assert.match(frame, /message\.type === "scroll"/);
  assert.match(frame, /message\.viewportY \+ scrollRef\.current/);
  assert.equal((viewer.match(/window\.location\.reload\(\)/g) ?? []).length, 0, "the shared page never reloads itself");
  assert.match(
    frame,
    /const retryLoad = useCallback\(\(\) => \{\s*if \(retry !== null\)/,
    "a failed reload is retried from the same control",
  );
  assert.match(frame, /onRetry=\{retryLoad\}/);
  assert.match(frame, /void reload\(\)/);
  assert.doesNotMatch(viewer, /refetch|config\.threads = |reconcileActive/, "no list is mutated from the shared page");
  assert.match(frame, /send\(\{ type: "pins", pins: pins\(\) \}\);/);
  assert.match(frame, /setDraftNext\(null\)/, "the draft is cleared only after a successful create");
  assert.equal(/onSubmitDraft=\{\(body\) => \{[^}]*setDraftNext\(null\)/.test(frame), false);
  assert.match(viewer, /block: "center", behavior: reducedMotion\(\) \? "instant" : "smooth"/);
  assert.match(viewer, /classList\.add\(`\$\{MARK\}-flash`\)/);
});

test("hiding the comments panel never leaves the restoring control inside the host it hides", () => {
  const margin = read("../apps/dashboard/src/components/comments/comment-thread-margin.tsx");
  const chrome = exportedPolicy(margin, "commentsVisibilityChrome");
  assert.deepEqual(chrome(true, true), { hostDisplay: "block", panelShown: true, togglePlacement: "inside" });
  assert.deepEqual(
    chrome(true, false),
    { hostDisplay: "block", panelShown: true, togglePlacement: "inside" },
    "the visible panel renders as it does today",
  );
  assert.deepEqual(
    chrome(false, true),
    { hostDisplay: "none", panelShown: false, togglePlacement: "floating" },
    "a hidden host hands the control to the surface outside it",
  );
  assert.equal(chrome(false, false).panelShown, false);
  assert.equal(
    chrome(false, false).togglePlacement,
    "inside",
    "without a floating surface the bar keeps the control, as the editor relies on",
  );
  for (const visible of [true, false])
    for (const floatingHost of [true, false]) {
      const state = chrome(visible, floatingHost);
      assert.equal(
        state.hostDisplay === "none" && state.togglePlacement === "inside" && floatingHost,
        false,
        `visible=${visible}, floatingHost=${floatingHost}: the toggle cannot ride inside the host it just hid`,
      );
    }
});

test("the island follows the shell's comments class and no longer draws a toggle of its own", () => {
  const viewer = read("../apps/dashboard/src/viewer-comments.tsx");
  const margin = read("../apps/dashboard/src/components/comments/comment-thread-margin.tsx");
  const frame = read("../apps/dashboard/src/html/html-frame-comments.tsx");
  assert.match(viewer, /classList\.contains\("comments-visible"\)/, "the shell class is the visibility");
  assert.equal(viewer.includes("CommentTopbarControl"), false, "the toggle moved into the server bar");
  assert.equal(viewer.includes("viewerToggleHost"), false, "no floating toggle of our own");
  assert.match(viewer, /artiflow-comments/, "the island hears the server toggle");
  assert.match(viewer, /<HtmlFrameComments[\s\S]*visible=\{visible\}[\s\S]*onVisibleChange=\{setVisible\}/);
  assert.match(viewer, /host\.style\.display = "block";/, "the document host stays mounted");
  assert.equal(viewer.includes('host.style.display = state.visible ? "block" : "none"'), false);
  assert.equal(
    (frame.match(/host\.style\.display = chrome\.hostDisplay;/g) ?? []).length,
    1,
    "the framed mount still hides the host through the shared policy",
  );
  assert.match(
    margin,
    /createPortal\(toggleControl, toggleHost\)/,
    "the margin keeps its floating surface for the app",
  );
});

test("the shell owns the comment visibility preference the island obeys", () => {
  const script = shellScript();
  assert.match(script, /localStorage\.getItem\("artiflow:comments-visible"\)/);
  assert.match(script, /localStorage\.setItem\("artiflow:comments-visible"/);
  assert.match(script, /artiflow-comments/);
  const viewer = read("../apps/dashboard/src/viewer-comments.tsx");
  assert.equal(viewer.includes("localStorage"), false, "the island reads no storage of its own");
});

test("viewportAnchor places a pin relative to the visible frame, negative above the viewport", () => {
  assert.equal(viewportAnchor(300, 0, 48, 48), 300);
  assert.equal(viewportAnchor(300, 0, 60, 12), 348);
  assert.equal(viewportAnchor(1500, 1400, 48, 48), 100);
  assert.equal(viewportAnchor(200, 1400, 48, 48), -1200);
  assert.equal(viewportAnchor(1400.4, 1400, 48.2, 48), 1);
});
