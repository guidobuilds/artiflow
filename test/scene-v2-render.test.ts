import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { validateScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { sceneViewHref } from "@artiflow/domain/scene-link";

import { withDocumentPolicy } from "../apps/api/src/viewer/artifact.ts";
import { resolveSceneArtboards, type ArtboardReadDeps } from "../apps/api/src/viewer/artboards.ts";
import { artboardIdentitiesOf } from "../apps/api/src/viewer/render-scene.ts";
import { renderSceneDocument, type SceneArtboards } from "../apps/api/src/viewer/scene.ts";

const HTML_A = "<!doctype html>\n<html><body><h1>Caf\u00e9</h1></body></html>";
const HTML_B = "<!doctype html>\n<html><body><h1>Checkout</h1></body></html>";

const inlineScene = (overrides: Partial<SceneV2> = {}): SceneV2 =>
  ({
    formatVersion: 2,
    pages: [
      { id: "page-explore", name: "Exploration" },
      { id: "page-checkout", name: "Checkout" },
    ],
    frames: [
      {
        id: "a",
        name: "Proposal A",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        html: HTML_A,
        mode: "fluid",
        page: "page-explore",
      },
      {
        id: "b",
        name: "Checkout",
        x: 430,
        y: 0,
        w: 640,
        h: 640,
        html: HTML_B,
        mode: "fixed",
        page: "page-checkout",
      },
      {
        id: "c",
        name: "Legacy",
        x: 0,
        y: 700,
        w: 200,
        h: 200,
        nodes: [{ id: "c1", type: "rect", x: 10, y: 10, w: 40, h: 40, fill: "#eeeeee" }],
        page: "page-explore",
      },
    ],
    ...overrides,
  }) as SceneV2;

const frameTag = (html: string, id: string): string => {
  const start = html.indexOf(`data-frame-id="${id}"`);
  assert.ok(start >= 0, `frame ${id} is rendered`);
  const from = html.lastIndexOf("<section", start);
  const to = html.indexOf("</section>", start);
  return html.slice(from, to);
};

const dataUrlOf = (tag: string): string | null => {
  const match = /src="data:text\/html;charset=utf-8;base64,([A-Za-z0-9+/=]+)"/.exec(tag);
  return match === null ? null : Buffer.from(match[1] as string, "base64").toString("utf8");
};

const throwingDeps = (): ArtboardReadDeps => ({
  origin: "https://artiflow.test",
  sourceOf: () => {
    throw new Error("an inline artboard must not look up a source artifact");
  },
  bytesOf: () => {
    throw new Error("an inline artboard must not read source bytes");
  },
});

test("an inline artboard renders a sealed iframe with the policy and its own html", () => {
  const html = renderSceneDocument(inlineScene(), "a");
  const tag = frameTag(html, "a");
  assert.equal(tag.includes('data-artboard="true"'), true);
  assert.equal(tag.includes('sandbox="allow-scripts"'), true);
  assert.equal(tag.includes('referrerpolicy="no-referrer"'), true);
  const page = dataUrlOf(tag);
  assert.ok(page !== null, "the artboard is an inline document");
  assert.equal(page, withDocumentPolicy(HTML_A));
  assert.equal(page.includes('http-equiv="content-security-policy"'), true);
});

test("an inline artboard keeps fixed and fluid viewport behaviour", () => {
  const fluid = frameTag(renderSceneDocument(inlineScene(), "a"), "a");
  assert.equal(fluid.includes('data-artboard-width="390"'), true);
  assert.equal(fluid.includes('data-artboard-width="1280"'), true);
  assert.equal(/<iframe[^>]*style="width:390px/.test(fluid), true);
  const fixed = frameTag(
    renderSceneDocument(inlineScene(), "b", undefined, [], "canvas", {}, undefined, undefined, "page-checkout"),
    "b",
  );
  assert.equal(fixed.includes("Fixed 640"), true);
  assert.equal(fixed.includes("data-artboard-width"), false);
  assert.equal(/<iframe[^>]*style="width:640px/.test(fixed), true);
});

test("focus and play keep working with inline artboards", () => {
  const focus = renderSceneDocument(inlineScene(), "a", undefined, [], "canvas", {}, { kind: "focus", width: 390 });
  const tag = frameTag(focus, "a");
  assert.equal(/<iframe[^>]*style="width:390px/.test(tag), true);
  assert.equal(tag.includes("data-scene-exit"), true);
  const play = renderSceneDocument(inlineScene(), "a", undefined, [], "canvas", {}, { kind: "play", width: 1280 });
  assert.equal(frameTag(play, "a").includes('class="scene-artboard-bar"'), false);
  assert.equal(frameTag(play, "a").includes("scene-artboard-frame"), true);
});

test("an interactive artboard carries the mark and Play stays available for every artboard", () => {
  const base = inlineScene();
  const flagged = inlineScene({
    frames: base.frames.map((frame) => (frame.id === "a" ? { ...frame, isInteractive: true } : frame)),
  });
  const flaggedTag = frameTag(renderSceneDocument(flagged, "a"), "a");
  assert.match(flaggedTag, /data-artboard-interactive="true"/);
  assert.match(flaggedTag, /data-scene-enter="play"/, "the flag never takes Play away");
  const plainTag = frameTag(renderSceneDocument(inlineScene(), "a"), "a");
  assert.equal(plainTag.includes("data-artboard-interactive"), false);
  assert.match(plainTag, /data-scene-enter="play"/, "an artboard without the flag still plays");
});

test("a deep link for an inline artboard addresses the frame, not another artifact", () => {
  const href = sceneViewHref("/artifact/design-1", {
    view: "focus",
    frameId: "a",
    width: 390,
    page: null,
  });
  assert.equal(href.includes("a"), true);
  assert.equal(href.includes("artifact/design-1"), true);
});

test("a v2 node frame still renders its nodes and no artboard", () => {
  const tag = frameTag(renderSceneDocument(inlineScene()), "c");
  assert.equal(tag.includes("<iframe"), false);
  assert.equal(tag.includes('data-artboard="true"'), false);
  assert.equal(tag.includes('data-node-id="c1"'), true);
});

test("an inline artboard without html says it is invalid instead of rendering blank", () => {
  const broken = inlineScene({
    frames: [{ id: "a", name: "Broken", x: 0, y: 0, w: 390, h: 640, html: "", mode: "fixed", page: "page-explore" }],
  } as Partial<SceneV2>);
  const tag = frameTag(renderSceneDocument(broken), "a");
  assert.equal(tag.includes("scene-artboard-unavailable"), true);
  assert.equal(tag.includes("This proposal has no html to show."), true);
});

test("a v2 scene shows only the requested page and files a page-less frame under the first one", () => {
  const scene = inlineScene({
    frames: [
      ...inlineScene().frames,
      { id: "d", name: "Loose", x: 900, y: 0, w: 100, h: 100, html: HTML_A, mode: "fixed" },
    ],
  } as Partial<SceneV2>);
  const first = renderSceneDocument(scene);
  assert.equal(first.includes('data-frame-id="a"'), true);
  assert.equal(first.includes('data-frame-id="d"'), true);
  assert.equal(first.includes('data-frame-id="b"'), false);
  assert.equal(first.includes("?page=page-explore"), true);
  assert.equal(first.includes("?page=page-checkout"), true);
  const second = renderSceneDocument(
    scene,
    undefined,
    undefined,
    [],
    "canvas",
    {},
    undefined,
    undefined,
    "page-checkout",
  );
  assert.equal(second.includes('data-frame-id="b"'), true);
  assert.equal(second.includes('data-frame-id="a"'), false);
});

test("inline artboards resolve without any source lookup, even for an anonymous viewer", async () => {
  const artboards: SceneArtboards = await resolveSceneArtboards(inlineScene(), null, throwingDeps());
  assert.equal(artboards.a?.kind, "ready");
  assert.equal(artboards.b?.kind, "ready");
  assert.equal(artboards.c, undefined);
  const ready = artboards.a;
  assert.equal(ready !== undefined && ready.kind === "ready" ? ready.html : null, HTML_A);
});

test("the artboard identities follow the v2 html digest and ignore the retired reference", async () => {
  const identities = artboardIdentitiesOf(inlineScene());
  assert.deepEqual(identities.a, { kind: "inline", mode: "fluid", htmlDigest: sha256(HTML_A) });
  assert.equal(identities.c, undefined);
  const legacy: Scene = {
    formatVersion: 1,
    frames: [
      {
        id: "a",
        name: "A",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        nodes: [],
        source: { artifactId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11", revisionId: "rev-1", mode: "fixed" },
      },
    ],
  };
  assert.equal(artboardIdentitiesOf(legacy).a, undefined, "a reference without html names no artboard");
  const validated = validateScene(legacy);
  assert.equal(validated.ok, false, "the retired shape is refused by the format");
  assert.equal(validated.ok === false ? validated.reason : "", "unsupported_format_version");
});

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");
