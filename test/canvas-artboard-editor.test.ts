import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import type { SceneFrame } from "@artiflow/domain/scene";
import { STARTER_DESIGN_SYSTEM } from "@artiflow/domain/design-system";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";

import {
  ARTBOARD_PREVIEW_UNAVAILABLE,
  artboardPreviewKeyOf,
  createArtboardPreviewCache,
  designSystemSignatureOf,
  loadArtboardPreview,
} from "../apps/dashboard/src/canvas/artboard-preview.ts";

const DESIGN = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const REVISION_ONE = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const SHA = "a".repeat(64);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

import { canvasEditorSource } from "./helpers/canvas-source.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const HOME_HTML = '<!doctype html><html><body><h1 id="hero">Home</h1></body></html>';
const NEXT_HTML = '<!doctype html><html><body><h1 id="hero">Home, second take</h1></body></html>';
const HOME_DIGEST = sceneArtboardDigest(HOME_HTML);

const SYSTEM_SIGNATURE = designSystemSignatureOf(STARTER_DESIGN_SYSTEM);

const DESIGN_SYSTEM_WITH_OTHER_PRIMARY = designSystemSignatureOf({
  ...STARTER_DESIGN_SYSTEM,
  tokens: STARTER_DESIGN_SYSTEM.tokens.map((token) =>
    token.id === "primary" ? { ...token, value: "#0f766e" } : token,
  ),
});

const artboard = (html: string = HOME_HTML): SceneFrame =>
  ({
    id: "frame-1",
    name: "Home",
    x: 0,
    y: 0,
    w: 390,
    h: 640,
    html,
    mode: "fixed",
  }) as unknown as SceneFrame;

const restyled = (): SceneFrame => ({
  ...artboard(),
  overrides: {
    htmlDigest: HOME_DIGEST,
    entries: [{ key: "#hero", selector: "#hero", textHint: "", text: "Start free" }],
  },
});

const pickBody = (html: string) => ({
  artifactId: DESIGN,
  frameId: "frame-1",
  revisionId: REVISION_ONE,
  htmlSha256: SHA,
  nonce: "nonce-1",
  html,
});

const cardSource = (): string => {
  const text = source("../apps/dashboard/src/canvas/artboard-frame.tsx");
  const start = text.indexOf("export function ArtboardCard");
  assert.ok(start >= 0, "the module still exports ArtboardCard");
  return text.slice(start);
};

test("a scene saved again keeps the key of an artboard whose content did not change", () => {
  const before = artboardPreviewKeyOf(DESIGN, artboard(), SYSTEM_SIGNATURE);
  assert.equal(artboardPreviewKeyOf(DESIGN, artboard(), SYSTEM_SIGNATURE), before);
  assert.equal(
    artboardPreviewKeyOf(DESIGN, { ...artboard(), x: 240, y: 180 }, SYSTEM_SIGNATURE),
    before,
    "moving the artboard is not a change of its content",
  );
});

test("the preview rebuilds when the HTML, the overrides or the shared design system change", () => {
  const before = artboardPreviewKeyOf(DESIGN, artboard(), SYSTEM_SIGNATURE);
  assert.notEqual(artboardPreviewKeyOf(DESIGN, artboard(NEXT_HTML), SYSTEM_SIGNATURE), before);
  assert.notEqual(artboardPreviewKeyOf(DESIGN, restyled(), SYSTEM_SIGNATURE), before);
  assert.notEqual(artboardPreviewKeyOf(DESIGN, artboard(), DESIGN_SYSTEM_WITH_OTHER_PRIMARY), before);
});

test("the preview follows the content digest the editor document names, not the revision slot", () => {
  const first = { ...artboard(), htmlDigest: "a".repeat(64) } as SceneFrame;
  const second = { ...artboard(), htmlDigest: "b".repeat(64) } as SceneFrame;
  assert.notEqual(artboardPreviewKeyOf(DESIGN, first), artboardPreviewKeyOf(DESIGN, second));
  assert.notEqual(
    artboardPreviewKeyOf(DESIGN, first),
    artboardPreviewKeyOf(DESIGN, artboard()),
    "an editor document that names a digest is a different artboard than one that only names a revision",
  );
});

test("a frame of nodes has no artboard preview", () => {
  const nodes: SceneFrame = { id: "frame-2", name: "Notes", x: 0, y: 0, w: 390, h: 640, nodes: [] };
  assert.equal(artboardPreviewKeyOf(DESIGN, nodes), null);
});

test("the card asks the cache for its applied content key and never for a sequence", () => {
  const card = cardSource();
  assert.match(card, /published \? publishedArtboardPreviews : artboardPreviews/);
  assert.match(card, /previewScheduleOf\(appliedKey, incomingKey, held\)/);
  assert.doesNotMatch(card, /\bseq\b/, "the preview never sees the scene sequence");
  const stage = source("../apps/dashboard/src/canvas/stage/CanvasStage.tsx");
  assert.match(stage, /systemSignature=\{systemSignature\}/);
  assert.doesNotMatch(stage, /seq=\{state\.seq\}/);
});

test("a served preview whose identity mismatches the expected digest is refused and not cached", async () => {
  let requests = 0;
  const cache = createArtboardPreviewCache(async () => {
    requests += 1;
    return {
      status: "ready" as const,
      preview: { html: "<!doctype html><p>x</p>", htmlSha256: SHA, revisionId: null },
    };
  });
  const stale = await cache.request("key", DESIGN, "frame-1", null, {
    htmlSha256: "b".repeat(64),
    revisionId: null,
  });
  assert.equal(stale, ARTBOARD_PREVIEW_UNAVAILABLE, "the digest the local source expects rejects a different response");
  const matching = await cache.request("key", DESIGN, "frame-1", null, {
    htmlSha256: SHA,
    revisionId: null,
  });
  assert.equal(matching.status, "ready");
  assert.equal(requests, 2, "the rejected response was not retained");
  const revision = await createArtboardPreviewCache(async () => ({
    status: "ready" as const,
    preview: { html: "<!doctype html><p>x</p>", htmlSha256: null, revisionId: REVISION_ONE },
  })).request("rev", DESIGN, "frame-1", REVISION_ONE, { htmlSha256: null, revisionId: REVISION_ONE });
  assert.equal(revision.status, "ready");
  const wrongRevision = await createArtboardPreviewCache(async () => ({
    status: "ready" as const,
    preview: { html: "<!doctype html><p>x</p>", htmlSha256: null, revisionId: REVISION_ONE },
  })).request("rev", DESIGN, "frame-1", REVISION_ONE, {
    htmlSha256: null,
    revisionId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
  });
  assert.equal(wrongRevision, ARTBOARD_PREVIEW_UNAVAILABLE);
});

test("the design system is signed once per scene, not once per artboard", () => {
  const page = canvasEditorSource();
  assert.match(
    page,
    /const systemSignature = useMemo\(\(\) => designSystemSignatureOf\(scene\.system\), \[scene\.system\]\)/,
  );
  const card = cardSource();
  assert.doesNotMatch(card, /designSystemSignatureOf/, "a card never serializes the shared system");
  assert.match(card, /artboardPreviewKeyOf\(designId, frame, systemSignature, pinnedRevision\)/);
});

test("the preview is the sealed page of the pick endpoint", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    return json(pickBody("<!doctype html><p>hi</p>"));
  }) as typeof fetch;
  const state = await loadArtboardPreview(DESIGN, "frame-1");
  assert.deepEqual(calls, [`/api/artifacts/${DESIGN}/frames/frame-1/pick`]);
  assert.deepEqual(state, {
    status: "ready",
    preview: { html: "<!doctype html><p>hi</p>", htmlSha256: SHA, revisionId: REVISION_ONE },
  });
});

test("an artboard the server cannot seal shows no preview instead of raw HTML", async () => {
  globalThis.fetch = (async () => json({ error: "artboard_unavailable" }, 409)) as typeof fetch;
  assert.deepEqual(await loadArtboardPreview(DESIGN, "frame-1"), { status: "unavailable" });
  globalThis.fetch = (async () => json({ frameId: "frame-1", revisionId: REVISION_ONE })) as typeof fetch;
  assert.deepEqual(await loadArtboardPreview(DESIGN, "frame-1"), { status: "unavailable" });
});

test("the artboard HTML stays inside a sandboxed frame and never enters the page", () => {
  const card = cardSource();
  assert.match(card, /sandbox="allow-scripts"/);
  assert.equal(card.includes("allow-same-origin"), false);
  assert.match(card, /referrerPolicy="no-referrer"/);
  assert.match(card, /srcDoc=\{/);
  assert.equal(card.includes("dangerouslySetInnerHTML"), false);
  assert.equal(card.includes("innerHTML"), false);
});

test("the preview takes the width and height of its own frame", () => {
  const card = cardSource();
  assert.match(card, /width: viewportWidth \?\? frame\.w/);
  assert.match(card, /height: frame\.h/);
});

test("the artboard header plays and the inspector plays, both inside the app", () => {
  const page = canvasEditorSource();
  assert.equal(page.includes('view: "focus"'), false, "nothing writes the legacy focus view any more");
  assert.equal(page.includes("sceneViewHref("), false, "Play no longer leaves for the old viewer");
  assert.match(page, /view: "play"/, "Play stays in the app under the same view name");
  assert.equal(page.includes("playHref"), false, "the header takes no viewer play link");
  assert.equal(page.includes("focusHref"), false, "the header takes no viewer focus link");
});

test("the card lays no bar over the artboard HTML", () => {
  const card = cardSource();
  assert.equal(card.includes("canvas-artboard-info"), false);
  assert.equal(card.includes("canvas-artboard-hint"), false);
  const css = source("../apps/dashboard/src/styles/globals.css");
  assert.equal(css.includes(".canvas-artboard-info"), false);
  assert.equal(card.includes("canvas-artboard-links"), false, "no links inside the artboard");
  const start = css.indexOf(".canvas-artboard-header {");
  assert.ok(start >= 0, "the canvas styles the artboard header");
  const block = css.slice(start, css.indexOf("}", start));
  assert.match(block, /bottom: 100%/, "the header sits above the artboard");
});

test("the canvas preview cannot take the pointer of the canvas", () => {
  const css = source("../apps/dashboard/src/styles/globals.css");
  const start = css.indexOf(".canvas-artboard-preview {");
  assert.ok(start >= 0, "the canvas styles the artboard preview");
  const block = css.slice(start, css.indexOf("}", start));
  assert.match(block, /pointer-events: none/);
});

test("the live artboard carries the interior bridge and only answers for its own frame", () => {
  const card = source("../apps/dashboard/src/canvas/artboard-frame.tsx");

  assert.match(
    card,
    /interiorDocumentOf\(session\.html, session\.nonce\)/,
    "the picked page is served with the interior bridge for that nonce",
  );
  assert.match(card, /srcDoc=\{srcDoc\}/, "the iframe renders the composed document");
  assert.match(
    card,
    /post\(\{ type: "artboard:hit-test", requestId, x: point\.x, y: point\.y \}\)/,
    "the card asks for a hit-test through the typed protocol",
  );
  assert.match(
    card,
    /encodeInteriorCommand\(command, nonce\)/,
    "every interior message is sealed with the frame nonce",
  );
  assert.match(card, /post\(\{ type: "artboard:snapshot", requestId \}\)/, "the card can ask for the tree again");
  assert.match(
    card,
    /type: "artboard:patch",\s*requestId,\s*nodeId: request\.nodeId,\s*digest: request\.digest,\s*ops: request\.ops,/,
    "the card forwards a patch with the node, the digest and the operations",
  );
  assert.match(card, /interiorBridgeReplyOf\(event\.data, \{/, "every message is validated before it is used");
  assert.match(
    card,
    /frame: frameRef\.current\?\.contentWindow \?\? null/,
    "a reply from another window never matches this artboard",
  );
  assert.doesNotMatch(card, /console\./, "a missing bridge degrades without console noise");
});

test("the element inspector always carries the element properties and announces nothing that does not exist", () => {
  const inspector = source("../apps/dashboard/src/canvas/inspector/ElementInspector.tsx");
  assert.doesNotMatch(inspector, /interiorAction|interiorPanelTargetOf/, "no quick action picks a section any more");
  assert.doesNotMatch(
    inspector,
    /coming soon|INTERIOR_COMING_SOON/i,
    "no section announces a feature that does not exist",
  );
  const edits = source("../apps/dashboard/src/canvas/hooks/useInteriorEdits.ts");
  assert.match(
    edits,
    /const interiorPanelNode =\s*interiorSelectedBox !== null\s*\? interiorPropertiesNodeOf/,
    "a selected element always shows its properties in the inspector",
  );
});
