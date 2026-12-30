import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { moveNode } from "../apps/dashboard/src/canvas/scene-api.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { interiorChannel, interiorChannelHoldsEdits } from "../apps/dashboard/src/canvas/interior-retention.ts";
import {
  beforeUnloadWarning,
  canvasHoldsUnconfirmed,
  installUnloadWarning,
  releaseCanvas,
  retainWriter,
  retainedWriter,
  tabHoldsUnconfirmed,
  type UnloadGuardHost,
} from "../apps/dashboard/src/canvas/canvas-retention.ts";
import { sendInteriorWrite, type InteriorWriteTransport } from "../apps/dashboard/src/canvas/interior-write.ts";
import { AUTOSAVE_MS } from "../apps/dashboard/src/canvas/autosave.ts";
import {
  DIGEST,
  TAB,
  draft,
  failure,
  flush,
  keptWriter,
  saved,
  scene,
  textBatch,
  unloadEvent,
} from "./helpers/reconnect-fixtures.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  releaseCanvas(TAB);
});

test("a canvas and a pending text-only artboard edit stay in the tab and both warn before leaving", () => {
  const writer = keptWriter(async () => ({ ok: true, value: saved() }));
  const channel = interiorChannel(TAB);
  channel.batches.push(textBatch());
  try {
    assert.equal(interiorChannelHoldsEdits(channel), true, "a queued text-only edit holds the interior channel");
    assert.equal(canvasHoldsUnconfirmed(TAB), true, "a text-only edit alone is unconfirmed work");
    assert.equal(tabHoldsUnconfirmed(), true, "the tab warns with only an artboard edit pending");
    assert.equal(beforeUnloadWarning(tabHoldsUnconfirmed)(unloadEvent()), undefined);
    const onlyInterior = unloadEvent();
    beforeUnloadWarning(tabHoldsUnconfirmed)(onlyInterior);
    assert.equal(onlyInterior.prevented, true, "leaving with an unconfirmed artboard edit asks first");
    assert.equal(onlyInterior.returnValue, "", "the prompt is opened the way browsers require");

    channel.batches = [];
    writer.change(moveNode(scene(), "rect-1", 30, 0));
    assert.equal(canvasHoldsUnconfirmed(TAB), true, "an unsaved scene alone is unconfirmed work");
    const onlyScene = unloadEvent();
    beforeUnloadWarning(tabHoldsUnconfirmed)(onlyScene);
    assert.equal(onlyScene.prevented, true, "leaving with an unsaved scene asks first");

    releaseCanvas(TAB);
    assert.equal(tabHoldsUnconfirmed(), false, "a released canvas stops warning");
    const clean = unloadEvent();
    beforeUnloadWarning(tabHoldsUnconfirmed)(clean);
    assert.equal(clean.prevented, false, "nothing pending means no prompt");
  } finally {
    writer.dispose();
  }
});

test("the tab installs its before-unload warning once per host", () => {
  const listeners: string[] = [];
  const host: UnloadGuardHost = {
    addEventListener: (type) => {
      listeners.push(type);
    },
  };
  installUnloadWarning(host, () => false);
  installUnloadWarning(host, () => false);
  assert.deepEqual(listeners, ["beforeunload"], "one listener serves the whole tab");
  const second: UnloadGuardHost = { addEventListener: () => listeners.push("second") };
  installUnloadWarning(second, () => false);
  assert.equal(listeners.includes("second"), true, "another host gets its own listener");
});

test("a save whose answer was lost replays the same identity and body after a remount", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: { requestId: string; scene: string }[] = [];
  let online = false;
  const writer = keptWriter(async (next, _seq, requestId) => {
    sent.push({ requestId, scene: JSON.stringify(next) });
    return online ? { ok: true, value: saved() } : failure("network");
  });
  try {
    const local = moveNode(scene(), "rect-1", 18, 0);
    writer.change(local);
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.equal(writer.state.status, "error", "a lost answer is not a saved draft");

    writer.park();
    const mirrored: string[] = [];
    writer.reattach(
      (state) => {
        mirrored.push(state.status);
      },
      () => {},
    );
    assert.equal(mirrored.at(-1), "error", "the remounted editor sees the retained failure");
    online = true;
    writer.retry();
    t.mock.timers.tick(AUTOSAVE_MS);
    await flush();
    assert.equal(sent.length, 2, "the retry sends the same work again");
    assert.equal(sent[1]?.requestId, sent[0]?.requestId, "the retried write keeps its exact identity");
    assert.equal(sent[1]?.scene, sent[0]?.scene, "the retried write keeps its exact body");
    assert.equal(writer.state.status, "saved");
  } finally {
    writer.dispose();
  }
});

test("an interrupted artboard write reads its receipt before any later change is sent", async () => {
  const calls: string[] = [];
  const transport: InteriorWriteTransport = {
    write: async (_frameId, body) => {
      calls.push(`write:${body.opId}`);
      return { kind: "timeout" };
    },
    state: async (_frameId, opId) => {
      calls.push(`state:${opId}`);
      return { seq: 7, htmlDigest: DIGEST, opSeq: 7, opHtmlDigest: DIGEST, opApplied: true };
    },
  };
  const outcome = await sendInteriorWrite({
    transport,
    frameId: "frame-1",
    ops: textBatch().ops,
    opId: "op-text-1",
    baseSeq: 4,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "written", seq: 7, htmlDigest: DIGEST, applied: null });
  assert.deepEqual(
    calls,
    ["write:op-text-1", "state:op-text-1"],
    "the receipt of the unanswered write is read with the same op identity and nothing is sent twice",
  );
});

test("retaining a writer twice keeps the one instance and a query answer never replaces it", () => {
  const writer = keptWriter(async () => ({ ok: true, value: saved() }));
  const other = new SceneAutosave(
    draft(),
    async () => ({ ok: true, value: saved() }),
    () => {},
    () => {},
  );
  try {
    assert.equal(retainWriter(TAB, writer), writer);
    assert.equal(retainedWriter(TAB), writer, "the tab holds exactly one writer per artifact");
    retainWriter(TAB, other);
    assert.equal(retainedWriter(TAB), other, "a replacement parks the previous writer");
    assert.equal(other.state.seq, 4);
  } finally {
    writer.dispose();
    other.dispose();
  }
});
