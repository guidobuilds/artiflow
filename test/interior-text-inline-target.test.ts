import assert from "node:assert/strict";
import { test } from "node:test";

import { INTERIOR_CHANNEL, INTERIOR_VERSION } from "../packages/domain/src/html/interior-protocol.ts";
import { interiorBridgeBody } from "../packages/domain/src/bridge/interior-bridge.ts";
import { createFakeFrame, runBridge, type FakeSpec } from "./helpers/interior-dom.ts";

const nonce = "nonce-inline-target";
const row = { left: 0, top: 0, width: 390, height: 40 };
const spec: FakeSpec = {
  tag: "html",
  rect: { left: 0, top: 0, width: 390, height: 260 },
  children: [
    { tag: "head", rect: row, children: [{ tag: "title", text: "Home", rect: row }] },
    {
      tag: "body",
      rect: { left: 0, top: 0, width: 390, height: 260 },
      children: [
        {
          tag: "main",
          rect: { left: 0, top: 0, width: 390, height: 260 },
          children: [
            { tag: "p", attrs: { class: "lead" }, text: "Before", rect: { left: 0, top: 0, width: 390, height: 40 } },
            { tag: "button", text: "Buy", rect: { left: 0, top: 40, width: 390, height: 40 } },
          ],
        },
      ],
    },
  ],
};

const envelope = (message: Record<string, unknown>) => ({
  channel: INTERIOR_CHANNEL,
  version: INTERIOR_VERSION,
  nonce,
  ...message,
});

const start = (id: string, point: { x?: number; y?: number } = {}) => {
  const frame = createFakeFrame(spec);
  runBridge(interiorBridgeBody({ nonce }), frame);
  frame.posted.length = 0;
  frame.send(envelope({ type: "artboard:edit-text:start", requestId: "text:25", id, ...point }));
  return frame.posted as Array<{ type?: string; reason?: string; state?: { tag?: string; editing?: boolean } }>;
};

test("the artboard the person clicked resolves to its paragraph when the point lands on the text", () => {
  const posted = start("0/1/0", { x: 100, y: 10 });
  const state = posted.find((message) => message.type === "artboard:edit-text:state");
  assert.ok(state !== undefined, `expected a text state, got ${posted.map((m) => m.type).join(",")}`);
  assert.equal(state.state?.tag, "p");
  assert.equal(state.state?.editing, true);
});

test("a point that lands on a tag the editor does not edit keeps the refusal", () => {
  const posted = start("0/1/0", { x: 100, y: 60 });
  assert.deepEqual(
    posted.map((message) => `${message.type}:${message.reason ?? ""}`),
    ["artboard:error:unsupported"],
  );
});

test("a node that is already text keeps working without a point", () => {
  const posted = start("0/1/0/0");
  assert.equal(
    posted.some((message) => message.type === "artboard:edit-text:state"),
    true,
  );
});
