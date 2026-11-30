import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import {
  DELIVERY_DOCUMENT_CSP,
  DELIVERY_MANIFEST_FORMAT,
  deliveryManifestOf,
  renderDeliveryDocument,
  type DeliveryDocumentInput,
} from "../apps/api/src/viewer/views/delivery.ts";
import type { SceneArtboards } from "../apps/api/src/viewer/views/scene.ts";

const ARTIFACT = "11111111-1111-4111-8111-111111111111";
const REVISION = "22222222-2222-4222-8222-222222222222";
const SOURCE_ARTIFACT = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const SOURCE_REVISION_ONE = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const SOURCE_REVISION_TWO = "c1b2a3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const SOURCE_SHA = "a".repeat(64);

const source = (revisionId: string) => ({ artifactId: SOURCE_ARTIFACT, revisionId, mode: "fixed" as const });

const frame = (id: string, name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name,
  x: 0,
  y: 0,
  w: 320,
  h: 240,
  nodes: [],
  ...extra,
});

const SCENE = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    frame("home", "Home", { delivery: "approved", source: source(SOURCE_REVISION_ONE) }),
    frame("promo", "Promo", { delivery: "exploratory", source: source(SOURCE_REVISION_TWO) }),
    frame("draft", "Draft", { source: source(SOURCE_REVISION_ONE) }),
  ],
  delivery: { startFrameId: "home", notes: "Home is approved; Promo is the direction we are exploring." },
} as unknown as Scene;

const artboard = (html: string) => ({ kind: "ready" as const, html, revisionNumber: 3, origin: null });

const ARTBOARDS: SceneArtboards = {
  home: artboard("<!doctype html><html><body><h1>Home</h1></body></html>"),
  promo: artboard("<!doctype html><html><body><h1>Promo</h1></body></html>"),
  draft: artboard("<!doctype html><html><body><h1>Draft</h1></body></html>"),
};

const inputOf = (overrides: Partial<DeliveryDocumentInput> = {}): DeliveryDocumentInput => ({
  artifactId: ARTIFACT,
  title: "Onboarding",
  scene: SCENE,
  revisionId: REVISION,
  revisionNumber: 7,
  seq: 12,
  artboards: ARTBOARDS,
  digests: { home: SOURCE_SHA },
  ...overrides,
});

const manifestOf = (html: string): Record<string, unknown> => {
  const match = /<script type="application\/json" id="artiflow-delivery-manifest">([\s\S]*?)<\/script>/.exec(html);
  assert.notEqual(match, null, "the copy embeds a manifest");
  return JSON.parse((match as RegExpExecArray)[1] as string) as Record<string, unknown>;
};

const artboardBytes = (html: string, index: number): string => {
  const match = [...html.matchAll(/src="data:text\/html;base64,([^"]+)"/g)][index];
  assert.notEqual(match, undefined);
  return Buffer.from((match as RegExpExecArray)[1] as string, "base64").toString("utf8");
};

test("the copy includes only the marked frames, in canvas order", () => {
  const html = renderDeliveryDocument(inputOf());
  assert.equal(html.includes(">Home<"), true);
  assert.equal(html.includes(">Promo<"), true);
  assert.equal(html.includes(">Draft<"), false, "an unmarked frame never reaches the delivery");
  assert.equal(html.indexOf(">Home<") < html.indexOf(">Promo<"), true);
  assert.equal((html.match(/class="delivery-frame"/g) ?? []).length, 2);
  assert.equal((artboardBytes(html, 0).match(/Home/) ?? []).length > 0, true);
});

test("each included screen shows its name, its state and the start point", () => {
  const html = renderDeliveryDocument(inputOf());
  assert.equal(html.includes('class="chip chip-approved">Approved<'), true);
  assert.equal(html.includes('class="chip chip-exploratory">Exploratory<'), true);
  assert.equal((html.match(/class="delivery-start">Starts here</g) ?? []).length, 1);
  assert.equal(html.includes("Start: <strong>Home</strong>"), true);
});

test("the copy carries the handoff notes and the portable summary", () => {
  const html = renderDeliveryDocument(inputOf());
  assert.equal(html.includes("Home is approved; Promo is the direction we are exploring."), true);
  assert.equal(html.includes("Approved 1, exploratory 1, undecided 0."), true);
  assert.equal(html.includes("- Home (home): approved"), true);
  assert.equal(html.includes("- Promo (promo): exploratory"), true);
  assert.equal(html.includes("- Draft (draft)"), false);
});

test("the manifest names the design, the exported revision and every included frame", () => {
  const manifest = manifestOf(renderDeliveryDocument(inputOf()));
  assert.deepEqual(manifest, {
    format: DELIVERY_MANIFEST_FORMAT,
    artifactId: ARTIFACT,
    title: "Onboarding",
    revisionId: REVISION,
    revisionNumber: 7,
    seq: 12,
    startFrameId: "home",
    notes: "Home is approved; Promo is the direction we are exploring.",
    summary: deliveryManifestOf(inputOf()).summary,
    frames: [
      {
        frameId: "home",
        name: "Home",
        status: "approved",
        source: { artifactId: SOURCE_ARTIFACT, revisionId: SOURCE_REVISION_ONE, sha256: SOURCE_SHA },
        htmlSha256: null,
      },
      {
        frameId: "promo",
        name: "Promo",
        status: "exploratory",
        source: { artifactId: SOURCE_ARTIFACT, revisionId: SOURCE_REVISION_TWO, sha256: null },
        htmlSha256: null,
      },
    ],
  });
  assert.equal((manifest.summary as string).startsWith("# Delivery: Home"), true);
});

test("the manifest never carries a token, a cookie or another artifact", () => {
  const scene = {
    ...SCENE,
    delivery: { startFrameId: "home", notes: "notes with cookie=session-123 and token=secret" },
  } as Scene;
  const html = renderDeliveryDocument(
    inputOf({ scene, artboards: { ...ARTBOARDS, home: artboard("<html><body>Home</body></html>") } }),
  );
  const manifest = manifestOf(html);
  assert.deepEqual(Object.keys(manifest).sort(), [
    "artifactId",
    "format",
    "frames",
    "notes",
    "revisionId",
    "revisionNumber",
    "seq",
    "startFrameId",
    "summary",
    "title",
  ]);
  for (const entry of manifest.frames as Record<string, unknown>[])
    assert.deepEqual(Object.keys(entry).sort(), ["frameId", "htmlSha256", "name", "source", "status"]);
});

test("the copy is sealed: no network, no external asset, no editing script", () => {
  const html = renderDeliveryDocument(inputOf());
  assert.equal(html.includes('http-equiv="content-security-policy"'), true);
  assert.equal(html.includes("default-src"), true);
  assert.equal(html.includes("frame-src data:"), true);
  assert.equal(DELIVERY_DOCUMENT_CSP.includes("default-src 'none'"), true);
  assert.equal(DELIVERY_DOCUMENT_CSP.includes("script-src"), false);
  assert.equal(
    DELIVERY_DOCUMENT_CSP.includes("frame-ancestors"),
    false,
    "frame-ancestors is ignored in a meta policy: the copy is for a local open, not for embedding",
  );
  for (const forbidden of ["http://", "https://", "<link", "<img", "srcset", "selection-bridge", "overrides-bridge"])
    assert.equal(html.includes(forbidden), false, `the copy carries no ${forbidden}`);

  const sealed = artboardBytes(html, 0);
  assert.equal(sealed.includes('http-equiv="content-security-policy"'), true, "the artboard keeps its own seal");
  assert.equal(sealed.includes("default-src &#39;none&#39;"), true, "the seal denies every origin");
  assert.equal(sealed.includes("<h1>Home</h1>"), true);
  assert.equal(sealed.includes("selection"), false);
});

test("every resource the copy references is inline", () => {
  const html = renderDeliveryDocument(inputOf());
  const references = [...html.matchAll(/\s(?:src|href|poster|data-src)="([^"]*)"/g)].map((match) => match[1] ?? "");
  assert.notEqual(references.length, 0, "the copy embeds its artboards");
  for (const reference of references)
    assert.equal(reference.startsWith("data:"), true, `only inline data: references, saw ${reference.slice(0, 24)}`);
});

test("a fluid artboard exports at the canvas viewport width, not at the frame width", () => {
  const fluid = {
    ...SCENE,
    frames: [
      { ...frame("home", "Home"), delivery: "approved", source: { ...source(SOURCE_REVISION_ONE), mode: "fluid" } },
    ],
  } as unknown as Scene;
  const html = renderDeliveryDocument(inputOf({ scene: fluid }));
  const wrapper = /<div class="delivery-artboard" style="width:(\d+)px;height:(\d+)px">/.exec(html);
  assert.deepEqual([wrapper?.[1], wrapper?.[2]], ["320", "240"], "the box keeps the canvas geometry");
  const iframe = /<iframe[^>]*width="(\d+)"[^>]*style="width:(\d+)px;height:(\d+)px"/.exec(html);
  assert.deepEqual([iframe?.[1], iframe?.[2], iframe?.[3]], ["1280", "1280", "240"]);
});

test("a fixed artboard keeps its own width", () => {
  const fixed = {
    ...SCENE,
    frames: [{ ...frame("home", "Home"), delivery: "approved", source: source(SOURCE_REVISION_ONE) }],
  } as unknown as Scene;
  const html = renderDeliveryDocument(inputOf({ scene: fixed }));
  const iframe = /<iframe[^>]*width="(\d+)"[^>]*style="width:(\d+)px/.exec(html);
  assert.deepEqual([iframe?.[1], iframe?.[2]], ["320", "320"]);
});

test("an unknown revision says so instead of printing v0", () => {
  const html = renderDeliveryDocument(inputOf({ revisionNumber: null }));
  assert.equal(html.includes("Revision unknown"), true);
  assert.equal(html.includes("Revision v0"), false);
  const manifest = manifestOf(html);
  assert.equal(manifest.revisionNumber, null);
});

test("a start frame outside the delivery never points at another screen", () => {
  const inconsistent = { ...SCENE, delivery: { startFrameId: "draft", notes: "Handoff" } } as unknown as Scene;
  const html = renderDeliveryDocument(inputOf({ scene: inconsistent }));
  assert.equal(html.includes("Start: no start."), true);
  assert.equal(html.includes("Starts here"), false);
  assert.equal(manifestOf(html).startFrameId, null);
  assert.equal(html.includes("Start: <strong>"), false);
});

test("the copy is byte-identical for the same delivery", () => {
  const first = renderDeliveryDocument(inputOf());
  const second = renderDeliveryDocument(inputOf());
  assert.equal(first, second);
});

test("a delivery with no marked frame still opens and says so", () => {
  const empty = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [frame("home", "Home")],
  } as unknown as Scene;
  const html = renderDeliveryDocument(inputOf({ scene: empty, artboards: {}, digests: {} }));
  assert.equal(html.includes("This delivery carries no marked frame yet."), true);
  assert.equal(html.includes("Start: none."), true);
  assert.deepEqual(manifestOf(html).frames, []);
  assert.equal((html.match(/data:text\/html;base64,/g) ?? []).length, 0);
});
