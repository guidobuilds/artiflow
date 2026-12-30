import assert from "node:assert/strict";
import test from "node:test";

import {
  applyArtboardOps,
  artboardElementLocationOf,
  artboardRemovedElementOf,
  artboardRestoreLocationAfter,
  type ArtboardOp,
} from "@artiflow/domain/artboard-ops";
import { sha256HexOfUtf8 } from "@artiflow/domain/sha256";

import { createInteriorRemovals } from "../apps/dashboard/src/canvas/hooks/useInteriorRemovals.ts";

const HTML = "<html><head></head><body><div><p>A</p><p>B</p><p>C</p></div></body></html>";
const TARGET = "0/1/0/1";
const OTHER = "0/1/0/1";
const FRAME = "f";
const digest = (text: string): string => sha256HexOfUtf8(text);
const one = (html: string, op: ArtboardOp): string => {
  const written = applyArtboardOps(html, [op]);
  assert.equal(written.rejection, null, JSON.stringify(written.rejection));
  return written.html;
};

type Outcome = "saved" | "conflict" | "dropped";
type DropReason = "conflict" | "refused" | "removed" | "reset";
type Options = { retain?: boolean; baseDigest?: string; restores?: string; recorded?: boolean };
type Result = { settled: Promise<boolean>; outcome: Promise<Outcome>; digest?: Promise<string | null> };
type Sources = "exact" | "none" | "stale" | "silent";
type Step = {
  frameId: string;
  undo: () => Promise<boolean | "conflict">;
  redo: () => Promise<boolean | "conflict">;
  settled: Promise<boolean>;
  forget: () => void;
};
type Recorder = {
  reserve: (
    frameId: string,
    nodeId: string,
  ) =>
    | { status: "reserved"; handle: { queued: (result: Result | null) => void; cancel: () => void } }
    | { status: "duplicate" }
    | { status: "refused" };
  onBatchSettled: (event: unknown) => void;
};
type Request = {
  ops: readonly ArtboardOp[];
  options: Options | undefined;
  outcome: Promise<Outcome>;
  settled: Promise<boolean>;
};

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const tick = async () => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
};

const createWorld = (initial = HTML, sources: Sources = "exact") => {
  let html = initial;
  const stale = new Map<string, string>([[digest(initial), initial]]);
  const sourceOf = (base: string): string | null => {
    if (sources === "exact") return base;
    return sources === "stale" ? (stale.get(digest(base)) ?? null) : null;
  };
  const publish = (saved: unknown): void => {
    if (sources !== "silent") recorder.onBatchSettled(saved);
  };
  let index = 0;
  let tail = Promise.resolve();
  let loseNext = false;
  let refuseNext = false;
  let unexpectedNext = false;
  const steps: Step[] = [];
  const requests: Request[] = [];
  const lost: (() => void)[] = [];
  let recorder: Recorder;

  const event = (ops: readonly ArtboardOp[], base: string, after: string, removed: unknown) => ({
    opId: String(++index),
    frameId: FRAME,
    ops,
    baseDigest: digest(base),
    source: sourceOf(base),
    result: "saved" as const,
    htmlDigest: digest(after),
    removed,
  });

  const dropped = (reason: DropReason, ops: readonly ArtboardOp[], base: string, baseDigest = digest(base)) => ({
    opId: String(++index),
    frameId: FRAME,
    ops,
    baseDigest,
    source: baseDigest === digest(base) ? base : null,
    result: "dropped" as const,
    reason,
  });

  const enqueue = (
    ops: readonly ArtboardOp[],
    _fallback?: readonly ArtboardOp[] | null,
    frameId = FRAME,
    _name?: string,
    options?: Options,
  ): Result => {
    const settled = deferred<boolean>();
    const outcome = deferred<Outcome>();
    const confirmed = deferred<string | null>();
    requests.push({ ops, options, outcome: outcome.promise, settled: settled.promise });
    tail = tail.then(() => {
      if (refuseNext) {
        refuseNext = false;
        recorder.onBatchSettled(dropped("refused", ops, html));
        settled.resolve(false);
        outcome.resolve("dropped");
        return;
      }
      if (options?.baseDigest !== undefined && digest(html) !== options.baseDigest) {
        recorder.onBatchSettled(dropped("conflict", ops, html, options.baseDigest));
        settled.resolve(false);
        outcome.resolve("conflict");
        return;
      }
      const base = html;
      const written = applyArtboardOps(base, ops);
      if (written.rejection !== null) {
        recorder.onBatchSettled(dropped("refused", ops, base));
        settled.resolve(false);
        outcome.resolve("dropped");
        return;
      }
      const remove = ops.length === 1 && ops[0]?.kind === "remove" ? ops[0] : null;
      const serverHtml = unexpectedNext ? written.html.replace("</body>", "<!--unexpected--></body>") : written.html;
      unexpectedNext = false;
      if (ops.every((op) => op.kind === "patch")) {
        const known = stale.get(digest(base));
        if (known !== undefined) stale.set(digest(serverHtml), known);
      }
      const saved = event(ops, base, serverHtml, remove === null ? null : artboardRemovedElementOf(base, remove));
      if (loseNext) {
        loseNext = false;
        html = serverHtml;
        lost.push(() => {
          recorder.onBatchSettled({ ...saved, removed: null });
          settled.resolve(true);
          outcome.resolve("saved");
          confirmed.resolve(digest(serverHtml));
        });
        return;
      }
      html = serverHtml;
      publish(saved);
      settled.resolve(true);
      outcome.resolve("saved");
      confirmed.resolve(digest(serverHtml));
    });
    return { settled: settled.promise, outcome: outcome.promise, digest: confirmed.promise };
  };

  recorder = createInteriorRemovals(() => ({
    enqueue,
    waitForFrame: async () => {
      await tail;
      return true;
    },
    recordInteriorStep: (step) => steps.push(step),
  })) as unknown as Recorder;

  const flush = async () => {
    await tail;
    await tick();
  };

  const deleteNode = async (nodeId = TARGET) => {
    const reservation = recorder.reserve(FRAME, nodeId);
    assert.equal(reservation.status, "reserved");
    if (reservation.status !== "reserved") throw new Error("unreachable");
    const result = enqueue([{ kind: "remove", nodeId }]);
    reservation.handle.queued(result);
    await flush();
    const step = steps.at(-1)!;
    assert.equal(await step.settled, true);
    return step;
  };

  const write = async (ops: readonly ArtboardOp[], options?: Options) => {
    const result = enqueue(ops, null, FRAME, undefined, options);
    await maintain(result);
    await flush();
    return result;
  };

  const maintain = async (result: Result) => {
    await Promise.all([result.settled, result.outcome]);
  };

  const confirmLost = async () => {
    while (lost.length > 0) lost.shift()!();
    await tick();
  };

  return {
    get html() {
      return html;
    },
    set html(next: string) {
      html = next;
    },
    recorder,
    steps,
    requests,
    enqueue,
    flush,
    deleteNode,
    write,
    confirmLost,
    loseNext() {
      loseNext = true;
    },
    unexpectedNext() {
      unexpectedNext = true;
    },
    refuseNext() {
      refuseNext = true;
    },
    external(fn: (current: string) => string) {
      html = fn(html);
    },
  };
};

test("another person's change makes undo conflict, writes nothing and keeps their edit", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  const afterDelete = world.html;
  world.external((current) => current.replace("<div>", "<section><p>X</p><p>Y</p></section><div>"));
  const theirs = world.html;
  assert.equal(await step.undo(), "conflict");
  assert.equal(world.html, theirs);
  assert.equal(world.html.includes("><p>B</p>"), false);
  const undoRequest = world.requests.at(-1)!;
  assert.deepEqual(undoRequest.options, {
    retain: false,
    recorded: true,
    baseDigest: digest(afterDelete),
    restores: digest(HTML),
  });
});

test("a saved event for the frame with another base digest is not advanced and does not poison the step", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  const theirBase = HTML.replace("<p>A</p>", "<p>Z</p>");
  const theirAfter = theirBase.replace("<p>Z</p>", "<p>Z</p><section>X</section>");
  world.recorder.onBatchSettled({
    opId: "theirs",
    frameId: FRAME,
    ops: [{ kind: "insert", anchorId: "0/1/0/0", position: "before", piece: "text" }],
    baseDigest: digest(theirBase),
    source: theirAfter,
    result: "saved",
    htmlDigest: digest(theirAfter),
    removed: null,
  });
  assert.equal(await step.undo(), true);
  assert.equal(world.html, HTML);
});

test("redo removes the tracked element after it moved, not whatever now sits at the old path", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  const afterDelete = world.html;
  assert.equal(await step.undo(), true);
  assert.equal(world.html, HTML);
  await world.write([{ kind: "move", nodeId: TARGET, parentId: "0/1/0", index: 0 }]);
  const moved = one(HTML, { kind: "move", nodeId: TARGET, parentId: "0/1/0", index: 0 });
  assert.equal(world.html, moved);
  assert.equal(await step.redo(), true);
  assert.equal(world.html, afterDelete);
  assert.deepEqual(world.requests.at(-1)!.options, {
    retain: false,
    recorded: true,
    baseDigest: digest(moved),
    restores: digest(afterDelete),
  });
});

test("redo removes B and undo restores text typed after the undo", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  assert.equal(await step.undo(), true);
  await world.write([{ kind: "patch", nodeId: TARGET, ops: [{ kind: "text", value: "B edited" }] }]);
  const edited = HTML.replace("<p>B</p>", "<p>B edited</p>");
  assert.equal(world.html, edited);
  assert.equal(await step.redo(), true);
  assert.equal(world.html, edited.replace("<p>B edited</p>", ""));
  assert.equal(await step.undo(), true);
  assert.equal(world.html, edited);
  assert.equal(artboardElementLocationOf(world.html, TARGET)?.html, "<p>B edited</p>");
});

test("two full delete/undo/redo cycles keep exact HTML", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  const afterDelete = world.html;
  for (let cycle = 0; cycle < 2; cycle += 1) {
    assert.equal(await step.undo(), true);
    assert.equal(world.html, HTML);
    const undoRequest = world.requests.at(-1)!;
    assert.deepEqual(undoRequest.options, {
      retain: false,
      recorded: true,
      baseDigest: digest(afterDelete),
      restores: digest(HTML),
    });
    assert.equal(await step.redo(), true);
    assert.equal(world.html, afterDelete);
    const redoRequest = world.requests.at(-1)!;
    assert.deepEqual(redoRequest.options, {
      retain: false,
      recorded: true,
      baseDigest: digest(HTML),
      restores: digest(afterDelete),
    });
  }
});

test("delete B, colour previously unstyled C, undo colour, undo delete, redo delete", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  assert.equal(world.html.includes("style="), false);
  await world.write([
    { kind: "patch", nodeId: OTHER, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] },
  ]);
  assert.match(world.html, /style="color: #ff0000"/);
  await world.write([{ kind: "patch", nodeId: OTHER, ops: [{ kind: "inline-style", name: "color", value: null }] }]);
  const afterUndoColour = world.html;
  assert.equal(afterUndoColour.includes("#ff0000"), false);
  const removed = artboardRemovedElementOf(HTML, { kind: "remove", nodeId: TARGET });
  assert.notEqual(removed, null);
  const restoredExpected = one(afterUndoColour, { kind: "restore", ...removed! });
  assert.equal(await step.undo(), true);
  assert.equal(world.html, restoredExpected);
  assert.deepEqual(world.requests.at(-1)!.options, {
    retain: false,
    recorded: true,
    baseDigest: digest(afterUndoColour),
    restores: digest(HTML),
  });
  assert.equal(await step.redo(), true);
  assert.equal(world.html, afterUndoColour);
  assert.deepEqual(world.requests.at(-1)!.options, {
    retain: false,
    recorded: true,
    baseDigest: digest(restoredExpected),
    restores: digest(afterUndoColour),
  });
});

test("the same sequence with another person's edit in between leaves their edit untouched", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  await world.write([
    { kind: "patch", nodeId: OTHER, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] },
  ]);
  await world.write([{ kind: "patch", nodeId: OTHER, ops: [{ kind: "inline-style", name: "color", value: null }] }]);
  world.external((current) => current.replace("<p>A</p>", '<p style="color: #0000ff">A</p>'));
  const theirs = world.html;
  assert.equal(await step.undo(), "conflict");
  assert.equal(world.html, theirs);
  assert.match(world.html, /style="color: #0000ff"/);
  assert.equal(world.html.includes("<p>B</p>"), false);
});

test("a pending step whose settled turns true without a saved event settles true as unverifiable", async () => {
  const requests: Request[] = [];
  const steps: Step[] = [];
  const enqueue = (ops: readonly ArtboardOp[]): Result => {
    const settled = Promise.resolve(true);
    const outcome = Promise.resolve("saved" as const);
    requests.push({ ops, options: undefined, outcome, settled });
    return { settled, outcome };
  };
  const recorder = createInteriorRemovals(() => ({ enqueue, recordInteriorStep: (step) => steps.push(step) }));
  const reservation = recorder.reserve(FRAME, TARGET);
  assert.equal(reservation.status, "reserved");
  if (reservation.status !== "reserved") throw new Error("unreachable");
  reservation.handle.queued({ settled: Promise.resolve(true), outcome: Promise.resolve("saved") });
  const step = steps[0]!;
  assert.equal(await step.settled, true);
  assert.equal(await step.undo(), "conflict");
  assert.equal(requests.length, 0);
});

test("a refused write answers false and leaves the step usable; a lost answer later confirmed counts as saved", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  const afterDelete = world.html;
  world.refuseNext();
  assert.equal(await step.undo(), false);
  assert.equal(world.html, afterDelete);
  assert.equal(await step.undo(), true);
  assert.equal(world.html, HTML);

  const lostWorld = createWorld();
  const lostStep = await lostWorld.deleteNode();
  lostWorld.loseNext();
  const pending = lostStep.undo();
  await tick();
  assert.equal(lostWorld.html, HTML, "the server applied the restore before the answer was lost");
  assert.equal(lostWorld.html, HTML);
  await lostWorld.confirmLost();
  assert.equal(await pending, true);
  assert.equal(lostWorld.html, HTML);
});

test("a dropped conflict on the deletion itself makes the step answer conflict", async () => {
  const steps: Step[] = [];
  const recorder = createInteriorRemovals(() => ({
    enqueue: () => ({ settled: Promise.resolve(false), outcome: Promise.resolve("conflict" as const) }),
    recordInteriorStep: (step) => steps.push(step),
  }));
  const reservation = recorder.reserve(FRAME, TARGET);
  assert.equal(reservation.status, "reserved");
  if (reservation.status !== "reserved") throw new Error("unreachable");
  const result = { settled: Promise.resolve(false), outcome: Promise.resolve("conflict" as const) };
  reservation.handle.queued(result);
  recorder.onBatchSettled({
    opId: "conflict-drop",
    frameId: FRAME,
    ops: [{ kind: "remove", nodeId: TARGET }],
    baseDigest: "0".repeat(64),
    source: null,
    result: "dropped",
    reason: "conflict",
  });
  await tick();
  assert.equal(await steps[0]!.settled, false);
  assert.equal(await steps[0]!.undo(), "conflict");
});

test("redo refuses when the restored element itself was removed instead of deleting its replacement", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  assert.equal(await step.undo(), true);
  await world.write([{ kind: "remove", nodeId: TARGET }]);
  const withoutB = world.html;
  const beforeRequests = world.requests.length;
  assert.equal(await step.redo(), "conflict");
  assert.equal(world.html, withoutB);
  assert.equal(world.requests.length, beforeRequests, "redo writes nothing for a gone element");
});

test("reset/removed/refused drop reasons stay false while conflict is conflict", async () => {
  for (const reason of ["refused", "removed", "reset"] as const) {
    const steps: Step[] = [];
    const recorder = createInteriorRemovals(() => ({
      enqueue: () => ({ settled: Promise.resolve(false), outcome: Promise.resolve("dropped" as const) }),
      recordInteriorStep: (step) => steps.push(step),
    }));
    const reservation = recorder.reserve(FRAME, TARGET);
    assert.equal(reservation.status, "reserved");
    if (reservation.status !== "reserved") throw new Error("unreachable");
    reservation.handle.queued({
      settled: Promise.resolve(false),
      outcome: Promise.resolve("dropped" as const),
    });
    recorder.onBatchSettled({
      opId: `drop-${reason}`,
      frameId: FRAME,
      ops: [{ kind: "remove", nodeId: TARGET }],
      baseDigest: "0".repeat(64),
      source: null,
      result: "dropped",
      reason,
    });
    await tick();
    assert.equal(await steps[0]!.settled, false, reason);
    assert.equal(await steps[0]!.undo(), false, reason);
  }
});

test("another person's change conflicts, reverting it lets the same step undo again", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  const afterDelete = world.html;
  world.external((current) => current.replace("<div>", "<section><p>X</p></section><div>"));
  assert.equal(await step.undo(), "conflict");
  assert.equal(world.html.includes("<section>"), true);
  world.external(() => afterDelete);
  assert.equal(await step.undo(), true);
  assert.equal(world.html, HTML);
});

test("undo keeps an own edit that records no step and omits restores; later undo and redo omit it too", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  await world.write([{ kind: "patch", nodeId: OTHER, ops: [{ kind: "text", value: "C edited" }] }]);
  const editedAbsent = world.html;
  const removed = artboardRemovedElementOf(HTML, { kind: "remove", nodeId: TARGET })!;
  const editedPresent = one(editedAbsent, { kind: "restore", ...removed });
  assert.equal(await step.undo(), true);
  assert.equal(world.html, editedPresent);
  let options = world.requests.at(-1)!.options!;
  assert.equal(options.baseDigest, digest(editedAbsent));
  assert.equal("restores" in options, false);
  assert.equal(await step.redo(), true);
  assert.equal(world.html, editedAbsent);
  options = world.requests.at(-1)!.options!;
  assert.equal(options.baseDigest, digest(editedPresent));
  assert.equal("restores" in options, false);
  assert.equal(await step.undo(), true);
  assert.equal(world.html, editedPresent);
  options = world.requests.at(-1)!.options!;
  assert.equal("restores" in options, false);
});

test("redo keeps an own edit that records no step and omits restores; later undo omits it too", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  assert.equal(await step.undo(), true);
  await world.write([{ kind: "patch", nodeId: "0/1/0/2", ops: [{ kind: "text", value: "C edited" }] }]);
  const editedPresent = world.html;
  const editedAbsent = one(editedPresent, { kind: "remove", nodeId: TARGET });
  assert.equal(await step.redo(), true);
  assert.equal(world.html, editedAbsent);
  let options = world.requests.at(-1)!.options!;
  assert.equal(options.baseDigest, digest(editedPresent));
  assert.equal("restores" in options, false);
  assert.equal(await step.undo(), true);
  assert.equal(world.html, editedPresent);
  options = world.requests.at(-1)!.options!;
  assert.equal("restores" in options, false);
});

test("delete then insert brings B back without changing the inserted content", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  const afterDelete = world.html;
  const location = artboardRemovedElementOf(HTML, { kind: "remove", nodeId: TARGET })!;
  const insert: ArtboardOp = { kind: "insert", anchorId: "0/1/0/1", position: "before", piece: "text" };
  await world.write([insert]);
  const inserted = world.html;
  const moved = artboardRestoreLocationAfter(afterDelete, location, insert);
  assert.notEqual(moved, null);
  const expected = one(inserted, { kind: "restore", ...moved! });
  assert.equal(await step.undo(), true);
  assert.equal(world.html, expected);
  assert.equal(world.html.includes("<p>B</p>"), true);
  assert.match(world.html, /Text<\/|text/i);
});

test("delete then duplicate brings B back without changing the duplicated content", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  const afterDelete = world.html;
  const location = artboardRemovedElementOf(HTML, { kind: "remove", nodeId: TARGET })!;
  const duplicate: ArtboardOp = { kind: "duplicate", nodeId: "0/1/0/0" };
  await world.write([duplicate]);
  const duplicated = world.html;
  const moved = artboardRestoreLocationAfter(afterDelete, location, duplicate);
  assert.notEqual(moved, null);
  const expected = one(duplicated, { kind: "restore", ...moved! });
  assert.equal(await step.undo(), true);
  assert.equal(world.html, expected);
  assert.equal(world.html.split("<p>A</p>").length - 1, 2);
  assert.equal(world.html.includes("<p>B</p>"), true);
});

test("an unexpected confirmed digest makes that undo true once and conflicts on the next calls without resending", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  world.unexpectedNext();
  const requestsBefore = world.requests.length;
  assert.equal(await step.undo(), true);
  assert.equal(world.requests.length, requestsBefore + 1);
  assert.equal(await step.redo(), "conflict");
  assert.equal(world.requests.length, requestsBefore + 1);
  assert.equal(await step.undo(), "conflict");
  assert.equal(world.requests.length, requestsBefore + 1);
});

test("an unexpected confirmed digest on redo is saved once, answers true, and conflicts next without resending", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  assert.equal(await step.undo(), true);
  world.unexpectedNext();
  const requestsBefore = world.requests.length;
  assert.equal(await step.redo(), true);
  assert.equal(world.requests.length, requestsBefore + 1);
  assert.equal(await step.undo(), "conflict");
  assert.equal(world.requests.length, requestsBefore + 1);
});

const textEdit = (nodeId: string, value: string): ArtboardOp => ({
  kind: "patch",
  nodeId,
  ops: [{ kind: "text", value }],
});

for (const sources of ["exact", "none", "stale"] as const) {
  test(`${sources} source: text edit, delete, undo and redo keep exact HTML`, async () => {
    const world = createWorld(HTML, sources);
    await world.write([textEdit("0/1/0/0", "A edited")]);
    const edited = world.html;
    const step = await world.deleteNode();
    const removed = world.html;
    assert.equal(removed, edited.replace("<p>B</p>", ""));
    for (let cycle = 0; cycle < 2; cycle += 1) {
      assert.equal(await step.undo(), true);
      assert.equal(world.html, edited);
      assert.equal(await step.redo(), true);
      assert.equal(world.html, removed);
    }
  });

  test(`${sources} source: two deletes are undone and redone one by one`, async () => {
    const world = createWorld(HTML, sources);
    const first = await world.deleteNode("0/1/0/0");
    const one = world.html;
    const second = await world.deleteNode("0/1/0/0");
    const two = world.html;
    assert.equal(two, HTML.replace("<p>A</p><p>B</p>", ""));
    for (let cycle = 0; cycle < 2; cycle += 1) {
      assert.equal(await second.undo(), true);
      assert.equal(world.html, one);
      assert.equal(await first.undo(), true);
      assert.equal(world.html, HTML);
      assert.equal(await first.redo(), true);
      assert.equal(world.html, one);
      assert.equal(await second.redo(), true);
      assert.equal(world.html, two);
    }
  });

  test(`${sources} source: another person's change after the delete is never overwritten`, async () => {
    const world = createWorld(HTML, sources);
    await world.write([textEdit("0/1/0/0", "A edited")]);
    const step = await world.deleteNode();
    world.external((current) => current.replace("<p>C</p>", "<p>C theirs</p>"));
    const theirs = world.html;
    assert.equal(await step.undo(), "conflict");
    assert.equal(world.html, theirs);
  });
}

test("a delete, a text edit, then undo and redo keep the edit when the source is exact", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  await world.write([textEdit(OTHER, "C edited")]);
  const absent = world.html;
  assert.equal(await step.undo(), true);
  assert.equal(world.html, HTML.replace("<p>C</p>", "<p>C edited</p>"));
  await world.write([textEdit("0/1/0/0", "A edited")]);
  assert.equal(await step.redo(), true);
  assert.equal(world.html, absent.replace("<p>A</p>", "<p>A edited</p>"));
});

test("an own edit after a delete without any source answers conflict and writes nothing", async () => {
  const world = createWorld(HTML, "none");
  const step = await world.deleteNode();
  await world.write([textEdit(OTHER, "C edited")]);
  const edited = world.html;
  const count = world.requests.length;
  assert.equal(await step.undo(), "conflict");
  assert.equal(world.html, edited);
  assert.equal(world.requests.length, count);
});

test("undo works again without a source once the own edit made after the delete is itself undone", async () => {
  const world = createWorld(HTML, "none");
  const step = await world.deleteNode();
  await world.write([textEdit(OTHER, "C edited")]);
  await world.write([textEdit(OTHER, "C")]);
  assert.equal(await step.undo(), true);
  assert.equal(world.html, HTML);
});

test("undo waits for the own writes still in the queue before it reads the artboard", async () => {
  const world = createWorld();
  const step = await world.deleteNode();
  world.enqueue([textEdit(OTHER, "C edited")]);
  assert.equal(await step.undo(), true);
  assert.equal(world.html, HTML.replace("<p>C</p>", "<p>C edited</p>"));
});

test("undo and redo move once when the write is confirmed without any settled event", async () => {
  let html = HTML;
  let announce = true;
  const steps: Step[] = [];
  const requests: Options[] = [];
  const enqueue = (
    ops: readonly ArtboardOp[],
    _fallback?: unknown,
    _frameId?: string,
    _name?: string,
    options: Options = {},
  ): Result => {
    const base = html;
    requests.push(options);
    if (options.baseDigest !== undefined && options.baseDigest !== digest(base))
      return { settled: Promise.resolve(false), outcome: Promise.resolve("conflict") };
    html = one(base, ops[0]!);
    const first = {
      opId: "first",
      frameId: FRAME,
      ops,
      baseDigest: digest(base),
      source: null,
      result: "saved" as const,
      htmlDigest: digest(html),
      removed: artboardRemovedElementOf(base, ops[0] as { kind: "remove"; nodeId: string }),
    };
    if (announce) queueMicrotask(() => recorder.onBatchSettled(first));
    return {
      settled: tick().then(() => true),
      outcome: tick().then(() => "saved" as const),
      digest: Promise.resolve(digest(html)),
    };
  };
  const recorder = createInteriorRemovals(() => ({ enqueue, recordInteriorStep: (step) => steps.push(step as Step) }));
  const reservation = recorder.reserve(FRAME, TARGET);
  if (reservation.status !== "reserved") throw new Error("unreachable");
  reservation.handle.queued(enqueue([{ kind: "remove", nodeId: TARGET }]));
  const removed = html;
  announce = false;
  const step = steps[0]!;
  assert.equal(await step.undo(), true);
  assert.equal(html, HTML);
  assert.equal(await step.redo(), true);
  assert.equal(html, removed);
  assert.equal(await step.undo(), true);
  assert.equal(html, HTML);
  assert.equal(requests.length, 4, "each undo or redo is sent once");
});

test("a first delete confirmed without its event cannot be placed and answers conflict", async () => {
  const world = createWorld(HTML, "silent");
  const step = await world.deleteNode();
  const after = world.html;
  assert.equal(await step.undo(), "conflict");
  assert.equal(world.html, after);
});

test("a lost removed answer is rebuilt only from an exact source", async () => {
  for (const [sources, expected] of [
    ["exact", true],
    ["none", "conflict"],
  ] as const) {
    const world = createWorld(HTML, sources);
    world.loseNext();
    const reservation = world.recorder.reserve(FRAME, TARGET);
    if (reservation.status !== "reserved") throw new Error("unreachable");
    reservation.handle.queued(world.enqueue([{ kind: "remove", nodeId: TARGET }]));
    await world.flush();
    await world.confirmLost();
    const after = world.html;
    assert.equal(await world.steps[0]!.undo(), expected, sources);
    assert.equal(world.html, expected === true ? HTML : after, sources);
  }
});

test("forgetting an old step leaves the other steps of the artboard usable", async () => {
  const world = createWorld();
  const first = await world.deleteNode("0/1/0/0");
  const afterFirst = world.html;
  const second = await world.deleteNode("0/1/0/0");
  first.forget();
  assert.equal(await second.undo(), true);
  assert.equal(world.html, afterFirst);
});
