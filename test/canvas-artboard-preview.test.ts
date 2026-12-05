import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { STARTER_DESIGN_SYSTEM, type DesignSystem } from "@artiflow/domain/design-system";
import type { SceneFrame } from "@artiflow/domain/scene";

import {
  ARTBOARD_PREVIEW_UNAVAILABLE,
  artboardPreviewKeyOf,
  designSystemSignatureOf,
  createArtboardPreviewCache,
  previewRetryDelayOf,
  previewScheduleOf,
  type ArtboardPreviewState,
} from "../apps/dashboard/src/canvas/artboard-preview.ts";

const DESIGN = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const REVISION_ONE = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const SHA = "a".repeat(64);

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const artboard = (id: string, html: string, extra: Record<string, unknown> = {}): SceneFrame =>
  ({
    id,
    name: id,
    x: 0,
    y: 0,
    w: 390,
    h: 640,
    html,
    mode: "fixed",
    ...extra,
  }) as unknown as SceneFrame;

const page = (): SceneFrame[] => [
  artboard("frame-home", "<!doctype html><html><body><h1>Home</h1></body></html>"),
  artboard("frame-pricing", "<!doctype html><html><body><h1>Pricing</h1></body></html>"),
  artboard("frame-contact", "<!doctype html><html><body><h1>Contact</h1></body></html>"),
];

const system = (primary = "#ff6a2b"): DesignSystem => ({
  ...STARTER_DESIGN_SYSTEM,
  tokens: STARTER_DESIGN_SYSTEM.tokens.map((token) => (token.id === "primary" ? { ...token, value: primary } : token)),
});

type Recorder = {
  readonly requests: string[];
  readonly requester: (designId: string, frameId: string) => Promise<ArtboardPreviewState>;
};

const recorder = (): Recorder => {
  const requests: string[] = [];
  return {
    requests,
    requester: async (_designId, frameId) => {
      requests.push(frameId);
      return {
        status: "ready",
        preview: {
          html: `<!doctype html><html><body>${frameId}</body></html>`,
          htmlSha256: SHA,
          revisionId: REVISION_ONE,
        },
      };
    },
  };
};

type Card = { readonly frameId: string; applied: string | null; restarts: number };

const mount = async (
  frames: readonly SceneFrame[],
  designSystem: DesignSystem,
  cache: ReturnType<typeof createArtboardPreviewCache>,
): Promise<Card[]> => {
  const cards: Card[] = frames.map((frame) => ({
    frameId: frame.id,
    applied: artboardPreviewKeyOf(DESIGN, frame, designSystemSignatureOf(designSystem)),
    restarts: 0,
  }));
  for (const card of cards) {
    if (card.applied !== null) await cache.request(card.applied, DESIGN, card.frameId);
  }
  return cards;
};

const settle = async (
  cards: Card[],
  frames: readonly SceneFrame[],
  designSystem: DesignSystem,
  cache: ReturnType<typeof createArtboardPreviewCache>,
  held = false,
): Promise<void> => {
  for (const card of cards) {
    const frame = frames.find((entry) => entry.id === card.frameId);
    assert.ok(frame !== undefined);
    const incoming = artboardPreviewKeyOf(DESIGN, frame, designSystemSignatureOf(designSystem));
    const next = previewScheduleOf(card.applied, incoming, held);
    if (next.applied === card.applied) continue;
    card.applied = next.applied;
    if (next.restart) card.restarts += 1;
    if (card.applied !== null) await cache.request(card.applied, DESIGN, card.frameId);
  }
};

test("a scene saved again asks for no preview and restarts no frame", async () => {
  const recording = recorder();
  const cache = createArtboardPreviewCache(recording.requester);
  const cards = await mount(page(), system(), cache);
  assert.deepEqual(recording.requests, ["frame-home", "frame-pricing", "frame-contact"]);

  const saved = page().map((frame, index) => ({ ...frame, x: index * 480, y: 64 }));
  await settle(cards, saved, system(), cache);

  assert.deepEqual(recording.requests, ["frame-home", "frame-pricing", "frame-contact"]);
  assert.deepEqual(
    cards.map((card) => card.restarts),
    [0, 0, 0],
  );
  assert.equal(cache.retained(), 3, "the loaded previews stay available");
});

test("a changed artboard reloads alone, and its neighbours keep their preview", async () => {
  const recording = recorder();
  const cache = createArtboardPreviewCache(recording.requester);
  const cards = await mount(page(), system(), cache);
  recording.requests.length = 0;

  const frames = page();
  frames[1] = artboard("frame-pricing", "<!doctype html><html><body><h1>Pricing, second take</h1></body></html>");
  await settle(cards, frames, system(), cache);

  assert.deepEqual(recording.requests, ["frame-pricing"]);
  assert.deepEqual(
    cards.map((card) => card.restarts),
    [0, 1, 0],
  );
});

test("an override or a shared design-system change reaches exactly the artboards it affects", async () => {
  const recording = recorder();
  const cache = createArtboardPreviewCache(recording.requester);
  const cards = await mount(page(), system(), cache);
  recording.requests.length = 0;

  const restyled = page();
  restyled[2] = artboard("frame-contact", "<!doctype html><html><body><h1>Contact</h1></body></html>", {
    overrides: { entries: [{ key: "#hero", selector: "#hero", textHint: "", text: "Write to us" }] },
  });
  await settle(cards, restyled, system(), cache);
  assert.deepEqual(recording.requests, ["frame-contact"]);

  recording.requests.length = 0;
  await settle(cards, restyled, system("#0f766e"), cache);
  assert.deepEqual(recording.requests, ["frame-home", "frame-pricing", "frame-contact"]);
  assert.deepEqual(
    cards.map((card) => card.restarts),
    [1, 1, 2],
  );
});

test("two consumers of the same content share one request, and a settled preview is not requested again", async () => {
  const recording = recorder();
  const cache = createArtboardPreviewCache(recording.requester);
  const frames = page();
  const key = artboardPreviewKeyOf(DESIGN, frames[0] as SceneFrame, designSystemSignatureOf(system()));
  assert.notEqual(key, null);

  const [first, second] = await Promise.all([
    cache.request(key as string, DESIGN, "frame-home"),
    cache.request(key as string, DESIGN, "frame-home"),
  ]);
  assert.deepEqual(recording.requests, ["frame-home"]);
  assert.deepEqual(first, second);
  assert.equal(first.status, "ready");

  await cache.request(key as string, DESIGN, "frame-home");
  assert.deepEqual(recording.requests, ["frame-home"]);
  assert.equal(cache.retained(), 1);
});

test("a request that failed is not remembered, so the next look asks again", async () => {
  const requests: string[] = [];
  let reply: ArtboardPreviewState = ARTBOARD_PREVIEW_UNAVAILABLE;
  const cache = createArtboardPreviewCache(async (_designId, frameId) => {
    requests.push(frameId);
    return reply;
  });

  assert.deepEqual(await cache.request("key-a", DESIGN, "frame-home"), ARTBOARD_PREVIEW_UNAVAILABLE);
  assert.equal(cache.retained(), 0);
  reply = { status: "ready", preview: { html: "<!doctype html><p>hi</p>", htmlSha256: SHA, revisionId: REVISION_ONE } };
  assert.equal((await cache.request("key-a", DESIGN, "frame-home")).status, "ready");
  assert.deepEqual(requests, ["frame-home", "frame-home"]);
});

test("a content change during a gesture waits for the gesture and is not lost", async () => {
  const recording = recorder();
  const cache = createArtboardPreviewCache(recording.requester);
  const cards = await mount(page(), system(), cache);
  recording.requests.length = 0;

  const changed = page();
  changed[0] = artboard("frame-home", "<!doctype html><html><body><h1>Home, edited</h1></body></html>");
  await settle(cards, changed, system(), cache, true);

  assert.deepEqual(recording.requests, [], "nothing is asked for while the pointer is held");
  assert.deepEqual(
    cards.map((card) => card.restarts),
    [0, 0, 0],
  );

  await settle(cards, changed, system(), cache);
  assert.deepEqual(recording.requests, ["frame-home"]);
  assert.deepEqual(
    cards.map((card) => card.restarts),
    [1, 0, 0],
  );
});

test("a content change that reverts before the gesture ends asks for nothing", async () => {
  const recording = recorder();
  const cache = createArtboardPreviewCache(recording.requester);
  const cards = await mount(page(), system(), cache);
  recording.requests.length = 0;

  const changed = page();
  changed[0] = artboard("frame-home", "<!doctype html><html><body><h1>Home, edited</h1></body></html>");
  await settle(cards, changed, system(), cache, true);
  await settle(cards, page(), system(), cache);

  assert.deepEqual(recording.requests, []);
  assert.equal(cards[0]?.restarts, 0);
});

test("a suppressed reload keeps the iframe and its bridge as they are", () => {
  assert.deepEqual(previewScheduleOf("content-key", null, false), { applied: "content-key", restart: false });
  assert.deepEqual(previewScheduleOf(null, "content-key", false), { applied: "content-key", restart: true });
  assert.deepEqual(previewScheduleOf("content-key", "content-key", false), {
    applied: "content-key",
    restart: false,
  });
});

test("the card still composes the same iframe document for a preview it reuses", () => {
  const card = source("../apps/dashboard/src/canvas/artboard-frame.tsx");
  assert.match(card, /useMemo\(\(\) => \(\{ html: source, nonce: crypto\.randomUUID\(\) \}\), \[source\]\)/);
  assert.match(card, /interiorDocumentOf\(session\.html, session\.nonce\)/);
  assert.match(card, /srcDoc=\{srcDoc\}/);
  assert.match(card, /interiorBridgeReplyOf\(event\.data,/);
  assert.match(card, /data-artboard-preview=\{preview\.status\}/);
  const header = source("../apps/dashboard/src/canvas/stage/ArtboardHeader.tsx");
  assert.match(header, /<ToolbarButton label="Focus" icon="max"/);
  assert.match(header, /<ToolbarButton label="Play" icon="play"/);
});

test("an unavailable preview is retried with a growing delay before it is shown as failed", () => {
  assert.deepEqual(
    [0, 1, 2, 3].map((attempt) => previewRetryDelayOf(attempt)),
    [1000, 2000, 4000, 8000],
  );
  assert.equal(previewRetryDelayOf(4), null);
});
