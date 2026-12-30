import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  applyArtboardOps,
  artboardRemovedElementOf,
  type ArtboardOp,
  type ArtboardRestore,
} from "@artiflow/domain/artboard-ops";
import { sha256HexOfUtf8 } from "@artiflow/domain/sha256";
import { useInteriorSession } from "../apps/dashboard/src/canvas/hooks/useInteriorSession.ts";
import { useInteriorEdits } from "../apps/dashboard/src/canvas/hooks/useInteriorEdits.ts";

await import("./helpers/register-hook-runtime.ts");

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as {
  canvasHookRuntime: {
    mount: (component: (props: never) => unknown, props: unknown) => unknown;
    render: () => void;
    unmount: () => void;
    props: unknown;
    value: unknown;
  };
};

const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);
const canvasModule = async <T>(file: string): Promise<T> => (await import(new URL(file, CANVAS).href)) as T;

type BatchSaved = {
  opId: string;
  frameId: string;
  ops: readonly ArtboardOp[];
  baseDigest: string;
  source: string | null;
  result: "saved";
  htmlDigest: string;
  removed: unknown;
};
type BatchDropped = {
  opId: string;
  frameId: string;
  ops: readonly ArtboardOp[];
  baseDigest: string;
  source: string | null;
  result: "dropped";
  reason: "conflict" | "refused" | "removed" | "reset";
};
type Batch = BatchSaved | BatchDropped;

type Step = {
  frameId: string;
  undo: () => Promise<boolean | "conflict">;
  redo: () => Promise<boolean | "conflict">;
  settled: Promise<boolean>;
};

type Recorder = {
  enabled: boolean;
  reserve: (
    frameId: string,
    nodeId: string,
  ) =>
    | { status: "reserved"; handle: { queued: (result: unknown) => void; cancel: () => void } }
    | { status: "duplicate" }
    | { status: "refused" };
  onBatchSettled: (event: Batch) => void;
  cancelUnqueued: () => void;
};

const { useInteriorRemovals, parseInteriorRemovedElement } = await canvasModule<{
  useInteriorRemovals: (deps: unknown) => Recorder;
  parseInteriorRemovedElement: (raw: unknown) => ArtboardRestore | null;
}>("hooks/useInteriorRemovals.ts");

const digest = (text: string): string => sha256HexOfUtf8(text);
const FRAME = "board";
const SOURCE = "<div><section><article><p>A</p><em>B</em><span>C</span></article></section></div>";
const NODE = "0/0/0/0";

const removedOf = (source: string, nodeId: string): ArtboardRestore => {
  const location = artboardRemovedElementOf(source, { kind: "remove", nodeId });
  assert.notEqual(location, null);
  return location!;
};

const afterRemove = (source: string, nodeId: string): string => {
  const written = applyArtboardOps(source, [{ kind: "remove", nodeId }]);
  assert.equal(written.rejection, null);
  return written.html;
};

const savedEvent = (source: string, nodeId: string, overrides: Partial<BatchSaved> = {}): BatchSaved => {
  const removed = removedOf(source, nodeId);
  const after = afterRemove(source, nodeId);
  return {
    opId: "remove-1",
    frameId: FRAME,
    ops: [{ kind: "remove", nodeId }],
    baseDigest: digest(source),
    source,
    result: "saved",
    htmlDigest: digest(after),
    removed,
    ...overrides,
  };
};

const deferred = () => {
  let resolve: (value: boolean) => void = () => undefined;
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const tick = async (count = 10) => {
  for (let index = 0; index < count; index += 1) await Promise.resolve();
};

const waitFor = async (condition: () => boolean, message: string) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`timed out: ${message}`);
};

type Sent = { ops: readonly ArtboardOp[]; frameId?: string; resolve: (value: boolean) => void };

const mountRecorder = (
  options: {
    canEditFrame?: () => boolean;
    enqueueResult?: "settled" | "none";
  } = {},
) => {
  const steps: Step[] = [];
  const sent: Sent[] = [];
  const enqueue = (ops: readonly ArtboardOp[], _fallback?: unknown, frameId?: string) => {
    const queue = deferred();
    sent.push({ ops, frameId, resolve: queue.resolve });
    return options.enqueueResult === "none" ? null : { settled: queue.promise };
  };
  const props = {
    enqueue,
    recordInteriorStep: (step: Step) => steps.push(step),
    ...(options.canEditFrame === undefined ? {} : { canEditFrame: options.canEditFrame }),
  };
  canvasHookRuntime.mount((given: never) => useInteriorRemovals(given), props);
  const recorder = canvasHookRuntime.value as Recorder;
  return { steps, sent, recorder, props };
};

afterEach(() => {
  canvasHookRuntime.unmount();
});

const reserveAndSettle = (run: ReturnType<typeof mountRecorder>, source = SOURCE, nodeId = NODE) => {
  const reservation = run.recorder.reserve(FRAME, nodeId);
  assert.equal(reservation.status, "reserved");
  if (reservation.status !== "reserved") throw new Error("unreachable");
  const queue = deferred();
  reservation.handle.queued({ settled: queue.promise });
  return { reservation, queue, step: run.steps.at(-1)! };
};

test("the removed element parser accepts only a strict shape and size", () => {
  const valid = { parentId: "0/1/0", index: 0, offset: 0, html: "<p>x</p>" };
  assert.deepEqual(parseInteriorRemovedElement(valid), valid);
  assert.equal(parseInteriorRemovedElement({ ...valid, parentId: "bad" }), null);
  assert.equal(parseInteriorRemovedElement({ ...valid, index: -1 }), null);
  assert.equal(parseInteriorRemovedElement({ ...valid, offset: 1.5 }), null);
  assert.equal(parseInteriorRemovedElement({ ...valid, html: "" }), null);
  assert.equal(parseInteriorRemovedElement({ ...valid, extra: true }), null);
  assert.equal(parseInteriorRemovedElement({ ...valid, html: "x".repeat(1_048_577) }), null);
});

test("a reserved removal settles true when saved, then undo and redo restore and remove it", async () => {
  const run = mountRecorder();
  const { reservation, queue, step } = reserveAndSettle(run);
  assert.equal(run.steps.length, 1, "one step is recorded synchronously on reserve");
  const before = digest(SOURCE);
  let settled: boolean | null = null;
  void step.settled.then((value) => {
    settled = value;
  });
  await tick();
  assert.equal(settled, null, "settled stays pending until the queue is definitive");
  run.recorder.onBatchSettled(savedEvent(SOURCE, NODE));
  queue.resolve(true);
  assert.equal(await step.settled, true);

  const undo = step.undo();
  await waitFor(() => run.sent.length === 1, "undo queues a restore");
  const restore = run.sent[0]!;
  assert.deepEqual(restore.ops[0], { kind: "restore", ...removedOf(SOURCE, NODE) });
  const removedHtml = afterRemove(SOURCE, NODE);
  const restoredHtml = applyArtboardOps(removedHtml, restore.ops).html;
  assert.equal(restoredHtml, SOURCE);
  run.recorder.onBatchSettled({
    opId: "restore-1",
    frameId: FRAME,
    ops: restore.ops,
    baseDigest: digest(removedHtml),
    source: removedHtml,
    result: "saved",
    htmlDigest: digest(restoredHtml),
    removed: null,
  });
  restore.resolve(true);
  assert.equal(await undo, true);
  assert.equal(digest(SOURCE) === before, true);

  const redo = step.redo();
  await waitFor(() => run.sent.length === 2, "redo queues a remove");
  const removal = run.sent[1]!;
  assert.deepEqual(removal.ops[0], { kind: "remove", nodeId: NODE });
  run.recorder.onBatchSettled(savedEvent(SOURCE, NODE, { opId: "redo-1" }));
  removal.resolve(true);
  assert.equal(await redo, true);
  assert.equal(run.steps.length, 1, "undo and redo record no extra steps");
  void reservation;
});

test("undo pressed while waiting restores once after confirmation and nothing when refused", async () => {
  const confirmed = mountRecorder();
  const pending = reserveAndSettle(confirmed);
  const undo = pending.step.undo();
  await tick();
  assert.equal(confirmed.sent.length, 0, "undo waits for settled");
  confirmed.recorder.onBatchSettled(savedEvent(SOURCE, NODE));
  pending.queue.resolve(true);
  await waitFor(() => confirmed.sent.length === 1, "restore is queued after confirmation");
  assert.equal(confirmed.sent.length, 1);
  const removedHtml = afterRemove(SOURCE, NODE);
  confirmed.recorder.onBatchSettled({
    opId: "restore-pending-1",
    frameId: FRAME,
    ops: confirmed.sent[0]!.ops,
    baseDigest: digest(removedHtml),
    source: removedHtml,
    result: "saved",
    htmlDigest: digest(SOURCE),
    removed: null,
  });
  confirmed.sent[0]!.resolve(true);
  assert.equal(await undo, true);

  canvasHookRuntime.unmount();
  const refused = mountRecorder();
  const waiting = reserveAndSettle(refused);
  const refusedUndo = waiting.step.undo();
  await tick();
  refused.recorder.onBatchSettled({
    opId: "remove-1",
    frameId: FRAME,
    ops: [{ kind: "remove", nodeId: NODE }],
    baseDigest: digest(SOURCE),
    source: SOURCE,
    result: "dropped",
    reason: "refused",
  });
  waiting.queue.resolve(false);
  assert.equal(await refusedUndo, false);
  assert.equal(await waiting.step.settled, false);
  assert.equal(refused.sent.length, 0, "a refused removal writes nothing");
});

test("a refused or dropped removal settles false exactly once", async () => {
  const run = mountRecorder();
  const { step } = reserveAndSettle(run);
  let calls = 0;
  void step.settled.then(() => {
    calls += 1;
  });
  const dropped: BatchDropped = {
    opId: "remove-1",
    frameId: FRAME,
    ops: [{ kind: "remove", nodeId: NODE }],
    baseDigest: digest(SOURCE),
    source: SOURCE,
    result: "dropped",
    reason: "refused",
  };
  run.recorder.onBatchSettled(dropped);
  run.recorder.onBatchSettled(dropped);
  assert.equal(await step.settled, false);
  await tick();
  assert.equal(calls, 1);
  assert.equal(await step.undo(), false);
  assert.equal(run.sent.length, 0);
});

test("a lost answer is recovered from a verified source and refused from a stale one", async () => {
  const verified = mountRecorder();
  const ok = reserveAndSettle(verified);
  const event = savedEvent(SOURCE, NODE, { removed: null });
  verified.recorder.onBatchSettled(event);
  ok.queue.resolve(true);
  assert.equal(await ok.step.settled, true);
  const undo = ok.step.undo();
  await waitFor(() => verified.sent.length === 1, "verified recovery queues a restore");
  const removedHtml = afterRemove(SOURCE, NODE);
  verified.recorder.onBatchSettled({
    opId: "restore-recovered-1",
    frameId: FRAME,
    ops: verified.sent[0]!.ops,
    baseDigest: digest(removedHtml),
    source: removedHtml,
    result: "saved",
    htmlDigest: digest(SOURCE),
    removed: null,
  });
  verified.sent[0]!.resolve(true);
  assert.equal(await undo, true);

  canvasHookRuntime.unmount();
  const stale = mountRecorder();
  const bad = reserveAndSettle(stale);
  stale.recorder.onBatchSettled(savedEvent(SOURCE, NODE, { removed: null, source: SOURCE.replace("A", "Z") }));
  bad.queue.resolve(true);
  assert.equal(await bad.step.settled, true);
  assert.equal(await bad.step.undo(), "conflict");
  assert.equal(stale.sent.length, 0, "an unverifiable removal never reaches the server");
});

test("lost permission or lock during the wait writes nothing", async () => {
  let allowed = true;
  const run = mountRecorder({ canEditFrame: () => allowed });
  const { step } = reserveAndSettle(run);
  const undo = step.undo();
  await tick();
  allowed = false;
  run.recorder.onBatchSettled(savedEvent(SOURCE, NODE));
  assert.equal(await undo, false);
  assert.equal(run.sent.length, 0);
});

test("a malformed removed location never reaches the server", async () => {
  const run = mountRecorder();
  const { step } = reserveAndSettle(run);
  run.recorder.onBatchSettled(
    savedEvent(SOURCE, NODE, {
      removed: { parentId: "bad", index: 0, offset: -1, html: "" },
      source: null,
    }),
  );
  assert.equal(await step.settled, true);
  assert.equal(await step.undo(), "conflict");
  assert.equal(run.sent.length, 0);
});

test("a text edit made between delete and undo is preserved", async () => {
  const run = mountRecorder();
  const { step } = reserveAndSettle(run);
  run.recorder.onBatchSettled(savedEvent(SOURCE, NODE));
  assert.equal(await step.settled, true);
  const removed = afterRemove(SOURCE, NODE);
  const textEdit: ArtboardOp = {
    kind: "patch",
    nodeId: "0/0/0/0",
    ops: [{ kind: "text", value: "B edited" }],
  };
  const edited = applyArtboardOps(removed, [textEdit]);
  assert.equal(edited.rejection, null);
  run.recorder.onBatchSettled({
    opId: "text-1",
    frameId: FRAME,
    ops: [textEdit],
    baseDigest: digest(removed),
    source: removed,
    result: "saved",
    htmlDigest: digest(edited.html),
    removed: null,
  });
  const undo = step.undo();
  await waitFor(() => run.sent.length === 1, "undo queues restore after a text edit");
  const restored = applyArtboardOps(edited.html, run.sent[0]!.ops);
  assert.equal(restored.rejection, null);
  assert.match(restored.html, /<p>A<\/p>/);
  assert.match(restored.html, /<em>B edited<\/em>/);
  void undo;
});

test("a later text edit is preserved and two deletions undo in reverse order", async () => {
  const run = mountRecorder();
  const firstNode = "0/0/0/0";
  const secondNode = "0/0/0/1";
  const first = reserveAndSettle(run, SOURCE, firstNode);
  run.recorder.onBatchSettled(savedEvent(SOURCE, firstNode));
  first.queue.resolve(true);
  assert.equal(await first.step.settled, true);
  const afterFirst = afterRemove(SOURCE, firstNode);

  const second = reserveAndSettle(run, afterFirst, secondNode);
  run.recorder.onBatchSettled(savedEvent(afterFirst, secondNode, { opId: "remove-2", source: afterFirst }));
  second.queue.resolve(true);
  assert.equal(await second.step.settled, true);
  const afterSecond = afterRemove(afterFirst, secondNode);

  const patch: ArtboardOp = {
    kind: "patch",
    nodeId: "0/0/0/0",
    ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }],
  };
  const patched = applyArtboardOps(afterSecond, [patch]);
  assert.equal(patched.rejection, null);
  run.recorder.onBatchSettled({
    opId: "patch-1",
    frameId: FRAME,
    ops: [patch],
    baseDigest: digest(afterSecond),
    source: afterSecond,
    result: "saved",
    htmlDigest: digest(patched.html),
    removed: null,
  });

  const undoSecond = second.step.undo();
  await waitFor(() => run.sent.length === 1, "second undo queues restore");
  const restoreSecond = run.sent[0]!;
  const restoredSecond = applyArtboardOps(patched.html, restoreSecond.ops);
  assert.equal(restoredSecond.rejection, null);
  assert.match(restoredSecond.html, /style="color: #ff0000"/);
  run.recorder.onBatchSettled({
    opId: "restore-2",
    frameId: FRAME,
    ops: restoreSecond.ops,
    baseDigest: digest(patched.html),
    source: patched.html,
    result: "saved",
    htmlDigest: digest(restoredSecond.html),
    removed: null,
  });
  restoreSecond.resolve(true);
  assert.equal(await undoSecond, true);

  const undoFirst = first.step.undo();
  await waitFor(() => run.sent.length === 2, "first undo queues restore");
  const restoreFirst = run.sent[1]!;
  const restoredFirst = applyArtboardOps(restoredSecond.html, restoreFirst.ops);
  assert.equal(restoredFirst.rejection, null);
  assert.match(restoredFirst.html, /<p>A<\/p>/);
  assert.match(restoredFirst.html, /<em style="color: #ff0000">B<\/em>/);
  assert.match(restoredFirst.html, /<span>C<\/span>/);
  run.recorder.onBatchSettled({
    opId: "restore-1",
    frameId: FRAME,
    ops: restoreFirst.ops,
    baseDigest: digest(restoredSecond.html),
    source: restoredSecond.html,
    result: "saved",
    htmlDigest: digest(restoredFirst.html),
    removed: null,
  });
  restoreFirst.resolve(true);
  assert.equal(await undoFirst, true);
  assert.equal(run.steps.length, 2, "two deletes record exactly two steps");
});

type BridgeChannel = {
  hitTest: (id: string) => void;
  snapshot: (id: string) => void;
  patch: (id: string) => void;
  patchAppearance: (id: string) => void;
  move: (id: string) => void;
  editText: (id: string) => void;
  format: (id: string) => void;
  insert: (id: string) => void;
  structure: (id: string, op: string, nodeId: string) => void;
  focus: () => void;
};

const mountSession = ({
  record,
  canEditFrame,
  onInteriorOp,
  interiorKey = "board:key-1",
}: {
  record?: (step: Step) => void;
  canEditFrame?: (frameId: string) => boolean;
  onInteriorOp?: (ops: readonly ArtboardOp[]) => unknown;
  interiorKey?: string;
}) => {
  const structures: { requestId: string; op: string; nodeId: string }[] = [];
  const props = {
    interiorKey,
    frame: { id: FRAME, name: "Board", x: 0, y: 0, w: 390, h: 320, html: SOURCE, mode: "fixed" },
    artboardView: { frameId: FRAME, pageId: "page-1" },
    interaction: null,
    writesSettled: true,
    onInteriorOp: (...args: readonly [readonly ArtboardOp[]]) => onInteriorOp?.(args[0]),
    record: record,
    canEdit: canEditFrame,
  };
  const Harness = (given: typeof props) => {
    const removals = useInteriorRemovals({
      enqueue: (ops: readonly ArtboardOp[]) => given.onInteriorOp(ops),
      ...(given.record === undefined ? {} : { recordInteriorStep: given.record }),
      ...(given.canEdit === undefined ? {} : { canEditFrame: given.canEdit }),
    });
    const interior = useInteriorSession({ ...given, removals } as never);
    const edits = useInteriorEdits({
      placementOf: () => ({ x: 0, y: 0 }),
      scale: 1,
      sceneWrites: true,
      interior,
    });
    return { interior, edits };
  };
  canvasHookRuntime.mount(Harness, props);
  const view = () =>
    canvasHookRuntime.value as {
      interior: {
        interiorChannel: { current: BridgeChannel | null };
        setInteriorSelection: (value: unknown) => void;
        onInteriorReply: (reply: unknown) => void;
        forgetInteriorEdits: () => void;
        interiorStructureRef: { current: (op: string) => void };
        removals: Recorder;
      };
      edits: { applyInteriorStructure: (op: string) => void };
    };
  const channel: BridgeChannel = {
    hitTest: () => undefined,
    snapshot: () => undefined,
    patch: () => undefined,
    patchAppearance: () => undefined,
    move: () => undefined,
    editText: () => undefined,
    format: () => undefined,
    insert: () => undefined,
    structure: (requestId, op, nodeId) => structures.push({ requestId, op, nodeId }),
    focus: () => undefined,
  };
  view().interior.interiorChannel.current = channel;
  const select = (nodeId = NODE) => {
    view().interior.setInteriorSelection({
      frameId: FRAME,
      pageId: "page-1",
      hit: {
        id: nodeId,
        ancestors: ["0", "0/0", "0/0/0"],
        tag: "p",
        box: { x: 0, y: 0, w: 100, h: 20 },
      },
    });
  };
  select();
  return { props, view, structures, select };
};

const settledCounter = (step: Step) => {
  let count = 0;
  const promise = step.settled.then((value) => {
    count += 1;
    return value;
  });
  return { promise, count: () => count };
};

test("deletion reserves synchronously before a later scene edit, and the late answer adds nothing", async () => {
  const events: unknown[] = [];
  const sent: Sent[] = [];
  const run = mountSession({
    record: (step) => events.push(step),
    onInteriorOp: (ops) => {
      const queue = deferred();
      sent.push({ ops, resolve: queue.resolve });
      return { settled: queue.promise };
    },
  });
  run.view().edits.applyInteriorStructure("remove");
  assert.equal(events.length, 1, "the step exists before the artboard answers");
  events.push("scene edit B");
  const step = events[0] as Step;
  run.view().interior.onInteriorReply({
    kind: "structured",
    requestId: run.structures[0]!.requestId,
    nodeId: NODE,
  });
  run.view().interior.removals.onBatchSettled(savedEvent(SOURCE, NODE));
  sent[0]!.resolve(true);
  assert.equal(await step.settled, true);
  assert.equal(events.length, 2);
  assert.equal(events[1], "scene edit B", "the late answer does not record another step");
});

test("a double press while pending records one step and sends one artboard request", async () => {
  const steps: Step[] = [];
  const sent: Sent[] = [];
  const run = mountSession({
    record: (step) => steps.push(step),
    onInteriorOp: (ops) => {
      const queue = deferred();
      sent.push({ ops, resolve: queue.resolve });
      return { settled: queue.promise };
    },
  });
  run.view().edits.applyInteriorStructure("remove");
  run.view().edits.applyInteriorStructure("remove");
  assert.equal(steps.length, 1);
  assert.equal(run.structures.length, 1);
  run.view().interior.onInteriorReply({
    kind: "structured",
    requestId: run.structures[0]!.requestId,
    nodeId: NODE,
  });
  run.view().interior.removals.onBatchSettled(savedEvent(SOURCE, NODE));
  sent[0]!.resolve(true);
  assert.equal(await steps[0]!.settled, true);
});

test("one step is recorded for each delete from the bar and from the keyboard", async () => {
  const steps: Step[] = [];
  const sent: Sent[] = [];
  const run = mountSession({
    record: (step) => steps.push(step),
    onInteriorOp: (ops) => {
      const queue = deferred();
      sent.push({ ops, resolve: queue.resolve });
      return { settled: queue.promise };
    },
  });
  run.view().edits.applyInteriorStructure("remove");
  run.view().interior.onInteriorReply({
    kind: "structured",
    requestId: run.structures[0]!.requestId,
    nodeId: NODE,
  });
  run.view().interior.removals.onBatchSettled(savedEvent(SOURCE, NODE));
  sent[0]!.resolve(true);
  assert.equal(await steps[0]!.settled, true);
  const afterFirst = afterRemove(SOURCE, NODE);
  run.select("0/0/0/1");
  run.view().interior.interiorStructureRef.current("remove");
  run.view().interior.onInteriorReply({
    kind: "structured",
    requestId: run.structures[1]!.requestId,
    nodeId: "0/0/0/1",
  });
  run
    .view()
    .interior.removals.onBatchSettled(savedEvent(afterFirst, "0/0/0/1", { opId: "remove-2", source: afterFirst }));
  sent[1]!.resolve(true);
  assert.equal(await steps[1]!.settled, true);
  assert.equal(steps.length, 2, "bar and keyboard each record one step");
});

test("session exits settle a pending removal false exactly once", async (t) => {
  {
    const steps: Step[] = [];
    const run = mountSession({ record: (step) => steps.push(step) });
    run.view().edits.applyInteriorStructure("remove");
    const counter = settledCounter(steps[0]!);
    run.view().interior.onInteriorReply({
      kind: "error",
      requestId: run.structures[0]!.requestId,
      reason: "invalid-node",
    });
    assert.equal(await counter.promise, false);
    await tick();
    assert.equal(counter.count(), 1, "error reply");
  }
  {
    canvasHookRuntime.unmount();
    const steps: Step[] = [];
    const run = mountSession({ record: (step) => steps.push(step) });
    run.view().edits.applyInteriorStructure("remove");
    const counter = settledCounter(steps[0]!);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.timers.tick(4000);
    assert.equal(await counter.promise, false);
    await tick();
    assert.equal(counter.count(), 1, "timeout");
    t.mock.timers.reset();
  }
  {
    canvasHookRuntime.unmount();
    const steps: Step[] = [];
    const run = mountSession({ record: (step) => steps.push(step) });
    run.view().edits.applyInteriorStructure("remove");
    const counter = settledCounter(steps[0]!);
    run.props.interiorKey = "board:key-2";
    canvasHookRuntime.render();
    await tick();
    assert.equal(await counter.promise, false);
    assert.equal(counter.count(), 1, "artboard reloaded");
  }
  {
    canvasHookRuntime.unmount();
    const steps: Step[] = [];
    const run = mountSession({ record: (step) => steps.push(step) });
    run.view().edits.applyInteriorStructure("remove");
    const counter = settledCounter(steps[0]!);
    run.view().interior.forgetInteriorEdits();
    assert.equal(await counter.promise, false);
    await tick();
    assert.equal(counter.count(), 1, "session cleared");
  }
  {
    canvasHookRuntime.unmount();
    const steps: Step[] = [];
    const run = mountSession({ record: (step) => steps.push(step) });
    run.view().edits.applyInteriorStructure("remove");
    const counter = settledCounter(steps[0]!);
    canvasHookRuntime.unmount();
    assert.equal(await counter.promise, false);
    await tick();
    assert.equal(counter.count(), 1, "unmount");
  }
  {
    canvasHookRuntime.unmount();
    const steps: Step[] = [];
    const run = mountSession({
      record: (step) => steps.push(step),
      onInteriorOp: () => null,
    });
    run.view().edits.applyInteriorStructure("remove");
    const counter = settledCounter(steps[0]!);
    run.view().interior.onInteriorReply({
      kind: "structured",
      requestId: run.structures[0]!.requestId,
      nodeId: NODE,
    });
    assert.equal(await counter.promise, false);
    await tick();
    assert.equal(counter.count(), 1, "locked frame refuses the emit");
  }
});

test("a locked frame or refused permission blocks deletion before any step or artboard ask", async () => {
  const steps: Step[] = [];
  const run = mountSession({
    record: (step) => steps.push(step),
    canEditFrame: () => false,
    onInteriorOp: () => ({ settled: Promise.resolve(false) }),
  });
  run.view().edits.applyInteriorStructure("remove");
  assert.equal(steps.length, 0);
  assert.equal(run.structures.length, 0);
});
