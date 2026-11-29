import assert from "node:assert/strict";
import { test } from "node:test";

import { designLookupOf, updateDesignToken, type DesignSystem } from "@artiflow/domain/design-system";
import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import {
  appliedOverridesOf,
  patchFrameOverride,
  resolvedStyleOf,
  type SceneFrameOverrides,
} from "@artiflow/domain/scene-overrides";

import {
  overrideColorCommit,
  overrideDraftOf,
  overrideNumberCommit,
  overrideShownStylesOf,
} from "../apps/dashboard/src/canvas/artboard-override-draft.ts";

const SOURCE_ARTIFACT = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const REVISION_ONE = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";

const designSystem = (): DesignSystem => ({
  tokens: [
    { id: "primary", kind: "color", name: "Primary", value: "#ff6a2b" },
    { id: "title", kind: "font-size", name: "Title size", value: 32 },
    { id: "gap", kind: "spacing", name: "Gap", value: 4 },
  ],
  components: [],
});

const frameWithTokenStyles = (): SceneFrame => ({
  id: "a",
  name: "Proposal A",
  x: 0,
  y: 0,
  w: 640,
  h: 480,
  nodes: [],
  source: { artifactId: SOURCE_ARTIFACT, revisionId: REVISION_ONE, mode: "fixed" },
  overrides: {
    sourceRevisionId: REVISION_ONE,
    entries: [
      {
        key: "node:#hero",
        selector: "#hero",
        textHint: "",
        style: { color: { token: "primary" }, fontSize: { token: "title" }, spacing: { token: "gap" } },
      },
    ],
  } as unknown as SceneFrameOverrides,
});

const sceneWith = (frame: SceneFrame, system: DesignSystem | undefined): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  frames: [frame],
  ...(system === undefined ? {} : { system }),
});

const entryOf = (scene: Scene) => {
  const entry = scene.frames[0]?.overrides?.entries[0];
  assert.ok(entry !== undefined);
  return entry;
};

test("an element edit that names a token shows the token's value, not the fallback", () => {
  const scene = sceneWith(frameWithTokenStyles(), designSystem());
  const lookup = designLookupOf(scene.system);
  const entry = entryOf(scene);
  const shown = overrideShownStylesOf(scene.frames[0] as SceneFrame, lookup).get(entry.key);
  assert.ok(shown !== undefined);

  assert.deepEqual(overrideDraftOf(entry, shown), { text: "", fontSize: "32", spacing: "4" });
  assert.equal(shown.color, "#ff6a2b");
});

test("confirming the shown values keeps the token reference and a later token change still reaches the element", () => {
  const scene = sceneWith(frameWithTokenStyles(), designSystem());
  const frame = scene.frames[0] as SceneFrame;
  const entry = entryOf(scene);
  const shown = overrideShownStylesOf(frame, designLookupOf(scene.system)).get(entry.key);
  assert.ok(shown !== undefined);

  assert.deepEqual(overrideNumberCommit(shown, "size", "32"), { status: "keep" });
  assert.deepEqual(overrideNumberCommit(shown, "spacing", "4"), { status: "keep" });
  assert.equal(overrideColorCommit(shown, "#ff6a2b"), null);
  assert.deepEqual((frame.overrides?.entries[0] as { style: unknown } | undefined)?.style, {
    color: { token: "primary" },
    fontSize: { token: "title" },
    spacing: { token: "gap" },
  });

  const changed = updateDesignToken(scene, "title", { value: 40 });
  const changedFrame = changed.frames[0] as SceneFrame;
  const changedEntry = entryOf(changed);
  const shownAfter = overrideShownStylesOf(changedFrame, designLookupOf(changed.system)).get(changedEntry.key);
  assert.ok(shownAfter !== undefined);
  assert.deepEqual(overrideDraftOf(changedEntry, shownAfter), { text: "", fontSize: "40", spacing: "4" });
  assert.equal(appliedOverridesOf(changedFrame, designLookupOf(changed.system))[0]?.style.fontSize, 40);
});

test("a different literal replaces the reference for that property only", () => {
  const scene = sceneWith(frameWithTokenStyles(), designSystem());
  const frame = scene.frames[0] as SceneFrame;
  const entry = entryOf(scene);
  const shown = overrideShownStylesOf(frame, designLookupOf(scene.system)).get(entry.key);
  assert.ok(shown !== undefined);

  const commit = overrideNumberCommit(shown, "size", "48");
  assert.deepEqual(commit, { status: "patch", style: { fontSize: 48 } });
  const patched = patchFrameOverride(scene, "a", entry.key, { style: { fontSize: 48 } });
  const patchedEntry = patched.frames[0]?.overrides?.entries[0];
  assert.deepEqual(patchedEntry?.style, {
    color: { token: "primary" },
    fontSize: 48,
    spacing: { token: "gap" },
  });

  const changed = updateDesignToken(patched, "title", { value: 40 });
  assert.equal(
    appliedOverridesOf(changed.frames[0] as SceneFrame, designLookupOf(changed.system))[0]?.style.fontSize,
    48,
  );
  assert.deepEqual(overrideColorCommit(shown, "#2f6fed"), { color: "#2f6fed" });
});

test("a value outside the ranges is refused instead of being stored", () => {
  const scene = sceneWith(frameWithTokenStyles(), designSystem());
  const entry = entryOf(scene);
  const shown = resolvedStyleOf(entry, undefined, designLookupOf(scene.system));
  const tooLarge = overrideNumberCommit(shown, "size", "500");
  assert.equal(tooLarge.status, "invalid");
  assert.equal(overrideNumberCommit(shown, "spacing", "-1").status, "invalid");
  assert.equal(overrideNumberCommit(shown, "size", "abc").status, "invalid");
  assert.equal(overrideColorCommit(shown, "url(x)"), null);
});
