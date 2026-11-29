import assert from "node:assert/strict";
import { test } from "node:test";

import { interiorInsertBridgeBody } from "../packages/domain/src/interior-insert.ts";
import {
  INTERIOR_CHANNEL,
  INTERIOR_VERSION,
  type InteriorNode,
  type InteriorSnapshot,
} from "../packages/domain/src/interior-protocol.ts";
import {
  INTERIOR_INSERT_ACTIONS,
  interiorBridgeReplyOf,
  interiorDocumentOf,
  interiorInsertRequestOf,
  interiorInsertToolbarOf,
  interiorInsertedSelectionOf,
  interiorRequestIdOf,
  interiorRequestKindOf,
  interiorSnapshotNodeAt,
} from "../apps/dashboard/src/canvas/interior-selection.ts";

const nonce = "nonce-insert-tools";
const frame = { id: "frame-window" };
const context = { nonce, source: frame, frame };

const node = (id: string, tag: string, children: readonly InteriorNode[] = []): InteriorNode => ({
  id,
  tag,
  role: tag === "div" ? "column" : "text",
  box: { x: 0, y: 0, width: 100, height: 40 },
  text: "",
  styles: {},
  inline: "",
  children,
});

const snapshot: InteriorSnapshot = {
  root: node("0", "html", [node("0/0", "body", [node("0/0/0", "div", [node("0/0/0/0", "p")])])]),
  digest: "0123456789abcdef",
  nodes: 4,
  depth: 3,
  bytes: 128,
  truncated: false,
  truncation: [],
};

const reply = (extra: Record<string, unknown>) => ({
  channel: INTERIOR_CHANNEL,
  version: INTERIOR_VERSION,
  nonce,
  type: "artboard:insert:result",
  requestId: "insert:7",
  kind: "rect",
  nodeId: "0/0/0/1",
  digest: "0123456789abcdef",
  ...extra,
});

test("the editor document mounts the insert body with the same nonce", () => {
  const document = interiorDocumentOf("<html></html>", nonce);
  assert.ok(document.includes(interiorInsertBridgeBody({ nonce })));
  assert.ok(document.includes("artboard:insert"));
  assert.ok(interiorDocumentOf("", nonce) === "");
});

test("an insert reply is routed as an inserted piece", () => {
  assert.deepEqual(interiorBridgeReplyOf(reply({}), context), {
    kind: "inserted",
    requestId: "insert:7",
    piece: "rect",
    nodeId: "0/0/0/1",
    digest: "0123456789abcdef",
  });
  assert.equal(interiorBridgeReplyOf(reply({ digest: "zz" }), context), null);
  assert.equal(interiorBridgeReplyOf(reply({ nonce: "other" }), context), null);
  assert.equal(interiorBridgeReplyOf(reply({ requestId: "" }), context), null);
  assert.equal(interiorBridgeReplyOf(reply({}), { nonce, source: {}, frame }), null);
});

test("the insert request ids carry their own kind", () => {
  const requestId = interiorRequestIdOf("insert", 12);
  assert.equal(requestId, "insert:12");
  assert.equal(interiorRequestKindOf(requestId), "insert");
});

test("an insert request is built only from a valid anchor and kind", () => {
  assert.deepEqual(interiorInsertRequestOf({ kind: "stack", anchorNodeId: "0/0/0/0", position: "after" }), {
    kind: "stack",
    anchorNodeId: "0/0/0/0",
    position: "after",
  });
  assert.equal(interiorInsertRequestOf({ kind: "stack", anchorNodeId: "card", position: "into" }), null);
  assert.equal(interiorInsertRequestOf({ kind: "video", anchorNodeId: "0/0/0", position: "into" }), null);
});

test("the insert pill sits on the free side of the selection", () => {
  const below = interiorInsertToolbarOf({
    box: { x: 20, y: 200, width: 100, height: 40 },
    placement: { x: 10, y: 10 },
    scale: 1,
  });
  assert.equal(below.anchor, "below");
  assert.equal(below.left, 30);
  assert.equal(below.top, 258);

  const above = interiorInsertToolbarOf({
    box: { x: 20, y: 0, width: 100, height: 40 },
    placement: { x: 10, y: 10 },
    scale: 2,
  });
  assert.equal(above.anchor, "above");
  assert.equal(above.left, 30);
  assert.equal(above.top, 6);
  assert.equal(above.inverse, 0.5);
});

test("the insert actions keep the five tools in one pill", () => {
  assert.deepEqual(
    INTERIOR_INSERT_ACTIONS.map((action) => action.id),
    ["text", "stack", "grid", "rect", "link"],
  );
  for (const action of INTERIOR_INSERT_ACTIONS) assert.ok(action.label.length > 0 && action.icon.length > 0);
});

test("the inserted node is read back from the snapshot to select it", () => {
  const piece = interiorSnapshotNodeAt(snapshot, "0/0/0/0");
  assert.equal(piece?.tag, "p");
  assert.equal(interiorSnapshotNodeAt(snapshot, "0/0/0/9"), null);
  assert.equal(interiorSnapshotNodeAt(snapshot, "nope"), null);
  assert.equal(interiorSnapshotNodeAt(null, "0/0/0"), null);

  const selection = interiorInsertedSelectionOf({
    snapshot,
    nodeId: "0/0/0/0",
    view: { frameId: "frame-window", pageId: "page-1" },
  });
  assert.deepEqual(selection, {
    frameId: "frame-window",
    pageId: "page-1",
    hit: {
      id: "0/0/0/0",
      ancestors: ["0", "0/0", "0/0/0"],
      tag: "p",
      box: { x: 0, y: 0, width: 100, height: 40 },
    },
  });
  assert.equal(
    interiorInsertedSelectionOf({ snapshot, nodeId: "0/9", view: { frameId: "frame-window", pageId: null } }),
    null,
  );
});
