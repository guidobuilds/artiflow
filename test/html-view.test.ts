import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { BRIDGE_CHANNEL, BRIDGE_VERSION, createMessageBudget } from "../packages/domain/src/html-bridge.ts";
import { htmlFrameProps, parseHtmlDocument } from "../apps/dashboard/src/html-document-api.ts";
import { acceptFrameMessage } from "../apps/dashboard/src/html-frame-bridge.ts";
import { htmlFollowStamp, htmlRefreshDecision } from "../apps/dashboard/src/html-refresh.ts";
import { focusKeyOf, viewHandoffOf } from "../apps/dashboard/src/html-surface.ts";
import { openSurfaceHref, openSurfaceOf, ownArtifactOpenHref } from "../apps/dashboard/src/library-access.ts";
import { parseViewSearch, viewSearch } from "../apps/dashboard/src/route-search.ts";

const PAGE = "c2f7a1b9-8e3d-4a6f-b4c1-7d0e2f9a3b58";
const root = new URL("..", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const served = '<!doctype html><p>Kept exactly</p><script nonce="abc">bridge()</script>';

test("the page frame sandboxes scripts only and renders the served document unchanged", () => {
  const props = htmlFrameProps(served);
  assert.equal(props.sandbox, "allow-scripts");
  assert.equal(props.sandbox.includes("allow-same-origin"), false);
  assert.equal(props.referrerPolicy, "no-referrer");
  assert.equal(props.srcDoc, served);
  const page = read("../apps/dashboard/src/view/HtmlViewPage.tsx");
  assert.match(page, /sandbox=\{frameProps\.sandbox\}/);
  assert.match(page, /referrerPolicy=\{frameProps\.referrerPolicy\}/);
  assert.match(page, /srcDoc=\{frameProps\.srcDoc\}/);
  assert.equal(page.includes("allow-same-origin"), false);
  assert.equal(page.includes("srcDoc={value.html"), false, "the page does not rewrite the served document");
});

test("the dashboard never grants an artifact frame a real origin", () => {
  const dashboard = fileURLToPath(new URL("../apps/dashboard/src", import.meta.url));
  const files = walk(dashboard);
  assert.ok(files.length > 0);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.equal(text.includes("allow-same-origin"), false, file);
  }
});

test("a frame message with the wrong nonce or from another source is dropped", () => {
  const frame = { name: "frame" };
  const other = { name: "other" };
  const ready = { channel: BRIDGE_CHANNEL, version: BRIDGE_VERSION, nonce: "nonce-1", type: "ready" };
  const input = { nonce: "nonce-1", frame, budget: createMessageBudget() };
  assert.equal(acceptFrameMessage({ data: ready, source: frame }, input)?.type, "ready");
  assert.equal(acceptFrameMessage({ data: { ...ready, nonce: "other" }, source: frame }, input), null);
  assert.equal(acceptFrameMessage({ data: ready, source: other }, input), null);
  const page = read("../apps/dashboard/src/html-frame-comments.tsx");
  const bridge = read("../apps/dashboard/src/html-frame-bridge.ts");
  assert.match(page, /acceptFrameMessage\(event,/);
  assert.match(bridge, /source: event\.source/);
  assert.match(page, /encodeFrameCommand/);
  assert.match(bridge, /commandCarriesCommentText\(command\)/);
});

test("view search keeps a revision pin and focus, and drops anything else", () => {
  assert.deepEqual(parseViewSearch({ revision: "rev-1", view: "focus" }), { revision: "rev-1", view: "focus" });
  assert.deepEqual(parseViewSearch({ revision: "  rev-2  ", view: "play" }), { revision: "rev-2" });
  assert.deepEqual(parseViewSearch({ revision: "   ", view: "focus" }), { view: "focus" });
  assert.deepEqual(parseViewSearch({ revision: 4, view: 1 }), {});
  assert.deepEqual(parseViewSearch(viewSearch({ revision: "rev-1", view: "focus" })), {
    revision: "rev-1",
    view: "focus",
  });
  assert.deepEqual(viewSearch({ revision: null, view: null }), {});
});

test("a page opens at /view and another kind leaves that route for its own surface", () => {
  assert.equal(openSurfaceOf("html"), "view");
  assert.equal(openSurfaceHref("html", PAGE), `/view/${PAGE}`);
  assert.equal(ownArtifactOpenHref("html", PAGE), `/view/${PAGE}`);
  assert.equal(viewHandoffOf("html", "rev-1"), null);
  assert.equal(viewHandoffOf("canvas", "rev-1")?.to, "/canvas/$artifactId");
  assert.equal(viewHandoffOf("deck", null)?.to, "/deck/$artifactId");
  assert.equal(viewHandoffOf("markdown", "rev-1")?.to, "/edit/$artifactId");
  assert.deepEqual(viewHandoffOf("canvas", "rev-1")?.search, { revision: "rev-1" });
  assert.equal(
    focusKeyOf({ key: "f", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: null }, false),
    "enter",
  );
  assert.equal(
    focusKeyOf(
      {
        key: "F",
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: { tagName: "INPUT" } as unknown as EventTarget,
      },
      false,
    ),
    "ignore",
  );
  assert.equal(
    focusKeyOf({ key: "Escape", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: null }, true),
    "exit",
  );
});

test("a live page reloads on a new revision, waits while a draft has text, and a pin never reloads", () => {
  const seen = { revisionNumber: 2, sha256: "aaa" };
  const next = { revisionNumber: 3, sha256: "bbb" };
  assert.equal(htmlRefreshDecision({ pinned: false, seen, next, draftHasText: false }), "reload");
  assert.equal(htmlRefreshDecision({ pinned: false, seen, next, draftHasText: true }), "defer");
  assert.equal(htmlRefreshDecision({ pinned: true, seen, next, draftHasText: false }), "stay");
  assert.equal(htmlRefreshDecision({ pinned: true, seen, next, draftHasText: true }), "stay");
  assert.equal(htmlRefreshDecision({ pinned: false, seen, next: seen, draftHasText: false }), "stay");
  assert.equal(htmlRefreshDecision({ pinned: false, seen: null, next, draftHasText: false }), "stay");
  assert.equal(htmlFollowStamp({ pinned: false, seen, next, draftHasText: true, followed: "held" }), "held");
  assert.equal(htmlFollowStamp({ pinned: false, seen, next, draftHasText: false, followed: "held" }), "3:bbb");
  assert.equal(htmlFollowStamp({ pinned: true, seen, next, draftHasText: false, followed: "held" }), "held");
  const document = parseHtmlDocument({
    revisionId: "rev",
    revisionNumber: 2,
    sha256: "aaa",
    nonce: "nonce",
    html: served,
    canComment: true,
  });
  assert.equal(document?.html, served);
  assert.equal(parseHtmlDocument({ ...document, html: 1 }), null);
});

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else if (/\.(ts|tsx)$/.test(entry)) files.push(path);
  }
  return files;
}

void root;
