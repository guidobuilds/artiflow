import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  SCENE_FORMAT_VERSION,
  SCENE_MAX_ARTBOARD_HTML_BYTES,
  SCENE_MAX_PAGES,
  SCENE_MAX_TOTAL_HTML_BYTES,
  canonicalScene,
  frameIsInteractiveOf,
  readScene,
  validateScene,
  validateSceneV2,
  type SceneArtboardFrame,
  type SceneV2,
} from "@artiflow/domain/scene";
import {
  appliedArtboardOverridesOf,
  artboardOverridesStatusOf,
  elementKeyOf,
  overridesStatusOf,
} from "@artiflow/domain/scene-overrides";
import { scenePageContent, scenePageOfFrame } from "@artiflow/domain/scene-pages";

const DIGEST = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0";

const WELCOME = '<!doctype html>\n<html lang="en"><body><h1>Caf\u00e9 \u2615</h1><p>a &amp; b</p></body></html>\n';
const CHECKOUT = "<!doctype html>\n<html><body><h1>Checkout</h1><p>Total 42</p></body></html>";

const artboard = (id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name: `Artboard ${id}`,
  x: 0,
  y: 0,
  w: 390,
  h: 640,
  html: WELCOME,
  mode: "fixed",
  ...overrides,
});

const document = (): Record<string, unknown> => ({
  formatVersion: SCENE_V2,
  pages: [
    { id: "page-explore", name: "Exploration" },
    { id: "page-checkout", name: "Checkout" },
  ],
  frames: [
    artboard("a", { page: "page-explore" }),
    artboard("b", { page: "page-explore", x: 430, html: CHECKOUT, mode: "fluid" }),
    artboard("c", { page: "page-checkout", x: 860, overrides: { htmlDigest: DIGEST, entries: [] } }),
  ],
  nodes: [
    {
      id: "note-explore",
      type: "text",
      x: 0,
      y: -80,
      w: 800,
      h: 40,
      text: "Exploration",
      page: "page-explore",
      annotation: { kind: "note" },
    },
  ],
});

const SCENE_V2 = 2;
const SCENE_V1 = SCENE_FORMAT_VERSION;

const accepted = (input: unknown): SceneV2 => {
  const result = validateSceneV2(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at ${result.path}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const refused = (input: unknown): string => {
  const result = validateSceneV2(input);
  assert.equal(result.ok, false, "the document was expected to be refused");
  if (result.ok) throw new Error("unreachable");
  return result.reason;
};

const frameAt = (scene: SceneV2, index: number): SceneArtboardFrame => {
  const frame = scene.frames[index];
  assert.notEqual(frame, undefined);
  if (frame === undefined || !("html" in frame)) throw new Error("unreachable");
  return frame as SceneArtboardFrame;
};

const legacy = (): Record<string, unknown> => ({
  formatVersion: SCENE_V1,
  frames: [
    {
      id: "frame-a",
      name: "Home",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      nodes: [{ id: "node-a", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" }],
    },
  ],
});

test("a v2 scene with two pages and three artboards validates", () => {
  const scene = accepted(document());
  assert.equal(scene.formatVersion, 2);
  assert.deepEqual(
    scene.pages.map((page) => page.id),
    ["page-explore", "page-checkout"],
  );
  assert.equal(scene.frames.length, 3);
  assert.equal(scene.nodes?.length, 1);
});

test("v2 canonical bytes do not depend on key order and survive a round trip", () => {
  const scene = accepted(document());
  const canonical = canonicalScene(scene);
  const reordered = accepted({
    nodes: document().nodes,
    frames: document().frames,
    pages: document().pages,
    formatVersion: SCENE_V2,
  });
  assert.equal(canonicalScene(reordered), canonical);
  const reparsed = readScene(canonical, { acceptV2: true });
  assert.equal(reparsed.ok, true, reparsed.ok ? "" : `${reparsed.reason} at ${reparsed.path}`);
  if (!reparsed.ok || reparsed.value.version !== 2) throw new Error("unreachable");
  assert.equal(canonicalScene(reparsed.value.scene), canonical);
});

test("isInteractive survives a canonical round trip and an absent flag is never written as false", () => {
  const flagged = accepted({
    formatVersion: SCENE_V2,
    pages: [{ id: "page-1", name: "One" }],
    frames: [
      artboard("a", { page: "page-1", isInteractive: true }),
      artboard("b", { page: "page-1", x: 430, html: CHECKOUT, isInteractive: false }),
      artboard("c", { page: "page-1", x: 860 }),
    ],
  });
  assert.equal(frameIsInteractiveOf(frameAt(flagged, 0)), true);
  assert.equal(frameIsInteractiveOf(frameAt(flagged, 1)), false);
  assert.equal(frameIsInteractiveOf(frameAt(flagged, 2)), false);
  assert.equal("isInteractive" in frameAt(flagged, 2), false, "the default is absence, not a stored false");
  const canonical = canonicalScene(flagged);
  const reparsed = readScene(canonical, { acceptV2: true });
  assert.equal(reparsed.ok, true, reparsed.ok ? "" : `${reparsed.reason} at ${reparsed.path}`);
  if (!reparsed.ok || reparsed.value.version !== 2) throw new Error("unreachable");
  assert.equal(canonicalScene(reparsed.value.scene), canonical);
  assert.equal(frameIsInteractiveOf(frameAt(reparsed.value.scene, 0)), true);
  assert.equal(frameIsInteractiveOf(frameAt(reparsed.value.scene, 1)), false);
  assert.equal("isInteractive" in frameAt(reparsed.value.scene, 2), false);
});

test("a v1 frame is never interactive, because the flag only exists on v2 artboards", () => {
  const validated = validateScene(legacy());
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.reason} at ${validated.path}`);
  if (!validated.ok) throw new Error("unreachable");
  const frame = validated.value.frames[0];
  assert.notEqual(frame, undefined);
  if (frame === undefined) throw new Error("unreachable");
  assert.equal(frameIsInteractiveOf(frame), false);
});

test("artboard html keeps its exact bytes, including newlines and non-ascii text", () => {
  const scene = accepted(document());
  const first = scene.frames[0];
  assert.equal(first !== undefined && "html" in first ? first.html : null, WELCOME);
  const reparsed = readScene(canonicalScene(scene), { acceptV2: true });
  if (!reparsed.ok || reparsed.value.version !== 2) throw new Error("unreachable");
  const roundTripped = reparsed.value.scene.frames[1];
  assert.equal(roundTripped !== undefined && "html" in roundTripped ? roundTripped.html : null, CHECKOUT);
});

const withoutPages = (): Record<string, unknown> => {
  const scene = document();
  delete scene.pages;
  return scene;
};

const withEmptyPages = (): Record<string, unknown> => ({ ...document(), pages: [] });

const withEmptyHtml = (): Record<string, unknown> => ({
  ...document(),
  frames: [artboard("a", { html: "" })],
});

const withHtmlAndNodes = (): Record<string, unknown> => ({
  ...document(),
  frames: [artboard("a", { nodes: [{ id: "n1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#fff" }] })],
});

const withHtmlAndEmptyNodes = (): Record<string, unknown> => ({
  ...document(),
  frames: [artboard("a", { nodes: [] })],
});

const withSource = (): Record<string, unknown> => ({
  ...document(),
  frames: [
    artboard("a", {
      source: {
        artifactId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
        revisionId: "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70",
        mode: "fixed",
      },
    }),
  ],
});

const withOversizedArtboard = (): Record<string, unknown> => ({
  ...document(),
  frames: [artboard("a", { html: "x".repeat(SCENE_MAX_ARTBOARD_HTML_BYTES + 1) })],
});

const withOversizedTotal = (): Record<string, unknown> => ({
  ...document(),
  frames: Array.from({ length: 9 }, (_, index) =>
    artboard(`a${index}`, { html: "x".repeat(SCENE_MAX_ARTBOARD_HTML_BYTES) }),
  ),
});

const withMissingPage = (): Record<string, unknown> => ({
  ...document(),
  frames: [artboard("a", { page: "page-nowhere" })],
});

const withMissingMode = (): Record<string, unknown> => {
  const scene = document();
  const frame = artboard("a");
  delete frame.mode;
  scene.frames = [frame];
  return scene;
};

const withMalformedDigest = (): Record<string, unknown> => ({
  ...document(),
  frames: [artboard("a", { overrides: { htmlDigest: DIGEST.toUpperCase(), entries: [] } })],
});

const withNonBooleanInteractive = (): Record<string, unknown> => ({
  ...document(),
  frames: [artboard("a", { isInteractive: "yes" })],
});

const withInteractiveNodeFrame = (): Record<string, unknown> => ({
  ...document(),
  frames: [
    {
      id: "a",
      name: "Legacy",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      nodes: [{ id: "n1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#fff" }],
      isInteractive: true,
    },
  ],
});

const withNodeFrameOverrides = (): Record<string, unknown> => ({
  ...document(),
  frames: [
    {
      id: "a",
      name: "Legacy",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      nodes: [{ id: "n1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#fff" }],
      overrides: { htmlDigest: DIGEST, entries: [] },
    },
  ],
});

const withNoteOnMissingPage = (): Record<string, unknown> => ({
  ...document(),
  nodes: [{ id: "note-1", type: "text", x: 0, y: 0, w: 10, h: 10, text: "Note", page: "page-nowhere" }],
});

const withTooManyPages = (): Record<string, unknown> => ({
  ...document(),
  pages: Array.from({ length: SCENE_MAX_PAGES + 1 }, (_, index) => ({ id: `p${index}`, name: `P${index}` })),
});

const REFUSALS: readonly [string, () => Record<string, unknown>, string][] = [
  ["no pages", withoutPages, "missing_pages"],
  ["an empty page list", withEmptyPages, "missing_pages"],
  ["an empty artboard html", withEmptyHtml, "invalid_artboard_html"],
  ["html plus nodes", withHtmlAndNodes, "artboard_html_conflict"],
  ["html plus an empty node list", withHtmlAndEmptyNodes, "artboard_html_conflict"],
  ["a source", withSource, "unsupported_artboard_source"],
  [
    `more than ${SCENE_MAX_ARTBOARD_HTML_BYTES} bytes of artboard html`,
    withOversizedArtboard,
    "artboard_html_too_large",
  ],
  [`more than ${SCENE_MAX_TOTAL_HTML_BYTES} bytes of html`, withOversizedTotal, "artboard_total_too_large"],
  ["a frame on a missing page", withMissingPage, "unknown_page"],
  ["an artboard without a mode", withMissingMode, "invalid_artboard_mode"],
  ["an uppercase html digest", withMalformedDigest, "invalid_html_digest"],
  ["overrides on a node frame", withNodeFrameOverrides, "invalid_override"],
  ["a non-boolean isInteractive", withNonBooleanInteractive, "invalid_interactivity"],
  ["isInteractive on a node frame", withInteractiveNodeFrame, "invalid_interactivity"],
  ["a canvas note on a missing page", withNoteOnMissingPage, "unknown_page"],
  [`${SCENE_MAX_PAGES + 1} pages`, withTooManyPages, "page_limit"],
];

for (const [label, build, reason] of REFUSALS)
  test(`a v2 scene with ${label} is refused with ${reason}`, () => {
    assert.equal(refused(build()), reason);
  });

test("an artboard of exactly the per-artboard limit and html without a page are accepted", () => {
  const atLimit = accepted({
    formatVersion: SCENE_V2,
    pages: [{ id: "page-1", name: "One" }],
    frames: [artboard("a", { html: "x".repeat(SCENE_MAX_ARTBOARD_HTML_BYTES) })],
  });
  assert.equal(atLimit.frames.length, 1);
  const fluid = accepted({
    formatVersion: SCENE_V2,
    pages: [{ id: "page-1", name: "One" }],
    frames: [artboard("a", { mode: "fluid", page: undefined })],
  });
  const first = fluid.frames[0];
  assert.equal(first !== undefined && "mode" in first ? first.mode : null, "fluid");
});

test("the format version written today is still v1 and v1 documents are untouched", () => {
  assert.equal(SCENE_FORMAT_VERSION, 1);
  const legacyScene = legacy();
  const validated = validateScene(legacyScene);
  assert.equal(validated.ok, true);
  if (!validated.ok) throw new Error("unreachable");
  const read = readScene(JSON.stringify(legacyScene));
  assert.equal(read.ok, true, read.ok ? "" : `${read.reason} at ${read.path}`);
  if (!read.ok) throw new Error("unreachable");
  assert.equal(canonicalScene(read.value), canonicalScene(validated.value));
  assert.equal(validateScene(document()).ok, false);
  const v2ThroughV1 = validateScene(document());
  if (!v2ThroughV1.ok) assert.equal(v2ThroughV1.reason, "unsupported_format_version");
});

test("readScene keeps the v1 contract unless the caller opts into v2", () => {
  const v1Only = readScene(JSON.stringify(document()));
  assert.equal(v1Only.ok, false);
  if (!v1Only.ok) assert.equal(v1Only.reason, "unsupported_format_version");
  const both = readScene(JSON.stringify(legacy()));
  if (!both.ok) throw new Error("the legacy document must be readable");
  assert.equal(both.value.formatVersion, 1);
  const wrappedV1 = readScene(JSON.stringify(legacy()), { acceptV2: true });
  if (!wrappedV1.ok) throw new Error("the legacy document must be readable");
  assert.equal(wrappedV1.value.version, 1);
  assert.equal(canonicalScene(wrappedV1.value.scene), canonicalScene(both.value));
  const v2 = readScene(JSON.stringify(document()), { acceptV2: true });
  assert.equal(v2.ok, true, v2.ok ? "" : `${v2.reason} at ${v2.path}`);
  if (!v2.ok) throw new Error("unreachable");
  assert.equal(v2.value.version, 2);
  assert.equal(canonicalScene(v2.value.scene), canonicalScene(accepted(document())));
});

const digestOf = (html: string): string => createHash("sha256").update(html, "utf8").digest("hex");

test("v2 artboard overrides are stale only when the html digest moved", () => {
  const scene = accepted({
    formatVersion: SCENE_V2,
    pages: [{ id: "page-1", name: "One" }],
    frames: [artboard("a", { html: "abc", overrides: { htmlDigest: digestOf("abc"), entries: [] } })],
  });
  const frame = scene.frames[0] as SceneArtboardFrame;
  assert.equal(artboardOverridesStatusOf(frame, digestOf), "current");
  assert.equal(artboardOverridesStatusOf({ ...frame, html: "abcd" }, digestOf), "stale");
  assert.equal(artboardOverridesStatusOf({ html: "abc" }, digestOf), "absent");
});

test("applied artboard overrides reach the html only while the digest matches", () => {
  const entry = {
    key: elementKeyOf({ selector: "#hero", textHint: "" }),
    selector: "#hero",
    textHint: "",
    text: "Hello",
  };
  const scene = accepted({
    formatVersion: SCENE_V2,
    pages: [{ id: "page-1", name: "One" }],
    frames: [artboard("a", { html: "abc", overrides: { htmlDigest: digestOf("abc"), entries: [entry] } })],
  });
  const frame = scene.frames[0] as SceneArtboardFrame;
  assert.deepEqual(
    appliedArtboardOverridesOf(frame, digestOf).map((applied) => applied.text),
    ["Hello"],
  );
  assert.deepEqual(appliedArtboardOverridesOf({ ...frame, html: "changed" }, digestOf), []);
});

test("v1 override status still compares the pinned source revision", () => {
  const source = {
    artifactId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
    revisionId: "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70",
    mode: "fixed" as const,
  };
  assert.equal(
    overridesStatusOf({ source, overrides: { sourceRevisionId: source.revisionId, entries: [] } }),
    "current",
  );
  assert.equal(
    overridesStatusOf({
      source: { ...source, revisionId: "c1b2a3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d" },
      overrides: { sourceRevisionId: source.revisionId, entries: [] },
    }),
    "stale",
  );
});

test("a v2 frame without a page belongs to the first page and pages stay ordered", () => {
  const scene = accepted({
    formatVersion: SCENE_V2,
    pages: [
      { id: "page-explore", name: "Exploration" },
      { id: "page-checkout", name: "Checkout" },
    ],
    frames: [artboard("a"), artboard("b", { page: "page-checkout" })],
  });
  assert.deepEqual(
    scene.pages.map((page) => page.id),
    ["page-explore", "page-checkout"],
  );
  const first = scene.frames[0];
  const second = scene.frames[1];
  if (first === undefined || second === undefined) throw new Error("unreachable");
  assert.equal(scenePageOfFrame(scene, first), "page-explore");
  assert.equal(scenePageOfFrame(scene, second), "page-checkout");
  const content = scenePageContent(scene);
  assert.equal(content.page?.id, "page-explore");
  assert.deepEqual(
    content.frames.map((frame) => frame.id),
    ["a"],
  );
});
