import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { moveNode } from "../apps/dashboard/src/canvas/scene-api.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { resolveReconnect } from "../apps/dashboard/src/canvas/scene-reconnect-coordinator.ts";
import type { SceneRefetchAnswer } from "../apps/dashboard/src/canvas/scene-reconcile.ts";
import { releaseCanvas } from "../apps/dashboard/src/canvas/canvas-retention.ts";
import { retryInteriorWrite, type InteriorWriteTransport } from "../apps/dashboard/src/canvas/interior-write.ts";
import { AUTOSAVE_MS } from "../apps/dashboard/src/canvas/autosave.ts";
import { DIGEST, TAB, draft, failure, flush, saved, scene, textBatch } from "./helpers/reconnect-fixtures.ts";
import { canvasEditorSource } from "./helpers/canvas-source.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  releaseCanvas(TAB);
});

const settle = async () => {
  await flush();
  await flush();
};

const rectX = (value: { frames: { nodes?: { id: string; type: string; x?: number }[] }[] }): number =>
  value.frames[0]?.nodes?.find((node) => node.id === "rect-1")?.x ?? Number.NaN;

type Send = { requestId: string; expectedSeq: number; x: number };

const sceneWriter = (
  answer: (send: Send) => { ok: true; value: ReturnType<typeof saved> } | ReturnType<typeof failure>,
) => {
  const sends: Send[] = [];
  const writer = new SceneAutosave(
    draft(),
    async (next, expectedSeq, requestId) => {
      const send = { requestId, expectedSeq, x: rectX(next as never) };
      sends.push(send);
      return answer(send);
    },
    () => {},
    () => {},
  );
  return { writer, sends };
};

const advanced: SceneRefetchAnswer = { kind: "scene", draft: { ...draft(), seq: 5, revisionId: "r5" } };

test("a newer head that our own lost write produced resumes through the screen coordinator", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let head = 4;
  let loseNextAnswer = true;
  const applied = new Map<string, number>();
  const { writer, sends } = sceneWriter((send) => {
    const known = applied.get(send.requestId);
    if (known !== undefined) return { ok: true, value: saved(known) };
    if (send.expectedSeq !== head) return failure("concurrent_edit");
    head += 1;
    applied.set(send.requestId, head);
    if (loseNextAnswer) {
      loseNextAnswer = false;
      return failure("network");
    }
    return { ok: true, value: saved(head) };
  });
  try {
    writer.change(moveNode(scene(), "rect-1", 10, 0));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(writer.state.status, "error", "the write landed and its answer was lost");
    writer.change(moveNode(scene(), "rect-1", 99, 0));

    const decision = await resolveReconnect({
      channels: { scene: writer, interiorPending: () => false, interiorResolve: async () => "none" },
      answer: advanced,
    });

    assert.equal(decision.kind, "resume", "our own advance is replayed before the decision, not offered as a choice");
    assert.equal(sends[1]?.requestId, sends[0]?.requestId, "the receipt is asked under the uncertain identity");
    assert.equal(sends[1]?.x, 50, "the replay repeats the uncertain body");
    assert.equal(writer.state.seq, 5, "the confirmed sequence is the one the refetch reported");
    assert.equal(writer.state.dirty, true, "the later edit was not released by the resolution");
    assert.equal(sends.length, 2, "no later edit leaves during the resolution");
    assert.equal(writer.state.scene.frames[0]?.nodes?.find((node) => node.id === "rect-1")?.x, 139);
  } finally {
    writer.dispose();
  }
});

test("a newer head another writer produced still decides through the screen coordinator", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answered = false;
  const { writer } = sceneWriter((send) => {
    if (!answered) {
      answered = true;
      return failure("network");
    }
    return send.expectedSeq === 4 ? failure("concurrent_edit") : { ok: true, value: saved(5) };
  });
  try {
    writer.change(moveNode(scene(), "rect-1", 10, 0));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    writer.change(moveNode(scene(), "rect-1", 99, 0));

    const decision = await resolveReconnect({
      channels: { scene: writer, interiorPending: () => false, interiorResolve: async () => "none" },
      answer: advanced,
    });

    assert.equal(decision.kind, "decide", "a foreign advance keeps the decision for the person");
    assert.equal(writer.state.status, "conflict", "the replay was refused, so the tab is in conflict");
    assert.equal(writer.state.seq, 4, "the conflicting position is kept");
    assert.equal(writer.state.dirty, true, "the local edit is still there");
  } finally {
    writer.dispose();
  }
});

test("a gap draft keeps saving through the coordinator while work is pending", async () => {
  const { writer } = sceneWriter(() => ({ ok: true, value: saved() }));
  try {
    writer.adoptSeq(6);
    writer.change(moveNode(scene(), "rect-1", 12, 0));
    const decision = await resolveReconnect({
      channels: {
        scene: writer,
        interiorPending: () => true,
        interiorResolve: async () => "unresolved",
      },
      answer: { kind: "scene", draft: { ...draft(), seq: 5 } },
    });
    assert.deepEqual(decision, { kind: "resume" });
  } finally {
    writer.dispose();
  }
});

test("an unanswered artboard write is resolved by its receipt before the decision", async () => {
  const calls: string[] = [];
  const transport: InteriorWriteTransport = {
    write: async (_frameId, body) => {
      calls.push(`write:${body.opId}`);
      return { kind: "timeout" };
    },
    state: async (_frameId, opId) => {
      calls.push(`state:${opId}`);
      return { seq: 5, htmlDigest: DIGEST, opSeq: 5, opHtmlDigest: DIGEST, opApplied: true };
    },
  };
  let pending = true;
  const resolved: string[] = [];
  const { writer, sends } = sceneWriter(() => ({ ok: true, value: saved() }));
  try {
    const decision = await resolveReconnect({
      channels: {
        scene: writer,
        interiorPending: () => pending,
        interiorResolve: async () => {
          const outcome = await retryInteriorWrite({
            transport,
            frameId: textBatch().frameId,
            ops: textBatch().ops,
            opId: textBatch().opId,
            baseSeq: 4,
            baseDigest: DIGEST,
          });
          resolved.push(outcome.status);
          pending = false;
          return outcome.status === "written" ? "settled" : "unresolved";
        },
      },
      answer: advanced,
    });

    assert.deepEqual(resolved, ["written"], "the artboard receipt is read before any decision");
    assert.deepEqual(
      calls,
      ["state:op-text-1"],
      "the receipt is read first, with the same op identity, before any write",
    );
    assert.equal(decision.kind, "adopt", "with both channels clean the newer head is adopted");
    assert.equal(sends.length, 0, "the scene writer was not asked to send anything");
  } finally {
    writer.dispose();
  }
});

test("a resolution that cannot reach the server keeps both channels and offers a retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { writer, sends } = sceneWriter(() => failure("network"));
  try {
    writer.change(moveNode(scene(), "rect-1", 10, 0));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    writer.change(moveNode(scene(), "rect-1", 99, 0));

    const decision = await resolveReconnect({
      channels: { scene: writer, interiorPending: () => false, interiorResolve: async () => "none" },
      answer: advanced,
    });

    assert.equal(decision.kind, "offline", "an unresolved replay is a connection problem, not a decision");
    assert.equal(writer.state.seq, 4, "nothing was adopted");
    assert.equal(sends.length, 2, "the replay was attempted with the uncertain identity");
    assert.equal(sends[1]?.requestId, sends[0]?.requestId);
  } finally {
    writer.dispose();
  }
});

test("the canvas screen resolves the uncertain channels before it decides", () => {
  const page = canvasEditorSource();
  assert.match(page, /resolveReconnect\(/, "the screen routes a refetch through the resolver");
  assert.match(page, /interiorResolve: writes\.resolvePending/, "the artboard channel resolves its receipt first");
  assert.match(page, /scene: controller/, "the resolver is given the live scene writer");
  assert.match(
    page,
    /artboardFailure: interiorError[\s\S]*?retry: !writes\.paused/,
    "the artboard retry is not offered while the tab is paused",
  );
});
