import assert from "node:assert/strict";
import { test } from "node:test";

import {
  danglingTokenRefsOf,
  designLookupOf,
  removeDesignToken,
  type DesignSystem,
} from "@artiflow/domain/design-system";
import type { Scene, SceneArtboardFrame, SceneArtboardOverrides } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { appliedArtboardOverridesOf } from "@artiflow/domain/scene-overrides";
import { artboardFrame, v2Scene } from "./scene-fixtures.ts";

const HTML = '<!doctype html><html><body><h1 id="hero">Home</h1></body></html>';
const DIGEST = sceneArtboardDigest(HTML);

const designSystem = (): DesignSystem => ({
  tokens: [
    { id: "primary", kind: "color", name: "Primary", value: "#ff6a2b" },
    { id: "title", kind: "font-size", name: "Title size", value: 32 },
    { id: "gap", kind: "spacing", name: "Gap", value: 4 },
  ],
  components: [
    {
      id: "card",
      name: "Card",
      entries: [
        {
          selector: "#card-title",
          textHint: "",
          style: { color: { token: "primary" }, spacing: { token: "gap" } },
        },
      ],
    },
  ],
});

const overridesOf = (style: Record<string, unknown>): SceneArtboardOverrides => ({
  htmlDigest: DIGEST,
  entries: [{ key: "node:#hero", selector: "#hero", textHint: "", style }],
});

const frame = (id: string, style: Record<string, unknown> | undefined): SceneArtboardFrame =>
  artboardFrame({
    id,
    name: `Proposal ${id.toUpperCase()}`,
    w: 640,
    h: 480,
    html: HTML,
    ...(style === undefined ? {} : { overrides: overridesOf(style) }),
  }) as unknown as SceneArtboardFrame;

const sceneWith = (system: DesignSystem | undefined, frames: Record<string, unknown>[]): Scene =>
  v2Scene(frames, system === undefined ? {} : { system }) as unknown as Scene;

const storedStyleOf = (scene: Scene, frameId: string) =>
  scene.frames.find((candidate) => candidate.id === frameId)?.overrides?.entries[0]?.style;

test("removing a token strips the references it leaves behind, like a removed component unbinds its instances", () => {
  const scene = sceneWith(designSystem(), [
    frame("a", { color: { token: "primary" }, spacing: { token: "gap" } }),
    frame("b", { fontSize: { token: "title" } }),
  ]);

  const withoutPrimary = removeDesignToken(scene, "primary");
  assert.deepEqual(
    (withoutPrimary.system?.tokens ?? []).map((token) => token.id),
    ["title", "gap"],
  );
  assert.deepEqual(storedStyleOf(withoutPrimary, "a"), { spacing: { token: "gap" } });
  assert.deepEqual(storedStyleOf(withoutPrimary, "b"), { fontSize: { token: "title" } });
  assert.deepEqual(withoutPrimary.system?.components[0]?.entries[0]?.style, { spacing: { token: "gap" } });
  assert.deepEqual(danglingTokenRefsOf(withoutPrimary), []);

  const withoutGap = removeDesignToken(withoutPrimary, "gap");
  assert.equal(storedStyleOf(withoutGap, "a"), undefined);
  assert.equal(withoutGap.system?.components[0]?.entries[0]?.style, undefined);
  const first = withoutGap.frames[0] as unknown as SceneArtboardFrame;
  assert.equal(
    appliedArtboardOverridesOf(
      { html: first.html, overrides: first.overrides },
      sceneArtboardDigest,
      designLookupOf(withoutGap.system),
    )[0]?.style.color,
    undefined,
  );
});

test("a stored scene that names a token the system does not declare reports every dangling reference", () => {
  const system: DesignSystem = {
    tokens: [{ id: "title", kind: "font-size", name: "Title size", value: 32 }],
    components: [
      { id: "card", name: "Card", entries: [{ selector: "#card", textHint: "", style: { color: { token: "gone" } } }] },
    ],
  };
  const scene = sceneWith(system, [
    frame("a", { color: { token: "gone" }, spacing: { token: "gap" } }),
    frame("b", { fontSize: { token: "title" } }),
  ]);

  assert.deepEqual(danglingTokenRefsOf(scene), [
    { where: "frame", frameId: "a", frameName: "Proposal A", key: "node:#hero", token: "gone", styleKey: "color" },
    { where: "frame", frameId: "a", frameName: "Proposal A", key: "node:#hero", token: "gap", styleKey: "spacing" },
    {
      where: "component",
      componentId: "card",
      componentName: "Card",
      token: "gone",
      styleKey: "color",
    },
  ]);
  assert.deepEqual(danglingTokenRefsOf(sceneWith(designSystem(), [frame("a", { color: "#111111" })])), []);
});
