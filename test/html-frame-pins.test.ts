import assert from "node:assert/strict";
import { test } from "node:test";

import { bridgePins } from "@artiflow/domain/html-bridge";
import { draftPinOf, DRAFT_PIN_ID, openPins, type FramePinRow } from "../apps/dashboard/src/html/html-frame-pins.ts";
import { quoteDigest } from "@artiflow/domain/html-locator";

const anchor = (selector: string) => ({
  kind: "element" as const,
  selector,
  textHint: "",
  point: { x: 0.5, y: 0.5 },
  viewportWidth: 900,
});

const rows: FramePinRow[] = [
  { id: "open-first", resolvedAt: null },
  { id: "resolved-middle", resolvedAt: "2026-01-02T00:00:00.000Z" },
  { id: "open-last", resolvedAt: null },
];

const threads = rows.map((row) => ({ ...row, anchor: anchor(`#${row.id}`) }));

test("resolved threads are dropped without renumbering the open ones", () => {
  assert.deepEqual(
    openPins(bridgePins(threads), rows, false).map((pin) => [pin.id, pin.number]),
    [
      ["open-first", 1],
      ["open-last", 3],
    ],
  );
});

test("showing resolved threads restores their pins", () => {
  assert.deepEqual(
    openPins(bridgePins(threads), rows, true).map((pin) => [pin.id, pin.number]),
    [
      ["open-first", 1],
      ["resolved-middle", 2],
      ["open-last", 3],
    ],
  );
});

test("a hidden resolved pin never reaches the frame", () => {
  const pins = openPins(bridgePins(threads), rows, false);
  assert.equal(JSON.stringify(pins).includes("#resolved-middle"), false);
  assert.equal(pins.length, 2);
});

test("a draft pin is a numbered element pin built from the picked anchor", () => {
  assert.equal(draftPinOf(null, 1), null);
  const pin = draftPinOf({ anchor: anchor("#pricing-copy") }, 2);
  assert.deepEqual(pin, {
    id: DRAFT_PIN_ID,
    number: 2,
    selector: "#pricing-copy",
    textHint: "",
    x: 0.5,
    y: 0.5,
    stale: false,
  });
  assert.equal(pin?.id === "open-first", false, "the draft id cannot collide with a thread id");
});

test("a draft pin carries the range digest so the frame can draw the selection", () => {
  const pin = draftPinOf(
    {
      anchor: {
        ...anchor("#pricing-copy"),
        range: { start: 2, end: 8, quotedText: "Prices" },
      },
    },
    3,
  );
  assert.deepEqual(pin?.range, { start: 2, end: 8, digest: quoteDigest("Prices") });
  assert.equal(pin?.number, 3);
});
