import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import type { SceneFrame } from "@artiflow/domain/scene";
import { releaseInteriorChannel } from "../apps/dashboard/src/canvas/interior-retention.ts";
import { pickBodyOf } from "./helpers/artboard-pick.ts";

await import("./helpers/register-hook-runtime.ts");

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly unmount?: () => void;
  readonly value: unknown;
};

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };
const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);
const canvasModule = async <T>(file: string): Promise<T> => (await import(new URL(file, CANVAS).href)) as T;

type BridgePost = {
  readonly type: string;
  readonly requestId: string;
  readonly request?: unknown;
  readonly command?: unknown;
};

type Step = {
  readonly frameId: string;
  readonly undo: () => Promise<boolean | "conflict">;
  readonly redo: () => Promise<boolean | "conflict">;
};

type Writes = {
  readonly status: string;
  readonly code: string | null;
  readonly notice: string | null;
  readonly enqueue: (
    ops: readonly unknown[],
    fallback?: readonly unknown[] | null,
    frameId?: string,
    name?: string,
    options?: Record<string, unknown>,
  ) => {
    readonly settled: Promise<boolean>;
    readonly outcome?: Promise<string>;
    readonly digest?: Promise<string | null>;
  };
  readonly bindPick: (frameId: string, htmlSha256: string | null, html?: string | null) => void;
  readonly waitForFrame: (frameId: string) => Promise<boolean>;
  readonly retry: () => Promise<void>;
  readonly discardFailed: () => { readonly ops: readonly unknown[]; readonly frameId: string } | null;
  readonly forgetLineage?: (frameId: string) => void;
};

type Session = {
  readonly interiorChannel: { current: unknown };
  readonly interiorWriteRefusal: {
    readonly frameId: string;
    readonly nodeId: string;
    readonly targetName: string;
    readonly property: string;
    readonly label: string;
    readonly savedText: string;
    readonly savedInline: string;
    readonly reason: string;
    readonly stage: "bridge" | "server";
    readonly attempted?: unknown;
  } | null;
  readonly interiorSelection: { readonly frameId: string; readonly hit: { readonly id: string } } | null;
  readonly interiorEditNotice: unknown;
  readonly interiorSnapshot: unknown;
  readonly requestInteriorSnapshot: () => void;
  readonly requestInteriorPatch: (
    target: { frameId: string; nodeId: string; name: string },
    ops: readonly unknown[],
    meta?: Record<string, unknown>,
  ) => void;
  readonly requestInteriorHit: (kind: "select", point: { x: number; y: number }) => string | null;
  readonly forgetInteriorElement: (frameId: string, nodeId: string) => void;
  readonly onInteriorReply: (reply: unknown) => void;
  readonly beginTextEdit: (hit: unknown) => void;
  readonly stopInteriorText: () => void;
  readonly retryInteriorWrite: () => Promise<void>;
  readonly useSavedInteriorValue: () => void;
};

type View = { readonly writes: Writes; readonly interior: Session };

const { useInteriorWrites } = await canvasModule<{ useInteriorWrites: (input: unknown) => Writes }>(
  "hooks/useInteriorWrites.ts",
);
const { useInteriorSession } = await canvasModule<{ useInteriorSession: (input: unknown) => Session }>(
  "hooks/useInteriorSession.ts",
);

const HTML = '<!doctype html><html><body><main><p class="lead">Text</p></main></body></html>';
const COLOURED =
  '<!doctype html><html><body><main><p class="lead"><span style="color:#ff0000">Text</span></p></main></body></html>';
const ARTIFACT = "artifact-inspector-1";
const BOARD = "board";
const PARAGRAPH = "0/0/0/0";
const OTHER = "0/0/0/1";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  canvasHookRuntime.unmount?.();
  releaseInteriorChannel(ARTIFACT);
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const board = (html: string): SceneFrame =>
  ({
    id: BOARD,
    name: "Board",
    x: 0,
    y: 0,
    w: 390,
    h: 320,
    html,
    mode: "fixed",
    page: "page-1",
  }) as unknown as SceneFrame;

const snapshotOf = (inline: string, digest: string) => ({
  digest,
  root: {
    id: "0",
    tag: "html",
    role: "container",
    box: { x: 0, y: 0, width: 390, height: 320 },
    text: "",
    styles: {},
    inline: "",
    children: [
      {
        id: "0/0",
        tag: "body",
        role: "container",
        box: { x: 0, y: 0, width: 390, height: 320 },
        text: "",
        styles: {},
        inline: "",
        children: [
          {
            id: "0/0/0",
            tag: "main",
            role: "container",
            box: { x: 0, y: 0, width: 390, height: 320 },
            text: "",
            styles: {},
            inline: "",
            children: [
              {
                id: PARAGRAPH,
                tag: "p",
                role: "column",
                box: { x: 0, y: 0, width: 100, height: 20 },
                text: "Text",
                styles: { opacity: "1", width: "100px", color: "#111111" },
                inline,
                children: [],
              },
              {
                id: OTHER,
                tag: "div",
                role: "column",
                box: { x: 0, y: 24, width: 100, height: 20 },
                text: "",
                styles: { opacity: "1" },
                inline: "",
                children: [],
              },
            ],
          },
        ],
      },
    ],
  },
  nodes: 5,
  depth: 5,
  bytes: 128,
  truncated: false,
  truncation: [],
});

const bridgeChannelOf = (posts: BridgePost[]) =>
  ({
    hitTest: (requestId: string) => posts.push({ type: "hit-test", requestId }),
    snapshot: (requestId: string) => posts.push({ type: "snapshot", requestId }),
    patch: (requestId: string, request: unknown) => posts.push({ type: "patch", requestId, request }),
    move: (requestId: string, request: unknown) => posts.push({ type: "move", requestId, request }),
    editText: (requestId: string, command: unknown) => posts.push({ type: "edit-text", requestId, command }),
    format: (requestId: string, command: unknown) => posts.push({ type: "format", requestId, command }),
    insert: (requestId: string) => posts.push({ type: "insert", requestId }),
    structure: (requestId: string) => posts.push({ type: "structure", requestId }),
    focus: () => undefined,
  }) as never;

const mount = (
  options: {
    readonly html?: string;
    readonly refusePut?: (body: Record<string, unknown>) => boolean;
    readonly conflictPut?: (body: Record<string, unknown>) => boolean;
    readonly beforePut?: Promise<void>;
    readonly onUseSavedConflict?: () => void;
  } = {},
) => {
  const stored = { html: options.html ?? HTML, seq: 0 };
  const puts: Record<string, unknown>[] = [];
  const posts: BridgePost[] = [];
  let refuse = options.refusePut ?? (() => false);
  let putsSeen = 0;
  globalThis.fetch = async (_url, init) => {
    if ((init?.method ?? "GET") === "GET")
      return json({ seq: stored.seq, htmlDigest: sceneArtboardDigest(stored.html), opApplied: false });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    puts.push(body);
    putsSeen += 1;
    if (options.beforePut !== undefined) await options.beforePut;
    if (options.conflictPut?.(body) === true)
      return json(
        { error: "stale_artboard", currentSeq: stored.seq, currentHtmlDigest: sceneArtboardDigest(stored.html) },
        409,
      );
    if (refuse(body)) return json({ error: "edit_rejected", reason: "invalid-edit" }, 409);
    const applied = editArtboardHtml({
      html: stored.html,
      expectedHtmlDigest: String(body.htmlDigest),
      ops: body.ops as never,
      maxBytes: 1_048_576,
    });
    if (!applied.ok) return json(applied.refusal, 409);
    if (!applied.changed) {
      const unchanged = { seq: stored.seq, htmlDigest: applied.htmlDigest, applied: 0 };
      return json(unchanged);
    }
    stored.html = applied.html;
    stored.seq += 1;
    return json({ seq: stored.seq, htmlDigest: applied.htmlDigest, applied: applied.applied });
  };
  const state = {
    seq: 0,
    status: "saved",
    dirty: false,
    publish: "published",
    publishFailure: null,
    revisionId: "r1",
    headSeq: 0,
    publishedSeq: 0,
  };
  const session = {
    current: {
      state,
      hold: () => undefined,
      release: () => undefined,
      flush: async () => undefined,
      retryNow: async () => undefined,
      adoptSeq: (seq: number) => {
        state.seq = Math.max(state.seq, seq);
      },
    },
  };
  const steps: Step[] = [];
  const frame = board(stored.html);
  const props = { artifactId: ARTIFACT, frame, session, steps };
  const Harness = (given: typeof props) => {
    const writes = useInteriorWrites({ artifactId: given.artifactId, frame: given.frame, session: given.session });
    const historyQueue = {
      enqueue: (
        ops: readonly unknown[],
        fallback: readonly unknown[] | null,
        frameId?: string,
        name?: string,
        enqueueOptions?: Record<string, unknown>,
      ) => writes.enqueue(ops, fallback, frameId, name, enqueueOptions),
      waitForFrame: (frameId: string) => writes.waitForFrame(frameId),
      forgetLineage: (frameId: string) => writes.forgetLineage?.(frameId),
    };
    const interior = useInteriorSession({
      interiorKey: `${given.frame.id}:${String(given.frame.html)}`,
      frame: given.frame,
      artboardView: { frameId: given.frame.id, pageId: "page-1" },
      interaction: null,
      writesSettled: true,
      onInteriorOp: writes.enqueue,
      recordInteriorStep: (step: Step) => given.steps.push(step),
      canEditFrame: () => true,
      historyQueue,
      onRetryWrite: () => writes.retry(),
      onDiscardFailedWrite: () => writes.discardFailed(),
      ...(options.onUseSavedConflict === undefined ? {} : { onUseSavedConflict: options.onUseSavedConflict }),
    });
    return { writes, interior };
  };
  canvasHookRuntime.mount(Harness as never, props);
  const view = () => canvasHookRuntime.value as View;
  view().interior.interiorChannel.current = bridgeChannelOf(posts);
  const pick = pickBodyOf({ frameId: BOARD, html: stored.html });
  view().writes.bindPick(BOARD, pick.htmlSha256, pick.html);
  const read = (inline = "", digest = "1".repeat(16)) => {
    const before = posts.length;
    view().interior.requestInteriorSnapshot();
    const post = posts.slice(before).find((entry) => entry.type === "snapshot");
    assert.ok(post !== undefined, "the snapshot was requested");
    view().interior.onInteriorReply({
      kind: "snapshot",
      requestId: post.requestId,
      snapshot: snapshotOf(inline, digest),
    });
  };
  const target = { frameId: BOARD, nodeId: PARAGRAPH, name: "<p> in Board" };
  const patch = (ops: readonly unknown[], meta: Record<string, unknown>) => {
    const before = posts.length;
    view().interior.requestInteriorPatch(target, ops, meta);
    const post = posts.slice(before).find((entry) => entry.type === "patch");
    assert.ok(post !== undefined, "the patch reached the bridge");
    return post;
  };
  const ack = (post: BridgePost, digest: string, nodeId = PARAGRAPH) =>
    view().interior.onInteriorReply({
      kind: "patch",
      requestId: post.requestId,
      nodeId,
      digest,
      changed: true,
    });
  const latest = (type: string, after = 0): BridgePost | undefined =>
    posts
      .slice(after)
      .filter((entry) => entry.type === type)
      .at(-1);
  return {
    stored,
    puts,
    posts,
    view,
    steps,
    read,
    target,
    patch,
    ack,
    latest,
    putsSeen: () => putsSeen,
    setRefuse: (next: (body: Record<string, unknown>) => boolean) => {
      refuse = next;
    },
  };
};

const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

const opacityEdit = (value = 50, savedText = "100%") => ({
  ops: [{ kind: "inline-style", name: "opacity", value: String(value / 100) }],
  meta: { property: "opacity", label: "Opacity", savedText, savedInline: "", attempted: value },
});

test("a bridge refusal keeps the attempted value, records no step and Try again sends the patch again", async () => {
  const run = mount();
  run.read();
  const first = run.patch(opacityEdit().ops, opacityEdit().meta);
  run.view().interior.onInteriorReply({ kind: "error", requestId: first.requestId, reason: "stale" });
  const refusal = run.view().interior.interiorWriteRefusal;
  assert.ok(refusal !== null);
  assert.equal(refusal.stage, "bridge");
  assert.equal(refusal.reason, "stale");
  assert.equal(refusal.property, "opacity");
  assert.equal(refusal.savedText, "100%");
  assert.deepEqual(refusal.attempted, 50);
  assert.equal(run.steps.length, 0, "a bridge refusal leaves no history step");
  const before = run.posts.length;
  await run.view().interior.retryInteriorWrite();
  const retried = run.latest("patch", before);
  assert.ok(retried !== undefined, "Try again asks the bridge again");
  run.ack(retried, "2".repeat(16));
  await settle();
  assert.equal(run.view().interior.interiorWriteRefusal, null);
  assert.equal(run.puts.length, 1);
  assert.match(run.stored.html, /opacity: 0\.5/);
  assert.equal(run.steps.length, 1);
});

test("a server refusal offers the saved value and Try again retries through the existing queue", async () => {
  const run = mount({ refusePut: () => true });
  run.read();
  const edit = opacityEdit();
  const post = run.patch(edit.ops, edit.meta);
  run.ack(post, "2".repeat(16));
  await settle();
  const refusal = run.view().interior.interiorWriteRefusal;
  assert.ok(refusal !== null);
  assert.equal(refusal.stage, "server");
  assert.equal(refusal.savedText, "100%");
  assert.equal(run.view().writes.status, "error");
  run.setRefuse(() => false);
  await run.view().interior.retryInteriorWrite();
  await settle();
  assert.equal(run.view().interior.interiorWriteRefusal, null);
  assert.equal(run.stored.html.includes("opacity: 0.5"), true);
  assert.equal(run.puts.length, 2);
});

test("Use saved value restores the preview, clears the notice and lets the queue go on", async () => {
  const run = mount({ refusePut: (body) => JSON.stringify(body.ops).includes("opacity") });
  run.read();
  const first = opacityEdit();
  const post = run.patch(first.ops, first.meta);
  run.ack(post, "2".repeat(16));
  await settle();
  assert.equal(run.view().interior.interiorWriteRefusal?.stage, "server");
  assert.equal(run.puts.length, 1);
  const secondPost = run.patch([{ kind: "inline-style", name: "width", value: "200px" }], {
    property: "width",
    label: "W",
    savedText: "100px",
    savedInline: "opacity: 0.5",
    attempted: 200,
  });
  run.ack(secondPost, "3".repeat(16));
  await settle();
  assert.equal(run.puts.length, 1, "the failed write holds the queue");
  const before = run.posts.length;
  run.view().interior.useSavedInteriorValue();
  assert.equal(run.view().interior.interiorWriteRefusal, null);
  const preview = run.latest("patch", before);
  assert.ok(preview !== undefined, "the bridge receives a preview restore");
  const previewOps = (
    preview.request as { readonly ops?: readonly { readonly name?: string; readonly value?: string }[] }
  ).ops;
  assert.deepEqual(previewOps, [{ kind: "inline-style", name: "opacity", value: null }]);
  run.view().interior.onInteriorReply({
    kind: "patch",
    requestId: preview.requestId,
    nodeId: PARAGRAPH,
    digest: "4".repeat(16),
    changed: false,
  });
  await settle();
  assert.equal(run.view().writes.status, "saved");
  assert.equal(run.stored.html.includes("width: 200px"), true, "the next queued edit saves");
  assert.equal(run.stored.html.includes("opacity"), false, "the failed edit is not written");
  assert.equal(run.puts.length, 2);
});

test("Use saved value for a conflict asks for the server version and never restores the old value", async () => {
  let asked = 0;
  const run = mount({
    conflictPut: (body) => JSON.stringify(body.ops).includes("opacity"),
    onUseSavedConflict: () => {
      asked += 1;
    },
  });
  run.read();
  const edit = opacityEdit();
  const post = run.patch(edit.ops, edit.meta);
  run.ack(post, "2".repeat(16));
  await settle();
  const refusal = run.view().interior.interiorWriteRefusal;
  assert.ok(refusal !== null);
  assert.equal(refusal.reason, "conflict");
  assert.equal(run.view().writes.status, "conflict");
  const putsBefore = run.puts.length;
  const postsBefore = run.posts.length;
  run.view().interior.useSavedInteriorValue();
  assert.equal(run.view().interior.interiorWriteRefusal, null);
  assert.equal(asked, 1, "the conflict asks the screen for the server version");
  assert.equal(run.latest("patch", postsBefore), undefined, "the old value is not restored as a preview");
  await settle();
  assert.equal(run.puts.length, putsBefore, "no write is sent");
  assert.equal(run.view().writes.status, "idle");
});

test("a second edit two seconds after the first saves despite a delayed snapshot and reports no change on its own", async () => {
  const run = mount();
  run.read("", "1".repeat(16));
  const firstPost = run.patch([{ kind: "inline-style", name: "color", value: "#ff0000" }], {
    property: "color",
    label: "Color",
    savedText: "#111111",
    savedInline: "",
    attempted: { hex: "#ff0000", alpha: 100 },
  });
  run.ack(firstPost, "2".repeat(16));
  const delayed = run.posts.filter((entry) => entry.type === "snapshot").at(-1);
  assert.ok(delayed !== undefined);
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  const secondPost = run.patch([{ kind: "inline-style", name: "width", value: "200px" }], {
    property: "width",
    label: "W",
    savedText: "100px",
    savedInline: "color: #ff0000",
    attempted: 200,
  });
  const sent = secondPost.request as { readonly digest?: string };
  assert.equal(sent.digest, "2".repeat(16), "the second edit uses the digest confirmed by the first write");
  run.view().interior.onInteriorReply({
    kind: "snapshot",
    requestId: delayed.requestId,
    snapshot: snapshotOf("color: #ff0000", "2".repeat(16)),
  });
  run.ack(secondPost, "3".repeat(16));
  await settle();
  assert.equal(run.puts.length, 2);
  assert.match(run.stored.html, /color: #ff0000/);
  assert.match(run.stored.html, /width: 200px/);
  assert.equal(run.view().interior.interiorEditNotice, null);
});

test("a refusal after selecting another element restores the old element and never writes the new selection", async () => {
  const run = mount({ refusePut: () => true });
  run.read();
  const edit = opacityEdit();
  const post = run.patch(edit.ops, edit.meta);
  run.ack(post, "2".repeat(16));
  await settle();
  assert.equal(run.view().interior.interiorWriteRefusal?.stage, "server");
  const hitId = run.view().interior.requestInteriorHit("select", { x: 5, y: 30 });
  assert.ok(hitId !== null);
  run.view().interior.onInteriorReply({
    kind: "hit",
    requestId: hitId,
    hit: {
      id: OTHER,
      tag: "div",
      box: { x: 0, y: 24, width: 100, height: 20 },
      ancestors: ["0/0/0"],
    },
  });
  const before = run.posts.length;
  run.view().interior.useSavedInteriorValue();
  const preview = run.latest("patch", before);
  assert.ok(preview !== undefined);
  const request = preview.request as { readonly nodeId?: string; readonly ops?: readonly unknown[] };
  assert.equal(request.nodeId, PARAGRAPH, "the restore targets the refused element");
  assert.deepEqual(request.ops, [{ kind: "inline-style", name: "opacity", value: null }]);
  assert.equal(run.puts.length, 1, "nothing is written to the new selection");
});

test("removing the element clears its refused notice and keeps another element selected", async () => {
  const run = mount({ refusePut: () => true });
  run.read();
  const edit = opacityEdit();
  const post = run.patch(edit.ops, edit.meta);
  run.ack(post, "2".repeat(16));
  await settle();
  assert.equal(run.view().interior.interiorWriteRefusal?.stage, "server");
  const hitId = run.view().interior.requestInteriorHit("select", { x: 5, y: 30 });
  assert.ok(hitId !== null);
  run.view().interior.onInteriorReply({
    kind: "hit",
    requestId: hitId,
    hit: {
      id: OTHER,
      tag: "div",
      box: { x: 0, y: 24, width: 100, height: 20 },
      ancestors: ["0/0/0"],
    },
  });
  run.view().interior.forgetInteriorElement(BOARD, PARAGRAPH);
  assert.equal(run.view().interior.interiorWriteRefusal, null);
  assert.equal(run.view().interior.interiorSelection?.hit.id, OTHER);
});

test("a declined save that arrives after its element was removed leaves no notice", async () => {
  let release = () => {};
  const beforePut = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = mount({ refusePut: () => true, beforePut });
  run.read();
  const edit = opacityEdit();
  const post = run.patch(edit.ops, edit.meta);
  run.ack(post, "2".repeat(16));
  for (let tries = 0; tries < 100 && run.puts.length === 0; tries += 1) await settle(5);
  assert.equal(run.puts.length, 1, "the write is in flight");
  run.view().interior.forgetInteriorElement(BOARD, PARAGRAPH);
  release();
  await settle(80);
  assert.equal(run.view().interior.interiorWriteRefusal, null);
});

test("a property edit is one undo step that restores the previous inline declarations through the queue", async () => {
  const run = mount({ html: HTML.replace('<p class="lead">', '<p class="lead" style="color: #111111">') });
  run.read("color: #111111", "1".repeat(16));
  const post = run.patch([{ kind: "inline-style", name: "color", value: "#ff0000" }], {
    property: "color",
    label: "Color",
    savedText: "#111111",
    savedInline: "color: #111111",
    attempted: { hex: "#ff0000", alpha: 100 },
  });
  run.ack(post, "2".repeat(16));
  await settle();
  assert.equal(run.steps.length, 1);
  assert.match(run.stored.html, /color: #ff0000/);
  const undo = await run.steps[0]?.undo();
  assert.equal(undo, true);
  assert.match(run.stored.html, /color: #111111/);
  const redo = await run.steps[0]?.redo();
  assert.equal(redo, true);
  assert.match(run.stored.html, /color: #ff0000/);
});

test("quick edits keep the first saved value and update it after one succeeds", async () => {
  const run = mount({ refusePut: (body) => JSON.stringify(body.ops).includes("0.7") });
  run.read();
  const first = opacityEdit(50, "100%");
  const firstPost = run.patch(first.ops, first.meta);
  run.view().interior.requestInteriorPatch(run.target, [{ kind: "inline-style", name: "opacity", value: "0.7" }], {
    property: "opacity",
    label: "Opacity",
    savedText: "100%",
    savedInline: "",
    attempted: 70,
  });
  const beforeSecond = run.posts.length;
  run.ack(firstPost, "2".repeat(16));
  await settle(10);
  const secondPost = run.latest("patch", beforeSecond);
  assert.ok(secondPost !== undefined);
  run.ack(secondPost, "3".repeat(16));
  await settle();
  const refusal = run.view().interior.interiorWriteRefusal;
  assert.ok(refusal !== null, "the second write was refused");
  assert.equal(refusal.savedText, "50%", "the saved value is the one that succeeded");
  assert.equal(refusal.savedInline, "opacity: 0.5");
  assert.equal(run.stored.html.includes("opacity: 0.5"), true);
  assert.equal(run.stored.html.includes("0.7"), false);
});

test("quick property edits undo in order through the queue", async () => {
  const run = mount();
  run.read();
  const first = opacityEdit(50, "100%");
  const firstPost = run.patch(first.ops, first.meta);
  run.view().interior.requestInteriorPatch(run.target, [{ kind: "inline-style", name: "opacity", value: "0.7" }], {
    property: "opacity",
    label: "Opacity",
    savedText: "50%",
    savedInline: "opacity: 0.5",
    attempted: 70,
  });
  const beforeSecond = run.posts.length;
  run.ack(firstPost, "2".repeat(16));
  await settle(10);
  const secondPost = run.latest("patch", beforeSecond);
  assert.ok(secondPost !== undefined);
  run.ack(secondPost, "3".repeat(16));
  await settle();
  assert.equal(run.steps.length, 2, "each committed edit is its own step");
  assert.match(run.stored.html, /opacity: 0\.7/);
  assert.equal(await run.steps[1]?.undo(), true);
  assert.match(run.stored.html, /opacity: 0\.5/);
  assert.equal(run.stored.html.includes("0.7"), false);
  assert.equal(await run.steps[0]?.undo(), true);
  assert.equal(run.stored.html.includes("opacity"), false);
});

test("a finished canvas text edit keeps its formatting as one undo step", async () => {
  const run = mount();
  run.read();
  const before = run.posts.length;
  run.view().interior.beginTextEdit({
    id: PARAGRAPH,
    tag: "p",
    ancestors: ["0/0/0"],
    box: { x: 0, y: 0, width: 100, height: 20 },
  });
  const opened = run.latest("edit-text", before);
  assert.ok(opened !== undefined);
  const state = (html: string, editing: boolean, text: string, editingHtml: string) => ({
    editing,
    id: PARAGRAPH,
    tag: "p",
    block: "paragraph",
    marks: [],
    align: "left",
    list: null,
    color: editing ? "" : "#111111",
    href: "",
    text,
    html,
    htmlOmitted: false,
    range: { collapsed: true, start: 0, end: 0 },
    editingHtml,
  });
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId: opened.requestId,
    state: state("Text", true, "Text", "Text"),
  });
  run.view().interior.onInteriorReply({
    kind: "text-state",
    requestId: opened.requestId,
    state: state('<span style="color:#ff0000">Text</span>', false, "Text", ""),
  });
  await settle();
  assert.equal(run.steps.length, 1, "one step per finished text edit");
  assert.match(run.stored.html, /color:#ff0000/);
  const undo = await run.steps[0]?.undo();
  assert.equal(undo, true);
  assert.equal(run.stored.html, HTML);
  const redo = await run.steps[0]?.redo();
  assert.equal(redo, true);
  assert.equal(run.stored.html, COLOURED);
});
