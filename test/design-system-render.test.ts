import assert from "node:assert/strict";
import { test } from "node:test";

import { designLookupOf, type DesignSystem } from "@artiflow/domain/design-system";
import {
  SCENE_FORMAT_VERSION,
  type Scene,
  type SceneArtboardFrame,
  type SceneArtboardOverrides,
  type SceneV2,
} from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { appliedArtboardOverridesOf } from "@artiflow/domain/scene-overrides";

import { artboardPickPage } from "../apps/api/src/viewer/artboard-pick.ts";
import { withDocumentPolicy } from "../apps/api/src/viewer/artifact.ts";
import { renderSceneDocument, type SceneArtboards } from "../apps/api/src/viewer/scene.ts";

const SOURCE_HTML = '<!doctype html><html><body><h1 id="hero">Share this version</h1></body></html>';
const SOURCE_DIGEST = sceneArtboardDigest(SOURCE_HTML);

const system: DesignSystem = {
  tokens: [
    { id: "primary", kind: "color", name: "Primary", value: "#ff6a2b" },
    { id: "gap", kind: "spacing", name: "Gap", value: 4 },
  ],
  components: [
    {
      id: "hero",
      name: "Hero",
      entries: [{ selector: "#hero", textHint: "", style: { color: { token: "primary" } } }],
    },
  ],
};

const TOKENS_TAG =
  '<style data-artiflow-design-system="">:root{--af-color-primary:#ff6a2b;--af-spacing-gap:4px}</style>';

const overrides = (style: Record<string, unknown>): SceneArtboardOverrides => ({
  htmlDigest: SOURCE_DIGEST,
  entries: [{ key: "node:#hero", selector: "#hero", textHint: "", style }],
});

const frame = (id: string, style: Record<string, unknown>, mode: "fixed" | "fluid" = "fixed"): SceneArtboardFrame => ({
  id,
  name: `Proposal ${id.toUpperCase()}`,
  x: 0,
  y: 0,
  w: 640,
  h: 480,
  html: SOURCE_HTML,
  mode,
  overrides: overrides(style),
});

const sceneWith = (design: DesignSystem | undefined): SceneV2 => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    frame("a", { color: { token: "primary" }, spacing: { token: "gap" } }, "fluid"),
    frame("b", { color: { token: "primary" } }),
    frame("c", { color: "#111111" }),
  ],
  ...(design === undefined ? {} : { system: design }),
});

const artboards: SceneArtboards = {
  a: { kind: "ready", html: SOURCE_HTML, revisionNumber: 1, origin: "https://artiflow.test" },
  b: { kind: "ready", html: SOURCE_HTML, revisionNumber: 1, origin: "https://artiflow.test" },
  c: { kind: "ready", html: SOURCE_HTML, revisionNumber: 1, origin: "https://artiflow.test" },
};

const frameTag = (html: string, id: string): string => {
  const start = html.indexOf(`data-frame-id="${id}"`);
  assert.ok(start >= 0, `frame ${id} is rendered`);
  const from = html.lastIndexOf("<section", start);
  const to = html.indexOf("</section>", start);
  return html.slice(from, to);
};

const documentOf = (html: string, id: string): string => {
  const match = /src="data:text\/html;charset=utf-8;base64,([A-Za-z0-9+/=]+)"/.exec(frameTag(html, id));
  assert.ok(match !== null, `frame ${id} carries an artboard document`);
  return Buffer.from(match[1] as string, "base64").toString("utf8");
};

const withoutTokens = (document: string): string =>
  document.replace(/<style data-artiflow-design-system="">[^<]*<\/style>/, "");

const render = (scene: Scene | SceneV2, view?: Parameters<typeof renderSceneDocument>[6]): string =>
  renderSceneDocument(scene, undefined, undefined, [], "canvas", artboards, view);

test("the sealed bridge declares the system tokens inside every artboard", () => {
  const html = render(sceneWith(system));
  for (const id of ["a", "b", "c"]) assert.ok(documentOf(html, id).includes(TOKENS_TAG), `frame ${id} declares tokens`);
});

test("a token reference reaches the artboard as the concrete value it names", () => {
  const html = render(sceneWith(system));
  assert.ok(documentOf(html, "a").includes('"color":"#ff6a2b"'));
  assert.ok(documentOf(html, "a").includes('"spacing":4'));
  assert.ok(documentOf(html, "b").includes('"color":"#ff6a2b"'));
  assert.ok(documentOf(html, "c").includes('"color":"#111111"'));
  assert.equal(documentOf(html, "c").includes('"color":"#ff6a2b"'), false);
});

test("changing one token rewrites the proposals that use it and leaves the third byte for byte", () => {
  const before = render(sceneWith(system));
  const changed = render(
    sceneWith({
      ...system,
      tokens: [
        { id: "primary", kind: "color", name: "Primary", value: "#2f6fed" },
        { id: "gap", kind: "spacing", name: "Gap", value: 4 },
      ],
    }),
  );
  assert.ok(documentOf(changed, "a").includes('"color":"#2f6fed"'));
  assert.ok(documentOf(changed, "b").includes('"color":"#2f6fed"'));
  assert.equal(withoutTokens(documentOf(before, "c")), withoutTokens(documentOf(changed, "c")));
  assert.ok(documentOf(changed, "c").includes('"color":"#111111"'));
});

test("a proposal that does not use a token differs from the same proposal without a system only by the inert variables", () => {
  const withSystem = documentOf(render(sceneWith(system)), "c");
  const withoutSystem = documentOf(render(sceneWith(undefined)), "c");
  assert.equal(withSystem.replace(TOKENS_TAG, ""), withoutSystem);
});

test("a design without a system renders exactly as one whose system holds nothing", () => {
  assert.equal(render(sceneWith(undefined)), render(sceneWith({ tokens: [], components: [] })));
  assert.equal(render(sceneWith(undefined)).includes("data-artiflow-design-system"), false);
});

test("focus and play keep the system applied at both widths", () => {
  for (const view of [
    { kind: "focus", width: 390 } as const,
    { kind: "focus", width: 1280 } as const,
    { kind: "play", width: 390 } as const,
  ]) {
    const html = render(sceneWith(system), view);
    for (const id of ["a", "b", "c"])
      assert.ok(documentOf(html, id).includes(TOKENS_TAG), `${view.kind} ${view.width} ${id}`);
    assert.ok(documentOf(html, "a").includes('"color":"#ff6a2b"'));
  }
});

test("a component preset is applied to every frame that names it, and the source html stays untouched", () => {
  const instance = (id: string): SceneArtboardFrame => ({
    ...frame(id, { color: "#111111" }),
    overrides: {
      htmlDigest: SOURCE_DIGEST,
      entries: [],
      componentIds: ["hero"],
    },
  });
  const scene: SceneV2 = {
    ...sceneWith(system),
    frames: [instance("a"), instance("b"), frame("c", { color: "#111111" })],
  };
  const html = render(scene);
  assert.ok(documentOf(html, "a").includes('"color":"#ff6a2b"'));
  assert.ok(documentOf(html, "b").includes('"color":"#ff6a2b"'));
  assert.ok(documentOf(html, "c").includes('"color":"#111111"'));
  for (const id of ["a", "b", "c"]) {
    const document = documentOf(html, id);
    assert.ok(document.startsWith(withDocumentPolicy(SOURCE_HTML)), `frame ${id} starts from the source html`);
    assert.ok(document.includes('id="hero"'));
  }
});

test("the pick page the editor opens carries the same tokens and concrete overrides", () => {
  const scene = sceneWith(system);
  const target = scene.frames[0] as SceneArtboardFrame;
  const page = artboardPickPage(
    { kind: "ready", html: SOURCE_HTML, revisionNumber: 1, origin: "https://artiflow.test" },
    appliedArtboardOverridesOf(
      { html: target.html, overrides: target.overrides },
      sceneArtboardDigest,
      designLookupOf(scene.system),
    ),
    "nonce-1",
    TOKENS_TAG,
  );
  assert.ok(page.includes(TOKENS_TAG));
  assert.ok(page.includes('"color":"#ff6a2b"'));
  assert.ok(page.startsWith(withDocumentPolicy(SOURCE_HTML)));
});
