import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ARTBOARD_MODES,
  ARTBOARD_VIEWPORT_WIDTHS,
  SCENE_FORMAT_VERSION,
  artboardViewportWidth,
  canonicalScene,
  readScene,
  sceneOutline,
  validateScene,
  type Scene,
} from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

const HTML = "<!doctype html><html><body><h1>Home</h1></body></html>";

const rect = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "n1",
  type: "rect",
  x: 0,
  y: 0,
  w: 10,
  h: 10,
  fill: "#ffffff",
  ...overrides,
});

const frame = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "f1",
  name: "Proposal A",
  x: 0,
  y: 0,
  w: 390,
  h: 640,
  nodes: [],
  ...overrides,
});

const scene = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [frame()],
  ...overrides,
});

const accepted = (input: unknown): Scene => {
  const result = validateScene(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at ${result.path}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const refusalOf = (input: unknown): { reason: string; path: string; detail?: Record<string, unknown> } => {
  const result = validateScene(input);
  assert.equal(result.ok, false, "the scene is refused instead of accepted");
  if (result.ok) throw new Error("unreachable");
  return { reason: result.reason, path: result.path, detail: result.detail };
};

const artboard = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "a",
  name: "Artboard A",
  x: 0,
  y: 0,
  w: 390,
  h: 640,
  html: HTML,
  mode: "fixed",
  ...overrides,
});

test("an artboard frame is accepted and preserved with its own html and mode", () => {
  const parsed = accepted(scene({ frames: [artboard()] }));
  const stored = parsed.frames[0] as unknown as { html?: unknown; mode?: unknown };
  assert.equal(stored.html, HTML);
  assert.equal(stored.mode, "fixed");
  assert.equal("source" in (parsed.frames[0] as unknown as Record<string, unknown>), false);
});

test("fluid and fixed are the only artboard presentation modes", () => {
  assert.deepEqual([...ARTBOARD_MODES], ["fixed", "fluid"]);
  for (const mode of ARTBOARD_MODES) {
    const parsed = accepted(scene({ frames: [artboard({ mode })] }));
    assert.equal((parsed.frames[0] as unknown as { mode?: unknown }).mode, mode);
  }
  const refused = refusalOf(scene({ frames: [artboard({ mode: "auto" })] }));
  assert.equal(refused.reason, "invalid_artboard_mode");
  assert.equal(refused.path, "frames[0].mode");
});

test("an artboard pointing at another artifact is refused instead of read", () => {
  for (const source of [null, "artifact", [], 7, { artifactId: "a", revisionId: "b", mode: "fixed" }]) {
    const refused = refusalOf(scene({ frames: [frame({ source })] }));
    assert.equal(refused.reason, "unsupported_artboard_source");
    assert.equal(refused.path, "frames[0].source");
  }
});

test("an artboard frame carries html instead of loose nodes", () => {
  const refused = refusalOf(scene({ frames: [artboard({ nodes: [rect()] })] }));
  assert.equal(refused.reason, "artboard_html_conflict");
  assert.equal(refused.path, "frames[0].nodes");
});

test("artboard html that is empty or not text is refused", () => {
  for (const html of ["", 7, null]) {
    const refused = refusalOf(scene({ frames: [artboard({ html })] }));
    assert.equal(refused.reason, "invalid_artboard_html");
    assert.equal(refused.path, "frames[0].html");
  }
});

test("an unknown artboard property is refused instead of silently kept", () => {
  const refused = refusalOf(scene({ frames: [artboard({ layout: "grid" })] }));
  assert.equal(refused.reason, "unsupported_property");
  assert.equal(refused.path, "frames[0].layout");
});

test("a frame without html keeps validating and canonicalizing as before", () => {
  const parsed = accepted(scene({ frames: [frame({ nodes: [rect()] })] }));
  assert.equal((parsed.frames[0] as unknown as { html?: unknown }).html, undefined);
  const canonical = canonicalScene(parsed);
  assert.equal(canonical.includes('"html"'), false);
  assert.deepEqual(readScene(canonical), { ok: true, value: parsed });
});

test("canonical scene keeps the artboard html stable across a JSON round trip", () => {
  const parsed = accepted(
    scene({
      frames: [artboard({ id: "a", name: "A", mode: "fluid" }), frame({ id: "b", name: "B", x: 430, nodes: [rect()] })],
    }),
  );
  const roundTripped = readScene(canonicalScene(parsed));
  assert.equal(roundTripped.ok, true);
  if (!roundTripped.ok) throw new Error("unreachable");
  assert.deepEqual(roundTripped.value, parsed);
  assert.deepEqual(
    roundTripped.value.frames.map((entry) => (entry as unknown as { mode?: string }).mode ?? null),
    ["fluid", null],
  );
});

test("the frame box stays the canvas geometry for an artboard without nodes", () => {
  const parsed = accepted(scene({ frames: [artboard({ x: 12, y: 34, w: 1280, h: 800 })] }));
  assert.deepEqual(sceneOutline(parsed), [
    { id: "a", name: "Artboard A", nodeCount: 0, bbox: { x: 12, y: 34, w: 1280, h: 800 } },
  ]);
});

test("a fluid artboard renders at the selected viewport width, a fixed one at its frame width", () => {
  assert.deepEqual([...ARTBOARD_VIEWPORT_WIDTHS], [390, 1280]);
  const fixed = { mode: "fixed" } as unknown as Parameters<typeof artboardViewportWidth>[0];
  const fluid = { mode: "fluid" } as unknown as Parameters<typeof artboardViewportWidth>[0];
  assert.equal(artboardViewportWidth(fixed, 1280, 640), 640);
  assert.equal(artboardViewportWidth(fluid, 390, 640), 390);
  assert.equal(artboardViewportWidth(fluid, 1280, 640), 1280);
});
