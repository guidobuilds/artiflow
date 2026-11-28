import assert from "node:assert/strict";
import { test } from "node:test";

import {
  danglingTokenRefsOf,
  designLookupOf,
  removeDesignToken,
  type DesignSystem,
} from "@artiflow/domain/design-system";
import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import { appliedOverridesOf, type SceneFrameOverrides } from "@artiflow/domain/scene-overrides";

const SOURCE_ARTIFACT = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const REVISION_ONE = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";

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

const frame = (id: string, style: Record<string, unknown> | undefined): SceneFrame => ({
  id,
  name: `Proposal ${id.toUpperCase()}`,
  x: 0,
  y: 0,
  w: 640,
  h: 480,
  nodes: [],
  source: { artifactId: SOURCE_ARTIFACT, revisionId: REVISION_ONE, mode: "fixed" },
  ...(style === undefined
    ? {}
    : {
        overrides: {
          sourceRevisionId: REVISION_ONE,
          entries: [{ key: "node:#hero", selector: "#hero", textHint: "", style }],
        } as unknown as SceneFrameOverrides,
      }),
});

const sceneWith = (system: DesignSystem | undefined, frames: SceneFrame[]): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  frames,
  ...(system === undefined ? {} : { system }),
});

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
  assert.equal(
    appliedOverridesOf(withoutGap.frames[0] as SceneFrame, designLookupOf(withoutGap.system))[0]?.style.color,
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
