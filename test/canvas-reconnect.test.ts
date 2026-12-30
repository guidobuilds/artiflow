import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { readFileSync } from "node:fs";

import { getScene, moveNode } from "../apps/dashboard/src/canvas/scene-api.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { reconnectDecisionOf, type SceneRefetchAnswer } from "../apps/dashboard/src/canvas/scene-reconcile.ts";
import {
  interiorChannel,
  interiorChannelHoldsEdits,
  interiorChannelSettled,
} from "../apps/dashboard/src/canvas/interior-retention.ts";
import { canvasHoldsUnconfirmed, releaseCanvas } from "../apps/dashboard/src/canvas/canvas-retention.ts";
import { AUTOSAVE_MS } from "../apps/dashboard/src/canvas/autosave.ts";
import { TAB, draft, failure, flush, keptWriter, saved, scene, textBatch } from "./helpers/reconnect-fixtures.ts";
import { canvasEditorSource } from "./helpers/canvas-source.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  releaseCanvas(TAB);
});

test("a refetch answered with 503 keeps the draft the editor already holds", () => {
  const writer = keptWriter(async () => ({ ok: true, value: saved() }));
  const local = moveNode(scene(), "rect-1", 44, 0);
  writer.change(local);
  const answer: SceneRefetchAnswer = { kind: "failed", code: "network" };
  try {
    const decision = reconnectDecisionOf({ scene: writer.state, interiorPending: false, answer });
    assert.deepEqual(decision, { kind: "offline", code: "network" }, "a failed refetch is not an adoption");
    assert.deepEqual(writer.state.scene, local, "the edit on screen survives the failed refetch");
    assert.equal(writer.state.dirty, true);
    assert.equal(writer.state.seq, 4, "nothing was adopted from a failed answer");
    assert.equal(canvasHoldsUnconfirmed(TAB), true, "the edit is still kept in the tab");

    const forbidden: SceneRefetchAnswer = { kind: "failed", code: "forbidden" };
    assert.deepEqual(
      reconnectDecisionOf({ scene: writer.state, interiorPending: false, answer: forbidden }),
      { kind: "readonly", code: "forbidden" },
      "a revoked permission is a read-only decision, not a network failure",
    );
  } finally {
    writer.dispose();
  }
});

test("the same base resumes, a newer remote head is adopted only with both channels clean, and a pending edit decides", () => {
  const writer = keptWriter(async () => ({ ok: true, value: saved() }));
  const channel = interiorChannel(TAB);
  try {
    const same = reconnectDecisionOf({
      scene: writer.state,
      interiorPending: false,
      answer: { kind: "scene", draft: draft() },
    });
    assert.deepEqual(same, { kind: "resume" }, "the same sequence resumes instead of resetting");

    const ahead = reconnectDecisionOf({
      scene: writer.state,
      interiorPending: false,
      answer: { kind: "scene", draft: { ...draft(), seq: 9 } },
    });
    assert.equal(ahead.kind, "adopt");
    assert.equal(ahead.kind === "adopt" ? ahead.draft.seq : 0, 9, "a clean tab adopts the newer head");

    writer.change(moveNode(scene(), "rect-1", 12, 0));
    const dirty = reconnectDecisionOf({
      scene: writer.state,
      interiorPending: false,
      answer: { kind: "scene", draft: { ...draft(), seq: 9 } },
    });
    assert.equal(dirty.kind, "decide", "an unsaved scene pauses instead of adopting");

    const clean = new SceneAutosave(
      draft(),
      async () => ({ ok: true, value: saved() }),
      () => {},
      () => {},
    );
    channel.batches.push(textBatch());
    try {
      const interior = reconnectDecisionOf({
        scene: clean.state,
        interiorPending: interiorChannelHoldsEdits(channel),
        answer: { kind: "scene", draft: { ...draft(), seq: 9 } },
      });
      assert.equal(interior.kind, "decide", "an unconfirmed artboard edit also pauses the adoption");
    } finally {
      clean.dispose();
    }
  } finally {
    channel.batches = [];
    writer.dispose();
  }
});

test("a read in the gap between the seen and written versions adopts when clean and resumes while work is pending", () => {
  const writer = new SceneAutosave(
    draft(),
    async () => ({ ok: true, value: saved() }),
    () => {},
    () => {},
  );
  try {
    writer.adoptSeq(6);
    assert.equal(writer.state.seq, 6);
    assert.equal(writer.state.seenSeq, 4);
    const gap: SceneRefetchAnswer = { kind: "scene", draft: { ...draft(), seq: 5, revisionId: "r5" } };
    assert.deepEqual(
      reconnectDecisionOf({ scene: writer.state, interiorPending: false, answer: gap }),
      { kind: "adopt", draft: gap.draft },
      "a clean canvas adopts the server version in the gap",
    );
    assert.deepEqual(
      reconnectDecisionOf({ scene: writer.state, interiorPending: true, answer: gap }),
      { kind: "resume" },
      "a queued interior write keeps saving in the gap",
    );
    writer.change(moveNode(scene(), "rect-1", 12, 0));
    assert.deepEqual(
      reconnectDecisionOf({ scene: writer.state, interiorPending: false, answer: gap }),
      { kind: "resume" },
      "a dirty scene keeps saving in the gap",
    );
  } finally {
    writer.dispose();
  }
});

test("the three draft ranges follow the seen version and keep the newer-head behavior", () => {
  const writer = new SceneAutosave(
    draft(),
    async () => ({ ok: true, value: saved() }),
    () => {},
    () => {},
  );
  try {
    const seen: SceneRefetchAnswer = { kind: "scene", draft: { ...draft(), seq: 4 } };
    assert.deepEqual(
      reconnectDecisionOf({
        scene: writer.state,
        interiorPending: true,
        answer: { kind: "scene", draft: { ...draft(), seq: 3 } },
      }),
      { kind: "resume" },
      "a draft at or below the seen version brings nothing new",
    );
    assert.deepEqual(reconnectDecisionOf({ scene: writer.state, interiorPending: false, answer: seen }), {
      kind: "resume",
    });
    const ahead: SceneRefetchAnswer = { kind: "scene", draft: { ...draft(), seq: 7 } };
    assert.deepEqual(
      reconnectDecisionOf({ scene: writer.state, interiorPending: false, answer: ahead }),
      { kind: "adopt", draft: ahead.draft },
      "a draft beyond the write base adopts when the canvas is clean",
    );
    assert.equal(
      reconnectDecisionOf({ scene: writer.state, interiorPending: true, answer: ahead }).kind,
      "decide",
      "a draft beyond the write base pauses when an interior write is pending",
    );
    writer.change(moveNode(scene(), "rect-1", 12, 0));
    assert.equal(
      reconnectDecisionOf({ scene: writer.state, interiorPending: false, answer: ahead }).kind,
      "decide",
      "a draft beyond the write base pauses when the scene is dirty",
    );
  } finally {
    writer.dispose();
  }
});

test("a conflict answer keeps the local scene and pauses instead of taking the remote head", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writer = keptWriter(async () => failure("concurrent_edit"));
  try {
    const local = moveNode(scene(), "rect-1", 60, 0);
    writer.change(local);
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.equal(writer.state.status, "conflict");
    const decision = reconnectDecisionOf({
      scene: writer.state,
      interiorPending: false,
      answer: { kind: "scene", draft: { ...draft(), seq: 9 } },
    });
    assert.equal(decision.kind, "decide", "a conflict is never resolved by adopting the newer head");
    assert.deepEqual(writer.state.scene, local, "the local edit is still there after a 409");
  } finally {
    writer.dispose();
  }
});

test("a confirmed discard that fails its own GET keeps the scene and the interior queue", async () => {
  const writer = keptWriter(async () => failure("network"));
  const channel = interiorChannel(TAB);
  channel.batches.push(textBatch());
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  try {
    const local = moveNode(scene(), "rect-1", 70, 0);
    writer.change(local);
    assert.equal(writer.beginReload(), true, "a confirmed discard starts from a valid base");
    const answer = await getScene(TAB);
    assert.equal(answer.ok, false);
    writer.reject(answer.ok ? "unexpected" : answer.code);

    assert.deepEqual(writer.state.scene, local, "a failed discard keeps the local scene");
    assert.equal(writer.state.dirty, true);
    assert.equal(writer.state.seq, 4, "a failed discard does not move the sequence");
    assert.equal(channel.batches.length, 1, "a failed discard never clears the interior queue");
    assert.equal(interiorChannelSettled(channel), false, "the interior channel still holds an edit");

    const decision = reconnectDecisionOf({
      scene: writer.state,
      interiorPending: true,
      answer: { kind: "failed", code: "network" },
    });
    assert.equal(decision.kind, "offline", "the editor keeps both channels and offers a retry");
  } finally {
    channel.batches = [];
    writer.dispose();
  }
});

test("the canvas screen reuses the retained writer and reconciles a query answer instead of rebuilding", () => {
  const page = canvasEditorSource();
  assert.match(page, /retainedWriter\(/, "the screen asks the tab for the writer it already has");
  assert.match(page, /\.reattach\(/, "a remounted screen reattaches its state to the retained writer");
  assert.match(page, /resolveReconnect\(/, "every query answer goes through the reconnect coordinator");
  const status = readFileSync(new URL("../apps/dashboard/src/lib/artifact-status.ts", import.meta.url), "utf8");
  assert.match(status, /Keep in this tab/, "a newer remote head offers keeping the local work");
  assert.match(status, /Load from server/, "a newer remote head offers loading the server version");
  assert.match(page, /keep: keepLocal,/, "the screen wires keeping the local work");
  assert.match(page, /load: loadFromServer,/, "the screen wires loading the server version");
  assert.match(page, /retryRemote/, "a failed refetch offers a retry");
  assert.match(page, /resumeWriting\(/, "the same base resumes both channels without another click");
  assert.match(page, /suspend\(/, "a decision pauses the writer instead of dropping it");
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB/, "the tab keeps nothing on disk");
});
