import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parseArtifactLink, artifactLinkHref, isCanonicalArtifactId } from "../packages/domain/src/artifact-link.ts";
import {
  parseSceneLink,
  sceneLinkGap,
  sceneViewHref,
  SCENE_LINK_FRAME_MAX_LENGTH,
} from "../packages/domain/src/scene/scene-link.ts";
import { readScene } from "../packages/domain/src/scene/scene.ts";
import { missingTargetPage } from "../apps/api/src/viewer/chrome/theme.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const ARTIFACT = "b6a0d5f0-3c0f-4b1c-9a3e-0e6a5c8d3f21";
const REVISION = "0d6f9a2c-1b7e-4a55-8f2d-2f1c9b6d4e70";

const scene = (extra: Record<string, unknown> = {}) =>
  readScene(
    JSON.stringify({
      formatVersion: 2,
      pages: [
        { id: "page-1", name: "Page 1" },
        { id: "review", name: "Review" },
      ],
      frames: [
        {
          id: "board-a",
          name: "A",
          x: 0,
          y: 0,
          w: 390,
          h: 844,
          html: "<!doctype html><html><body><h1>A</h1></body></html>",
          mode: "fluid",
          page: "page-1",
        },
      ],
      ...extra,
    }),
  );

const sceneOf = () => {
  const parsed = scene();
  assert.equal(parsed.ok, true);
  return parsed.ok ? parsed.value : (undefined as never);
};

test("a viewer link names the artifact, the version, the artboard and the view it points at", () => {
  const parsed = parseArtifactLink(
    `https://artiflow.example/artifact/${ARTIFACT}?revision=${REVISION}&view=focus&frame=board-a&width=390&page=review`,
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.link, {
    artifactId: ARTIFACT,
    revisionId: REVISION,
    scene: { view: "focus", frameId: "board-a", width: 390, page: "review" },
  });
  assert.equal(isCanonicalArtifactId(ARTIFACT), true);
});

test("a path-only link works and defaults to the whole canvas without a pinned version", () => {
  const parsed = parseArtifactLink(`  /artifact/${ARTIFACT}  `);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.link.revisionId, null);
  assert.deepEqual(parsed.link.scene, { view: "canvas", frameId: null, width: null, page: null });
});

test("a link this build cannot use is refused with the reason, never guessed into another artifact", () => {
  const seats: Array<[string, string]> = [
    ["", "blank"],
    ["   ", "blank"],
    ["nope", "not_an_artifact_link"],
    [`/s/${"a".repeat(32)}`, "not_an_artifact_link"],
    [`/artifact/${ARTIFACT.toUpperCase()}`, "invalid_artifact_id"],
    ["/artifact/not-a-uuid", "invalid_artifact_id"],
    [`/artifact/${ARTIFACT}?revision=nope`, "invalid_revision_id"],
    [`ftp://example.com/artifact/${ARTIFACT}`, "not_a_link"],
    [`https://user:pass@example.com/artifact/${ARTIFACT}`, "not_a_link"],
    [`/artifact/${ARTIFACT}?revision=${"x".repeat(2000)}`, "too_long"],
  ];
  for (const [value, reason] of seats) {
    const parsed = parseArtifactLink(value);
    assert.equal(parsed.ok, false, value.slice(0, 40));
    if (parsed.ok) continue;
    assert.equal(parsed.reason, reason, value.slice(0, 40));
  }
});

test("every parsed link rebuilds the same link, so a reference survives a round trip", () => {
  const href = artifactLinkHref({
    artifactId: ARTIFACT,
    revisionId: REVISION,
    scene: { view: "play", frameId: "board-a", width: 1280, page: null },
  });
  assert.equal(href, `/artifact/${ARTIFACT}?revision=${REVISION}&frame=board-a&view=play&width=1280`);
  const again = parseArtifactLink(href);
  assert.equal(again.ok, true);
  if (!again.ok) return;
  assert.deepEqual(again.link, {
    artifactId: ARTIFACT,
    revisionId: REVISION,
    scene: { view: "play", frameId: "board-a", width: 1280, page: null },
  });
  assert.equal(artifactLinkHref(again.link), href);
  assert.equal(sceneViewHref(`/artifact/${ARTIFACT}`, parseSceneLink(new URLSearchParams())), `/artifact/${ARTIFACT}`);
});

test("a named artboard or page that the artifact no longer holds is reported, not replaced", () => {
  const value = sceneOf();
  assert.equal(sceneLinkGap(value, { view: "canvas", frameId: "board-a", width: null, page: null }), null);
  assert.equal(sceneLinkGap(value, { view: "canvas", frameId: "board-gone", width: null, page: null }), "artboard");
  assert.equal(sceneLinkGap(value, { view: "focus", frameId: "board-gone", width: 390, page: null }), "artboard");
  assert.equal(sceneLinkGap(value, { view: "canvas", frameId: null, width: null, page: "review" }), null);
  assert.equal(sceneLinkGap(value, { view: "canvas", frameId: null, width: null, page: "epsilon" }), "page");
  const withoutReview = scene({ pages: [{ id: "page-1", name: "Page 1" }] });
  assert.equal(withoutReview.ok, true);
  if (!withoutReview.ok) return;
  assert.equal(
    sceneLinkGap(withoutReview.value, { view: "canvas", frameId: null, width: null, page: "review" }),
    "page",
  );
});

test("a frame or page that is present but cannot address anything is not silently dropped", () => {
  const tooLong = "f".repeat(SCENE_LINK_FRAME_MAX_LENGTH + 1);
  const malformedFrame = parseSceneLink(new URLSearchParams(`frame=${tooLong}`));
  assert.equal(malformedFrame.frameId, null, "a value over the bound names no frame");
  assert.deepEqual(malformedFrame.malformed, { frame: true, page: false });
  const controlFrame = parseSceneLink(new URLSearchParams("frame=%01"));
  assert.equal(controlFrame.frameId, null);
  assert.deepEqual(controlFrame.malformed, { frame: true, page: false });
  const malformedPage = parseSceneLink(new URLSearchParams(`page=${tooLong}`));
  assert.deepEqual(malformedPage.malformed, { frame: false, page: true });
  const value = sceneOf();
  assert.equal(sceneLinkGap(value, malformedFrame), "artboard", "a malformed artboard target is reported");
  assert.equal(sceneLinkGap(value, controlFrame), "artboard");
  assert.equal(sceneLinkGap(value, malformedPage), "page");
  for (const empty of ["", "   "]) {
    const link = parseSceneLink(new URLSearchParams(`frame=${empty}&page=${empty}`));
    assert.equal(link.malformed, undefined, "an empty value names no target");
    assert.equal(sceneLinkGap(value, link), null);
  }
  const clean = parseSceneLink(new URLSearchParams("frame=board-a"));
  assert.equal(clean.malformed, undefined, "a readable link carries no malformed flags");
  assert.equal(sceneLinkGap(value, clean), null);
});

test("the answer for a missing target names what is gone and points at the artifact itself", () => {
  const artboard = missingTargetPage("artboard", `/artifact/${ARTIFACT}`);
  assert.match(artboard, /This artboard isn&#39;t here\./);
  assert.match(artboard, /<\/main>/);
  assert.match(artboard, new RegExp(`<a class="cta p" href="/artifact/${ARTIFACT}">Back to the Design</a>`));
  assert.doesNotMatch(artboard, /<iframe/);
  const revision = missingTargetPage("revision", `/artifact/${ARTIFACT}`);
  assert.match(revision, /404 · Version not found/);
  assert.match(revision, /Open the artifact/);
  const escaped = missingTargetPage("page", `/artifact/"><script>alert(1)</script>`);
  assert.doesNotMatch(escaped, /<script>alert\(1\)<\/script>/);
  assert.match(escaped, /&quot;&gt;&lt;script&gt;/);
});

test("both viewer routes ask which target is missing before they plan a view", () => {
  for (const path of ["../apps/api/src/routes/library.ts", "../apps/api/src/routes/sharing.ts"]) {
    const page = source(path);
    const gap = page.indexOf("sceneLinkGap(");
    const plan = page.indexOf("planSceneView(");
    assert.notEqual(gap, -1, `${path} checks the link target`);
    assert.notEqual(plan, -1, `${path} still plans the view`);
    assert.ok(gap < plan, `${path} refuses a missing target before planning another view`);
    assert.match(
      page,
      /const gap = sceneLinkGap\([\s\S]{0,200}?return c\.html\(missingTargetPage\(gap, [\s\S]{0,160}?const plan = planSceneView\(/,
    );
  }
  assert.match(
    source("../apps/api/src/routes/library.ts"),
    /if \(requestedRevisionId !== undefined && pinnedRow === undefined\)[\s\S]{0,260}?missingTargetPage\("revision", artifactHref\)/,
  );
});
