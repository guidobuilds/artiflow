import assert from "node:assert/strict";
import { register } from "node:module";
import { afterEach, test } from "node:test";

import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import type { SceneFrame } from "@artiflow/domain/scene";
import { interiorChannel, releaseInteriorChannel } from "../apps/dashboard/src/canvas/interior-retention.ts";

register("./helpers/canvas-hook-loader.mjs", import.meta.url);

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;

const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };

const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);

const canvasModule = async <T>(file: string): Promise<T> => (await import(new URL(file, CANVAS).href)) as T;

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly value: unknown;
};

type BridgePost = { readonly type: string; readonly requestId: string };

type WrittenFrame = {
  readonly enqueue: (ops: readonly unknown[]) => void;
  readonly bindPick: (frameId: string, htmlSha256: string | null) => void;
  readonly status: string;
  readonly notice: string | null;
};

type InteriorTextEdit = { readonly requestId: string };

type Session = {
  readonly interiorChannel: { current: unknown };
  readonly interiorSnapshotRef: { current: unknown };
  readonly interiorTextRef: { current: InteriorTextEdit | null };
  readonly beginTextEdit: (hit: unknown) => void;
  readonly onInteriorReply: (reply: unknown) => void;
  readonly stopInteriorText: () => void;
  readonly requestInteriorPatch: (nodeId: string, ops: readonly unknown[]) => void;
};

type TextToolbar = { readonly stopTextEdit: () => void; readonly applyTextFormat: (format: unknown) => void };

type View = { readonly writes: WrittenFrame; readonly interior: Session; readonly pointer: TextToolbar };

const { useInteriorWrites } = await canvasModule<{ useInteriorWrites: (input: unknown) => WrittenFrame }>(
  "hooks/useInteriorWrites.ts",
);
const { useInteriorSession } = await canvasModule<{ useInteriorSession: (input: unknown) => Session }>(
  "hooks/useInteriorSession.ts",
);
const { useInteriorPointer } = await canvasModule<{ useInteriorPointer: (input: unknown) => TextToolbar }>(
  "hooks/useInteriorPointer.ts",
);

const DOCUMENT = '<!doctype html><html><body><main><p class="lead">Before</p></main></body></html>';
const PLAIN_TEXT = "Before";
const COLOURED_TEXT = '<span style="color:#ff0000">Before</span>';
const COLOURED_DOCUMENT = DOCUMENT.replace(PLAIN_TEXT, COLOURED_TEXT);
const PARAGRAPH = "0/0/0/0";
const TAG = "p";
const ARTIFACT = "artifact-close-1";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  releaseInteriorChannel(ARTIFACT);
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const board = (html: string = DOCUMENT): SceneFrame =>
  ({
    id: "board",
    name: "Board",
    x: 0,
    y: 0,
    w: 390,
    h: 320,
    html,
    mode: "fixed",
    page: "page-1",
  }) as unknown as SceneFrame;

const textStateOf = (html: string, editing: boolean) => ({
  editing,
  id: PARAGRAPH,
  tag: TAG,
  block: "paragraph",
  marks: [],
  align: "left",
  list: null,
  color: editing ? "" : "#ff0000",
  href: "",
  text: PLAIN_TEXT,
  html,
  htmlOmitted: false,
  range: { collapsed: true, start: 0, end: 0 },
});

type Put = {
  readonly url: string;
  readonly body: { ops: unknown[]; htmlDigest: string; expectedSeq: number };
  readonly response: unknown;
};

const sessionOf = () => {
  const state = { seq: 0, status: "editing", dirty: false, publish: "idle" };
  return {
    current: {
      state,
      hold: () => undefined,
      release: () => undefined,
      flush: async () => undefined,
      adoptSeq: (next: number) => {
        state.seq = next;
      },
    },
  };
};

const bridgeChannelOf = (posts: BridgePost[]) =>
  ({
    hitTest: (requestId: string) => posts.push({ type: "hit-test", requestId }),
    snapshot: (requestId: string) => posts.push({ type: "snapshot", requestId }),
    patch: (requestId: string) => posts.push({ type: "patch", requestId }),
    patchAppearance: (requestId: string) => posts.push({ type: "patch-appearance", requestId }),
    move: (requestId: string) => posts.push({ type: "move", requestId }),
    editText: (requestId: string) => posts.push({ type: "edit-text", requestId }),
    format: (requestId: string) => posts.push({ type: "format", requestId }),
    insert: (requestId: string) => posts.push({ type: "insert", requestId }),
    structure: (requestId: string) => posts.push({ type: "structure", requestId }),
    focus: () => undefined,
  }) as never;

const mounted = (html: string = DOCUMENT) => {
  const stored = { html, seq: 0 };
  const puts: Put[] = [];
  const posts: BridgePost[] = [];
  globalThis.fetch = async (url, init) => {
    if ((init?.method ?? "GET") === "GET")
      return json({ seq: stored.seq, htmlDigest: sceneArtboardDigest(stored.html), opApplied: false });
    const body = JSON.parse(String(init?.body)) as Put["body"];
    const applied = editArtboardHtml({
      html: stored.html,
      expectedHtmlDigest: body.htmlDigest,
      ops: body.ops,
      maxBytes: 1_048_576,
    });
    if (!applied.ok) {
      puts.push({ url: String(url), body, response: applied.refusal });
      return json(applied.refusal, 409);
    }
    if (!applied.changed) {
      const unchanged = { seq: stored.seq, htmlDigest: applied.htmlDigest, applied: 0 };
      puts.push({ url: String(url), body, response: unchanged });
      return json(unchanged);
    }
    stored.html = applied.html;
    stored.seq += 1;
    const written = { seq: stored.seq, htmlDigest: applied.htmlDigest, applied: applied.applied };
    puts.push({ url: String(url), body, response: written });
    return json(written);
  };
  const ref = (value: unknown) => ({ current: value });
  const frame = board(html);
  const props = {
    artifactId: ARTIFACT,
    frame,
    session: sessionOf(),
    drag: ref(null),
    frameDrag: ref(null),
    panDrag: ref(null),
    spaceHeld: ref(false),
    frameDragged: ref(false),
    nodeDragged: ref(false),
  };
  const Harness = (given: typeof props) => {
    const writes = useInteriorWrites({ artifactId: given.artifactId, frame: given.frame, session: given.session });
    const interior = useInteriorSession({
      interiorKey: `${given.frame.id}:${String(given.frame.html).length}`,
      frame: given.frame,
      artboardView: { frameId: given.frame.id, pageId: "page-1" },
      interaction: null,
      writesSettled: true,
      onInteriorOp: writes.enqueue,
    });
    const pointer = useInteriorPointer({ ...given, readOnly: false, scale: 1, interior });
    return { writes, interior, pointer };
  };
  canvasHookRuntime.mount(Harness, props);
  const view = () => canvasHookRuntime.value as View;
  view().interior.interiorChannel.current = bridgeChannelOf(posts);
  view().writes.bindPick("board", sceneArtboardDigest(html));
  const hit = { id: PARAGRAPH, tag: TAG, box: { x: 0, y: 0, w: 100, h: 20 }, role: "text" };
  const report = (requestId: string, inner: string, editing: boolean) =>
    view().interior.onInteriorReply({ kind: "text-state", requestId, state: textStateOf(inner, editing) });
  const openTextEdit = (inner: string = PLAIN_TEXT) => {
    view().interior.beginTextEdit(hit);
    const requestId = view().interior.interiorTextRef.current?.requestId ?? "";
    assert.notEqual(requestId, "", "the bridge started a text edit");
    report(requestId, inner, true);
    return requestId;
  };
  const closeTextEdit = (requestId: string, inner: string) => report(requestId, inner, false);
  return { stored, puts, posts, view, openTextEdit, closeTextEdit, report };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("picking a colour and pressing the toolbar's Done leaves one queued batch and one write", async () => {
  const run = mounted();
  const requestId = run.openTextEdit();
  run.view().pointer.applyTextFormat({ kind: "colour", value: "#ff0000" });
  run.view().pointer.stopTextEdit();
  run.closeTextEdit(requestId, COLOURED_TEXT);
  await settle();

  assert.deepEqual(
    run.posts.map((entry) => entry.type),
    ["edit-text", "format", "edit-text"],
    "the toolbar asked the bridge to start and stop the edit",
  );
  assert.equal(interiorChannel(ARTIFACT).batches.length, 0, "the queued batch drained");
  assert.equal(run.puts.length, 1, "closing the edit wrote the artboard once");
  assert.deepEqual(run.puts[0]?.body.ops, [{ kind: "content", nodeId: PARAGRAPH, html: COLOURED_TEXT }]);
  assert.equal(run.stored.html, COLOURED_DOCUMENT, "the colour survived the save");
});

test("closing a text edit with the colour writes the colour", async () => {
  const run = mounted();
  const requestId = run.openTextEdit();
  run.view().interior.stopInteriorText();
  run.closeTextEdit(requestId, COLOURED_TEXT);
  await settle();

  assert.equal(run.puts.length, 1);
  assert.equal(run.stored.html, COLOURED_DOCUMENT, JSON.stringify(run.puts[0]?.response));
  assert.equal(run.view().writes.status, "saved");
});

test("closing a text edit without a change writes nothing at all", async () => {
  const run = mounted();
  const requestId = run.openTextEdit();
  run.view().pointer.stopTextEdit();
  run.closeTextEdit(requestId, PLAIN_TEXT);
  await settle();

  assert.deepEqual(run.puts, [], "a close that changed nothing sends no write");
  assert.equal(interiorChannel(ARTIFACT).batches.length, 0, "and queues no batch");
  assert.equal(run.stored.seq, 0, "and the stored scene sequence does not move");
  assert.equal(run.stored.html, DOCUMENT, "the artboard html is unchanged");
  assert.equal(run.view().writes.notice, null);
});

test("closing the editable with Escape saves the change it leaves behind", async () => {
  const run = mounted();
  const requestId = run.openTextEdit();
  run.closeTextEdit(requestId, COLOURED_TEXT);
  await settle();

  assert.equal(run.puts.length, 1, "the close the bridge starts on Escape reaches the server");
  assert.deepEqual(run.puts[0]?.body.ops, [{ kind: "content", nodeId: PARAGRAPH, html: COLOURED_TEXT }]);
  assert.equal(run.stored.html, COLOURED_DOCUMENT);
});

test("a change the bridge reported before the close still writes", async () => {
  const run = mounted();
  const requestId = run.openTextEdit();
  run.report(requestId, COLOURED_TEXT, true);
  run.view().pointer.stopTextEdit();
  run.closeTextEdit(requestId, COLOURED_TEXT);
  await settle();

  assert.equal(run.puts.length, 1, "the state the session already knew is still written");
  assert.equal(run.stored.html, COLOURED_DOCUMENT);
});

test("an interior element patch still queues and writes", async () => {
  const run = mounted();
  run.view().interior.interiorSnapshotRef.current = { digest: "a".repeat(16), root: { id: "0", children: [] } };
  run.view().interior.requestInteriorPatch(PARAGRAPH, [{ kind: "inline-style", name: "color", value: "#0000ff" }]);
  const tracked = [...run.posts].reverse().find((entry) => entry.type === "patch");
  assert.ok(tracked !== undefined, "the element patch reached the bridge");
  run.view().interior.onInteriorReply({
    kind: "patched",
    requestId: tracked.requestId,
    id: PARAGRAPH,
    inline: "color:#0000ff",
  });
  await settle();

  assert.equal(run.puts.length, 1, "the inline style reached the server");
  assert.equal(run.stored.html.includes("color: #0000ff"), true, run.stored.html);
});
