import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { canonicalScene, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import { applySceneOperations, diffSceneOperations, type SceneOperation } from "@artiflow/domain/scene-operations";

import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { createSceneSaver } from "../apps/dashboard/src/canvas/scene-html-sync.ts";
import { pickBodyOf } from "./helpers/artboard-pick.ts";

await import("./helpers/register-hook-runtime.ts");

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };
const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);
const canvasModule = async <T>(file: string): Promise<T> => (await import(new URL(file, CANVAS).href)) as T;

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly unmount: () => void;
  props: unknown;
  value: unknown;
};

const { useInteriorWrites } = await canvasModule<{ useInteriorWrites: (props: unknown) => Writes }>(
  "hooks/useInteriorWrites.ts",
);
const { useInteriorSession } = await canvasModule<{ useInteriorSession: (props: unknown) => Session }>(
  "hooks/useInteriorSession.ts",
);
const { useSceneActions } = await canvasModule<{ useSceneActions: (props: unknown) => Actions }>(
  "hooks/useSceneActions.ts",
);
const { useSceneHistory } = await canvasModule<{ useSceneHistory: (props: unknown) => History }>(
  "hooks/useSceneHistory.ts",
);

type Writes = {
  readonly status: string;
  readonly notice: string | null;
  readonly failedEdit: string | null;
  readonly holdsEdits: boolean;
  readonly enqueue: (
    ops: readonly unknown[],
    fallback?: readonly unknown[] | null,
    frameId?: string,
    name?: string,
  ) => void;
  readonly bindPick: (frameId: string, htmlSha256: string | null, html?: string | null) => void;
  readonly retry: () => Promise<void>;
  readonly waitForFrame: (frameId: string) => Promise<boolean>;
};

type Session = {
  readonly interiorChannel: { current: unknown };
  readonly propertyEdits: {
    readonly hold: (field: string, save: () => void) => void;
    readonly flush: () => void;
  };
  readonly requestInteriorSnapshot: () => void;
  readonly requestInteriorPatch: (
    target: { readonly frameId: string; readonly nodeId: string; readonly name: string },
    ops: readonly unknown[],
  ) => void;
  readonly beginTextEdit: (hit: unknown) => void;
  readonly onInteriorReply: (reply: unknown) => void;
  readonly settleFrameForLock: (frameId: string) => Promise<void>;
};

type Actions = {
  readonly toggleFrameLock: (frameId?: string | null) => void;
};

type History = {
  readonly editScene: (next: Scene) => void;
  readonly undo: () => void;
  readonly redo: () => void;
};

type FlowView = {
  readonly writes: Writes;
  readonly interior: Session;
  readonly actions: Actions;
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  canvasHookRuntime.unmount();
});

let artifactCounter = 0;
const nextArtifactId = (): string => `artifact-flow-${(artifactCounter += 1)}`;
const ARTIFACT = "artifact-flow-server";
const HTML = '<!doctype html><html><body><main><p class="lead">Text</p></main></body></html>';
const PARAGRAPH = "0/0/0/0";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const htmlFrame = (locked: boolean): Scene =>
  ({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "board",
        name: "Board",
        x: 0,
        y: 0,
        w: 390,
        h: 320,
        page: "page-1",
        html: HTML,
        mode: "fixed",
        ...(locked ? { locked: true } : {}),
      },
    ],
  }) as unknown as Scene;

const nativeFrame = (locked: boolean, x = 10): Scene =>
  ({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "native",
        name: "Native",
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        page: "page-1",
        ...(locked ? { locked: true } : {}),
        nodes: [{ id: "n1", type: "rect", x, y: 10, w: 20, h: 20, fill: "#ffffff" }],
      },
    ],
  }) as unknown as Scene;

type FlowEvent =
  | { readonly type: "scene-request"; readonly scene: Scene }
  | { readonly type: "scene-applied"; readonly operations: SceneOperation[]; readonly scene: Scene }
  | { readonly type: "scene-refused"; readonly reason: string }
  | { readonly type: "html-attempt"; readonly frameId: string; readonly ops: readonly unknown[] }
  | { readonly type: "html-applied"; readonly frameId: string; readonly ops: readonly unknown[] }
  | { readonly type: "html-refused"; readonly reason: string };

const flowServer = (initial: Scene) => {
  let current = initial;
  let seq = 0;
  let failScene = false;
  let failHtml = false;
  let gate: Promise<void> | null = null;
  let release: (() => void) | null = null;
  const events: FlowEvent[] = [];
  const savedOf = (nextSeq: number, applied: number) => ({
    ok: true as const,
    value: {
      artifactId: ARTIFACT,
      seq: nextSeq,
      headSeq: nextSeq,
      publishedSeq: 0,
      frozen: false,
      applied,
      revisionId: `r${nextSeq}`,
      publish: "pending" as const,
      publishFailure: null,
    },
  });
  const save = async (next: Scene, expectedSeq: number) => {
    events.push({ type: "scene-request", scene: next });
    if (failScene) {
      failScene = false;
      return { ok: false as const, code: "operation_rejected", error: "Save failed", signInRequired: false };
    }
    if (expectedSeq !== seq)
      return { ok: false as const, code: "concurrent_edit", error: "Conflict", signInRequired: false };
    const operations = diffSceneOperations(current, next);
    if (operations.length === 0) return savedOf(seq, 0);
    const applied = applySceneOperations(current, operations);
    if (!applied.ok) {
      events.push({ type: "scene-refused", reason: applied.reason });
      return {
        ok: false as const,
        code: "operation_rejected",
        error: applied.reason,
        signInRequired: false,
      };
    }
    current = applied.value.scene;
    seq += 1;
    events.push({ type: "scene-applied", operations, scene: current });
    return savedOf(seq, operations.length);
  };
  const frameHtml = (frameId: string): { html: string; locked: boolean } | null => {
    const frame = current.frames.find((entry) => entry.id === frameId);
    if (frame === undefined) return null;
    const html = (frame as unknown as { html?: unknown }).html;
    if (typeof html !== "string") return null;
    return { html, locked: frame.locked === true };
  };
  const fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const match = /\/frames\/([^/]+)\/html/.exec(url);
    const frameId = match === null ? "" : decodeURIComponent(match[1] ?? "");
    const frame = frameHtml(frameId);
    if (frame === null) return json({ error: "not_found" }, 404);
    if ((init?.method ?? "GET") === "GET")
      return json({ seq, htmlDigest: sceneArtboardDigest(frame.html), opApplied: false });
    const body = JSON.parse(String(init?.body)) as { ops: unknown[]; htmlDigest: string };
    events.push({ type: "html-attempt", frameId, ops: body.ops });
    if (gate !== null) await gate;
    if (failHtml) {
      failHtml = false;
      events.push({ type: "html-refused", reason: "frame_locked" });
      return json({ error: "edit_rejected", reason: "frame_locked" }, 409);
    }
    if (frame.locked) {
      events.push({ type: "html-refused", reason: "frame_locked" });
      return json({ error: "edit_rejected", reason: "frame_locked" }, 409);
    }
    const applied = editArtboardHtml({
      html: frame.html,
      expectedHtmlDigest: body.htmlDigest,
      ops: body.ops as never,
      maxBytes: 1_048_576,
    });
    if (!applied.ok) {
      events.push({
        type: "html-refused",
        reason: String("reason" in applied.refusal ? applied.refusal.reason : applied.refusal.error),
      });
      return json(applied.refusal, 409);
    }
    if (applied.changed) {
      current = {
        ...current,
        frames: current.frames.map((entry) =>
          entry.id === frameId ? ({ ...entry, html: applied.html } as SceneFrame) : entry,
        ),
      } as Scene;
      seq += 1;
    }
    events.push({ type: "html-applied", frameId, ops: body.ops });
    return json({ seq, htmlDigest: applied.htmlDigest, applied: applied.applied });
  };
  return {
    fetch,
    save,
    events,
    scene: () => current,
    seq: () => seq,
    holdHtml: () => {
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    releaseHtml: () => {
      release?.();
      release = null;
      gate = null;
    },
    failNextScene: () => {
      failScene = true;
    },
    failNextHtml: () => {
      failHtml = true;
    },
    htmlAttempts: () => events.filter((entry) => entry.type === "html-attempt").length,
    htmlApplied: () => events.filter((entry) => entry.type === "html-applied").length,
    sceneApplied: () => events.filter((entry) => entry.type === "scene-applied"),
  };
};

const sessionOf = (initial: Scene, server: ReturnType<typeof flowServer>, artifactId: string): SceneAutosave => {
  let session: SceneAutosave;
  const saver = createSceneSaver({
    htmlBehind: () => server.htmlApplied() > 0,
    savedBase: () => session.savedBase,
    read: async () => ({
      ok: true as const,
      value: {
        artifactId,
        seq: server.seq(),
        publishedSeq: 0,
        revisionId: "r1",
        scene: server.scene(),
      },
    }),
    save: server.save,
  });
  session = new SceneAutosave(
    { revisionId: "r1", seq: 0, publishedSeq: 0, scene: initial },
    saver,
    () => {},
    () => {},
  );
  return session;
};

const mountFlow = (initial: Scene, session: SceneAutosave, artifactId: string) => {
  const frame = initial.frames[0] as SceneFrame;
  const ref = { current: session };
  const counts = { prepare: 0 };
  const Harness = () => {
    const frameOf = (frameId: string) => session.state.scene.frames.find((entry) => entry.id === frameId) ?? null;
    const writes = useInteriorWrites({ artifactId, frame, session: ref, frameOf });
    const interior = useInteriorSession({
      interiorKey: `${frame.id}-flow`,
      frame,
      artboardView: { frameId: frame.id, pageId: "page-1" },
      interaction: null,
      writesSettled: true,
      onInteriorOp: writes.enqueue,
      frameOf,
    });
    const prepare = async (frameId: string): Promise<boolean> => {
      counts.prepare += 1;
      await interior.settleFrameForLock(frameId);
      return writes.waitForFrame(frameId);
    };
    const actions = useSceneActions({
      setActivePage: () => {},
      setSelected: () => {},
      setArtboardSelected: () => {},
      scene: session.state.scene,
      pages: session.state.scene.pages ?? [],
      setActiveFrame: () => {},
      editScene: (next: Scene) => session.change(next),
      page: session.state.scene.pages?.[0] ?? null,
      frame,
      selected: [],
      readOnly: false,
      sceneWrites: true,
      session: ref,
      endTextEdit: () => {},
      frames: session.state.scene.frames,
      activeFrame: frame.id,
      leaveTarget: () => {},
      prepareFrameLock: prepare,
    });
    return { writes, interior, actions };
  };
  canvasHookRuntime.mount(Harness as never, {});
  const view = () => canvasHookRuntime.value as FlowView;
  const bridgeOf = () => {
    const posts: { readonly on: boolean; readonly requestId: string }[] = [];
    let snapshotId = "";
    const channel = {
      snapshot: (id: string) => {
        snapshotId = id;
      },
      patch: () => {},
      move: () => {},
      insert: () => {},
      structure: () => {},
      format: () => {},
      focus: () => {},
      hitTest: () => {},
      editText: (requestId: string, command: { readonly on: boolean }) => {
        posts.push({ on: command.on, requestId });
      },
    };
    view().interior.interiorChannel.current = channel;
    view().interior.requestInteriorSnapshot();
    view().interior.onInteriorReply({
      kind: "snapshot",
      requestId: snapshotId,
      snapshot: { digest: "d".repeat(16), root: { id: "0", tag: "body", styles: {}, children: [] } },
    });
    const pick = pickBodyOf({ frameId: frame.id, html: HTML });
    view().writes.bindPick(frame.id, pick.htmlSha256, pick.html);
    return { posts, channel };
  };
  return { view, counts, bridgeOf };
};

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  assert.fail(label);
};

const target = (nodeId = PARAGRAPH) => ({ frameId: "board", nodeId, name: `<p> in Board` });

test("locking an HTML frame flushes held, pending and queued edits and only then locks", async () => {
  const initial = htmlFrame(false);
  const server = flowServer(initial);
  globalThis.fetch = server.fetch as typeof fetch;
  const artifact = nextArtifactId();
  const session = sessionOf(initial, server, artifact);
  try {
    const flow = mountFlow(initial, session, artifact);
    flow.bridgeOf();
    flow.view().interior.requestInteriorPatch(target(), [{ kind: "inline-style", name: "color", value: "#111111" }]);
    flow
      .view()
      .interior.requestInteriorPatch(target("0/0/0/0"), [{ kind: "inline-style", name: "color", value: "#222222" }]);
    flow
      .view()
      .interior.propertyEdits.hold("interior", () =>
        flow
          .view()
          .interior.requestInteriorPatch(target(), [{ kind: "inline-style", name: "color", value: "#333333" }]),
      );
    server.holdHtml();
    flow.view().actions.toggleFrameLock("board");
    flow.view().actions.toggleFrameLock("board");
    await waitFor(() => server.htmlAttempts() >= 1, "the settled patch reaches the write queue");
    assert.notEqual(session.state.scene.frames[0]?.locked, true, "the scene stays unlocked until the writes finish");
    assert.equal(flow.counts.prepare, 1, "a second press while waiting does nothing");
    server.releaseHtml();
    await waitFor(() => session.state.scene.frames[0]?.locked === true, "the lock applies after all patches");
    assert.equal(server.htmlApplied(), 3, "held, pending and queued patches all wrote first");
    await session.flush();
    await waitFor(() => server.scene().frames[0]?.locked === true, "the locked scene saves");
    const htmlPositions = server.events
      .map((entry, index) => (entry.type === "html-applied" ? index : -1))
      .filter((index) => index >= 0);
    const lockSave = server.events.findIndex(
      (entry) =>
        entry.type === "scene-applied" && entry.scene.frames.some((frame) => frame.id === "board" && frame.locked),
    );
    assert.equal(lockSave > (htmlPositions.at(-1) ?? -1), true, "the HTML writes land before the lock");
    assert.equal((server.scene().frames[0] as { html?: string }).html?.includes("#333333"), true);
  } finally {
    session.dispose();
  }
});

test("locking an HTML frame ends an open text edit and keeps its result before locking", async () => {
  const initial = htmlFrame(false);
  const server = flowServer(initial);
  globalThis.fetch = server.fetch as typeof fetch;
  const artifact = nextArtifactId();
  const session = sessionOf(initial, server, artifact);
  try {
    const flow = mountFlow(initial, session, artifact);
    const bridge = flow.bridgeOf();
    flow.view().interior.beginTextEdit({
      id: PARAGRAPH,
      ancestors: ["0", "0/0", "0/0/0"],
      tag: "p",
      box: { x: 0, y: 0, width: 100, height: 20 },
    });
    flow.view().actions.toggleFrameLock("board");
    await waitFor(() => bridge.posts.some((entry) => !entry.on), "the text edit is asked to stop");
    assert.notEqual(session.state.scene.frames[0]?.locked, true, "the lock waits for the text result");
    const stop = bridge.posts.find((entry) => !entry.on);
    flow.view().interior.onInteriorReply({
      kind: "text-state",
      requestId: stop?.requestId ?? "",
      state: {
        editing: false,
        id: PARAGRAPH,
        tag: "p",
        block: "paragraph",
        marks: [],
        align: "left",
        list: null,
        color: "",
        href: "",
        text: "Before",
        html: '<span style="color:#ff0000">Before</span>',
        htmlOmitted: false,
        range: { collapsed: true, start: 0, end: 0 },
      },
    });
    await waitFor(() => server.htmlApplied() === 1, "the text edit result reaches the server");
    await waitFor(() => session.state.scene.frames[0]?.locked === true, "the frame locks after the text write");
    const htmlPosition = server.events.findIndex((entry) => entry.type === "html-applied");
    const lockPosition = server.events.findIndex(
      (entry) =>
        entry.type === "scene-applied" && entry.scene.frames.some((frame) => frame.id === "board" && frame.locked),
    );
    assert.equal(lockPosition === -1 || lockPosition > htmlPosition, true);
    assert.equal(
      (server.scene().frames[0] as { html?: string }).html?.includes('style="color:#ff0000"') ||
        (server.scene().frames[0] as { html?: string }).html?.includes("color:#ff0000"),
      true,
    );
  } finally {
    session.dispose();
  }
});

test("a failed interior write aborts the lock and keeps its failure notice", async () => {
  const initial = htmlFrame(false);
  const server = flowServer(initial);
  globalThis.fetch = server.fetch as typeof fetch;
  const artifact = nextArtifactId();
  const session = sessionOf(initial, server, artifact);
  try {
    const flow = mountFlow(initial, session, artifact);
    flow.bridgeOf();
    server.failNextHtml();
    flow.view().interior.requestInteriorPatch(target(), [{ kind: "inline-style", name: "color", value: "#123456" }]);
    flow.view().actions.toggleFrameLock("board");
    await waitFor(() => flow.view().writes.status === "error", "the interior write reports its failure");
    assert.notEqual(session.state.scene.frames[0]?.locked, true, "a failed write never locks the frame");
    assert.notEqual(flow.view().writes.failedEdit ?? flow.view().writes.notice, null, "the failure notice stays");
  } finally {
    session.dispose();
  }
});

test("an unlock followed by an HTML edit saves the unlock first and then writes the HTML", async () => {
  const initial = htmlFrame(true);
  const server = flowServer(initial);
  globalThis.fetch = server.fetch as typeof fetch;
  const artifact = nextArtifactId();
  const session = sessionOf(initial, server, artifact);
  try {
    const flow = mountFlow(initial, session, artifact);
    flow.bridgeOf();
    session.change(htmlFrame(false));
    flow
      .view()
      .writes.enqueue(
        [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#112233" }] }],
        null,
        "board",
        "Board",
      );
    await waitFor(() => server.htmlApplied() === 1, "the HTML edit reaches the server");
    await waitFor(() => flow.view().writes.status === "saved", "the HTML write settles");
    const applied = server.sceneApplied();
    assert.equal(applied.length > 0, true, "the unlock saved first");
    assert.deepEqual(
      applied[0]?.operations,
      [{ op: "update_frame", id: "board", props: { locked: false } }],
      "the unlock request contains only the unlock",
    );
    const firstScene = server.events.findIndex((entry) => entry.type === "scene-applied");
    const htmlPosition = server.events.findIndex((entry) => entry.type === "html-applied");
    assert.equal(firstScene < htmlPosition, true, "the unlock save lands before the HTML write");
    assert.notEqual(server.scene().frames[0]?.locked, true);
    assert.equal((server.scene().frames[0] as { html?: string }).html?.includes("#112233"), true);
  } finally {
    session.dispose();
  }
});

test("a failed unlock save keeps the HTML edit queued for the existing retry", async () => {
  const initial = htmlFrame(true);
  const server = flowServer(initial);
  globalThis.fetch = server.fetch as typeof fetch;
  const artifact = nextArtifactId();
  const session = sessionOf(initial, server, artifact);
  try {
    const flow = mountFlow(initial, session, artifact);
    flow.bridgeOf();
    server.failNextScene();
    session.change(htmlFrame(false));
    flow
      .view()
      .writes.enqueue(
        [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#445566" }] }],
        null,
        "board",
        "Board",
      );
    await waitFor(() => session.state.status === "error", "the unlock save fails");
    assert.equal(server.htmlAttempts(), 0, "no HTML write leaves while the frame is locked on the server");
    assert.equal(flow.view().writes.holdsEdits, true, "the HTML edit stays queued");
    await flow.view().writes.retry();
    await waitFor(() => server.htmlApplied() === 1, "the existing retry sends the HTML edit");
    assert.notEqual(server.scene().frames[0]?.locked, true);
  } finally {
    session.dispose();
  }
});

test("native edit then lock and unlock then edit both land through the real scene engine", async () => {
  const unlocked = nativeFrame(false);
  const lockServer = flowServer(unlocked);
  const lockSession = sessionOf(unlocked, lockServer, nextArtifactId());
  try {
    const next = nativeFrame(true, 40);
    lockSession.change(next);
    await lockSession.flush();
    assert.equal(canonicalScene(lockServer.scene()), canonicalScene(next), "edit then lock saves cleanly");
    assert.equal(
      lockServer.events.some((entry) => entry.type === "scene-refused"),
      false,
    );
  } finally {
    lockSession.dispose();
  }

  const locked = nativeFrame(true);
  const unlockServer = flowServer(locked);
  const unlockSession = sessionOf(locked, unlockServer, nextArtifactId());
  try {
    const next = nativeFrame(false, 40);
    unlockSession.change(next);
    await waitFor(() => unlockServer.sceneApplied().length === 1, "the unlock saves at once");
    assert.deepEqual(
      unlockServer.sceneApplied()[0]?.operations,
      [{ op: "update_frame", id: "native", props: { locked: false } }],
      "the first save contains only the unlock",
    );
    await unlockSession.flush();
    await waitFor(() => unlockServer.sceneApplied().length >= 2, "the edit follows on its own save");
    assert.equal(canonicalScene(unlockServer.scene()), canonicalScene(next));
    assert.equal(
      unlockServer.events.some((entry) => entry.type === "scene-refused"),
      false,
    );
  } finally {
    unlockSession.dispose();
  }
});

test("quick lock unlock lock changes settle on the final locked scene", async () => {
  const initial = nativeFrame(false);
  const server = flowServer(initial);
  const session = sessionOf(initial, server, nextArtifactId());
  try {
    session.change(nativeFrame(true));
    session.change(nativeFrame(false));
    session.change(nativeFrame(true));
    await session.flush();
    assert.equal(server.scene().frames[0]?.locked, true);
    assert.equal(
      server.events.some((entry) => entry.type === "scene-refused"),
      false,
    );
  } finally {
    session.dispose();
  }
});

const historyHarness = (initial: Scene) => {
  const state = { scene: initial };
  const updates: Scene[] = [];
  const prepared: (readonly string[])[] = [];
  const resolvers: ((ready: boolean) => void)[] = [];
  const props = {
    session: { current: { state } },
    scene: initial,
    sceneWrites: true,
    selectedNode: null,
    update: (next: Scene) => {
      updates.push(next);
      state.scene = next;
    },
    prepareFrameLock: (ids: readonly string[]) => {
      prepared.push(ids);
      return new Promise<boolean>((resolve) => {
        resolvers.push(resolve);
      });
    },
  };
  const Harness = (given: unknown) => useSceneHistory(given);
  canvasHookRuntime.mount(Harness as never, props);
  return {
    history: canvasHookRuntime.value as History,
    updates,
    prepared,
    resolve: (ready: boolean) => resolvers.shift()?.(ready),
  };
};

test("undo and redo that lock a frame wait for the lock preparation and abort on failure", async () => {
  const microtasks = async () => {
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
  };
  const locked = nativeFrame(true);
  const unlocked = nativeFrame(false);
  const undoRun = historyHarness(locked);
  undoRun.history.editScene(unlocked);
  assert.equal(undoRun.updates.length, 1);
  undoRun.history.undo();
  assert.deepEqual(undoRun.prepared, [["native"]], "undo of the unlock prepares the lock again");
  assert.equal(undoRun.updates.length, 1, "undo waits before applying a lock");
  undoRun.history.undo();
  assert.equal(undoRun.prepared.length, 1, "a second press while waiting does nothing");
  undoRun.resolve(false);
  await microtasks();
  assert.equal(undoRun.updates.length, 1, "a failed preparation aborts the undo lock");
  undoRun.history.undo();
  assert.equal(undoRun.prepared.length, 2);
  undoRun.resolve(true);
  await microtasks();
  assert.equal(undoRun.updates.length, 2, "the prepared undo applies the lock");
  assert.equal(undoRun.updates[1]?.frames[0]?.locked, true);
  canvasHookRuntime.unmount();

  const redoRun = historyHarness(unlocked);
  redoRun.history.editScene(locked);
  redoRun.history.undo();
  assert.equal(redoRun.updates.length, 2);
  const beforeRedo = redoRun.updates.length;
  redoRun.history.redo();
  assert.deepEqual(redoRun.prepared, [["native"]], "redo of a lock prepares it first");
  assert.equal(redoRun.updates.length, beforeRedo, "redo waits before applying a lock");
  redoRun.resolve(true);
  await microtasks();
  assert.equal(redoRun.updates.length, beforeRedo + 1);
  assert.equal(redoRun.updates.at(-1)?.frames[0]?.locked, true);
});

test("only an editor on the current writable version can toggle a frame lock", () => {
  const locked = nativeFrame(true);
  const mountActions = (props: { readOnly: boolean; sceneWrites: boolean }) => {
    const edits: Scene[] = [];
    const propsAll = {
      setActivePage: () => {},
      setSelected: () => {},
      setArtboardSelected: () => {},
      scene: locked,
      pages: locked.pages ?? [],
      setActiveFrame: () => {},
      editScene: (next: Scene) => edits.push(next),
      page: locked.pages?.[0] ?? null,
      frame: locked.frames[0] ?? null,
      selected: [],
      readOnly: props.readOnly,
      sceneWrites: props.sceneWrites,
      session: { current: { state: { scene: locked } } },
      endTextEdit: () => {},
      frames: locked.frames,
      activeFrame: "native",
      leaveTarget: () => {},
    };
    canvasHookRuntime.mount(((given: unknown) => useSceneActions(given)) as never, propsAll);
    const actions = canvasHookRuntime.value as Actions;
    actions.toggleFrameLock("native");
    canvasHookRuntime.unmount();
    return edits;
  };
  assert.equal(mountActions({ readOnly: false, sceneWrites: true }).length, 1, "an editor can unlock");
  assert.equal(mountActions({ readOnly: true, sceneWrites: true }).length, 0, "a reader or commenter cannot");
  assert.equal(mountActions({ readOnly: true, sceneWrites: false }).length, 0, "an old version cannot");
  assert.equal(mountActions({ readOnly: false, sceneWrites: false }).length, 0, "read-only sessions cannot");
});
