import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { SceneFrame } from "@artiflow/domain/scene";

await import("./helpers/register-hook-runtime.ts");

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly unmount: () => void;
  props: unknown;
  value: unknown;
};

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };
const SESSION = new URL("../apps/dashboard/src/canvas/hooks/useInteriorSession.ts", import.meta.url).href;
const { useInteriorSession } = (await import(SESSION)) as {
  useInteriorSession: (props: unknown) => Session;
};

type Target = { readonly frameId: string; readonly nodeId: string; readonly name: string };
type Failure = { readonly code: string | null; readonly frameId?: string };
type Deferred<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
};
type Session = {
  readonly interiorChannel: { current: unknown };
  readonly interiorEditIssue: { readonly target: Target; readonly reason: string } | null;
  readonly interiorWriteRefusal: {
    readonly frameId: string;
    readonly nodeId: string;
    readonly property: string;
  } | null;
  readonly interiorSelection: { readonly frameId: string; readonly hit: { readonly id: string } } | null;
  readonly setInteriorSelection: (selection: unknown) => void;
  readonly interiorPatchPending: Target | null;
  readonly propertyEdits: {
    readonly hold: (field: string, save: () => void) => void;
    readonly flush: () => void;
  };
  readonly requestInteriorSnapshot: () => void;
  readonly requestInteriorPatch: (target: Target, ops: readonly unknown[]) => void;
  readonly beforeInteriorStructure: (op: string) => void;
  readonly forgetInteriorEdits: () => void;
  readonly forgetInteriorElement: (frameId: string, nodeId: string) => void;
  readonly onInteriorReply: (reply: unknown) => void;
};

const frameOf = (id: string): SceneFrame =>
  ({ id, name: id, x: 0, y: 0, w: 10, h: 10, page: "page-1", html: "<p>x</p>", mode: "fixed" }) as never;
const propsOf = (frameId: string, key = `key-${frameId}`) => ({ frameId, key });
const A: Target = { frameId: "orders", nodeId: "0/1", name: "<p> in Orders" };
const B: Target = { frameId: "orders", nodeId: "0/2", name: "<button> in Orders" };
const width = (value: string) => [{ kind: "inline-style", name: "width", value }];

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const open = (options: { readonly holdFailure?: boolean } = {}) => {
  const sent: { nodeId: string; frameId?: string; value: string; name?: string }[] = [];
  const patches: { id: string; nodeId: string; digest: string }[] = [];
  const failures: Deferred<Failure>[] = [];
  let snapshotId = "";
  const Harness = (given: { frameId: string; key: string }) =>
    useInteriorSession({
      interiorKey: given.key,
      frame: frameOf(given.frameId),
      artboardView: { frameId: given.frameId, pageId: "page-1" },
      interaction: null,
      writesSettled: true,
      onInteriorOp: (
        ops: readonly { nodeId: string; ops: readonly { value: string }[] }[],
        _fallback: unknown,
        frameId?: string,
        name?: string,
      ) => {
        for (const op of ops) sent.push({ nodeId: op.nodeId, frameId, value: op.ops[0]?.value ?? "", name });
        if (options.holdFailure !== true) return undefined;
        const failure = deferred<Failure>();
        failures.push(failure);
        return { failure: failure.promise };
      },
    });
  canvasHookRuntime.mount(Harness as never, propsOf("orders"));
  const session = () => canvasHookRuntime.value as Session;
  session().interiorChannel.current = {
    snapshot: (id: string) => {
      snapshotId = id;
    },
    patch: (id: string, request: { nodeId: string; digest: string }) => patches.push({ id, ...request }),
  };
  const read = (digest: string) => {
    session().requestInteriorSnapshot();
    session().onInteriorReply({
      kind: "snapshot",
      requestId: snapshotId,
      snapshot: { digest, root: { id: "0", tag: "body", styles: {}, children: [] } },
    });
  };
  read("d".repeat(16));
  return {
    session,
    sent,
    patches,
    failures,
    fail: (index: number) => failures[index]?.resolve({ code: "network" }),
    show: (frameId: string, key?: string) => {
      canvasHookRuntime.props = propsOf(frameId, key);
      canvasHookRuntime.render();
    },
    answer: (index: number, digest = "e".repeat(16)) =>
      session().onInteriorReply({
        kind: "patch",
        requestId: patches[index]?.id,
        nodeId: patches[index]?.nodeId,
        digest,
        changed: true,
      }),
    refuse: (index: number, reason: string) =>
      session().onInteriorReply({ kind: "error", requestId: patches[index]?.id, reason }),
  };
};

afterEach(() => canvasHookRuntime.unmount());

test("a value held for one element is saved on that element after the selection moved on", () => {
  const canvas = open();
  canvas.session().propertyEdits.hold("interior", () => canvas.session().requestInteriorPatch(A, width("240px")));
  canvas.session().propertyEdits.flush();
  canvas.answer(0);
  assert.deepEqual(canvas.sent, [{ nodeId: "0/1", frameId: "orders", value: "240px", name: A.name }]);
});

test("a slow save of A never carries B and B waits for the digest A left", () => {
  const canvas = open();
  canvas.session().requestInteriorPatch(A, width("240px"));
  canvas.session().requestInteriorPatch(B, width("80px"));
  assert.equal(canvas.patches.length, 1, "one change at a time");
  assert.equal(canvas.session().interiorPatchPending?.nodeId, "0/1", "the progress belongs to A");
  canvas.answer(0);
  assert.deepEqual([canvas.patches[1]?.nodeId, canvas.patches[1]?.digest], ["0/2", "e".repeat(16)]);
  canvas.answer(1, "f".repeat(16));
  assert.deepEqual(
    canvas.sent.map((entry) => [entry.nodeId, entry.value]),
    [
      ["0/1", "240px"],
      ["0/2", "80px"],
    ],
  );
});

test("moving to another artboard saves an unanswered value once on its own artboard", () => {
  const canvas = open();
  canvas.session().requestInteriorPatch(A, width("240px"));
  canvas.session().requestInteriorPatch(B, width("80px"));
  canvas.show("checkout");
  canvas.answer(0);
  assert.deepEqual(
    canvas.sent.map((entry) => [entry.frameId, entry.nodeId, entry.value]),
    [
      ["orders", "0/1", "240px"],
      ["orders", "0/2", "80px"],
    ],
  );
  assert.equal(canvas.session().interiorPatchPending, null);
});

test("a refused save stays attached to the element that caused it", () => {
  const canvas = open();
  canvas.session().requestInteriorPatch(A, width("240px"));
  canvas.refuse(0, "missing-node");
  assert.deepEqual(canvas.session().interiorEditIssue, { target: A, reason: "missing-node" });
  assert.deepEqual(canvas.sent, []);
});

test("deleting the element discards its value instead of editing the sibling that takes its place", () => {
  const canvas = open();
  canvas.session().propertyEdits.hold("interior", () => canvas.session().requestInteriorPatch(A, width("240px")));
  canvas.session().beforeInteriorStructure("remove");
  canvas.session().propertyEdits.flush();
  assert.deepEqual([canvas.patches, canvas.sent], [[], []]);
});

test("content replaced from outside, or lost access, discards what was typed for the old content", () => {
  const canvas = open();
  const hold = () =>
    canvas.session().propertyEdits.hold("interior", () => canvas.session().requestInteriorPatch(A, width("240px")));
  hold();
  canvas.show("orders", "key-orders-remote");
  canvas.session().propertyEdits.flush();
  hold();
  canvas.session().forgetInteriorEdits();
  canvas.session().propertyEdits.flush();
  assert.deepEqual([canvas.patches, canvas.sent], [[], []]);
});

test("removing an element clears its refused notice", async () => {
  const canvas = open({ holdFailure: true });
  canvas.session().requestInteriorPatch(A, width("240px"));
  canvas.answer(0);
  canvas.fail(0);
  await Promise.resolve();
  assert.deepEqual(
    [canvas.session().interiorWriteRefusal?.frameId, canvas.session().interiorWriteRefusal?.nodeId],
    ["orders", "0/1"],
  );
  canvas.session().forgetInteriorElement("orders", "0/1");
  assert.equal(canvas.session().interiorWriteRefusal, null);
});

test("a failure that arrives after its element was removed leaves no notice", async () => {
  const canvas = open({ holdFailure: true });
  canvas.session().requestInteriorPatch(A, width("240px"));
  canvas.answer(0);
  canvas.session().forgetInteriorElement("orders", "0/1");
  canvas.fail(0);
  await Promise.resolve();
  assert.equal(canvas.session().interiorWriteRefusal, null);
});

test("removing an element clears its notice while another element stays selected", async () => {
  const canvas = open({ holdFailure: true });
  canvas.session().requestInteriorPatch(A, width("240px"));
  canvas.answer(0);
  canvas.fail(0);
  await Promise.resolve();
  const selection = {
    frameId: "orders",
    pageId: "page-1",
    hit: { id: "0/2", ancestors: [], tag: "button", box: { x: 0, y: 0, width: 10, height: 10 } },
  };
  canvas.session().setInteriorSelection(selection);
  canvas.session().forgetInteriorElement("orders", "0/1");
  assert.equal(canvas.session().interiorWriteRefusal, null);
  assert.equal(canvas.session().interiorSelection?.hit.id, "0/2");
});

test("removing another element keeps the notice of the refused one", async () => {
  const canvas = open({ holdFailure: true });
  canvas.session().requestInteriorPatch(B, width("80px"));
  canvas.answer(0);
  canvas.fail(0);
  await Promise.resolve();
  canvas.session().forgetInteriorElement("orders", "0/1");
  assert.equal(canvas.session().interiorWriteRefusal?.nodeId, "0/2");
});

test("a failure that arrives after all held edits are discarded leaves no notice", async () => {
  const canvas = open({ holdFailure: true });
  canvas.session().requestInteriorPatch(A, width("240px"));
  canvas.answer(0);
  canvas.session().forgetInteriorEdits();
  canvas.fail(0);
  await Promise.resolve();
  assert.equal(canvas.session().interiorWriteRefusal, null);
});

test("forgetting another element keeps the open draft and flush saves it once", () => {
  const canvas = open();
  canvas.session().setInteriorSelection({
    frameId: "orders",
    pageId: "page-1",
    hit: { id: "0/2", ancestors: [], tag: "button", box: { x: 0, y: 0, width: 10, height: 10 } },
  });
  canvas.session().propertyEdits.hold("interior", () => canvas.session().requestInteriorPatch(B, width("80px")));
  canvas.session().forgetInteriorElement("orders", "0/1");
  canvas.session().propertyEdits.flush();
  assert.equal(canvas.patches.length, 1);
  canvas.answer(0);
  assert.deepEqual(canvas.sent, [{ nodeId: "0/2", frameId: "orders", value: "80px", name: B.name }]);
});

test("forgetting the selected element drops its open draft", () => {
  const canvas = open();
  canvas.session().setInteriorSelection({
    frameId: "orders",
    pageId: "page-1",
    hit: { id: "0/1", ancestors: [], tag: "p", box: { x: 0, y: 0, width: 10, height: 10 } },
  });
  canvas.session().propertyEdits.hold("interior", () => canvas.session().requestInteriorPatch(A, width("240px")));
  canvas.session().forgetInteriorElement("orders", "0/1");
  canvas.session().propertyEdits.flush();
  assert.deepEqual([canvas.patches, canvas.sent], [[], []]);
});
