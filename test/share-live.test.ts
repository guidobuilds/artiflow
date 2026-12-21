import assert from "node:assert/strict";
import { test } from "node:test";
import { Script } from "node:vm";

import { SHARE_LIVE_SCRIPT } from "../apps/api/src/viewer/share-live-script.ts";
import { markdownViewerPage, renderMarkdownFragment } from "../apps/api/src/viewer/views/markdown.ts";

const CHROME = {
  title: "Plan",
  kind: "doc",
  version: null,
  links: [],
} as unknown as Parameters<typeof markdownViewerPage>[1];
const NO_REFRESH = { plan: { kind: "none" } } as unknown as Parameters<typeof markdownViewerPage>[2];

const LIVE = {
  snapshotUrl: "/api/share/T/generation",
  eventsUrl: "/api/share/T/generation/events",
  fragmentUrl: "/api/share/T/generation/fragment",
  metaUrl: "/share/T?meta=1",
};

test("the markdown viewer shell renders the fragment without any pending-reservation machinery", () => {
  const html = markdownViewerPage(renderMarkdownFragment("# Plan\n\nTexto."), CHROME, NO_REFRESH).html;
  assert.match(html, /<h1>Plan<\/h1>/);
  assert.match(html, /<p>Texto\.<\/p>/);
  assert.equal(html.includes("share-pending"), false);
  assert.equal(html.includes("[!pending]"), false);
  assert.equal(html.includes("EventSource"), false);
});

test("a live page carries the bar, its config and the script, a pinned page carries none of them", () => {
  const live = markdownViewerPage("<p>x</p>", CHROME, NO_REFRESH, undefined, LIVE).html;
  assert.match(live, /<div class="share-live" id="share-live" hidden>/);
  assert.match(live, /<script type="application\/json" id="share-live-config">/);
  assert.match(live, /new EventSource\(config\.eventsUrl\)/);
  assert.equal(live.includes("?token="), false, "no token travels in a query string");
  const pinned = markdownViewerPage("<p>x</p>", CHROME, NO_REFRESH).html;
  assert.equal(pinned.includes("share-live"), false);
  assert.equal(pinned.includes("EventSource"), false);
});

test("the live script parses, never reads a token from the query and stops on a gone link", () => {
  assert.doesNotThrow(() => new Script(SHARE_LIVE_SCRIPT));
  assert.equal(/location\.search|searchParams/.test(SHARE_LIVE_SCRIPT), false);
  assert.match(SHARE_LIVE_SCRIPT, /response\.status === 404\) \{\s*gone\(\);/);
  assert.match(
    SHARE_LIVE_SCRIPT,
    /response\.status === 404\) \{\s*await confirmGone\(\);/,
    "a fragment 404 can be a vanished session, so only the link's own 404 clears the page",
  );
  assert.match(SHARE_LIVE_SCRIPT, /if \(meta\.status === 404\) gone\(\);/);
  assert.match(SHARE_LIVE_SCRIPT, /This link is no longer available\./);
  assert.match(SHARE_LIVE_SCRIPT, /prefers-reduced-motion: reduce/);
  assert.match(
    SHARE_LIVE_SCRIPT,
    /addEventListener\("scroll", onScroll, \{ passive: true \}\)/,
    "a scroll by the reader pauses following",
  );
  assert.match(
    SHARE_LIVE_SCRIPT,
    /ownScroll\(1200\);\s*node\.scrollIntoView/,
    "the follow scroll is marked as the page's own",
  );
  assert.match(SHARE_LIVE_SCRIPT, /if \(at < ownScrollUntil\)/);
  assert.match(
    SHARE_LIVE_SCRIPT,
    /if \(body\.current === false\) \{\s*paused = true;\s*break;/,
    "a divergent or superseded shareable pauses instead of replacing the page",
  );
  assert.match(
    SHARE_LIVE_SCRIPT,
    /if \(closed \|\| snapshot\.generation\.status !== "active"\) return;/,
    "a closed session shows its shareable without a live bar or stream",
  );
  assert.match(SHARE_LIVE_SCRIPT, /if \(!joining && !reduced\(\) && fresh\.length > 0\)/, "a late join never animates");
  assert.match(
    SHARE_LIVE_SCRIPT,
    /watchTimer = setTimeout\(watch, 15000\)/,
    "a stream silenced by a proxy is caught by a periodic snapshot check",
  );
  assert.equal(
    SHARE_LIVE_SCRIPT.includes(":scope"),
    false,
    "a template fragment has no scope element to match against",
  );
  assert.match(
    SHARE_LIVE_SCRIPT,
    /return wasPending === undefined \|\| wasPending === true;/,
    "only new blocks or former reservations reveal",
  );
});
