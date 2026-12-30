import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

import {
  canonicalScene,
  validateScene,
  type Scene,
  type SceneArtboardFrame,
  type SceneArtboardOverrides,
} from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { v2Scene } from "./scene-fixtures.ts";
import { applySceneOperations, diffSceneOperations, type SceneOperation } from "@artiflow/domain/scene-operations";
import {
  SCENE_MAX_OVERRIDES,
  SCENE_MAX_OVERRIDE_TEXT,
  SCENE_VARIANTS,
  addFrameOverride,
  appliedArtboardOverridesOf,
  elementKeyOf,
  isEditableTarget,
  isResolvableLocator,
  isSceneOverrideColor,
  overridesStatusOf,
  patchFrameOverride,
  resolvedStyleOf,
  variantStyleOf,
  type AppliedOverride,
  type SceneOverride,
} from "@artiflow/domain/scene-overrides";
import { overridesBridgeScript } from "../apps/api/src/viewer/overrides-bridge-script.ts";
import { artboardPickPage } from "../apps/api/src/viewer/artboard-pick.ts";
import { renderSceneDocument, type SceneArtboards } from "../apps/api/src/viewer/scene.ts";

const HTML = '<!doctype html><html><body><h1 id="hero">Home</h1></body></html>';
const HTML_MOVED = `${HTML}<!-- moved -->`;
const DIGEST_ONE = createHash("sha256").update(HTML, "utf8").digest("hex");

const overrideEntry = (overrides: Record<string, unknown> = {}): SceneOverride =>
  ({
    key: "node:#hero",
    selector: "#hero",
    textHint: "",
    text: "Share this version",
    style: { color: "#ff6a2b", fontSize: 20, align: "center", spacing: 4 },
    ...overrides,
  }) as unknown as SceneOverride;

const frameOverrides = (overrides: Record<string, unknown> = {}): SceneArtboardOverrides =>
  ({
    htmlDigest: DIGEST_ONE,
    entries: [overrideEntry()],
    ...overrides,
  }) as unknown as SceneArtboardOverrides;

const artboard = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "a",
  name: "Proposal A",
  x: 0,
  y: 0,
  w: 390,
  h: 640,
  html: HTML,
  mode: "fixed",
  ...overrides,
});

const plainFrame = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "b",
  name: "Proposal B",
  x: 430,
  y: 0,
  w: 390,
  h: 640,
  nodes: [],
  ...overrides,
});

const scene = (frames: Record<string, unknown>[] = [artboard()]): Scene => {
  const result = validateScene(v2Scene(frames));
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at ${result.path}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const refusalOf = (frames: Record<string, unknown>[], pattern: string): { reason: string; path: string } => {
  const result = validateScene(v2Scene(frames));
  assert.equal(result.ok, false, "the scene is refused instead of accepted");
  if (result.ok) throw new Error("unreachable");
  assert.match(result.path, new RegExp(pattern));
  return { reason: result.reason, path: result.path };
};

const applied = (operations: SceneOperation[], start: Scene = scene()): Scene => {
  const result = applySceneOperations(start, operations);
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at op ${result.opIndex}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value.scene;
};

const pageScriptOf = (sceneValue: Scene, frameId: string): { source: string; overrides: readonly unknown[] } => {
  const frame = sceneValue.frames.find((entry) => entry.id === frameId);
  assert.ok(frame !== undefined);
  const overrides = appliedArtboardOverridesOf(frame as unknown as SceneArtboardFrame, sceneArtboardDigest);
  return { overrides, source: `<html><body></body></html>${overridesBridgeScript({ overrides })}` };
};

const storedOverridesOf = (value: Scene, index = 0): SceneArtboardOverrides => {
  const frame = value.frames[index];
  assert.ok(frame?.overrides !== undefined, "the overrides are stored on the frame");
  return frame.overrides;
};

const injectedScriptOf = (rendered: string): string => {
  const start = rendered.indexOf("<script data-artiflow-overrides");
  assert.notEqual(start, -1, "the override script is injected into the sealed page");
  const open = rendered.indexOf(">", start);
  const close = rendered.lastIndexOf("</script>");
  return rendered.slice(open + 1, close);
};

const fakeElement = (tagName: string, textContent: string, id = ""): Record<string, unknown> => {
  const style: Record<string, string> = {};
  const attributes: Record<string, string> = {};
  return {
    tagName,
    id,
    textContent,
    style: { setProperty: (name: string, value: string) => void (style[name] = value) },
    setAttribute: (name: string, value: string) => void (attributes[name] = value),
    writtenStyle: style,
    writtenAttributes: attributes,
  };
};

const applyInSealedFrame = (rendered: string, elements: Record<string, unknown>[]): void => {
  const byId = new Map(elements.filter((element) => element.id).map((element) => [element.id as string, element]));
  const context = createContext({
    document: {
      readyState: "complete",
      documentElement: fakeElement("HTML", ""),
      getElementById: (id: string) => byId.get(id) ?? null,
      querySelectorAll: () => elements,
    },
  });
  runInContext(injectedScriptOf(rendered), context);
};

test("an element key is stable for a selector and for a text hint", () => {
  assert.equal(elementKeyOf({ selector: "#hero", textHint: "" }), "node:#hero");
  assert.equal(elementKeyOf({ selector: "  ", textHint: "  Share this version " }), "text:Share this version");
  assert.equal(isEditableTarget({ selector: "", textHint: "" }), false);
  assert.equal(isEditableTarget({ selector: "", textHint: "Price" }), true);
});

test("overrides are stored on the frame and survive canonical serialization", () => {
  const value = scene([artboard({ overrides: frameOverrides() })]);
  const stored = storedOverridesOf(value);
  assert.equal(stored.htmlDigest, DIGEST_ONE);
  assert.equal(stored.entries.length, 1);
  assert.equal(stored.entries[0]?.text, "Share this version");
  assert.match(canonicalScene(value), /"overrides"/);
});

test("an override without an artboard source is refused", () => {
  const { reason } = refusalOf([plainFrame({ overrides: frameOverrides() })], "overrides");
  assert.equal(reason, "invalid_override");
});

test("an unknown override property is refused instead of silently stored", () => {
  assert.equal(
    refusalOf([artboard({ overrides: frameOverrides({ density: 2 }) })], "density").reason,
    "unsupported_property",
  );
  assert.equal(
    refusalOf([artboard({ overrides: frameOverrides({ entries: [overrideEntry({ weight: 700 })] }) })], "weight")
      .reason,
    "unsupported_property",
  );
  assert.equal(
    refusalOf(
      [artboard({ overrides: frameOverrides({ entries: [overrideEntry({ style: { lineHeight: 2 } })] }) })],
      "lineHeight",
    ).reason,
    "unsupported_property",
  );
});

test("override limits are enforced on text, entry count, font size and spacing", () => {
  const longText = "a".repeat(SCENE_MAX_OVERRIDE_TEXT + 1);
  assert.equal(
    refusalOf([artboard({ overrides: frameOverrides({ entries: [overrideEntry({ text: longText })] }) })], "text")
      .reason,
    "invalid_override",
  );
  const many = Array.from({ length: SCENE_MAX_OVERRIDES + 1 }, (_, index) => {
    const selector = `#hero-${index}`;
    return overrideEntry({ key: elementKeyOf({ selector, textHint: "" }), selector });
  });
  assert.equal(
    refusalOf([artboard({ overrides: frameOverrides({ entries: many }) })], "entries").reason,
    "invalid_override",
  );
  assert.equal(
    refusalOf(
      [artboard({ overrides: frameOverrides({ entries: [overrideEntry({ style: { fontSize: 900 } })] }) })],
      "fontSize",
    ).reason,
    "invalid_override",
  );
  assert.equal(
    refusalOf(
      [artboard({ overrides: frameOverrides({ entries: [overrideEntry({ style: { spacing: -1 } })] }) })],
      "spacing",
    ).reason,
    "invalid_override",
  );
});

test("an override key must match its locator and stay unique per frame", () => {
  assert.equal(
    refusalOf([artboard({ overrides: frameOverrides({ entries: [overrideEntry({ key: "node:#other" })] }) })], "key")
      .reason,
    "invalid_override",
  );
  assert.equal(
    refusalOf(
      [
        artboard({
          overrides: frameOverrides({ entries: [overrideEntry(), overrideEntry({ text: "Second" })] }),
        }),
      ],
      "key",
    ).reason,
    "invalid_override",
  );
  assert.equal(
    refusalOf(
      [artboard({ overrides: frameOverrides({ entries: [overrideEntry({ selector: "", textHint: "" })] }) })],
      "selector",
    ).reason,
    "invalid_override",
  );
});

test("a colour that could escape the style attribute is refused", () => {
  for (const color of [
    "red;}body{display:none",
    "url(https://example.test/x.png)",
    "#ff6a2b;background:gold",
    "rgb(0,0,0);",
  ]) {
    assert.equal(isSceneOverrideColor(color), false, color);
    assert.equal(
      refusalOf([artboard({ overrides: frameOverrides({ entries: [overrideEntry({ style: { color } })] }) })], "color")
        .reason,
      "invalid_override",
      color,
    );
  }
  for (const color of ["#ff6a2b", "#fff", "rgb(255, 106, 43)", "rgba(0,0,0,0.4)", "hsl(12 76% 61%)", "transparent"]) {
    assert.equal(isSceneOverrideColor(color), true, color);
  }
});

test("a variant groups several values and an explicit override wins", () => {
  const variant = variantStyleOf("compact");
  assert.equal(Object.keys(variant).length >= 2, true, "a variant bundles more than one value");
  assert.equal(variant.fontSize, 13);
  assert.equal(variantStyleOf("warm").color, "#ff6a2b");
  assert.equal(variantStyleOf(undefined).fontSize, undefined);
  for (const id of SCENE_VARIANTS) assert.equal(typeof variantStyleOf(id), "object");
  const entry = { key: "node:#hero", selector: "#hero", textHint: "", style: { fontSize: 30 } };
  assert.equal(resolvedStyleOf(entry, "compact").fontSize, 30);
  assert.equal(resolvedStyleOf(entry, "compact").spacing, 0);
});

test("a variant applies to one proposal and leaves the other untouched", () => {
  const bare = (selector: string) =>
    overrideEntry({ key: elementKeyOf({ selector, textHint: "" }), selector, style: undefined });
  const value = scene([
    artboard({ overrides: frameOverrides({ entries: [bare("#hero")], variant: "compact" }) }),
    artboard({
      id: "c",
      name: "Proposal C",
      x: 860,
      overrides: frameOverrides({ entries: [bare("#hero")], variant: "spacious" }),
    }),
  ]);
  const first = appliedArtboardOverridesOf(value.frames[0] as never, sceneArtboardDigest);
  const second = appliedArtboardOverridesOf(value.frames[1] as never, sceneArtboardDigest);
  assert.equal(first[0]?.style.fontSize, 13);
  assert.equal(first[0]?.style.spacing, 0);
  assert.equal(second[0]?.style.fontSize, 17);
  assert.equal(second[0]?.style.spacing, 8);

  const adjusted = applied(
    [
      {
        op: "update_frame",
        id: "c",
        props: { overrides: frameOverrides({ entries: [bare("#hero")], variant: "warm" }) },
      },
    ],
    value,
  );
  assert.deepEqual(
    appliedArtboardOverridesOf(adjusted.frames[0] as never, sceneArtboardDigest).map((entry) => entry.style),
    first.map((entry) => entry.style),
    "re-tuning one proposal leaves the other proposal alone",
  );
  assert.equal(appliedArtboardOverridesOf(adjusted.frames[1] as never, sceneArtboardDigest)[0]?.style.color, "#ff6a2b");
});

test("an html change marks the overrides stale without deleting them", () => {
  const current = scene([artboard({ overrides: frameOverrides() })]);
  assert.equal(overridesStatusOf(current.frames[0] as never, sceneArtboardDigest), "current");

  const next = applied(
    [
      {
        op: "update_frame",
        id: "a",
        props: { html: HTML_MOVED },
      },
    ],
    current,
  );
  assert.equal(overridesStatusOf(next.frames[0] as never, sceneArtboardDigest), "stale");
  assert.equal(
    appliedArtboardOverridesOf(next.frames[0] as never, sceneArtboardDigest).length,
    0,
    "stale overrides are not applied",
  );
  assert.equal(storedOverridesOf(next).entries.length, 1, "the work is preserved");

  assert.equal(overridesStatusOf(scene([plainFrame()]).frames[0] as never, sceneArtboardDigest), "absent");
});

test("an override edit round-trips through the operation diff", () => {
  const before = scene([artboard()]);
  const after = scene([artboard({ overrides: frameOverrides() })]);
  const operations = diffSceneOperations(before, after);
  assert.deepEqual(
    operations.map((operation) => operation.op),
    ["update_frame"],
  );
  const replayed = applied(operations, before);
  assert.equal(canonicalScene(replayed), canonicalScene(after));
});

test("clearing the overrides is an explicit operation", () => {
  const before = scene([artboard({ overrides: frameOverrides() })]);
  const after = scene([artboard()]);
  const operations = diffSceneOperations(before, after);
  assert.deepEqual(
    operations.map((operation) => operation.op),
    ["update_frame"],
  );
  assert.equal(canonicalScene(applied(operations, before)), canonicalScene(after));
});

test("a locked proposal refuses its override edits and its geometry", () => {
  const start = scene([artboard({ overrides: frameOverrides(), locked: true })]);
  const edited = applySceneOperations(start, [
    {
      op: "update_frame",
      id: "a",
      props: {
        overrides: frameOverrides({
          entries: [overrideEntry({ text: "Approved words", style: { color: "#2f6fed" } })],
        }),
      },
    },
  ]);
  assert.equal(edited.ok, false, "a locked proposal refuses its override edits");
  if (edited.ok) throw new Error("unreachable");
  assert.equal(edited.reason, "frame_locked");
  assert.notEqual(storedOverridesOf(start).entries[0]?.text, "Approved words");
  const moved = applySceneOperations(start, [{ op: "update_frame", id: "a", props: { x: 40 } }]);
  assert.equal(moved.ok, false, "lock still protects geometry");
  if (moved.ok) throw new Error("unreachable");
  assert.equal(moved.reason, "frame_locked");
});

test("an invalid override is refused by the operation path and stores nothing", () => {
  const start = scene([artboard()]);
  const result = applySceneOperations(start, [
    { op: "update_frame", id: "a", props: { overrides: frameOverrides({ entries: [overrideEntry({ text: "" })] }) } },
  ]);
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("unreachable");
  assert.equal(result.reason, "invalid_override");
  assert.equal(start.frames[0]?.overrides, undefined);
});

test("an override never rewrites the html of the proposal", () => {
  const next = applied([{ op: "update_frame", id: "a", props: { overrides: frameOverrides() } }]);
  assert.equal((next.frames[0] as unknown as { html?: string }).html, HTML);
  assert.equal((next.frames[0] as unknown as { mode?: string }).mode, "fixed");
});

test("the injected script applies text and style inside the sealed page", () => {
  const value = scene([artboard({ overrides: frameOverrides({ variant: "compact" }) })]);
  const { source } = pageScriptOf(value, "a");
  const hero = fakeElement("H1", "Choose a version", "hero");
  applyInSealedFrame(source, [hero]);

  assert.equal(hero.textContent, "Share this version");
  assert.equal((hero.writtenStyle as Record<string, string>)["color"], "#ff6a2b");
  assert.equal((hero.writtenStyle as Record<string, string>)["font-size"], "20px");
  assert.equal((hero.writtenStyle as Record<string, string>)["text-align"], "center");
  assert.equal((hero.writtenStyle as Record<string, string>)["letter-spacing"], "4px");
  assert.equal((hero.writtenAttributes as Record<string, string>)["data-artiflow-overridden"], "node:#hero");
});

test("the injected script resolves a text hint and ignores an element it cannot place", () => {
  const hintEntry = overrideEntry({
    key: elementKeyOf({ selector: "", textHint: "Choose a version" }),
    selector: "",
    textHint: "Choose a version",
    text: "Share this version",
    style: { fontSize: 22 },
  });
  const value = scene([artboard({ overrides: frameOverrides({ entries: [hintEntry] }) })]);
  const { source } = pageScriptOf(value, "a");
  const heading = fakeElement("H1", "Choose a version to share");
  const other = fakeElement("P", "Unrelated copy");
  applyInSealedFrame(source, [heading, other]);

  assert.equal(heading.textContent, "Share this version");
  assert.equal((heading.writtenStyle as Record<string, string>)["font-size"], "22px");
  assert.equal(other.textContent, "Unrelated copy");
  assert.equal((other.writtenStyle as Record<string, string>)["font-size"], undefined);

  const missing = fakeElement("P", "Somewhere else");
  applyInSealedFrame(source, [missing]);
  assert.equal(missing.textContent, "Somewhere else", "an element that is not there is not faked");
});

test("the injected script carries no network or parent access", () => {
  const value = scene([artboard({ overrides: frameOverrides() })]);
  const script = injectedScriptOf(pageScriptOf(value, "a").source);
  for (const forbidden of ["fetch(", "XMLHttpRequest", "window.parent", "postMessage", "import(", "eval("])
    assert.equal(script.includes(forbidden), false, forbidden);
});

test("a stale digest injects no override script at all", () => {
  const stale = applied([
    { op: "update_frame", id: "a", props: { overrides: frameOverrides() } },
    {
      op: "update_frame",
      id: "a",
      props: { html: HTML_MOVED },
    },
  ]);
  const { overrides } = pageScriptOf(stale, "a");
  assert.deepEqual(overrides, []);
});

const ARTBOARD_CONTENT: SceneArtboards = {
  a: {
    kind: "ready",
    html: '<h1 id="hero">Choose a version</h1><p>Pick one to share.</p>',
    revisionNumber: 3,
    origin: "https://artiflow.test",
  },
};

const sealedPageOf = (value: Scene): string => {
  const document = renderSceneDocument(value, undefined, undefined, [], "canvas", ARTBOARD_CONTENT);
  const at = document.indexOf('data-frame-id="a"');
  assert.ok(at >= 0, "the frame is rendered");
  const section = document.slice(document.lastIndexOf("<section", at), document.indexOf("</section>", at));
  const match = /src="data:text\/html;charset=utf-8;base64,([A-Za-z0-9+/=]+)"/.exec(section);
  assert.ok(match !== null, "the artboard carries an inline document");
  return Buffer.from(match[1] as string, "base64").toString("utf8");
};

test("the sealed artboard keeps the source html intact and only appends the override script", () => {
  const plain = sealedPageOf(scene([artboard()]));
  const edited = sealedPageOf(scene([artboard({ overrides: frameOverrides() })]));
  assert.equal(plain.includes("data-artiflow-overrides"), false, "an unedited proposal carries no override script");
  assert.equal(edited.startsWith(plain), true, "the original document stays byte-identical as the prefix");
  assert.match(edited, /data-artiflow-overrides/);
  assert.match(edited, /<h1 id="hero">Home<\/h1>/, "the source markup is never rewritten in place");
  assert.equal((scene([artboard()]).frames[0] as unknown as { html?: string }).html, HTML);
});

const staleFrame = (): Scene =>
  applied([
    { op: "update_frame", id: "a", props: { overrides: frameOverrides() } },
    {
      op: "update_frame",
      id: "a",
      props: { html: HTML_MOVED },
    },
  ]);

test("a patch that changes nothing is not an edit and never rebinds stale overrides", () => {
  const stale = staleFrame();
  assert.equal(overridesStatusOf(stale.frames[0] as never, sceneArtboardDigest), "stale");
  const same = patchFrameOverride(stale, "a", "node:#hero", { text: "Share this version" }, sceneArtboardDigest);
  assert.equal(same, stale, "the editor gets the same scene, so no undo step is recorded");
  assert.equal(overridesStatusOf(same.frames[0] as never, sceneArtboardDigest), "stale", "the digest is not rebound");
  assert.deepEqual(
    appliedArtboardOverridesOf(same.frames[0] as never, sceneArtboardDigest),
    [],
    "old edits are not applied to new content",
  );

  const absent = patchFrameOverride(stale, "a", "node:#gone", { text: "New copy" }, sceneArtboardDigest);
  assert.equal(absent, stale, "an element the proposal does not store is not an edit");
  assert.equal(overridesStatusOf(absent.frames[0] as never, sceneArtboardDigest), "stale");
  assert.deepEqual(appliedArtboardOverridesOf(absent.frames[0] as never, sceneArtboardDigest), []);

  const empty = patchFrameOverride(stale, "a", "node:#hero", {}, sceneArtboardDigest);
  assert.equal(empty, stale, "an empty patch is not an edit");
});

test("a deliberate change of a stored element rebinds the stale overrides", () => {
  const stale = staleFrame();
  const rebound = patchFrameOverride(stale, "a", "node:#hero", { text: "New copy" }, sceneArtboardDigest);
  assert.notEqual(rebound, stale);
  assert.equal(overridesStatusOf(rebound.frames[0] as never, sceneArtboardDigest), "current");
  assert.equal(appliedArtboardOverridesOf(rebound.frames[0] as never, sceneArtboardDigest)[0]?.text, "New copy");
});

test("an invalid patch value is dropped and the stored value survives", () => {
  const start = addFrameOverride(scene(), "a", { selector: "#hero", textHint: "" }, sceneArtboardDigest);
  const dropped = patchFrameOverride(
    start,
    "a",
    "node:#hero",
    {
      text: "",
      style: { fontSize: 0, spacing: -1, color: "url(https://example.test/x.png, sceneArtboardDigest)" },
    },
    sceneArtboardDigest,
  );
  assert.equal(dropped, start, "nothing is written, so the scene stays untouched");
  assert.equal(validateScene(dropped).ok, true, "the draft never becomes invalid");

  const partial = patchFrameOverride(
    start,
    "a",
    "node:#hero",
    { text: "Ok", style: { fontSize: 0 } },
    sceneArtboardDigest,
  );
  const entry = partial.frames[0]?.overrides?.entries[0];
  assert.equal(entry?.text, "Ok", "the valid field lands");
  assert.equal(entry?.style?.fontSize, undefined, "the invalid field does not");
  assert.equal(validateScene(partial).ok, true);
});

test("a locator the artboard cannot resolve is refused instead of stored", () => {
  const base = scene();
  for (const selector of [".cta", "#a .b", "div > p", "a:hover", "#2col"]) {
    assert.equal(isResolvableLocator({ selector, textHint: "" }), false, selector);
    const key = elementKeyOf({ selector, textHint: "" });
    assert.equal(
      refusalOf([artboard({ overrides: frameOverrides({ entries: [overrideEntry({ key, selector })] }) })], "selector")
        .reason,
      "invalid_override",
      selector,
    );
    assert.equal(
      addFrameOverride(base, "a", { selector, textHint: "" }, sceneArtboardDigest),
      base,
      "no inert entry is added",
    );
  }
  for (const selector of ["#hero", "#Hero_2", '[data-block="hero"]', '[data-testid="cta"]'])
    assert.equal(isResolvableLocator({ selector, textHint: "" }), true, selector);
  assert.equal(isResolvableLocator({ selector: "", textHint: "Share this version" }), true);
  assert.equal(isResolvableLocator({ selector: "", textHint: "" }), false);
});

test("the injected script keeps values it cannot vouch for out of the page", () => {
  const hostile = {
    key: "node:#hero",
    selector: "#hero",
    textHint: "",
    text: "Approved copy",
    style: { color: "url(https://example.test/x.png)", fontSize: 9000, align: "justify", spacing: -3 },
  } as unknown as AppliedOverride;
  const script = overridesBridgeScript({ overrides: [hostile] });
  assert.equal(script.includes("cssEscape"), false, "no dead helpers travel to the page");
  assert.equal(script.includes("cssString"), false);
  const hero = fakeElement("H1", "Choose a version", "hero");
  applyInSealedFrame(script, [hero]);
  assert.equal(hero.textContent, "Approved copy");
  assert.deepEqual(hero.writtenStyle, {}, "no style value is written without validation");
});

test("the pick page carries the artboard, its overrides and the selection bridge", () => {
  const value = scene([artboard({ overrides: frameOverrides() })]);
  const html = artboardPickPage(
    { kind: "ready", html: '<h1 id="hero">Choose a version</h1>', revisionNumber: 3, origin: "https://artiflow.test" },
    appliedArtboardOverridesOf(value.frames[0] as never, sceneArtboardDigest),
    "nonce-for-picking",
  );
  assert.match(html, /content-security-policy/, "the sealed page keeps the document policy");
  assert.match(html, /<h1 id="hero">Choose a version<\/h1>/, "the source markup is untouched");
  assert.match(html, /data-artiflow-overrides/, "the current edits are the ones being previewed");
  assert.match(html, /data-artiflow-selection/, "the selection bridge is what produces the locator");
  assert.match(html, /nonce-for-picking/);
});

test("overrides render in Focus and Play, and Play offers no picking", () => {
  const value = scene([artboard({ overrides: frameOverrides() })]);
  const sealed = (view: "canvas" | "focus" | "play"): string => {
    const document = renderSceneDocument(
      value,
      "a",
      undefined,
      [],
      "canvas",
      ARTBOARD_CONTENT,
      view === "canvas" ? undefined : { kind: view, width: 390 },
    );
    const at = document.indexOf('data-frame-id="a"');
    assert.ok(at >= 0, `${view} renders the artboard frame`);
    const section = document.slice(document.lastIndexOf("<section", at), document.indexOf("</section>", at));
    const match = /src="data:text\/html;charset=utf-8;base64,([A-Za-z0-9+/=]+)"/.exec(section);
    assert.ok(match !== null, `${view} renders a sealed page`);
    return Buffer.from(match[1] as string, "base64").toString("utf8");
  };
  for (const view of ["canvas", "focus", "play"] as const) {
    assert.match(sealed(view), /data-artiflow-overrides/, `${view} shows the design a person edited`);
    assert.equal(sealed(view).includes("data-artiflow-selection"), false, `${view} never offers picking`);
  }
});
