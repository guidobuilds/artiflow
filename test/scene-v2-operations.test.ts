import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SCENE_FORMAT_VERSION,
  SCENE_MAX_ARTBOARD_HTML_BYTES,
  SCENE_MAX_TOTAL_HTML_BYTES,
  canonicalScene,
  frameIsInteractiveOf,
  readScene,
  type ArtboardMode,
  type Scene,
  type SceneArtboardFrame,
  type SceneV2,
} from "@artiflow/domain/scene";
import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { sceneArtboardDigest, sceneArtboardOf } from "@artiflow/domain/scene-artboard";
import {
  applySceneOperations,
  diffSceneOperations,
  type SceneOperation,
  type SceneOperationOptions,
} from "@artiflow/domain/scene-operations";

const HTML_A = "<!doctype html>\n<html><body><h1>Caf\u00e9</h1></body></html>";
const HTML_B = "<!doctype html>\n<html><body><h1>Checkout</h1></body></html>";

const artboard = (id: string, html: string, mode: ArtboardMode = "fixed", page = "page-1"): SceneArtboardFrame =>
  ({ id, name: `Artboard ${id}`, x: 0, y: 0, w: 390, h: 640, html, mode, page }) as SceneArtboardFrame;

const nodeFrame = (id: string, page = "page-1"): Record<string, unknown> => ({
  id,
  name: `Frame ${id}`,
  x: 430,
  y: 0,
  w: 200,
  h: 200,
  nodes: [{ id: `${id}-n`, type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" }],
  page,
});

const v2Scene = (overrides: Partial<SceneV2> = {}): SceneV2 =>
  ({
    formatVersion: 2,
    pages: [
      { id: "page-1", name: "One" },
      { id: "page-2", name: "Two" },
    ],
    frames: [artboard("a", HTML_A, "fluid"), nodeFrame("b")],
    ...overrides,
  }) as SceneV2;

const singlePageScene = (overrides: Partial<Scene> = {}): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "One" }],
    frames: [nodeFrame("b")],
    ...overrides,
  }) as Scene;

const apply = <Doc extends Scene | SceneV2>(scene: Doc, ops: SceneOperation[], options: SceneOperationOptions = {}) => {
  const result = applySceneOperations(scene, ops, options);
  assert.equal(
    result.ok,
    true,
    result.ok ? "" : `${result.reason} at op ${result.opIndex} ${result.detail.path ?? ""}`,
  );
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const refused = (scene: Scene | SceneV2, ops: SceneOperation[], options: SceneOperationOptions = {}) => {
  const result = applySceneOperations(scene, ops, options);
  assert.equal(result.ok, false, "the batch was expected to be refused");
  if (result.ok) throw new Error("unreachable");
  return result;
};

test("a v2 scene accepts an added inline artboard and reports its digest", () => {
  const outcome = apply(v2Scene(), [{ op: "add_frame", frame: artboard("c", HTML_B, "fluid", "page-2") as never }]);
  assert.equal(outcome.formatVersion, 2);
  assert.equal(outcome.scene.frames.length, 3);
  assert.deepEqual(sceneArtboardOf(outcome.scene, "c"), {
    html: HTML_B,
    mode: "fluid",
    sha256: sceneArtboardDigest(HTML_B),
  });
  assert.equal(sceneArtboardOf(outcome.scene, "b"), null);
});

test("an inline artboard edits its html and mode and moves between pages", () => {
  const outcome = apply(v2Scene(), [
    { op: "update_frame", id: "a", props: { html: HTML_B, mode: "fixed" } },
    { op: "update_frame", id: "a", props: { page: "page-2" } },
  ]);
  const frame = outcome.scene.frames.find((entry) => entry.id === "a") as unknown as SceneArtboardFrame;
  assert.equal(frame.html, HTML_B);
  assert.equal(frame.mode, "fixed");
  assert.equal(frame.page, "page-2");
});

test("isInteractive travels through add_frame, update_frame and the canonical round trip", () => {
  const added = apply(v2Scene(), [
    { op: "add_frame", frame: { ...artboard("c", HTML_B), isInteractive: true } as never },
  ]);
  const flagged = added.scene.frames.find((entry) => entry.id === "c") as unknown as SceneArtboardFrame;
  assert.equal(frameIsInteractiveOf(flagged), true);
  const unflagged = apply(added.scene, [{ op: "update_frame", id: "c", props: { isInteractive: false } }]);
  const cleared = unflagged.scene.frames.find((entry) => entry.id === "c") as unknown as SceneArtboardFrame;
  assert.equal(frameIsInteractiveOf(cleared), false);
  const untouched = unflagged.scene.frames.find((entry) => entry.id === "a") as unknown as SceneArtboardFrame;
  assert.equal("isInteractive" in untouched, false, "another frame keeps no flag it never had");
  const canonical = canonicalScene(unflagged.scene);
  const reparsed = readScene(canonical);
  if (!reparsed.ok || reparsed.value.formatVersion !== SCENE_FORMAT_VERSION) throw new Error("unreachable");
  assert.equal(canonicalScene(reparsed.value), canonical);
  const roundTripped = reparsed.value.frames.find((entry) => entry.id === "c") as unknown as SceneArtboardFrame;
  assert.equal(frameIsInteractiveOf(roundTripped), false);
});

test("a non-boolean isInteractive is refused by the scene engine", () => {
  assert.equal(
    refused(v2Scene(), [{ op: "update_frame", id: "a", props: { isInteractive: "yes" } as never }]).reason,
    "invalid_interactivity",
  );
});

test("a retired document is refused by the format whatever an inline artboard would add", () => {
  const retired = { ...singlePageScene(), formatVersion: 1 } as unknown as SceneV2;
  assert.equal(
    refused(retired, [{ op: "add_frame", frame: artboard("c", HTML_A) as never }]).reason,
    "unsupported_format_version",
  );
  assert.equal(
    refused(retired, [{ op: "update_frame", id: "b", props: { html: HTML_A } }]).reason,
    "unsupported_format_version",
  );
});

test("html and nodes are mutually exclusive", () => {
  const both = { ...artboard("c", HTML_A), nodes: [] } as never;
  assert.equal(refused(v2Scene(), [{ op: "add_frame", frame: both }]).reason, "artboard_html_conflict");
  assert.equal(
    refused(v2Scene(), [
      { op: "add_node", frameId: "a", node: { id: "n1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#fff" } },
    ]).reason,
    "artboard_html_conflict",
  );
  assert.equal(
    refused(v2Scene(), [{ op: "update_frame", id: "b", props: { html: HTML_A } }]).reason,
    "artboard_html_conflict",
  );
});

test("an inline artboard keeps the html limits", () => {
  assert.equal(
    refused(v2Scene(), [{ op: "add_frame", frame: artboard("empty", "", "fixed", "page-1") as never }]).reason,
    "invalid_artboard_html",
  );
  assert.equal(
    refused(v2Scene(), [
      {
        op: "add_frame",
        frame: artboard("huge", "x".repeat(SCENE_MAX_ARTBOARD_HTML_BYTES + 1), "fixed", "page-1") as never,
      },
    ]).reason,
    "artboard_html_too_large",
  );
  const megabyte = "x".repeat(SCENE_MAX_ARTBOARD_HTML_BYTES);
  const full: SceneV2 = {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "One" }],
    frames: Array.from({ length: SCENE_MAX_TOTAL_HTML_BYTES / SCENE_MAX_ARTBOARD_HTML_BYTES }, (_, index) =>
      artboard(`a${index}`, megabyte),
    ),
  } as SceneV2;
  assert.equal(
    refused(full, [{ op: "add_frame", frame: artboard("more", megabyte) as never }]).reason,
    "artboard_total_too_large",
  );
});

test("pages refuse their last page, and a retired document is refused by the format", () => {
  const emptied = apply(v2Scene(), [{ op: "remove_page", id: "page-2" }]);
  assert.deepEqual(
    emptied.scene.pages.map((page) => page.id),
    ["page-1"],
  );
  assert.equal(refused(v2Scene(), [{ op: "remove_page", id: "page-1" }]).reason, "page_not_empty");
  const single: SceneV2 = {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "One" }],
    frames: [],
  } as SceneV2;
  assert.equal(refused(single, [{ op: "remove_page", id: "page-1" }]).reason, "last_page");
  const retired = { ...singlePageScene({ frames: [] }), formatVersion: 1 } as unknown as SceneV2;
  assert.equal(refused(retired, [{ op: "remove_page", id: "page-1" }]).reason, "unsupported_format_version");
});

test("a component binds to an inline artboard through its html digest", () => {
  const scene = v2Scene({
    system: {
      tokens: [],
      components: [{ id: "card", name: "Card", entries: [{ selector: "#card", textHint: "" }] }],
    },
  } as Partial<SceneV2>);
  assert.equal(
    refused(scene, [{ op: "apply_component", frameId: "a", componentId: "card" }]).reason,
    "invalid_arguments",
  );
  const bound = apply(scene, [{ op: "apply_component", frameId: "a", componentId: "card" }], {
    htmlDigest: sceneArtboardDigest,
  });
  const frame = bound.scene.frames.find((entry) => entry.id === "a") as unknown as SceneArtboardFrame;
  assert.deepEqual(frame.overrides, {
    htmlDigest: sceneArtboardDigest(HTML_A),
    entries: [],
    componentIds: ["card"],
  });
  const unbound = apply(bound.scene, [{ op: "remove_component", frameId: "a", componentId: "card" }]);
  const cleared = unbound.scene.frames.find((entry) => entry.id === "a") as unknown as SceneArtboardFrame;
  assert.equal(cleared.overrides, undefined);
});

test("overrides on an inline artboard carry the html digest and reject a malformed one", () => {
  const entry = { key: "node:#cta", selector: "#cta", textHint: "" };
  const overrides = { htmlDigest: sceneArtboardDigest(HTML_A), entries: [entry] };
  const updated = apply(v2Scene(), [{ op: "update_frame", id: "a", props: { overrides } }]);
  const frame = updated.scene.frames.find((entry) => entry.id === "a") as SceneArtboardFrame;
  assert.deepEqual(frame.overrides, overrides);
  assert.equal(
    refused(v2Scene(), [
      { op: "update_frame", id: "a", props: { overrides: { htmlDigest: "not-a-digest", entries: [] } } },
    ]).reason,
    "invalid_html_digest",
  );
  assert.equal(
    refused(v2Scene(), [
      {
        op: "update_frame",
        id: "b",
        props: { overrides: { htmlDigest: sceneArtboardDigest(HTML_A), entries: [] } },
      },
    ]).reason,
    "invalid_override",
  );
});

test("replace_scene keeps the single format and refuses a retired replacement", () => {
  const replaced = apply(v2Scene(), [{ op: "replace_scene", scene: v2Scene({ frames: [artboard("a", HTML_B)] }) }]);
  assert.equal(replaced.formatVersion, SCENE_FORMAT_VERSION);
  const retired = { ...singlePageScene(), formatVersion: 1 } as unknown as SceneV2;
  assert.equal(refused(v2Scene(), [{ op: "replace_scene", scene: retired }]).reason, "unsupported_format_version");
  assert.equal(refused(retired, [{ op: "replace_scene", scene: v2Scene() }]).reason, "unsupported_format_version");
});

test("a v2 diff emits html and mode changes that replay to the same bytes", () => {
  const before = v2Scene();
  const after = v2Scene({ frames: [artboard("a", HTML_B, "fixed"), nodeFrame("b") as never] });
  const operations = diffSceneOperations(before, after);
  assert.equal(
    operations.some((operation) => operation.op === "update_frame" && operation.props.html === HTML_B),
    true,
  );
  const replay = apply(before, operations);
  assert.equal(canonicalScene(replay.scene), canonicalScene(after));
});

test("a node-frame batch keeps the single format", () => {
  const outcome = apply(singlePageScene(), [{ op: "update_frame", id: "b", props: { name: "Renamed" } }]);
  assert.equal(outcome.formatVersion, SCENE_FORMAT_VERSION);
  const expected = singlePageScene({ frames: [{ ...nodeFrame("b"), name: "Renamed" }] as never });
  assert.equal(canonicalScene(outcome.scene), canonicalScene(expected));
});

const STYLE_BATCH = [
  { kind: "patch", nodeId: "0/0/0", ops: [{ kind: "inline-style", name: "color", value: "#111111" }] },
] as const;

test("edit_artboard stores the bytes the editor produces for the same element batch", () => {
  const digest = sceneArtboardDigest(HTML_A);
  const viaScene = apply(v2Scene(), [{ op: "edit_artboard", frameId: "a", htmlDigest: digest, ops: [...STYLE_BATCH] }]);
  const viaEditor = editArtboardHtml({
    html: HTML_A,
    expectedHtmlDigest: digest,
    ops: [...STYLE_BATCH],
    maxBytes: SCENE_MAX_ARTBOARD_HTML_BYTES,
  });
  assert.equal(viaEditor.ok, true);
  if (!viaEditor.ok) throw new Error("unreachable");
  const frame = viaScene.scene.frames.find((entry) => entry.id === "a") as SceneArtboardFrame;
  assert.equal(frame.html, viaEditor.html);
  assert.equal(sceneArtboardOf(viaScene.scene, "a")?.sha256, viaEditor.htmlDigest);
  assert.deepEqual(
    viaScene.boxes,
    [],
    "an artboard answers no element box: a box belongs to the browser that laid the document out",
  );
});

test("an element batch that changes no byte leaves the stored html untouched", () => {
  const outcome = apply(v2Scene(), [
    {
      op: "edit_artboard",
      frameId: "a",
      htmlDigest: sceneArtboardDigest(HTML_A),
      ops: [{ kind: "tag", nodeId: "0/0/0", tag: "h1" }],
    },
  ]);
  const frame = outcome.scene.frames.find((entry) => entry.id === "a") as SceneArtboardFrame;
  assert.equal(frame.html, HTML_A);
  assert.deepEqual(outcome.boxes, [], "a batch that touched nothing reports no box");
});

test("a stale artboard digest is refused with the digest to reconcile against", () => {
  const outcome = refused(v2Scene(), [
    { op: "edit_artboard", frameId: "a", htmlDigest: "0".repeat(64), ops: [{ kind: "remove", nodeId: "0/0/0" }] },
  ]);
  assert.equal(outcome.reason, "stale_artboard");
  assert.equal(outcome.detail.currentHtmlDigest, sceneArtboardDigest(HTML_A));
});

test("a digest that is not a sha256 is refused as an invalid digest", () => {
  const outcome = refused(v2Scene(), [
    { op: "edit_artboard", frameId: "a", htmlDigest: "abc", ops: [{ kind: "remove", nodeId: "0/0/0" }] },
  ]);
  assert.equal(outcome.reason, "invalid_html_digest");
});

test("a failing element operation is refused with its own reason, index and node", () => {
  const outcome = refused(v2Scene(), [
    {
      op: "edit_artboard",
      frameId: "a",
      htmlDigest: sceneArtboardDigest(HTML_A),
      ops: [{ kind: "remove", nodeId: "0" }],
    },
  ]);
  assert.equal(outcome.reason, "invalid_artboard_operation");
  assert.deepEqual(outcome.detail.artboard, { index: 0, kind: "remove", nodeId: "0", reason: "guarded" });
});

test("edit_artboard refuses a frame with nodes and an artboard whose html travels in a revision", () => {
  const ops = [{ kind: "tag", nodeId: "0/0/0", tag: "p" }] as const;
  assert.equal(
    refused(v2Scene(), [{ op: "edit_artboard", frameId: "b", htmlDigest: sceneArtboardDigest(HTML_A), ops: [...ops] }])
      .reason,
    "artboard_html_conflict",
  );
  const sourced = {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "One" }],
    frames: [
      {
        id: "a",
        name: "Sourced",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        page: "page-1",
        source: {
          artifactId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
          revisionId: "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70",
          mode: "fixed",
        },
      },
    ],
  } as unknown as SceneV2;
  assert.equal(
    refused(sourced, [{ op: "edit_artboard", frameId: "a", htmlDigest: sceneArtboardDigest(HTML_A), ops: [...ops] }])
      .reason,
    "unsupported_artboard_source",
  );
});

test("a locked artboard refuses a change and accepts a batch that changes nothing", () => {
  const locked = v2Scene({ frames: [{ ...artboard("a", HTML_A, "fluid"), locked: true }, nodeFrame("b")] as never });
  const change = refused(locked, [
    { op: "edit_artboard", frameId: "a", htmlDigest: sceneArtboardDigest(HTML_A), ops: [...STYLE_BATCH] },
  ]);
  assert.equal(change.reason, "frame_locked");
  assert.equal(change.opIndex, 0, "the refusal names the operation that would have changed the locked artboard");
  assert.equal(
    apply(locked, [
      {
        op: "edit_artboard",
        frameId: "a",
        htmlDigest: sceneArtboardDigest(HTML_A),
        ops: [{ kind: "tag", nodeId: "0/0/0", tag: "h1" }],
      },
    ]).scene.frames.length,
    2,
    "an unchanged batch is not a change to the locked artboard",
  );
});

test("a refused batch never mutates the scene it was given", () => {
  const scene = v2Scene();
  const result = applySceneOperations(scene, [
    { op: "edit_artboard", frameId: "a", htmlDigest: sceneArtboardDigest(HTML_A), ops: [...STYLE_BATCH] },
    { op: "remove_frame", id: "missing" },
  ]);
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("unreachable");
  assert.equal(result.opIndex, 1);
  assert.equal(sceneArtboardOf(scene, "a")?.html, HTML_A, "the caller's scene is untouched");
});
