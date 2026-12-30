import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { moveNode } from "../apps/dashboard/src/canvas/scene-api.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { resolveReconnect } from "../apps/dashboard/src/canvas/scene-reconnect-coordinator.ts";
import type { SceneRefetchAnswer } from "../apps/dashboard/src/canvas/scene-reconcile.ts";
import { releaseCanvas } from "../apps/dashboard/src/canvas/canvas-retention.ts";
import { interiorChannel, releaseInteriorChannel } from "../apps/dashboard/src/canvas/interior-retention.ts";
import { retryInteriorWrite, type InteriorWriteTransport } from "../apps/dashboard/src/canvas/interior-write.ts";
import { AUTOSAVE_MS } from "../apps/dashboard/src/canvas/autosave.ts";
import { DIGEST, TAB, draft, failure, flush, saved, scene, textBatch } from "./helpers/reconnect-fixtures.ts";
import { canvasEditorSource } from "./helpers/canvas-source.ts";

await import("./helpers/register-hook-runtime.ts");

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly unmount: () => void;
  props: unknown;
  value: unknown;
};

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };
const WRITES = new URL("../apps/dashboard/src/canvas/hooks/useInteriorWrites.ts", import.meta.url).href;
const { useInteriorWrites } = (await import(WRITES)) as {
  useInteriorWrites: (input: unknown) => {
    readonly holdsEdits: boolean;
    readonly holdsEditsNow: () => boolean;
  };
};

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

const adoptBranchOf = (page: string): string => {
  const branch = /if \(decision\.kind === "adopt"\) \{[\s\S]*?\n      \}/.exec(page)?.[0];
  assert.ok(branch, "the screen still has one adopt branch");
  return branch;
};

test("the screen keeps a remote head waiting while an interior draft is held, then adopts it after the draft ends", () => {
  const page = canvasEditorSource();
  const adopt = adoptBranchOf(page);
  assert.match(
    adopt,
    /if \(removalDraft\.current === null && !holdsInteriorEdits\(\)\) adoptRemote\(decision\.draft\);/,
    "a held draft does not adopt the remote head",
  );
  assert.match(adopt, /newestRemoteDraft\(removalDraft\.current, decision\.draft\)/);
  assert.match(adopt, /catchUp\.current\(waiting\)/, "a held draft routes the remote head through catch-up");
  assert.doesNotMatch(adopt, /forgetInteriorEdits\(|\.suspend\(|\.pause\(/, "nothing is discarded or paused");
  const catchUp = /catchUp\.current = \(document\) => \{[\s\S]*?\n  \};/.exec(page)?.[0];
  assert.ok(catchUp, "the catch-up stays one function");
  assert.match(catchUp, /newestRemoteDraft\(removalDraft\.current, document\)/);
  assert.match(catchUp, /if \(newest\.seq >= seq && settledForServer\(\)\) \{[\s\S]*?adoptRemote\(newest\)/);
  assert.match(catchUp, /removalDraft\.current = newest;[\s\S]*?setCatchingUp\(true\);/);
  assert.match(catchUp, /session\.current\?\.raiseWriteBase\(newest\.seq\)/);
});

test("two remote versions while a draft is held keep the waiting draft with the highest sequence", () => {
  const page = canvasEditorSource();
  assert.match(
    page,
    /const newestRemoteDraft = \(waiting: SceneDraft \| null, next: SceneDraft\): SceneDraft =>\s*waiting === null \|\| next\.seq > waiting\.seq \? next : waiting;/,
    "the waiting draft is replaced only by a newer sequence",
  );
  const catchUp = /catchUp\.current = \(document\) => \{[\s\S]*?\n  \};/.exec(page)?.[0];
  assert.ok(catchUp);
  assert.match(catchUp, /newestRemoteDraft\(removalDraft\.current, document\)/);
});

test("a draft whose element was removed by another editor clears the selection and shows the lost edit notice", () => {
  const page = canvasEditorSource();
  assert.match(
    page,
    /if \(clearRemovedSelection\(waiting\)\) setEditLost\(true\);/,
    "a removed element with a draft is not silent",
  );
  const clearRemoved = /const clearRemovedSelection = useCallback\([\s\S]*?\n  \);/.exec(page)?.[0];
  assert.ok(clearRemoved, "the removed selection helper stays one function");
  assert.match(clearRemoved, /elementRemovedIn\(document, editingText\.frameId, editingText\.hit\.id\)/);
  assert.match(clearRemoved, /forgetInteriorElement\(editingText\.frameId, editingText\.hit\.id\)/);
});

test("a text edited on the canvas holds the remote head like a field draft", () => {
  const page = canvasEditorSource();
  assert.match(adoptBranchOf(page), /holdsInteriorEdits\(\)/);
  assert.match(page, /interiorTextRef\.current !== null/, "an open canvas text edit is an interior draft");
  assert.match(page, /pendingTextStopsRef\.current\.size > 0/, "a closing canvas text edit is an interior draft");
});

test("a draft confirmed while a remote head waits keeps the digest the canvas showed", () => {
  const page = canvasEditorSource();
  assert.match(
    page,
    /if \(removalDraft\.current !== null && bound\(pickFrameId\)\) return;/,
    "a newer preview never rebinds the frame while a head waits",
  );
  assert.match(
    adoptBranchOf(page),
    /if \(removalDraft\.current === null && !holdsInteriorEdits\(\)\) adoptRemote\(decision\.draft\);/,
    "the shown digest and the waiting head are kept together",
  );
});

test("no draft still adopts a newer head at once", () => {
  const page = canvasEditorSource();
  assert.match(
    adoptBranchOf(page),
    /if \(removalDraft\.current === null && !holdsInteriorEdits\(\)\) adoptRemote\(decision\.draft\);/,
    "a clean tab with no open draft adopts the newest head immediately",
  );
});

test("the screen asks the live artboard queue after the receipt settles", async () => {
  const page = canvasEditorSource();
  assert.match(page, /interiorPending: writes\.holdsEditsNow\b/, "the screen passes the live check");
  assert.doesNotMatch(
    page,
    /interiorPending: \(\) => writes\.holdsEdits\b/,
    "the screen does not pass the value of one render",
  );
  const channel = interiorChannel(TAB);
  channel.batches = [textBatch()];
  const { writer } = sceneWriter(() => ({ ok: true, value: saved() }));
  const MountWrites = (given: { readonly session: { readonly current: SceneAutosave | null } }) =>
    useInteriorWrites({ artifactId: TAB, frame: null, session: given.session });
  try {
    canvasHookRuntime.mount(MountWrites as never, { session: { current: writer } });
    const writes = () =>
      canvasHookRuntime.value as {
        readonly holdsEdits: boolean;
        readonly holdsEditsNow: () => boolean;
      };
    assert.equal(writes().holdsEdits, true, "the render sees the pending edit");
    assert.equal(writes().holdsEditsNow(), true, "the live check sees the pending edit");
    const decision = await resolveReconnect({
      channels: {
        scene: writer,
        interiorPending: writes().holdsEditsNow,
        interiorResolve: async () => {
          channel.batches = [];
          return "settled";
        },
      },
      answer: advanced,
    });
    assert.equal(writes().holdsEdits, true, "the render value is still the old one");
    assert.equal(writes().holdsEditsNow(), false, "the live check sees the settled receipt");
    assert.equal(decision.kind, "adopt", "the first read with both changes is adopted after the receipt settles");
    channel.batches = [textBatch({ opId: "op-text-2" })];
    const second = await resolveReconnect({
      channels: {
        scene: writer,
        interiorPending: writes().holdsEditsNow,
        interiorResolve: async () => {
          channel.batches = [textBatch({ opId: "op-text-3" })];
          return "settled";
        },
      },
      answer: advanced,
    });
    assert.equal(second.kind, "decide", "a second own edit that is still pending keeps the decision");
  } finally {
    canvasHookRuntime.unmount();
    channel.batches = [];
    releaseInteriorChannel(TAB);
    writer.dispose();
  }
});
