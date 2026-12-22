import assert from "node:assert/strict";
import { test } from "node:test";

import { interiorBridgeBody } from "../packages/domain/src/bridge/interior-bridge.ts";
import {
  INTERIOR_APPEARANCE_DEFAULT,
  encodeInteriorAppearanceCommand,
  interiorAppearanceBridgeBody,
  interiorAppearanceOf,
  interiorAppearancePatchOf,
  interiorAppearanceValueIsValid,
  type InteriorAppearance,
  type InteriorStylePatch,
} from "../packages/domain/src/bridge/interior-appearance.ts";
import {
  INTERIOR_CHANNEL,
  INTERIOR_VERSION,
  type InteriorNode,
  type InteriorSnapshot,
} from "../packages/domain/src/html/interior-protocol.ts";
import { interiorBridgeReplyOf, interiorDocumentOf } from "../apps/dashboard/src/canvas/interior-selection.ts";
import { createFakeFrame, runBridge, type FakeFrame, type FakeSpec } from "./helpers/interior-dom.ts";

const nonce = "nonce-appearance-bridge";

const fixture: FakeSpec = {
  tag: "html",
  rect: { left: 0, top: 0, width: 800, height: 600 },
  children: [
    {
      tag: "body",
      rect: { left: 0, top: 0, width: 800, height: 600 },
      children: [
        {
          tag: "div",
          attrs: { id: "card" },
          styles: { display: "flex", "flex-direction": "column" },
          rect: { left: 0, top: 0, width: 400, height: 200 },
          children: [
            {
              tag: "p",
              attrs: { id: "line" },
              styles: { opacity: "1" },
              text: "Hola",
              rect: { left: 8, top: 8, width: 200, height: 40 },
            },
            {
              tag: "span",
              attrs: { id: "raw", style: "padding: 4px" },
              rect: { left: 8, top: 60, width: 100, height: 20 },
            },
          ],
        },
      ],
    },
  ],
};

const CARD = "0/0/0";
const RAW = "0/0/0/1";

const appearance = (overrides: Partial<InteriorAppearance> = {}): InteriorAppearance => ({
  ...INTERIOR_APPEARANCE_DEFAULT,
  ...overrides,
});

const repliesOf = (frame: FakeFrame, type: string): Record<string, unknown>[] =>
  frame.posted.filter(
    (message): message is Record<string, unknown> =>
      typeof message === "object" && message !== null && (message as Record<string, unknown>).type === type,
  );

const envelope = (message: Record<string, unknown>): Record<string, unknown> => ({
  channel: INTERIOR_CHANNEL,
  version: INTERIOR_VERSION,
  nonce,
  ...message,
});

const patch = (frame: FakeFrame, requestId: string, id: string, style: InteriorStylePatch): void => {
  frame.send(encodeInteriorAppearanceCommand({ type: "artboard:patch", requestId, id, style }, nonce));
};

const styleTextOf = (frame: FakeFrame, id: string): string | null => frame.elementAt(id).getAttribute("style");

const snapshotOf = (frame: FakeFrame): InteriorSnapshot => {
  frame.send(envelope({ type: "artboard:snapshot", requestId: "snap:1" }));
  const results = repliesOf(frame, "artboard:snapshot:result");
  assert.equal(results.length, 1, "the interior bridge still answers the snapshot");
  return results[0]?.snapshot as InteriorSnapshot;
};

const nodeOf = (snapshot: InteriorSnapshot, id: string): InteriorNode => {
  const walk = (node: InteriorNode): InteriorNode | null => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const found = walk(child);
      if (found !== null) return found;
    }
    return null;
  };
  const found = walk(snapshot.root);
  assert.ok(found !== null, `no snapshot node with id ${id}`);
  return found;
};

test("a patch writes the inline style of the named node and answers with the new attribute", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  assert.equal(styleTextOf(frame, "card"), null);
  patch(frame, "appearance:patch:1", CARD, interiorAppearancePatchOf(appearance({ fill: "#0f172a", opacity: 40 })));
  const results = repliesOf(frame, "artboard:patch:result");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.requestId, "appearance:patch:1");
  assert.equal(results[0]?.id, CARD);
  const inline = styleTextOf(frame, "card") ?? "";
  assert.match(inline, /background-color: #0f172a;/);
  assert.match(inline, /opacity: 0.4;/);
  assert.match(String(results[0]?.inline), /background-color: #0f172a;/);
});

test("None removes the declaration instead of writing an empty value", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  patch(frame, "p1", CARD, interiorAppearancePatchOf(appearance({ fill: "#0f172a" })));
  assert.match(styleTextOf(frame, "card") ?? "", /background-color: #0f172a;/);
  patch(frame, "p2", CARD, interiorAppearancePatchOf(appearance({ fill: null })));
  assert.equal(styleTextOf(frame, "card"), null, "the declaration is gone, not blank");
  assert.equal(repliesOf(frame, "artboard:patch:result").length, 2);
});

test("per-side borders and four radii reach the element as inline declarations", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  const written = appearance({
    radius: { uniform: false, topLeft: 2, topRight: 4, bottomRight: 6, bottomLeft: 8 },
    border: { mode: "sides", width: 1, style: "solid", color: "#ff0000", sides: ["top", "left"] },
    shadow: { offsetX: 0, offsetY: 4, blur: 12, color: "#000000" },
  });
  patch(frame, "p1", CARD, interiorAppearancePatchOf(written));
  const inline = styleTextOf(frame, "card") ?? "";
  assert.match(inline, /border-top-left-radius: 2px;/);
  assert.match(inline, /border-bottom-right-radius: 6px;/);
  assert.match(inline, /border-top-width: 1px;/);
  assert.match(inline, /border-left-color: #ff0000;/);
  assert.equal(inline.includes("border-right-width"), false, "a side nobody chose is not written");
  assert.match(inline, /box-shadow: 0px 4px 12px #000000;/);
});

test("a rejected patch leaves the element exactly as it was", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  const before = styleTextOf(frame, "raw");
  frame.send(
    encodeInteriorAppearanceCommand(
      {
        type: "artboard:patch",
        requestId: "p1",
        id: RAW,
        style: { "font-size": "40px" } as unknown as InteriorStylePatch,
      },
      nonce,
    ),
  );
  frame.send(
    encodeInteriorAppearanceCommand(
      { type: "artboard:patch", requestId: "p2", id: RAW, style: { "background-color": "url(javascript:alert(1))" } },
      nonce,
    ),
  );
  frame.send(
    encodeInteriorAppearanceCommand(
      { type: "artboard:patch", requestId: "p3", id: RAW, style: { opacity: "#000000" } },
      nonce,
    ),
  );
  const errors = repliesOf(frame, "artboard:error");
  assert.equal(errors.length, 3);
  assert.deepEqual(
    errors.map((error) => error.reason),
    ["unsupported", "unsupported", "unsupported"],
  );
  assert.equal(repliesOf(frame, "artboard:patch:result").length, 0);
  assert.equal(styleTextOf(frame, "raw"), before);
});

test("a path that does not resolve is reported out of frame and writes nothing", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  patch(frame, "p1", "0/0/0/9", { opacity: "0.5" });
  patch(frame, "p2", "1/0", { opacity: "0.5" });
  patch(frame, "p3", "0/0/0/0/0/0/0/0", { opacity: "0.5" });
  assert.deepEqual(
    repliesOf(frame, "artboard:error").map((error) => error.reason),
    ["out-of-frame", "out-of-frame", "out-of-frame"],
  );
  assert.equal(styleTextOf(frame, "card"), null);
});

test("a patch from another source, nonce, channel or version is ignored", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  const message = encodeInteriorAppearanceCommand(
    {
      type: "artboard:patch",
      requestId: "p1",
      id: CARD,
      style: interiorAppearancePatchOf(appearance({ opacity: 50 })),
    },
    nonce,
  );
  frame.sendFrom({ id: "sibling" }, message);
  frame.send({ ...message, nonce: "other" });
  frame.send({ ...message, channel: "elsewhere" });
  frame.send({ ...message, version: 99 });
  frame.send({ ...message, requestId: "r".repeat(200) });
  assert.equal(styleTextOf(frame, "card"), null);
  assert.equal(repliesOf(frame, "artboard:error").length, 0);
  assert.equal(repliesOf(frame, "artboard:patch:result").length, 0);
});

test("the write round-trips through a fresh snapshot without touching the scene", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorBridgeBody({ nonce }), frame);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  const written = appearance({
    fill: "#0f172a",
    opacity: 40,
    radius: { uniform: true, topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 },
    border: { mode: "uniform", width: 2, style: "dashed", color: "#111111", sides: ["top", "right", "bottom", "left"] },
    shadow: { offsetX: 0, offsetY: 4, blur: 12, color: "#000000" },
  });
  patch(frame, "p1", CARD, interiorAppearancePatchOf(written));
  assert.equal(repliesOf(frame, "artboard:patch:result").length, 1);
  const node = nodeOf(snapshotOf(frame), CARD);
  assert.deepEqual(interiorAppearanceOf(node), written);
});

test("the frame rejects exactly the values the domain validator rejects", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  const table: readonly (readonly [string, string])[] = [
    ["background-color", "#0f172a"],
    ["background-color", "#0F172A"],
    ["background-color", "red"],
    ["background-color", "transparent"],
    ["opacity", "0.42"],
    ["opacity", "1"],
    ["opacity", "42"],
    ["opacity", "-0.1"],
    ["border-radius", "8px"],
    ["border-radius", "8px 4px 8px 4px"],
    ["border-radius", "8px 4px 8px 4px 2px"],
    ["border-top-width", "0px"],
    ["border-top-width", "99999px"],
    ["border-left-style", "dotted"],
    ["border-left-style", "groove"],
    ["border-color", "#123456"],
    ["box-shadow", "0px 4px 12px #000000"],
    ["box-shadow", "-2px -2px 6px #ffffff"],
    ["box-shadow", "0px 4px 12px rgb(0 0 0)"],
    ["box-shadow", "0px 4px 12px #000000, 0px 0px 0px #ffffff"],
  ];
  let accepted = 0;
  table.forEach(([property, value], index) => {
    patch(frame, `parity:${index}`, CARD, { [property]: value });
    const replies = repliesOf(frame, "artboard:patch:result").filter((reply) => reply.requestId === `parity:${index}`);
    const errors = repliesOf(frame, "artboard:error").filter((error) => error.requestId === `parity:${index}`);
    const frameAccepted = replies.length === 1 && errors.length === 0;
    assert.equal(
      frameAccepted,
      interiorAppearanceValueIsValid(property, value),
      `frame and domain disagree about ${property}: ${value}`,
    );
    if (frameAccepted) accepted += 1;
  });
  assert.ok(accepted > 0 && accepted < table.length, "the table exercises both outcomes");
});

test("the appearance body ignores a snapshot request and the interior body ignores a patch", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorBridgeBody({ nonce }), frame);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  patch(frame, "p1", CARD, { opacity: "0.5" });
  assert.equal(repliesOf(frame, "artboard:patch:result").length, 1, "one reply, not two");
  frame.send(envelope({ type: "artboard:snapshot", requestId: "snap:1" }));
  assert.equal(repliesOf(frame, "artboard:snapshot:result").length, 1, "the snapshot is answered once");
  assert.deepEqual(repliesOf(frame, "artboard:error"), []);
});

test("the injected patcher reads the node path without trusting it", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  frame.send(
    encodeInteriorAppearanceCommand({ type: "artboard:patch", requestId: "p1", id: "0/..", style: {} }, nonce),
  );
  frame.send(encodeInteriorAppearanceCommand({ type: "artboard:patch", requestId: "p2", id: "x/0", style: {} }, nonce));
  frame.send(encodeInteriorAppearanceCommand({ type: "artboard:patch", requestId: "p3", id: "", style: {} }, nonce));
  assert.deepEqual(
    repliesOf(frame, "artboard:error").map((error) => error.reason),
    ["out-of-frame", "out-of-frame", "out-of-frame"],
  );
  assert.equal(styleTextOf(frame, "card"), null);
});

test("the empty patch touches no declaration", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorAppearanceBridgeBody({ nonce }), frame);
  const before = styleTextOf(frame, "raw");
  patch(frame, "p1", RAW, {});
  assert.equal(repliesOf(frame, "artboard:patch:result").length, 1);
  assert.equal(styleTextOf(frame, "raw"), before);
});

test("the editor document carries both bridge bodies for one nonce", () => {
  const document = interiorDocumentOf("<html><body>hi</body></html>", nonce);
  assert.ok(document.startsWith("<html><body>hi</body></html>"));
  assert.match(document, /data-artiflow-interior="artiflow-comments" data-nonce="nonce-appearance-bridge"/);
  assert.match(document, /data-artiflow-appearance="artiflow-comments" data-nonce="nonce-appearance-bridge"/);
  assert.equal(interiorDocumentOf("", nonce), "", "an artboard with no source adds no bridge");
});

test("a patch or snapshot reply is accepted only for this nonce and this frame", () => {
  const frame = {};
  const context = { nonce, source: frame, frame };
  const patched = envelope({
    type: "artboard:patch:result",
    requestId: "appearance:patch:1",
    id: CARD,
    inline: "opacity: 0.4;",
  });
  assert.deepEqual(interiorBridgeReplyOf(patched, context), {
    kind: "patched",
    requestId: "appearance:patch:1",
    id: CARD,
    inline: "opacity: 0.4;",
  });
  assert.equal(interiorBridgeReplyOf(patched, { ...context, nonce: "other" }), null);
  assert.equal(interiorBridgeReplyOf(patched, { ...context, source: {} }), null);
  assert.equal(interiorBridgeReplyOf({ ...patched, id: "nope" }, context), null);
  const snapshot = envelope({
    type: "artboard:snapshot:result",
    requestId: "appearance:snapshot:1",
    snapshot: {
      root: {
        id: "0",
        tag: "html",
        role: "column",
        box: { x: 0, y: 0, width: 10, height: 10 },
        text: "",
        styles: {},
        inline: "",
        children: [],
      },
      nodes: 1,
      depth: 1,
      bytes: 10,
      digest: "0123456789abcdef",
      truncated: false,
      truncation: [],
    },
  });
  const reply = interiorBridgeReplyOf(snapshot, context);
  assert.equal(reply?.kind, "snapshot");
  assert.equal(interiorBridgeReplyOf({ ...snapshot, nonce: "other" }, context), null);
});
