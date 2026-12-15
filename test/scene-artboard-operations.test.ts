import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SCENE_FORMAT_VERSION,
  canonicalScene,
  htmlIsComplete,
  readScene,
  validateScene,
  type Scene,
  type SceneFrame,
} from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { applySceneOperations, diffSceneOperations, type SceneOperation } from "@artiflow/domain/scene-operations";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

const HTML_ONE = "<h1>Proposal A</h1>";
const HTML_TWO = "<h1>Proposal A, second take</h1>";
const SOURCE_ARTIFACT = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const REVISION_TWO = "c1b2a3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

const accepted = (input: unknown): Scene => {
  const result = validateScene(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at ${result.path}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const rect = (id = "n1"): Record<string, unknown> => ({
  id,
  type: "rect",
  x: 0,
  y: 0,
  w: 10,
  h: 10,
  fill: "#ffffff",
});

const artboard = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "a",
  name: "Proposal A",
  x: 0,
  y: 0,
  w: 390,
  h: 640,
  html: HTML_ONE,
  mode: "fixed",
  page: FIXTURE_PAGE.id,
  ...overrides,
});

const nodeFrame = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "b",
  name: "Proposal B",
  x: 430,
  y: 0,
  w: 390,
  h: 640,
  nodes: [rect("b1")],
  page: FIXTURE_PAGE.id,
  ...overrides,
});

const scene = (): Scene =>
  accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [artboard(), nodeFrame()],
  });

const applied = (operations: SceneOperation[]): Scene => {
  const result = applySceneOperations(scene(), operations);
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at op ${result.opIndex}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value.scene;
};

const refused = (
  operations: SceneOperation[],
): { reason: string; opIndex: number; detail: Record<string, unknown> } => {
  const result = applySceneOperations(scene(), operations);
  assert.equal(result.ok, false, "the batch is refused instead of applied");
  if (result.ok) throw new Error("unreachable");
  return { reason: result.reason, opIndex: result.opIndex, detail: result.detail };
};

test("add_frame creates an inline artboard that carries its html and mode", () => {
  const next = applied([
    {
      op: "add_frame",
      frame: artboard({ id: "c", name: "Proposal C", x: 860, html: HTML_TWO, mode: "fluid" }) as unknown as SceneFrame,
    },
  ]);
  assert.equal((next.frames[2] as { html?: unknown }).html, HTML_TWO);
  assert.equal((next.frames[2] as { mode?: unknown }).mode, "fluid");
  assert.equal(
    "source" in (next.frames[2] as Record<string, unknown>),
    false,
    "the retired reference is never written",
  );
});

test("add_frame refuses an artboard that also carries loose nodes", () => {
  const outcome = refused([
    { op: "add_frame", frame: artboard({ id: "c", nodes: [rect("c1")] }) as unknown as SceneFrame },
  ]);
  assert.equal(outcome.reason, "artboard_html_conflict");
  assert.equal(outcome.opIndex, 0);
  assert.equal(outcome.detail.property, "nodes");
});

test("update_frame edits the html of one artboard and leaves the others intact", () => {
  const next = applied([{ op: "update_frame", id: "a", props: { html: HTML_TWO, mode: "fluid" } }]);
  assert.equal((next.frames[0] as { html?: unknown }).html, HTML_TWO);
  assert.equal((next.frames[0] as { mode?: unknown }).mode, "fluid");
  assert.deepEqual(next.frames[1], scene().frames[1]);
  assert.equal((next.frames[0] as { nodes?: unknown }).nodes, undefined);
});

test("update_frame refuses the retired source reference as an unsupported artboard source", () => {
  const outcome = refused([
    {
      op: "update_frame",
      id: "a",
      props: { source: { artifactId: SOURCE_ARTIFACT, revisionId: REVISION_TWO, mode: "fluid" } } as never,
    },
  ]);
  assert.equal(outcome.reason, "unsupported_artboard_source");
  assert.equal(outcome.detail.property, "source");
});

test("update_frame refuses inline html while the frame still holds nodes", () => {
  const outcome = refused([{ op: "update_frame", id: "b", props: { html: HTML_ONE } }]);
  assert.equal(outcome.reason, "artboard_html_conflict");
  assert.equal(outcome.detail.property, "nodes");
  assert.equal(outcome.detail.frameId, "b");
});

test("update_frame refuses a malformed artboard without touching the scene", () => {
  for (const html of ["", 42]) {
    const outcome = refused([{ op: "update_frame", id: "a", props: { html } as never }]);
    assert.equal(outcome.reason, "invalid_artboard_html");
  }
  assert.equal(refused([{ op: "update_frame", id: "a", props: { html: null } as never }]).reason, "malformed_scene");
  assert.equal(
    refused([{ op: "update_frame", id: "a", props: { mode: "elastic" } as never }]).reason,
    "invalid_artboard_mode",
  );
  assert.equal(canonicalScene(scene()), canonicalScene(scene()));
});

test("update_frame refuses truncated artboard html and keeps complete raw content", () => {
  for (const html of [
    "<!doctype html><html><head><style>body{",
    "<!doctype html",
    "<style>body { color: red; }",
    "<script>const value = 1;",
    "<title>Incomplete",
    "<textarea>incomplete",
    "<div><p>unclosed",
    "<!doctype html><html><body><h1>hola",
    "<!doctype html><html><body><div",
  ]) {
    const outcome = refused([{ op: "update_frame", id: "a", props: { html } as never }]);
    assert.equal(outcome.reason, "invalid_artboard_html", html);
  }
  for (const html of [
    "<!doctype html><html><head><style>body { color: red; }</style></head><body><p>Hi</p><img src=x><br></body></html>",
    '<!doctype html><style>body { background: url("a>b.png"); }</style><script>const x = 1 < 2;</script>',
    '<p style="color: red">Hi</p>',
    '<div data-x="a>b">ok</div>',
    "<h1>Hola</h1><p>Texto",
    "<!doctype html><title>x</title><h1>Hola</h1><p>Texto",
    "<ul><li>Uno<li>Dos</ul><table><tr><td>A<td>B</table><dl><dt>Term<dd>Def</dl>",
    '<!-- note --><!doctype html><html><body><svg><path d="M0 0"/></svg></body></html>',
  ]) {
    const next = applied([{ op: "update_frame", id: "a", props: { html } as never }]);
    assert.equal((next.frames[0] as { html?: unknown }).html, html);
  }
  assert.equal(canonicalScene(scene()), canonicalScene(scene()));
});

test("html completeness accepts optional end tags and rejects real truncation", () => {
  for (const html of [
    "<h1>Hola</h1><p>Texto",
    "<!doctype html><title>x</title><h1>Hola</h1><p>Texto",
    "<ul><li>Uno<li>Dos</ul>",
    "<table><thead><tr><th>A<th>B<tbody><tr><td>1<td>2</table>",
    "<select><option>Uno<option>Dos</select>",
    "<dl><dt>Term<dd>Def</dl>",
    "<p>Uno<div>Dos</div>",
    "<!doctype html><html><body><img src=x><br><p>Hi</body></html>",
  ])
    assert.equal(htmlIsComplete(html), true, html);
  for (const html of [
    "<!doctype html><html><head><style>body{",
    "<!doctype html",
    "<!-- unclosed",
    "<!doctype html><html><head><title>Incomplete",
    "<!doctype html><html><body><script>const x = 1;",
    "<div>Texto",
    "<section><span>Incomplete",
    "<p>Ok</p><div><span>truncated",
    "<",
  ])
    assert.equal(htmlIsComplete(html), false, html);
});

test("scene validation accepts stored legacy html on read and checks completeness only on write", () => {
  const legacyHtml = "<!doctype html><html><head><style>body{";
  const legacy = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [artboard({ html: legacyHtml }), nodeFrame()],
  });
  assert.equal(readScene(JSON.stringify(legacy)).ok, true);
  assert.equal(validateScene(legacy).ok, true);
  const strict = validateScene(legacy, { htmlCompleteness: true });
  assert.equal(strict.ok, false);
  if (!strict.ok) assert.equal(strict.reason, "invalid_artboard_html");

  const reopened = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [artboard({ html: "<h1>Hola</h1><p>Texto" }), nodeFrame()],
  });
  const renamed = applySceneOperations(reopened, [
    { op: "update_frame", id: "b", props: { name: "Renamed other frame" } },
  ]);
  assert.equal(renamed.ok, true);
  if (renamed.ok) assert.equal((renamed.value.scene.frames[0] as { html?: unknown }).html, "<h1>Hola</h1><p>Texto");
  const renamedLegacy = applySceneOperations(legacy, [{ op: "update_frame", id: "b", props: { name: "Other" } }]);
  assert.equal(renamedLegacy.ok, true);
  const addedOptional = applySceneOperations(legacy, [
    {
      op: "add_frame",
      frame: artboard({ id: "c", name: "Optional", html: "<h1>Hola</h1><p>Texto" }) as unknown as SceneFrame,
    },
  ]);
  assert.equal(addedOptional.ok, true);
  const addedTruncated = applySceneOperations(legacy, [
    {
      op: "add_frame",
      frame: artboard({
        id: "c",
        name: "Truncated",
        html: "<!doctype html><html><head><style>body{",
      }) as unknown as SceneFrame,
    },
  ]);
  assert.equal(addedTruncated.ok, false);
  if (!addedTruncated.ok) assert.equal(addedTruncated.reason, "invalid_artboard_html");
  const truncatedReplacement = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [artboard({ id: "a", html: "<div>Truncado" }), nodeFrame()],
  });
  const replacedTruncated = applySceneOperations(legacy, [{ op: "replace_scene", scene: truncatedReplacement }]);
  assert.equal(replacedTruncated.ok, false);
  if (!replacedTruncated.ok) assert.equal(replacedTruncated.reason, "invalid_artboard_html");
});

test("edit_artboard accepts editing legacy incomplete html and still validates complete frames", () => {
  const legacyHtml = "<!doctype html><html><body><h1>Hola</h1><p>Texto";
  const legacy = accepted({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [artboard({ id: "a", html: legacyHtml }), nodeFrame()],
  });
  const editedLegacy = applySceneOperations(legacy, [
    {
      op: "edit_artboard",
      frameId: "a",
      htmlDigest: sceneArtboardDigest(legacyHtml),
      ops: [{ kind: "patch", nodeId: "0/0/1", ops: [{ kind: "text", value: "Cambiado" }] }],
    },
  ]);
  assert.equal(editedLegacy.ok, true);
  if (editedLegacy.ok) {
    const html = (editedLegacy.value.scene.frames[0] as { html?: string } | undefined)?.html;
    assert.equal(html, "<!doctype html><html><body><h1>Hola</h1><p>Cambiado");
  }
  const updatedTruncated = applySceneOperations(legacy, [
    { op: "update_frame", id: "a", props: { html: "<div>Nuevo truncado" } },
  ]);
  assert.equal(updatedTruncated.ok, false);
  if (!updatedTruncated.ok) assert.equal(updatedTruncated.reason, "invalid_artboard_html");
  const editedComplete = applySceneOperations(scene(), [
    {
      op: "edit_artboard",
      frameId: "a",
      htmlDigest: sceneArtboardDigest(HTML_ONE),
      ops: [{ kind: "patch", nodeId: "0", ops: [{ kind: "text", value: "Nuevo" }] }],
    },
  ]);
  assert.equal(editedComplete.ok, true);
  if (editedComplete.ok)
    assert.equal((editedComplete.value.scene.frames[0] as { html?: string } | undefined)?.html, "<h1>Nuevo</h1>");
});

test("diffing an artboard html change yields one update_frame with the new html", () => {
  const before = scene();
  const after = applied([{ op: "update_frame", id: "a", props: { html: HTML_TWO } }]);
  const operations = diffSceneOperations(before, after);
  assert.deepEqual(operations, [{ op: "update_frame", id: "a", props: { html: HTML_TWO } }]);
  const replayed = applySceneOperations(before, operations);
  assert.equal(replayed.ok, true);
  if (!replayed.ok) throw new Error("unreachable");
  assert.equal(canonicalScene(replayed.value.scene), canonicalScene(after));
});

test("diffing a move keeps the artboard html out of the patch", () => {
  const before = scene();
  const after = applied([{ op: "update_frame", id: "a", props: { x: 40, y: 120 } }]);
  const operations = diffSceneOperations(before, after);
  assert.deepEqual(operations, [{ op: "update_frame", id: "a", props: { x: 40, y: 120 } }]);
  const replayed = applySceneOperations(before, operations);
  assert.equal(replayed.ok, true);
  if (!replayed.ok) throw new Error("unreachable");
  assert.deepEqual((replayed.value.scene.frames[0] as { html?: unknown }).html, HTML_ONE);
});
