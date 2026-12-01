import assert from "node:assert/strict";
import test from "node:test";

import { INTERIOR_CHANNEL, INTERIOR_VERSION } from "@artiflow/domain/interior-protocol";

import { interiorBridgeReplyOf, interiorDocumentOf } from "../apps/dashboard/src/canvas/interior-selection.ts";

const NONCE = "nonce-connection-1";
const HTML =
  '<!doctype html>\n<html><head><title>Home</title></head><body><main><p class="lead">Before</p><button>Buy</button></main></body></html>';

const textState = {
  editing: true,
  id: "0/1/0/0",
  tag: "p",
  block: null,
  marks: [],
  align: "left",
  list: null,
  color: "#000000",
  href: "",
  text: "Before",
  html: "Before",
  htmlOmitted: false,
  range: { start: 0, end: 6 },
};

const textReply = (nonce: string) => ({
  channel: INTERIOR_CHANNEL,
  version: INTERIOR_VERSION,
  nonce,
  type: "artboard:edit-text:state",
  requestId: "edit:1",
  state: textState,
});

test("the inline artboard document carries the bridge that answers selection and text", () => {
  const document = interiorDocumentOf(HTML, NONCE);
  assert.ok(document.startsWith(HTML), "the artboard html is what the person sees");
  for (const handler of ["artboard:ready", "artboard:edit-text:start", "artboard:edit-text:state", NONCE]) {
    assert.equal(document.includes(handler), true, `the document carries ${handler}`);
  }
});

test("a text reply from the artboard window reaches the editor", () => {
  const frame = { contentWindow: true };
  const reply = interiorBridgeReplyOf(textReply(NONCE), { nonce: NONCE, source: frame, frame });
  assert.ok(reply !== null, "the reply is not dropped");
  assert.equal(reply.kind, "text-state");
  assert.equal(reply.kind === "text-state" ? reply.state.text : "", "Before");
});

test("a reply from another nonce or another window is dropped, never mistaken for this editor", () => {
  const frame = { contentWindow: true };
  assert.equal(interiorBridgeReplyOf(textReply("other-nonce"), { nonce: NONCE, source: frame, frame }), null);
  assert.equal(
    interiorBridgeReplyOf(textReply(NONCE), { nonce: NONCE, source: frame, frame: { contentWindow: false } }),
    null,
  );
});

test("a bridge error is a deliverable reply, so a discarded one is the parent's decision", () => {
  const frame = { contentWindow: true };
  const reply = interiorBridgeReplyOf(
    {
      channel: INTERIOR_CHANNEL,
      version: INTERIOR_VERSION,
      nonce: NONCE,
      type: "artboard:error",
      requestId: "edit:1",
      reason: "unsupported",
    },
    { nonce: NONCE, source: frame, frame },
  );
  assert.ok(reply !== null, "the error reaches the editor and can be handled");
});
