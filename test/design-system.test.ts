import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DESIGN_MAX_COMPONENTS,
  DESIGN_MAX_COMPONENT_ENTRIES,
  DESIGN_MAX_TOKENS,
  STARTER_DESIGN_SYSTEM,
  applyDesignComponent,
  componentFromFrame,
  componentUsageOf,
  designComponentsOf,
  designLookupOf,
  designSystemCss,
  designSystemRefusal,
  removeDesignComponent,
  removeDesignComponentFromFrame,
  setDesignSystem,
  updateDesignComponent,
  updateDesignToken,
  addDesignComponent,
  addDesignToken,
  removeDesignToken,
  type DesignSystem,
} from "@artiflow/domain/design-system";
import {
  SCENE_FORMAT_VERSION,
  canonicalScene,
  validateScene,
  type Scene,
  type SceneFrame,
} from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";
import { applySceneOperations, diffSceneOperations } from "@artiflow/domain/scene-operations";
import {
  addFrameOverride,
  appliedOverridesOf,
  overridesStatusOf,
  patchFrameOverride,
  type SceneFrameOverrides,
} from "@artiflow/domain/scene-overrides";

const SOURCE_ARTIFACT = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const REVISION_ONE = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const REVISION_TWO = "c1b2a3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

const entry = (selector: string, style: Record<string, unknown>) =>
  ({ key: `node:${selector}`, selector, textHint: "", style }) as unknown as {
    key: string;
    selector: string;
    textHint: string;
    style: Record<string, unknown>;
  };

const frame = (id: string, overrides?: SceneFrameOverrides): SceneFrame => ({
  id,
  name: `Proposal ${id.toUpperCase()}`,
  x: 0,
  y: 0,
  w: 640,
  h: 480,
  nodes: [],
  source: { artifactId: SOURCE_ARTIFACT, revisionId: REVISION_ONE, mode: "fixed" },
  ...(overrides === undefined ? {} : { overrides }),
});

const withEntry = (id: string, style: Record<string, unknown>): SceneFrame => {
  const entries = [entry("#hero", style)];
  return frame(id, {
    sourceRevisionId: REVISION_ONE,
    entries: entries as unknown as SceneFrameOverrides["entries"],
  });
};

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

const sceneWith = (system: DesignSystem | undefined, frames: SceneFrame[]): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  frames,
  ...(system === undefined ? {} : { system }),
});

const colorOf = (scene: Scene, frameId: string): unknown => {
  const target = scene.frames.find((candidate) => candidate.id === frameId);
  assert.ok(target !== undefined);
  const applied = appliedOverridesOf(target, designLookupOf(scene.system));
  return applied[0]?.style.color;
};

const refusalOf = (scene: unknown): { reason: string; path: string } => {
  const checked = validateScene(scene);
  assert.equal(checked.ok, false);
  return checked.ok === false ? { reason: checked.reason, path: checked.path } : { reason: "", path: "" };
};

test("a design carries tokens and components that validate with the scene", () => {
  const checked = validateScene(
    sceneWith(designSystem(), [frame("a"), withEntry("b", { color: { token: "primary" } })]),
  );
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.ok ? checked.value.system : null, designSystem());
});

test("a design without a system serialises to the bytes it always had", () => {
  assert.equal(
    canonicalScene({
      formatVersion: SCENE_FORMAT_VERSION,
      pages: [FIXTURE_PAGE],
      frames: [{ id: "f", name: "F", x: 0, y: 0, w: 10, h: 10, nodes: [] }],
    }),
    '{"formatVersion":1,"frames":[{"h":10,"id":"f","name":"F","nodes":[],"w":10,"x":0,"y":0}]}',
  );
});

test("a token value that is not a plain colour, size or spacing is refused instead of stored as CSS", () => {
  for (const value of [
    "#ff6a2b;background:url(https://evil.test/x)",
    "url(https://evil.test/x)",
    "expression(alert(1))",
    "red",
    "var(--other)",
    "#ff6a2b}".repeat(1) + " body{display:none}",
  ]) {
    const system = { tokens: [{ id: "primary", kind: "color", name: "Primary", value }], components: [] };
    const refused = refusalOf(sceneWith(system as unknown as DesignSystem, [frame("a")]));
    assert.equal(refused.reason, "invalid_system");
    assert.equal(refused.path, "system.tokens[0].value");
  }
});

test("a font size or spacing token keeps the override ranges", () => {
  for (const token of [
    { id: "title", kind: "font-size", name: "Title", value: 900 },
    { id: "title", kind: "font-size", name: "Title", value: 2 },
    { id: "gap", kind: "spacing", name: "Gap", value: -1 },
    { id: "gap", kind: "spacing", name: "Gap", value: "#ff6a2b" },
  ]) {
    const refused = refusalOf(sceneWith({ tokens: [token], components: [] } as unknown as DesignSystem, [frame("a")]));
    assert.equal(refused.reason, "invalid_system");
    assert.equal(refused.path, "system.tokens[0].value");
  }
});

test("the system refuses unknown properties, repeated ids and components with loose selectors", () => {
  const unknownProperty = refusalOf(
    sceneWith({ tokens: [], components: [], theme: "dark" } as unknown as DesignSystem, [frame("a")]),
  );
  assert.deepEqual(unknownProperty, { reason: "unsupported_property", path: "system.theme" });

  const repeated = refusalOf(
    sceneWith(
      {
        tokens: [
          { id: "primary", kind: "color", name: "Primary", value: "#ff6a2b" },
          { id: "primary", kind: "color", name: "Again", value: "#2f6fed" },
        ],
        components: [],
      },
      [frame("a")],
    ),
  );
  assert.deepEqual(repeated, { reason: "invalid_system", path: "system.tokens[1].id" });

  const looseSelector = refusalOf(
    sceneWith(
      {
        tokens: [],
        components: [
          {
            id: "card",
            name: "Card",
            entries: [{ selector: "div > p", textHint: "", style: { color: "#ff6a2b" } }],
          },
        ],
      },
      [frame("a")],
    ),
  );
  assert.deepEqual(looseSelector, { reason: "invalid_system", path: "system.components[0].entries[0].selector" });

  const unsupportedStyle = refusalOf(
    sceneWith(
      {
        tokens: [],
        components: [
          { id: "card", name: "Card", entries: [{ selector: "#card", textHint: "", style: { border: "1px solid" } }] },
        ],
      } as unknown as DesignSystem,
      [frame("a")],
    ),
  );
  assert.deepEqual(unsupportedStyle, {
    reason: "unsupported_property",
    path: "system.components[0].entries[0].style.border",
  });
});

test("the token and component caps refuse by name", () => {
  const tokens = Array.from({ length: DESIGN_MAX_TOKENS + 1 }, (_value, index) => ({
    id: `token-${index}`,
    kind: "color",
    name: `Token ${index}`,
    value: "#111111",
  }));
  assert.deepEqual(refusalOf(sceneWith({ tokens, components: [] } as unknown as DesignSystem, [frame("a")])), {
    reason: "invalid_system",
    path: "system.tokens",
  });

  const components = Array.from({ length: DESIGN_MAX_COMPONENTS + 1 }, (_value, index) => ({
    id: `component-${index}`,
    name: `Component ${index}`,
    entries: [],
  }));
  assert.deepEqual(refusalOf(sceneWith({ tokens: [], components } as unknown as DesignSystem, [frame("a")])), {
    reason: "invalid_system",
    path: "system.components",
  });

  const entries = Array.from({ length: DESIGN_MAX_COMPONENT_ENTRIES + 1 }, (_value, index) => ({
    selector: `#item-${index}`,
    textHint: "",
  }));
  const tooManyEntries = refusalOf(
    sceneWith({ tokens: [], components: [{ id: "card", name: "Card", entries }] } as unknown as DesignSystem, [
      frame("a"),
    ]),
  );
  assert.deepEqual(tooManyEntries, {
    reason: "invalid_system",
    path: "system.components[0].entries",
  });
});

test("changing a colour token reaches the two proposals that use it and never touches the third", () => {
  const scene = sceneWith(designSystem(), [
    withEntry("a", { color: { token: "primary" } }),
    withEntry("b", { color: { token: "primary" } }),
    withEntry("c", { color: "#111111" }),
  ]);
  assert.equal(colorOf(scene, "a"), "#ff6a2b");
  assert.equal(colorOf(scene, "b"), "#ff6a2b");
  const untouched = scene.frames[2];

  const changed = updateDesignToken(scene, "primary", { value: "#2f6fed" });
  assert.equal(colorOf(changed, "a"), "#2f6fed");
  assert.equal(colorOf(changed, "b"), "#2f6fed");
  assert.equal(colorOf(changed, "c"), "#111111");
  assert.equal(changed.frames[2], untouched);
});

test("changing a spacing token reaches the proposals that reference it and drops an unresolved one", () => {
  const scene = sceneWith(designSystem(), [
    withEntry("a", { spacing: { token: "gap" } }),
    withEntry("b", { spacing: { token: "gap" } }),
    withEntry("c", { spacing: { token: "missing" } }),
  ]);
  const before = appliedOverridesOf(scene.frames[0] as SceneFrame, designLookupOf(scene.system));
  assert.equal(before[0]?.style.spacing, 4);

  const changed = updateDesignToken(scene, "gap", { value: 12 });
  assert.equal(
    appliedOverridesOf(changed.frames[0] as SceneFrame, designLookupOf(changed.system))[0]?.style.spacing,
    12,
  );
  assert.equal(
    appliedOverridesOf(changed.frames[1] as SceneFrame, designLookupOf(changed.system))[0]?.style.spacing,
    12,
  );
  const dangling = appliedOverridesOf(changed.frames[2] as SceneFrame, designLookupOf(changed.system));
  assert.equal(dangling[0]?.style.spacing, undefined);
  assert.deepEqual(changed.frames[2]?.overrides?.entries[0]?.style, { spacing: { token: "missing" } });
});

test("a local element edit overrides only the property it sets and keeps the rest of the component preset", () => {
  const system: DesignSystem = {
    tokens: [],
    components: [
      {
        id: "cta",
        name: "Primary button",
        entries: [{ selector: "#cta", textHint: "", style: { color: "#111111", fontSize: 18, spacing: 6 } }],
      },
    ],
  };
  let scene = sceneWith(system, [frame("a")]);
  scene = applyDesignComponent(scene, "a", "cta");
  scene = patchFrameOverride(addFrameOverride(scene, "a", { selector: "#cta", textHint: "" }), "a", "node:#cta", {
    style: { color: "#00aa00" },
  });

  const styleOf = (target: Scene) =>
    appliedOverridesOf(target.frames[0] as SceneFrame, designLookupOf(target.system))[0]?.style;
  assert.deepEqual(styleOf(scene), { color: "#00aa00", fontSize: 18, spacing: 6 });

  const changed = updateDesignComponent(scene, "cta", {
    entries: [{ selector: "#cta", textHint: "", style: { color: "#ff0000", fontSize: 22, spacing: 6 } }],
  });
  assert.deepEqual(styleOf(changed), { color: "#00aa00", fontSize: 22, spacing: 6 });

  const literal = patchFrameOverride(changed, "a", "node:#cta", { style: { fontSize: 30 } });
  assert.deepEqual(styleOf(literal), { color: "#00aa00", fontSize: 30, spacing: 6 });
});

test("a component preset reaches its instances and a local adjustment survives the common change", () => {
  const system: DesignSystem = {
    tokens: [],
    components: [
      {
        id: "cta",
        name: "Primary button",
        entries: [{ selector: "#cta", textHint: "", style: { color: "#111111", fontSize: 18 } }],
      },
    ],
  };
  let scene = sceneWith(system, [frame("a"), frame("b")]);
  scene = applyDesignComponent(scene, "a", "cta");
  scene = applyDesignComponent(scene, "b", "cta");
  assert.equal(colorOf(scene, "a"), "#111111");
  assert.equal(colorOf(scene, "b"), "#111111");

  scene = patchFrameOverride(addFrameOverride(scene, "a", { selector: "#cta", textHint: "" }), "a", "node:#cta", {
    style: { color: "#00aa00" },
  });
  assert.equal(colorOf(scene, "a"), "#00aa00");

  scene = updateDesignComponent(scene, "cta", {
    entries: [{ selector: "#cta", textHint: "", style: { color: "#ff0000", fontSize: 18 } }],
  });
  assert.equal(colorOf(scene, "a"), "#00aa00");
  assert.equal(colorOf(scene, "b"), "#ff0000");
});

test("a component entry that names a token follows the token without a local adjustment", () => {
  const scene = sceneWith(designSystem(), [frame("a"), frame("b")]);
  const applied = applyDesignComponent(applyDesignComponent(scene, "a", "card"), "b", "card");
  const colorFor = (frameId: string) =>
    appliedOverridesOf(
      applied.frames.find((candidate) => candidate.id === frameId) as SceneFrame,
      designLookupOf(applied.system),
    )[0]?.style.color;
  assert.equal(colorFor("a"), "#ff6a2b");
  const changed = updateDesignToken(applied, "primary", { value: "#2f6fed" });
  const colorAfter = (frameId: string) =>
    appliedOverridesOf(
      changed.frames.find((candidate) => candidate.id === frameId) as SceneFrame,
      designLookupOf(changed.system),
    )[0]?.style.color;
  assert.equal(colorAfter("a"), "#2f6fed");
  assert.equal(colorAfter("b"), "#2f6fed");
});

test("the usage registry names every proposal that applies a component before it is changed", () => {
  const scene = applyDesignComponent(
    applyDesignComponent(sceneWith(designSystem(), [frame("a"), frame("b")]), "a", "card"),
    "b",
    "card",
  );
  const report = componentUsageOf(scene);
  assert.deepEqual(report.components[0]?.usedBy, [
    { frameId: "a", frameName: "Proposal A" },
    { frameId: "b", frameName: "Proposal B" },
  ]);
  assert.deepEqual(report.dangling, []);

  const detached = removeDesignComponentFromFrame(scene, "b", "card");
  assert.deepEqual(componentUsageOf(detached).components[0]?.usedBy, [{ frameId: "a", frameName: "Proposal A" }]);
});

test("a component that left the system is reported as a dangling reference instead of vanishing", () => {
  const applied = applyDesignComponent(sceneWith(designSystem(), [frame("a")]), "a", "card");
  const orphaned = removeDesignComponent(applied, "card");
  assert.equal(designComponentsOf(orphaned.system).length, 0);
  assert.equal(orphaned.frames[0]?.overrides?.componentIds, undefined);
  const legacy = sceneWith(undefined, [
    frame("a", { sourceRevisionId: REVISION_ONE, entries: [], componentIds: ["card"] }),
  ]);
  assert.deepEqual(componentUsageOf(legacy).dangling, [{ frameId: "a", frameName: "Proposal A", componentId: "card" }]);
});

test("applying a preset twice, or to a frame that is not an artboard, keeps the scene as it is", () => {
  const once = applyDesignComponent(sceneWith(designSystem(), [frame("a")]), "a", "card");
  assert.equal(applyDesignComponent(once, "a", "card"), once);
  const plainFrame: SceneFrame = { id: "b", name: "Board", x: 0, y: 0, w: 100, h: 100, nodes: [] };
  assert.equal(applyDesignComponent(sceneWith(designSystem(), [plainFrame]), "b", "card").frames[0], plainFrame);
});

test("applying a preset to a stale proposal rebinds it to the revision on screen", () => {
  const stale = withEntry("a", { color: "#111111" });
  const rebound = {
    ...stale,
    source: { artifactId: SOURCE_ARTIFACT, revisionId: REVISION_TWO, mode: "fixed" as const },
  };
  const scene = sceneWith(designSystem(), [rebound]);
  assert.equal(overridesStatusOf(rebound), "stale");
  const applied = applyDesignComponent(scene, "a", "card");
  assert.equal(overridesStatusOf(applied.frames[0] as SceneFrame), "current");
  assert.equal(applied.frames[0]?.overrides?.entries.length, 1);
});

test("saving the proposal's element edits as a component keeps the selectors and styles", () => {
  const scene = sceneWith(undefined, [withEntry("a", { color: "#ff6a2b", spacing: 6 })]);
  const component = componentFromFrame(scene, "a", "hero", "Hero");
  assert.deepEqual(component, {
    id: "hero",
    name: "Hero",
    entries: [{ selector: "#hero", textHint: "", style: { color: "#ff6a2b", spacing: 6 } }],
  });
  const withComponent = addDesignComponent(scene, component as NonNullable<typeof component>);
  assert.equal(designComponentsOf(withComponent.system).length, 1);
});

test("token helpers refuse a token that breaks the ranges and free a taken id", () => {
  const scene = sceneWith(designSystem(), [frame("a")]);
  const taken = addDesignToken(scene, { id: "primary", kind: "color", name: "Again", value: "#2f6fed" });
  assert.equal(taken.system?.tokens[3]?.id, "primary-2");
  const invalid = addDesignToken(scene, { id: "bad", kind: "color", name: "Bad", value: "url(https://evil.test)" });
  assert.equal(invalid, scene);
  assert.equal(removeDesignToken(scene, "missing"), scene);
  assert.equal(setDesignSystem(scene, { tokens: [], components: [] }).system, undefined);
});

test("the sealed style names the token variables and skips a value that would not validate", () => {
  assert.equal(
    designSystemCss(designSystem()),
    ":root{--af-color-primary:#ff6a2b;--af-font-size-title:32px;--af-spacing-gap:4px}",
  );
  assert.equal(designSystemCss(undefined), "");
  const broken = { tokens: [{ id: "bad id", kind: "color", name: "Bad", value: "url(x)" }], components: [] };
  assert.equal(designSystemCss(broken as unknown as DesignSystem), "");
});

test("the starter system is adoptable as it stands and is the one shared definition", () => {
  assert.equal(designSystemRefusal(STARTER_DESIGN_SYSTEM, "system"), null);
  const adopted = setDesignSystem(sceneWith(undefined, [frame("a")]), STARTER_DESIGN_SYSTEM);
  assert.deepEqual(adopted.system, STARTER_DESIGN_SYSTEM);
  assert.equal(
    designSystemCss(adopted.system),
    ":root{--af-color-primary:#ff6a2b;--af-color-text:#111111;--af-font-size-body:15px;--af-spacing-gap:8px}",
  );
  assert.deepEqual(STARTER_DESIGN_SYSTEM.components, []);
});

test("a system-only change travels as one replace_scene and replays to the same bytes", () => {
  const scene = sceneWith(undefined, [frame("a")]);
  const changed = setDesignSystem(scene, designSystem());
  const operations = diffSceneOperations(scene, changed);
  assert.equal(operations.length, 1);
  assert.equal(operations[0]?.op, "replace_scene");
  const replayed = applySceneOperations(scene, operations);
  assert.equal(replayed.ok, true);
  assert.equal(replayed.ok ? canonicalScene(replayed.value.scene) : "", canonicalScene(changed));
});

test("the system operations validate by name and refuse an unknown component", () => {
  const scene = sceneWith(undefined, [frame("a")]);
  const applied = applySceneOperations(scene, [
    { op: "set_system", system: designSystem() },
    { op: "apply_component", frameId: "a", componentId: "card" },
  ]);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.ok ? applied.value.scene.frames[0]?.overrides?.componentIds : null, ["card"]);

  const unknown = applySceneOperations(scene, [{ op: "apply_component", frameId: "a", componentId: "missing" }]);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.ok === false ? unknown.reason : "", "unknown_component");
  assert.equal(unknown.ok === false ? unknown.opIndex : -1, 0);

  const invalid = applySceneOperations(scene, [
    {
      op: "set_system",
      system: { tokens: [{ id: "primary", kind: "color", name: "Primary", value: "red" }], components: [] },
    },
  ] as unknown as Parameters<typeof applySceneOperations>[1]);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.ok === false ? invalid.reason : "", "invalid_system");
  assert.equal(invalid.ok === false ? invalid.detail.path : "", "system.tokens[0].value");

  const stored = applySceneOperations(scene, [{ op: "set_system", system: designSystem() }]);
  assert.equal(stored.ok, true);
  const removed = applySceneOperations(stored.ok ? stored.value.scene : scene, [{ op: "set_system", system: null }]);
  assert.equal(removed.ok ? removed.value.scene.system : null, undefined);
});

test("a component operation on a plain frame refuses instead of binding it to an artboard", () => {
  const plain: SceneFrame = { id: "p", name: "Board", x: 0, y: 0, w: 100, h: 100, nodes: [] };
  const outcome = applySceneOperations(sceneWith(designSystem(), [plain]), [
    { op: "apply_component", frameId: "p", componentId: "card" },
  ]);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false ? outcome.reason : "", "invalid_source");
});
