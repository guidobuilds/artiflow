import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  DOCUMENT_CSP,
  FAVICON_LINK,
  FAVICON_PATH,
  NOT_FOUND_CSP,
  NOT_FOUND_PAGE,
  sceneCsp,
  VIEWER_CSP,
  wrapperPage,
} from "../apps/api/src/viewer/html.ts";
import { wrapperHeaders } from "../apps/api/src/viewer/artifact.ts";
import { BRAND_MARK, BRAND_MARK_ETAG, BRAND_MARK_PATH } from "../apps/api/src/viewer/chrome/brand-mark.ts";
import { missingTargetPage } from "../apps/api/src/viewer/chrome/theme.ts";
import { markdownViewerPage } from "../apps/api/src/viewer/markdown.ts";
import { comparisonUnavailablePage } from "../apps/api/src/viewer/views/compare.ts";
import { createBrandApp } from "../apps/api/src/routes/brand.ts";

const REFRESH = { plan: { kind: "reload" as const, metaUrl: "/api/artifacts/1111" }, revisionNumber: 4, sha256: "bbb" };
const PAGES: ReadonlyArray<readonly [string, string]> = [
  ["the artifact wrapper", wrapperPage("&lt;p&gt;x&lt;/p&gt;", "none", REFRESH)],
  ["the shared artifact wrapper", wrapperPage("&lt;p&gt;x&lt;/p&gt;", "anonymous", REFRESH)],
  ["the markdown viewer", markdownViewerPage("<p>x</p>", "anonymous", REFRESH).html],
  ["the not-found page", NOT_FOUND_PAGE],
  ["the missing-target page", missingTargetPage("artboard", "/artifact/1111")],
  ["the comparison notice", comparisonUnavailablePage()],
];

const imageSources = (policy: string): string[] => {
  const directive = policy.split("; ").find((entry) => entry.startsWith("img-src "));
  return (directive ?? "").replace("img-src ", "").split(" ").filter(Boolean);
};

test("the served icon is the brand mark itself, addressed by a stable path", () => {
  assert.equal(BRAND_MARK, readFileSync(BRAND_MARK_PATH, "utf8"), "the API reads brand/mark.svg, not a copy of it");
  assert.match(BRAND_MARK_ETAG, /^"[0-9a-f]{16}"$/);
  assert.equal(FAVICON_PATH, "/api/favicon.svg");
  assert.equal(FAVICON_LINK, `<link rel="icon" type="image/svg+xml" href="${FAVICON_PATH}">`);
});

test("the icon route answers the mark as an image that is revalidated, never stale", async () => {
  const response = await createBrandApp().request(FAVICON_PATH);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/svg+xml");
  assert.equal(response.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(response.headers.get("etag"), BRAND_MARK_ETAG);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await response.text(), BRAND_MARK);
});

test("a client that already holds the mark gets a bodyless 304", async () => {
  for (const header of [BRAND_MARK_ETAG, `"stale", ${BRAND_MARK_ETAG}`, `W/${BRAND_MARK_ETAG}`, "*"]) {
    const response = await createBrandApp().request(FAVICON_PATH, { headers: { "if-none-match": header } });
    assert.equal(response.status, 304, header);
    assert.equal(response.headers.get("etag"), BRAND_MARK_ETAG);
    assert.equal(await response.text(), "");
  }
  const other = await createBrandApp().request(FAVICON_PATH, { headers: { "if-none-match": '"other"' } });
  assert.equal(other.status, 200, "a validator the mark does not hold still receives the bytes");
});

test("every server-rendered page declares the icon", () => {
  for (const [label, html] of PAGES) {
    assert.ok(html.includes(FAVICON_LINK), `${label} declares ${FAVICON_PATH}`);
  }
});

test("each page policy allows the icon source it declares", () => {
  assert.ok(imageSources(VIEWER_CSP).includes("'self'"), "the artifact wrapper allows the same-origin icon");
  assert.ok(imageSources(DOCUMENT_CSP).includes("'self'"), "the markdown page allows the same-origin icon");
  assert.ok(imageSources(NOT_FOUND_CSP).includes("'self'"), "the 404 pages allow the same-origin icon");
  assert.ok(imageSources(sceneCsp("https://images.example")).includes("'self'"), "a scene wrapper keeps the icon");
  assert.deepEqual(imageSources(sceneCsp("not a url")), ["'self'"], "an unusable origin leaves the icon alone");
  const headers = wrapperHeaders("https://images.example");
  assert.ok(imageSources(headers["content-security-policy"] ?? "").includes("'self'"));
});
