import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { Scene } from "@artiflow/domain/scene";

import { moveNode } from "../apps/dashboard/src/canvas/scene-api.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { releaseCanvas } from "../apps/dashboard/src/canvas/canvas-retention.ts";
import { interiorRetryAllowed } from "../apps/dashboard/src/canvas/interior-retention.ts";
import { AUTOSAVE_MS } from "../apps/dashboard/src/editor-autosave.ts";
import { TAB, draft, failure, flush, saved, scene } from "./helpers/reconnect-fixtures.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  releaseCanvas(TAB);
});

const rectX = (value: Scene): number => {
  const nodes = value.frames[0]?.nodes ?? [];
  const rect = nodes.find((node) => node.id === "rect-1");
  return rect !== undefined && rect.type === "rect" ? rect.x : Number.NaN;
};

type Send = { requestId: string; expectedSeq: number; x: number };

type Answer = { ok: true; value: ReturnType<typeof saved> } | ReturnType<typeof failure>;

const sent = (seq?: number): Answer => ({ ok: true, value: saved(seq) });

const settle = async () => {
  await flush();
  await flush();
};

const sendingWriter = (answer: (send: Send) => Answer) => {
  const sends: Send[] = [];
  const writer = new SceneAutosave(
    draft(),
    async (next, expectedSeq, requestId) => {
      const send = { requestId, expectedSeq, x: rectX(next) };
      sends.push(send);
      return answer(send);
    },
    () => {},
    () => {},
  );
  return { writer, sends };
};

test("a reconnect replays the uncertain attempt before any later edit is sent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let online = false;
  const { writer, sends } = sendingWriter(() => (online ? sent() : failure("network")));
  try {
    writer.change(moveNode(scene(), "rect-1", 10, 0));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(writer.state.status, "error", "the lost answer leaves the save unconfirmed");

    writer.change(moveNode(scene(), "rect-1", 99, 0));
    online = true;
    writer.release();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    await flush();

    assert.equal(sends.length, 2, "a reconnect sends without another click");
    assert.equal(sends[1]?.requestId, sends[0]?.requestId, "the replay keeps the uncertain identity");
    assert.equal(sends[1]?.x, 50, "the replay sends the uncertain body, not the later edit");
  } finally {
    writer.dispose();
  }
});

test("the retry replays the uncertain body and only then sends the later edit with its own identity", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let online = false;
  const { writer, sends } = sendingWriter(() => (online ? sent() : failure("network")));
  try {
    writer.change(moveNode(scene(), "rect-1", 10, 0));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    writer.change(moveNode(scene(), "rect-1", 99, 0));

    online = true;
    writer.retry();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    await flush();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();

    assert.equal(sends.length, 3, "the replay and the later edit are two separate sends");
    assert.equal(sends[1]?.requestId, sends[0]?.requestId, "the first retry keeps the uncertain identity");
    assert.equal(sends[1]?.x, 50, "the first retry carries the uncertain body");
    assert.equal(sends[2]?.x, 139, "the later edit follows as its own save");
    assert.notEqual(sends[2]?.requestId, sends[0]?.requestId, "the later edit never reuses the uncertain identity");
  } finally {
    writer.dispose();
  }
});

test("an advance made by the lost write is replayed, not reported as a conflict", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let head = 4;
  let loseNextAnswer = true;
  const applied = new Map<string, number>();
  const { writer, sends } = sendingWriter((send) => {
    const known = applied.get(send.requestId);
    if (known !== undefined) return sent(known);
    if (send.expectedSeq !== head) return failure("concurrent_edit");
    head += 1;
    applied.set(send.requestId, head);
    if (loseNextAnswer) {
      loseNextAnswer = false;
      return failure("network");
    }
    return sent(head);
  });
  try {
    writer.change(moveNode(scene(), "rect-1", 10, 0));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(writer.state.status, "error", "the write landed but its answer was lost");
    writer.change(moveNode(scene(), "rect-1", 99, 0));

    writer.release();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    await flush();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();

    assert.notEqual(writer.state.status, "conflict", "our own advance is not a foreign conflict");
    assert.equal(sends[1]?.requestId, sends[0]?.requestId, "the replay asks for the receipt of its own identity");
    assert.equal(sends[1]?.expectedSeq, 4, "the replay repeats the sequence the uncertain attempt used");
    assert.equal(sends[2]?.expectedSeq, 5, "the later edit is sent against the sequence the replay confirmed");
    assert.equal(sends[2]?.x, 139, "the later edit reaches the server");
    assert.equal(writer.state.seq, 6);
  } finally {
    writer.dispose();
  }
});

test("a head advanced by another writer stays a conflict and stops the writer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let head = 4;
  let loseNextAnswer = true;
  const { writer, sends } = sendingWriter((send) => {
    if (send.expectedSeq !== head) return failure("concurrent_edit");
    head += 1;
    if (loseNextAnswer) {
      loseNextAnswer = false;
      head -= 1;
      return failure("network");
    }
    return sent(head);
  });
  try {
    writer.change(moveNode(scene(), "rect-1", 10, 0));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    head = 5;

    writer.change(moveNode(scene(), "rect-1", 99, 0));
    writer.release();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    await flush();

    assert.equal(writer.state.status, "conflict", "a head another writer moved is a conflict");
    const before = sends.length;
    writer.change(moveNode(scene(), "rect-1", 120, 0));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(sends.length, before, "no write leaves after a conflict");
    assert.equal(writer.state.seq, 4, "the conflicting position is kept for the person");
  } finally {
    writer.dispose();
  }
});

test("the pause a reconnect or a conflict takes survives an interior write finishing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { writer, sends } = sendingWriter(() => sent());
  try {
    writer.change(moveNode(scene(), "rect-1", 10, 0));
    writer.suspend();
    writer.hold();
    writer.release();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(sends.length, 0, "an interior write finishing never lifts the reconnect pause");

    writer.resumeWriting();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(sends.length, 1, "only the decision resumes the writer");
    assert.equal(writer.state.status, "saved");
  } finally {
    writer.dispose();
  }
});

test("a revoked permission stops every later write", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { writer, sends } = sendingWriter(() => sent());
  try {
    writer.withdraw("forbidden");
    writer.change(moveNode(scene(), "rect-1", 10, 0));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    writer.resumeWriting();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(sends.length, 0, "a read-only canvas never sends again");
    assert.equal(writer.state.status, "readonly");
  } finally {
    writer.dispose();
  }
});

test("resolving the uncertain attempt settles, refuses or stays unresolved without sending later edits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [code, expected] of [
    ["network", "settled"],
    ["concurrent_edit", "refused"],
    ["forbidden", "refused"],
  ] as const) {
    let first = true;
    const { writer, sends } = sendingWriter(() => {
      if (first) {
        first = false;
        return failure("network");
      }
      return code === "network" ? sent() : failure(code);
    });
    try {
      writer.change(moveNode(scene(), "rect-1", 10, 0));
      t.mock.timers.tick(AUTOSAVE_MS);
      await settle();
      writer.change(moveNode(scene(), "rect-1", 99, 0));
      const resolution = await writer.resolveUncertain();
      assert.equal(resolution, expected, `a replay answered ${code} resolves to ${expected}`);
      assert.equal(sends[1]?.requestId, sends[0]?.requestId, "the resolution keeps the uncertain identity");
      assert.equal(sends[1]?.x, 50, "the resolution sends the uncertain body");
      assert.equal(sends.length, 2, "the resolution never sends the later edit");
      assert.equal(writer.state.dirty, true, "the later edit is still pending after the resolution");
    } finally {
      writer.dispose();
    }
  }
});

test("resolving with nothing unconfirmed does nothing", async () => {
  const { writer, sends } = sendingWriter(() => sent());
  try {
    assert.equal(await writer.resolveUncertain(), "none");
    assert.equal(sends.length, 0);
  } finally {
    writer.dispose();
  }
});

test("the artboard retry is refused while the tab is paused, in conflict or read-only", () => {
  assert.equal(interiorRetryAllowed({ paused: false, status: "error", sceneReadonly: false }), true);
  assert.equal(interiorRetryAllowed({ paused: true, status: "error", sceneReadonly: false }), false);
  assert.equal(interiorRetryAllowed({ paused: false, status: "conflict", sceneReadonly: false }), false);
  assert.equal(interiorRetryAllowed({ paused: false, status: "error", sceneReadonly: true }), false);
});
