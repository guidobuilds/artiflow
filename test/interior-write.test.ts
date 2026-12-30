import assert from "node:assert/strict";
import test from "node:test";

import {
  INTERIOR_WRITE_TIMEOUT_MS,
  interiorHtmlPath,
  parseInteriorWriteStateValue,
  parseInteriorWriteValue,
  interiorSettledOf,
  interiorWriteNoticeOf,
  retryInteriorWrite,
  sendInteriorWrite,
  type InteriorWriteBody,
  type InteriorWriteState,
  type InteriorWriteTransport,
} from "../apps/dashboard/src/canvas/interior-write.ts";
import type { ArtboardOp } from "../packages/domain/src/scene/artboard-edits.ts";

const DIGEST = "a".repeat(64);
const MOVED = "b".repeat(64);
const LATER = "c".repeat(64);
const OP_ID = "op-00000000-0000-4000-8000-000000000000";
const OPS: ArtboardOp[] = [{ kind: "patch", nodeId: "0/1/0", ops: [{ kind: "text", value: "Hi" }] }];

type Reply =
  | { readonly kind: "response"; readonly status: number; readonly body: unknown }
  | { readonly kind: "timeout" }
  | { readonly kind: "network" };

type Probe = {
  readonly transport: InteriorWriteTransport;
  readonly sent: InteriorWriteBody[];
  readonly reconciled: string[];
};

const transportOf = (
  replies: readonly Reply[],
  receipt: InteriorWriteState | ((opId: string) => InteriorWriteState | null) | null = {
    seq: 3,
    htmlDigest: DIGEST,
    opSeq: null,
    opHtmlDigest: null,
    opApplied: false,
  },
): Probe => {
  const sent: InteriorWriteBody[] = [];
  const reconciled: string[] = [];
  let index = 0;
  const readReceipt = typeof receipt === "function" ? receipt : () => receipt;
  const transport: InteriorWriteTransport = {
    write: async (_frameId, body, timeoutMs) => {
      sent.push(body);
      assert.equal(timeoutMs, INTERIOR_WRITE_TIMEOUT_MS);
      return replies[index++] ?? { kind: "timeout" };
    },
    state: async (_frameId, opId, timeoutMs) => {
      reconciled.push(opId);
      assert.equal(timeoutMs, INTERIOR_WRITE_TIMEOUT_MS, "the reconcile read is bounded like the write");
      return readReceipt(opId);
    },
  };
  return { transport, sent, reconciled };
};

const write = (
  replies: readonly Reply[],
  receipt?: InteriorWriteState | ((opId: string) => InteriorWriteState | null) | null,
  base: { baseSeq: number; baseDigest: string } = { baseSeq: 2, baseDigest: DIGEST },
) =>
  sendInteriorWrite({
    transport: transportOf(replies, receipt).transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: base.baseSeq,
    baseDigest: base.baseDigest,
  });

test("a confirmed write reports the sequence and the digest the server answered", async () => {
  const outcome = await write([
    { kind: "response", status: 200, body: { seq: 4, htmlDigest: MOVED, applied: 1, opId: OP_ID } },
  ]);
  assert.deepEqual(outcome, { status: "written", seq: 4, htmlDigest: MOVED, applied: 1 });
});

test("a write that changed nothing is not reported as a save", async () => {
  const outcome = await write([
    { kind: "response", status: 200, body: { seq: 2, htmlDigest: DIGEST, applied: 0, opId: OP_ID } },
  ]);
  assert.deepEqual(outcome, { status: "unchanged", seq: 2, htmlDigest: DIGEST });
});

test("the request carries the operations, the digest, the sequence and the request identity", async () => {
  const probe = transportOf([{ kind: "response", status: 200, body: { seq: 3, htmlDigest: MOVED, applied: 1 } }]);
  await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 9,
    baseDigest: DIGEST,
  });
  assert.deepEqual(probe.sent[0], { ops: OPS, htmlDigest: DIGEST, expectedSeq: 9, opId: OP_ID });
});

test("a stale digest is a conflict and never turns into a write", async () => {
  const outcome = await write([
    { kind: "response", status: 409, body: { error: "stale_artboard", currentSeq: 5, currentHtmlDigest: MOVED } },
  ]);
  assert.deepEqual(outcome, { status: "conflict", reason: "stale_artboard", currentSeq: 5, currentHtmlDigest: MOVED });
});

test("a sequence conflict whose receipt proves our batch landed is a write, not a resend", async () => {
  const probe = transportOf([{ kind: "response", status: 409, body: { error: "concurrent_edit", currentSeq: 9 } }], {
    seq: 9,
    htmlDigest: LATER,
    opSeq: 6,
    opHtmlDigest: MOVED,
    opApplied: true,
  });
  const outcome = await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "written", seq: 6, htmlDigest: MOVED, applied: null });
  assert.equal(probe.sent.length, 1, "nothing is resent once the receipt names our batch");
});

test("a sequence conflict that only moved the sequence is retried once with the fresh sequence", async () => {
  const probe = transportOf(
    [
      { kind: "response", status: 409, body: { error: "concurrent_edit", currentSeq: 5 } },
      { kind: "response", status: 200, body: { seq: 6, htmlDigest: MOVED, applied: 1 } },
    ],
    { seq: 5, htmlDigest: DIGEST, opSeq: null, opHtmlDigest: null, opApplied: false },
  );
  const outcome = await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "written", seq: 6, htmlDigest: MOVED, applied: 1 });
  assert.equal(probe.sent[0]?.expectedSeq, 2);
  assert.equal(probe.sent[1]?.expectedSeq, 5, "the retry uses the sequence the server holds");
  assert.equal(probe.sent[1]?.opId, OP_ID, "the retry keeps the request identity, so it stays idempotent");
});

test("a timeout whose receipt proves our batch landed is a write", async () => {
  const outcome = await write([{ kind: "timeout" }], {
    seq: 9,
    htmlDigest: LATER,
    opSeq: 7,
    opHtmlDigest: MOVED,
    opApplied: true,
  });
  assert.deepEqual(outcome, { status: "written", seq: 7, htmlDigest: MOVED, applied: null });
});

test("a timeout whose receipt says applied without its own digest and sequence is unconfirmed", async () => {
  for (const receipt of [
    { seq: 9, htmlDigest: LATER, opSeq: 7, opHtmlDigest: null, opApplied: true },
    { seq: 9, htmlDigest: LATER, opSeq: null, opHtmlDigest: MOVED, opApplied: true },
    { seq: 9, htmlDigest: LATER, opSeq: null, opHtmlDigest: null, opApplied: true },
  ] as const) {
    const outcome = await write([{ kind: "timeout" }], receipt);
    assert.deepEqual(outcome, { status: "unconfirmed", htmlDigest: receipt.opHtmlDigest });
  }
});

test("a timeout whose receipt denies the batch is resent once with the same identity", async () => {
  const probe = transportOf(
    [{ kind: "timeout" }, { kind: "response", status: 200, body: { seq: 4, htmlDigest: MOVED, applied: 1 } }],
    { seq: 2, htmlDigest: DIGEST, opSeq: null, opHtmlDigest: null, opApplied: false },
  );
  const outcome = await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "written", seq: 4, htmlDigest: MOVED, applied: 1 });
  assert.equal(probe.sent.length, 2);
  assert.equal(probe.sent[1]?.opId, OP_ID);
});

test("a timeout with a changed digest that nobody can attribute is unconfirmed, never Saved", async () => {
  const probe = transportOf([{ kind: "timeout" }, { kind: "timeout" }], (_opId: string) => ({
    seq: 8,
    htmlDigest: MOVED,
    opSeq: null,
    opHtmlDigest: null,
    opApplied: false,
  }));
  const outcome = await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "unconfirmed", htmlDigest: MOVED });
});

test("a timeout that cannot be reconciled stays unconfirmed instead of claiming a save", async () => {
  const outcome = await write([{ kind: "timeout" }, { kind: "timeout" }], null);
  assert.deepEqual(outcome, { status: "unconfirmed", htmlDigest: null });
});

test("a rejected operation keeps its reason and is not retried into the same rejection", async () => {
  const probe = transportOf([
    { kind: "response", status: 409, body: { error: "edit_rejected", reason: "structural-order" } },
  ]);
  const outcome = await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "rejected", reason: "structural-order" });
  assert.equal(probe.sent.length, 1);
});

test("a transport failure is reported as a failure, not as a conflict", async () => {
  const outcome = await write([{ kind: "network" }]);
  assert.deepEqual(outcome, { status: "failed", code: "network" });
});

test("retrying asks the receipt first and adopts a batch that landed", async () => {
  const probe = transportOf([], {
    seq: 9,
    htmlDigest: LATER,
    opSeq: 8,
    opHtmlDigest: MOVED,
    opApplied: true,
  });
  const outcome = await retryInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "written", seq: 8, htmlDigest: MOVED, applied: null });
  assert.equal(probe.sent.length, 0, "a landed write is adopted instead of being sent again");
});

test("retrying an applied receipt without its own digest and sequence stays unconfirmed and sends nothing", async () => {
  const probe = transportOf([], {
    seq: 9,
    htmlDigest: LATER,
    opSeq: null,
    opHtmlDigest: null,
    opApplied: true,
  });
  const outcome = await retryInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "unconfirmed", htmlDigest: null });
  assert.equal(probe.sent.length, 0, "an applied operation is never sent again");
});

test("the next edit after a recovered write uses the operation's own digest and sequence and conflicts with the later head", async () => {
  const probe = transportOf(
    [
      { kind: "timeout" },
      { kind: "response", status: 409, body: { error: "stale_artboard", currentSeq: 9, currentHtmlDigest: LATER } },
    ],
    (opId) =>
      opId === OP_ID
        ? { seq: 9, htmlDigest: LATER, opSeq: 7, opHtmlDigest: MOVED, opApplied: true }
        : { seq: 9, htmlDigest: LATER, opSeq: null, opHtmlDigest: null, opApplied: false },
  );
  const first = await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(first, { status: "written", seq: 7, htmlDigest: MOVED, applied: null });
  const next = await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: "op-next-0001",
    baseSeq: first.seq,
    baseDigest: first.htmlDigest,
  });
  assert.deepEqual(probe.sent[1], { ops: OPS, htmlDigest: MOVED, expectedSeq: 7, opId: "op-next-0001" });
  assert.deepEqual(next, {
    status: "conflict",
    reason: "stale_artboard",
    currentSeq: 9,
    currentHtmlDigest: LATER,
  });
});

test("retrying an unattributed batch sends it again with the sequence the server holds", async () => {
  const probe = transportOf([{ kind: "response", status: 200, body: { seq: 6, htmlDigest: MOVED, applied: 1 } }], {
    seq: 5,
    htmlDigest: DIGEST,
    opSeq: null,
    opHtmlDigest: null,
    opApplied: false,
  });
  const outcome = await retryInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "written", seq: 6, htmlDigest: MOVED, applied: 1 });
  assert.equal(probe.sent[0]?.expectedSeq, 5);
  assert.equal(probe.sent[0]?.opId, OP_ID);
});

test("the reconcile read is always bounded by the same timeout as the write", async () => {
  const probe = transportOf([{ kind: "timeout" }, { kind: "timeout" }], {
    seq: 2,
    htmlDigest: DIGEST,
    opSeq: null,
    opHtmlDigest: null,
    opApplied: false,
  });
  await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    opId: OP_ID,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.ok(probe.reconciled.length >= 1);
});

test("a write that did not land is never reported as saved", () => {
  const cases = [
    [{ status: "written", seq: 3, htmlDigest: MOVED, applied: 1 }, "saved"],
    [{ status: "unchanged", seq: 3, htmlDigest: MOVED }, "saved"],
    [{ status: "conflict", reason: "stale_artboard", currentSeq: 3, currentHtmlDigest: MOVED }, "conflict"],
    [{ status: "rejected", reason: "forbidden-markup" }, "error"],
    [{ status: "unconfirmed", htmlDigest: MOVED }, "error"],
    [{ status: "failed", code: "network" }, "error"],
  ] as const;
  for (const [outcome, expected] of cases) assert.equal(interiorSettledOf(outcome).status, expected);
  assert.deepEqual(interiorSettledOf({ status: "failed", code: "network" }), {
    status: "error",
    code: "network",
    saved: false,
  });
  assert.deepEqual(interiorSettledOf({ status: "unconfirmed", htmlDigest: null }), {
    status: "error",
    code: "unconfirmed",
    saved: false,
  });
  assert.equal(interiorSettledOf({ status: "rejected", reason: "guarded" }).code, "guarded");
});

test("a failed write explains itself with a sentence that distinguishes the cause", () => {
  assert.match(interiorWriteNoticeOf("network"), /No connection/);
  assert.match(interiorWriteNoticeOf("unconfirmed"), /not confirmed/);
  assert.match(interiorWriteNoticeOf("forbidden-markup"), /refused.*forbidden-markup/);
  assert.match(interiorWriteNoticeOf(null), /not saved/);
});

test("the endpoint paths and the parsers keep to the wire contract", () => {
  assert.equal(interiorHtmlPath("a b", "f/1"), "/api/artifacts/a%20b/frames/f%2F1/html");
  assert.equal(interiorHtmlPath("a", "f1", "op-1"), "/api/artifacts/a/frames/f1/html?opId=op-1");
  assert.deepEqual(parseInteriorWriteValue({ seq: 1, htmlDigest: DIGEST, applied: 2 }), {
    seq: 1,
    htmlDigest: DIGEST,
    applied: 2,
  });
  assert.equal(parseInteriorWriteValue({ seq: 1, htmlDigest: "nope", applied: 2 }), null);
  assert.equal(parseInteriorWriteValue({ seq: -1, htmlDigest: DIGEST, applied: 2 }), null);
  assert.deepEqual(parseInteriorWriteStateValue({ seq: 4, htmlDigest: DIGEST, opApplied: true }), {
    seq: 4,
    htmlDigest: DIGEST,
    opSeq: null,
    opHtmlDigest: null,
    opApplied: true,
  });
  assert.deepEqual(
    parseInteriorWriteStateValue({
      seq: 4,
      htmlDigest: DIGEST,
      opSeq: 3,
      opHtmlDigest: MOVED,
      opApplied: true,
    }),
    {
      seq: 4,
      htmlDigest: DIGEST,
      opSeq: 3,
      opHtmlDigest: MOVED,
      opApplied: true,
    },
  );
  assert.deepEqual(parseInteriorWriteStateValue({ seq: 4, htmlDigest: DIGEST }), {
    seq: 4,
    htmlDigest: DIGEST,
    opSeq: null,
    opHtmlDigest: null,
    opApplied: null,
  });
  assert.equal(parseInteriorWriteStateValue({ seq: 4 }), null);
});
