import assert from "node:assert/strict";
import test from "node:test";

import {
  INTERIOR_WRITE_TIMEOUT_MS,
  interiorHtmlPath,
  parseInteriorWriteStateValue,
  parseInteriorWriteValue,
  retryInteriorWrite,
  sendInteriorWrite,
  type InteriorWriteBody,
  type InteriorWriteState,
  type InteriorWriteTransport,
} from "../apps/dashboard/src/canvas/interior-write.ts";
import type { ArtboardOp } from "../packages/domain/src/artboard-edits.ts";

const DIGEST = "a".repeat(64);
const MOVED = "b".repeat(64);
const OPS: ArtboardOp[] = [{ kind: "patch", nodeId: "0/1/0", ops: [{ kind: "text", value: "Hi" }] }];

type Reply =
  | { readonly kind: "response"; readonly status: number; readonly body: unknown }
  | { readonly kind: "timeout" }
  | { readonly kind: "network" };

const transportOf = (
  replies: readonly Reply[],
  state: InteriorWriteState | null | (() => InteriorWriteState | null) = { seq: 3, htmlDigest: DIGEST },
) => {
  const sent: InteriorWriteBody[] = [];
  let index = 0;
  const readState = typeof state === "function" ? state : () => state;
  const transport: InteriorWriteTransport = {
    write: async (_frameId, body, timeoutMs) => {
      sent.push(body);
      assert.equal(timeoutMs, INTERIOR_WRITE_TIMEOUT_MS);
      return replies[index++] ?? { kind: "timeout" };
    },
    state: async () => readState(),
  };
  return { transport, sent };
};

const write = (
  replies: readonly Reply[],
  state?: InteriorWriteState | null | (() => InteriorWriteState | null),
  base = { baseSeq: 2, baseDigest: DIGEST },
) =>
  sendInteriorWrite({
    transport: transportOf(replies, state).transport,
    frameId: "f1",
    ops: OPS,
    baseSeq: base.baseSeq,
    baseDigest: base.baseDigest,
  });

test("a confirmed write reports the sequence and the digest the server answered", async () => {
  const outcome = await write([{ kind: "response", status: 200, body: { seq: 4, htmlDigest: MOVED, applied: 1 } }]);
  assert.deepEqual(outcome, { status: "written", seq: 4, htmlDigest: MOVED, applied: 1 });
});

test("a write that changed nothing is not reported as a save", async () => {
  const outcome = await write([{ kind: "response", status: 200, body: { seq: 2, htmlDigest: DIGEST, applied: 0 } }]);
  assert.deepEqual(outcome, { status: "unchanged", seq: 2, htmlDigest: DIGEST });
});

test("the request carries the operations, the expected digest and the expected sequence", async () => {
  const probe = transportOf([{ kind: "response", status: 200, body: { seq: 3, htmlDigest: MOVED, applied: 1 } }]);
  await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    baseSeq: 9,
    baseDigest: DIGEST,
  });
  assert.deepEqual(probe.sent[0], { ops: OPS, htmlDigest: DIGEST, expectedSeq: 9 });
});

test("a stale digest is a conflict and never turns into a write", async () => {
  const outcome = await write([
    {
      kind: "response",
      status: 409,
      body: { error: "stale_artboard", currentSeq: 5, currentHtmlDigest: MOVED },
    },
  ]);
  assert.deepEqual(outcome, {
    status: "conflict",
    reason: "stale_artboard",
    currentSeq: 5,
    currentHtmlDigest: MOVED,
  });
});

test("a sequence conflict whose artboard already moved is a landed write, not a resend", async () => {
  const probe = transportOf(
    [{ kind: "response", status: 409, body: { error: "concurrent_edit", currentSeq: 6 } }],
    { seq: 6, htmlDigest: MOVED },
  );
  const outcome = await sendInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "written", seq: 6, htmlDigest: MOVED, applied: null });
  assert.equal(probe.sent.length, 1, "nothing is resent once the digest shows the write landed");
});

test("a timeout whose digest moved is a landed write", async () => {
  const outcome = await write([{ kind: "timeout" }], { seq: 7, htmlDigest: MOVED });
  assert.deepEqual(outcome, { status: "written", seq: 7, htmlDigest: MOVED, applied: null });
});

test("a timeout whose digest did not move is uncertain, and is not treated as saved", async () => {
  const outcome = await write([{ kind: "timeout" }], { seq: 2, htmlDigest: DIGEST });
  assert.deepEqual(outcome, { status: "uncertain" });
});

test("a timeout that cannot be reconciled stays uncertain instead of claiming a save", async () => {
  const outcome = await write([{ kind: "timeout" }], null);
  assert.deepEqual(outcome, { status: "uncertain" });
});

test("a rejected operation keeps its reason", async () => {
  const outcome = await write([
    { kind: "response", status: 409, body: { error: "edit_rejected", reason: "forbidden-markup" } },
  ]);
  assert.deepEqual(outcome, { status: "rejected", reason: "edit_rejected" });
});

test("a transport failure is reported as a failure, not as a conflict", async () => {
  const outcome = await write([{ kind: "network" }]);
  assert.deepEqual(outcome, { status: "failed", code: "network" });
});

test("retrying first asks the server whether the earlier attempt landed", async () => {
  const probe = transportOf([], { seq: 8, htmlDigest: MOVED });
  const outcome = await retryInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "written", seq: 8, htmlDigest: MOVED, applied: null });
  assert.equal(probe.sent.length, 0, "a landed write is adopted instead of being sent again");
});

test("retrying after an untouched artboard sends again with the sequence the server holds", async () => {
  const probe = transportOf(
    [{ kind: "response", status: 200, body: { seq: 6, htmlDigest: MOVED, applied: 1 } }],
    { seq: 5, htmlDigest: DIGEST },
  );
  const outcome = await retryInteriorWrite({
    transport: probe.transport,
    frameId: "f1",
    ops: OPS,
    baseSeq: 2,
    baseDigest: DIGEST,
  });
  assert.deepEqual(outcome, { status: "written", seq: 6, htmlDigest: MOVED, applied: 1 });
  assert.equal(probe.sent[0]?.expectedSeq, 5);
});

test("the endpoint path and the parsers keep to the wire contract", () => {
  assert.equal(interiorHtmlPath("a b", "f/1"), "/api/artifacts/a%20b/frames/f%2F1/html");
  assert.deepEqual(parseInteriorWriteValue({ seq: 1, htmlDigest: DIGEST, applied: 2 }), {
    seq: 1,
    htmlDigest: DIGEST,
    applied: 2,
  });
  assert.equal(parseInteriorWriteValue({ seq: 1, htmlDigest: "nope", applied: 2 }), null);
  assert.equal(parseInteriorWriteValue({ seq: -1, htmlDigest: DIGEST, applied: 2 }), null);
  assert.deepEqual(parseInteriorWriteStateValue({ seq: 4, htmlDigest: DIGEST }), { seq: 4, htmlDigest: DIGEST });
  assert.equal(parseInteriorWriteStateValue({ seq: 4 }), null);
});
