import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import type { SceneFrame } from "@artiflow/domain/scene";
import { interiorChannel, releaseInteriorChannel } from "../apps/dashboard/src/canvas/interior-retention.ts";
import { pickBodyOf } from "./helpers/artboard-pick.ts";

await import("./helpers/register-hook-runtime.ts");

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;

const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };

const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);

const canvasModule = async <T>(file: string): Promise<T> => (await import(new URL(file, CANVAS).href)) as T;

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly value: unknown;
};

type BridgePost = { readonly type: string; readonly requestId: string };

type WrittenFrame = {
  readonly enqueue: (ops: readonly unknown[]) => void;
  readonly bindPick: (frameId: string, htmlSha256: string | null, html?: string | null) => void;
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
  readonly pendingTextStopFrames: readonly string[];
  readonly clearInteriorSelection: () => void;
  readonly requestInteriorSnapshot: () => void;
  readonly requestInteriorPatch: (
    target: { frameId: string; nodeId: string; name: string },
    ops: readonly unknown[],
  ) => void;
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
  const pick = pickBodyOf({ frameId: "board", html });
  view().writes.bindPick("board", pick.htmlSha256, pick.html);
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

const twoBoards = () => {
  const frames: Record<string, SceneFrame> = {
    "board-a": { ...board(DOCUMENT), id: "board-a", name: "Board A" } as SceneFrame,
    "board-b": { ...board(DOCUMENT), id: "board-b", name: "Board B" } as SceneFrame,
  };
  const stored: Record<string, { html: string; seq: number }> = {
    "board-a": { html: DOCUMENT, seq: 0 },
    "board-b": { html: DOCUMENT, seq: 0 },
  };
  const puts: Put[] = [];
  const posts: BridgePost[] = [];
  globalThis.fetch = async (url, init) => {
    const frameId = /\/frames\/([^/]+)\/html/.exec(String(url))?.[1] ?? "";
    const state = stored[frameId];
    if (state === undefined) return json({ error: "not_found" }, 404);
    if ((init?.method ?? "GET") === "GET")
      return json({ seq: state.seq, htmlDigest: sceneArtboardDigest(state.html), opApplied: false });
    const body = JSON.parse(String(init?.body)) as Put["body"];
    const applied = editArtboardHtml({
      html: state.html,
      expectedHtmlDigest: body.htmlDigest,
      ops: body.ops,
      maxBytes: 1_048_576,
    });
    if (!applied.ok) {
      puts.push({ url: String(url), body, response: applied.refusal });
      return json(applied.refusal, 409);
    }
    if (!applied.changed) {
      const unchanged = { seq: state.seq, htmlDigest: applied.htmlDigest, applied: 0 };
      puts.push({ url: String(url), body, response: unchanged });
      return json(unchanged);
    }
    state.html = applied.html;
    state.seq += 1;
    const written = { seq: state.seq, htmlDigest: applied.htmlDigest, applied: applied.applied };
    puts.push({ url: String(url), body, response: written });
    return json(written);
  };
  const active = { frame: frames["board-a"] as SceneFrame };
  const ref = (value: unknown) => ({ current: value });
  const props = {
    artifactId: ARTIFACT,
    frames,
    active,
    session: sessionOf(),
    drag: ref(null),
    frameDrag: ref(null),
    panDrag: ref(null),
    spaceHeld: ref(false),
    frameDragged: ref(false),
    nodeDragged: ref(false),
  };
  const Harness = (given: typeof props) => {
    const frame = given.active.frame;
    const writes = useInteriorWrites({
      artifactId: given.artifactId,
      frame,
      session: given.session,
      frameOf: (id: string) => given.frames[id] ?? null,
    });
    const interior = useInteriorSession({
      interiorKey: `${frame.id}:${String(frame.html).length}`,
      frame,
      artboardView: { frameId: frame.id, pageId: "page-1" },
      interaction: null,
      writesSettled: true,
      onInteriorOp: writes.enqueue,
    });
    return { writes, interior };
  };
  const mount = () => {
    canvasHookRuntime.mount(Harness, props);
    const view = () => canvasHookRuntime.value as { writes: WrittenFrame; interior: Session };
    view().interior.interiorChannel.current = bridgeChannelOf(posts);
    const pickA = pickBodyOf({ frameId: "board-a", html: DOCUMENT });
    const pickB = pickBodyOf({ frameId: "board-b", html: DOCUMENT });
    view().writes.bindPick("board-a", pickA.htmlSha256, pickA.html);
    view().writes.bindPick("board-b", pickB.htmlSha256, pickB.html);
    return {
      stored,
      puts,
      posts,
      view,
      switchTo: (id: string) => {
        active.frame = frames[id] as SceneFrame;
        canvasHookRuntime.render();
        view().interior.interiorChannel.current = bridgeChannelOf(posts);
      },
      hitOf: (id: string) => ({ id, tag: TAG, box: { x: 0, y: 0, w: 100, h: 20 }, role: "text" }),
    };
  };
  return { mount, frames };
};

test("a delayed text stop still saves to the artboard it started on after selecting another", async () => {
  const run = twoBoards().mount();
  run.view().interior.beginTextEdit(run.hitOf(PARAGRAPH));
  const requestId = run.view().interior.interiorTextRef.current?.requestId ?? "";
  assert.notEqual(requestId, "");
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId,
    state: textStateOf(PLAIN_TEXT, true),
  });
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId,
    state: textStateOf(COLOURED_TEXT, true),
  });
  run.view().interior.stopInteriorText();
  assert.deepEqual(
    run.view().interior.pendingTextStopFrames ?? [],
    ["board-a"],
    "the pending stop keeps its origin bound for the stage channel",
  );
  run.switchTo("board-b");
  assert.deepEqual(run.view().interior.pendingTextStopFrames ?? [], ["board-a"]);
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId,
    state: textStateOf(COLOURED_TEXT, false),
  });
  await settle();

  assert.equal(run.puts.length, 1, "the delayed close writes once");
  assert.match(run.puts[0]?.url ?? "", /\/frames\/board-a\/html$/);
  assert.equal(
    run.puts.some((entry) => entry.url.includes("/frames/board-b/")),
    false,
    "the switched artboard receives no write",
  );
  assert.equal(run.stored["board-a"]?.html, COLOURED_DOCUMENT, "reopening board A would show the saved text");
  assert.equal(run.stored["board-b"]?.html, DOCUMENT, "board B keeps its own content");
  assert.deepEqual(run.view().interior.pendingTextStopFrames ?? [], []);
});

test("entering Interact on another artboard still saves the delayed text stop to the first", async () => {
  const run = twoBoards().mount();
  run.view().interior.beginTextEdit(run.hitOf(PARAGRAPH));
  const requestId = run.view().interior.interiorTextRef.current?.requestId ?? "";
  assert.notEqual(requestId, "");
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId,
    state: textStateOf(PLAIN_TEXT, true),
  });
  run.view().interior.clearInteriorSelection();
  run.view().interior.stopInteriorText();
  run.switchTo("board-b");
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId,
    state: textStateOf(COLOURED_TEXT, false),
  });
  await settle();

  assert.equal(run.puts.length, 1, "the Interact transition writes the stopped edit once");
  assert.match(run.puts[0]?.url ?? "", /\/frames\/board-a\/html$/);
  assert.equal(
    run.puts.some((entry) => entry.url.includes("/frames/board-b/")),
    false,
  );
  assert.equal(run.stored["board-a"]?.html, COLOURED_DOCUMENT);
  assert.equal(run.stored["board-b"]?.html, DOCUMENT);
});

test("a delayed text stop from the first artboard saves while a second artboard starts its own edit", async () => {
  const run = twoBoards().mount();
  run.view().interior.beginTextEdit(run.hitOf(PARAGRAPH));
  const requestIdA = run.view().interior.interiorTextRef.current?.requestId ?? "";
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId: requestIdA,
    state: textStateOf(PLAIN_TEXT, true),
  });
  run.view().interior.stopInteriorText();
  run.switchTo("board-b");
  run.view().interior.beginTextEdit(run.hitOf(PARAGRAPH));
  const requestIdB = run.view().interior.interiorTextRef.current?.requestId ?? "";
  assert.notEqual(requestIdB, "");
  assert.notEqual(requestIdB, requestIdA);
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId: requestIdB,
    state: textStateOf(PLAIN_TEXT, true),
  });
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId: requestIdA,
    state: textStateOf(COLOURED_TEXT, false),
  });
  await settle();

  assert.equal(run.puts.length, 1, "only board A is written by its delayed close");
  assert.match(run.puts[0]?.url ?? "", /\/frames\/board-a\/html$/);
  assert.equal(run.stored["board-a"]?.html, COLOURED_DOCUMENT);
  assert.equal(run.stored["board-b"]?.html, DOCUMENT, "board B keeps its own content");
  assert.equal(
    run.view().interior.interiorTextRef.current?.requestId,
    requestIdB,
    "the second artboard's edit is not closed or cleared by the first artboard's reply",
  );
});

test("an interior element patch still queues and writes", async () => {
  const run = mounted();
  run.view().interior.requestInteriorSnapshot();
  const read = [...run.posts].reverse().find((entry) => entry.type === "snapshot");
  run.view().interior.onInteriorReply({
    kind: "snapshot",
    requestId: read?.requestId,
    snapshot: { digest: "a".repeat(16), root: { id: "0", children: [] } },
  });
  run
    .view()
    .interior.requestInteriorPatch({ frameId: "board", nodeId: PARAGRAPH, name: "<p>" }, [
      { kind: "inline-style", name: "color", value: "#0000ff" },
    ]);
  const tracked = [...run.posts].reverse().find((entry) => entry.type === "patch");
  assert.ok(tracked !== undefined, "the element patch reached the bridge");
  run.view().interior.onInteriorReply({
    kind: "patch",
    requestId: tracked.requestId,
    nodeId: PARAGRAPH,
    digest: "b".repeat(16),
    changed: true,
  });
  await settle();

  assert.equal(run.puts.length, 1, "the inline style reached the server");
  assert.equal(run.stored.html.includes("color: #0000ff"), true, run.stored.html);
});
