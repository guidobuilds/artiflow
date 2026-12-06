import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BRIDGE_CHANNEL,
  BRIDGE_VERSION,
  bridgePins,
  commandCarriesCommentText,
  parseBridgeMessage,
  type BridgePin,
} from "@artiflow/domain/html-bridge";
import { anchorShapeIsValid, type ElementAnchor } from "@artiflow/domain/comment-anchors";
import { quoteDigest } from "@artiflow/domain/html-locator";
import {
  MAX_ELEMENT_QUOTE,
  commentAnchorSchema,
  elementAnchorSchema,
} from "@artiflow/contracts/comments";

const nonce = "nonce-1";
const frame = { id: "frame" };
const envelope = { channel: BRIDGE_CHANNEL, version: BRIDGE_VERSION, nonce };

const anchor: ElementAnchor = {
  kind: "element",
  selector: "#hero > p",
  point: { x: 0.2, y: 0.3 },
  textHint: "Hello world",
  viewportWidth: 900,
  range: { start: 6, end: 11, quotedText: "world" },
};

const validate = (raw: unknown) =>
  parseBridgeMessage(raw, { nonce, source: frame, frame });

test("an element anchor accepts an optional text range and keeps it through the schema", () => {
  assert.equal(anchorShapeIsValid(anchor), true);
  assert.equal(elementAnchorSchema.safeParse(anchor).success, true);
  assert.equal(commentAnchorSchema.safeParse(anchor).success, true);
  const parsed = commentAnchorSchema.parse(anchor);
  assert.ok(parsed.kind === "element");
  assert.deepEqual(parsed.range, anchor.range);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed)).range, { start: 6, end: 11, quotedText: "world" });
  const legacy = { ...anchor } as Partial<ElementAnchor>;
  delete legacy.range;
  assert.equal(anchorShapeIsValid(legacy), true);
  assert.equal(commentAnchorSchema.safeParse(legacy).success, true);
});

test("a malformed element range is refused by the domain and the contract", () => {
  const invalid = [
    { ...anchor, range: { start: -1, end: 5, quotedText: "world" } },
    { ...anchor, range: { start: 4, end: 4, quotedText: "" } },
    { ...anchor, range: { start: 5, end: 4, quotedText: "x" } },
    { ...anchor, range: { start: 6, end: 11, quotedText: "Hello!" } },
    { ...anchor, range: { start: 6, end: 11, quotedText: "   " } },
    { ...anchor, range: { start: 0, end: 501, quotedText: "x".repeat(MAX_ELEMENT_QUOTE + 1) } },
    { ...anchor, range: { start: 0.5, end: 5, quotedText: "hello" } },
    { ...anchor, range: { start: 0, end: 5 } },
  ];
  for (const candidate of invalid) {
    assert.equal(anchorShapeIsValid(candidate), false);
    assert.equal(commentAnchorSchema.safeParse(candidate).success, false);
  }
  assert.equal(MAX_ELEMENT_QUOTE, 500);
});

test("a pin built from an element range carries only its offsets and digest", () => {
  const pins: BridgePin[] = bridgePins([{ id: "c1", anchor }]);
  assert.equal(pins.length, 1);
  assert.deepEqual(pins[0]!.range, { start: 6, end: 11, digest: quoteDigest("world") });
  assert.equal(commandCarriesCommentText({ type: "pins", pins }), false);
  assert.equal(JSON.stringify(pins).includes('"quotedText"'), false);
  assert.equal(validate({ ...envelope, type: "pins", pins }).ok, true);
  const badDigest = { ...pins[0]!, range: { start: 6, end: 11, digest: "nothex!!" } };
  assert.deepEqual(validate({ ...envelope, type: "pins", pins: [badDigest] }), { ok: false, reason: "schema" });
});

test("pick carries a valid text range and refuses a broken one", () => {
  const valid = {
    ...envelope,
    type: "pick",
    selector: "#hero > p",
    textHint: "Hello world",
    range: { start: 6, end: 11, quotedText: "world" },
    x: 0.2,
    y: 0.3,
    viewportWidth: 900,
    viewportX: 120,
    viewportY: 240,
  };
  assert.equal(validate(valid).ok, true);
  assert.equal(validate({ ...valid, range: { start: 6, end: 10, quotedText: "world" } }).ok, false);
  assert.equal(validate({ ...valid, range: { start: -1, end: 4, quotedText: "world" } }).ok, false);
  assert.equal(
    validate({ ...valid, range: { start: 0, end: 501, quotedText: "x".repeat(MAX_ELEMENT_QUOTE + 1) } }).ok,
    false,
  );
  assert.equal(validate({ ...valid, range: undefined }).ok, true, "an element pick still needs no range");
});

test("scroll accepts an optional horizontal coordinate and dismiss is a frame event", () => {
  assert.equal(validate({ ...envelope, type: "scroll", y: 10 }).ok, true);
  assert.equal(validate({ ...envelope, type: "scroll", x: 4, y: 10 }).ok, true);
  assert.equal(validate({ ...envelope, type: "scroll", x: "4", y: 10 }).ok, false);
  assert.equal(validate({ ...envelope, type: "dismiss" }).ok, true);
});
