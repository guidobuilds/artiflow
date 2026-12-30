import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTERIOR_CHANNEL,
  INTERIOR_VERSION,
  type InteriorHitTest,
  type InteriorNode,
  type InteriorSnapshot,
} from "../packages/domain/src/html/interior-protocol.ts";
import { interiorTextEmptyStateOf } from "../packages/domain/src/html/interior-text.ts";
import {
  INTERIOR_ELEMENT_PROPERTIES,
  INTERIOR_HOVER_INTERVAL_MS,
  interiorBridgeReplyOf,
  interiorHitSelectsArtboard,
  interiorDocumentOf,
  interiorEditingIn,
  interiorHoverDue,
  interiorOverlayOf,
  interiorPatchRequestOf,
  interiorPointOf,
  interiorRequestIdOf,
  interiorRequestKindOf,
  interiorFollowedSelectionOf,
  interiorMeasuredSelectionOf,
  interiorMoveRefusalOf,
  interiorMovedSelectionOf,
  interiorSelectionHeldOn,
  interiorTextEditHeldOn,
  interiorTextSessionIdOf,
  interiorTextToolbarOf,
  type InteriorSelection,
  type InteriorTextEdit,
} from "../apps/dashboard/src/canvas/interior-selection.ts";

const nonce = "nonce-selection";

const hitOf = (box: { x: number; y: number; width: number; height: number }): InteriorHitTest => ({
  id: "0/1/2",
  ancestors: ["0", "0/1"],
  tag: "h1",
  box,
});

const envelope = (message: Record<string, unknown>) => ({
  channel: INTERIOR_CHANNEL,
  version: INTERIOR_VERSION,
  nonce,
  ...message,
});

test("the injected document carries one interior bridge and no second copy", () => {
  const document = interiorDocumentOf("<html><body>hi</body></html>", nonce);
  assert.equal(document.split('data-artiflow-interior="').length - 1, 1);
  assert.equal(document.split('data-artiflow-appearance="').length - 1, 0);
  assert.equal(document.split('data-artiflow-insert="').length - 1, 1);
});

test("the iframe document keeps the picked page and adds the interior bridge", () => {
  const document = interiorDocumentOf("<html><body>hi</body></html>", nonce);
  assert.ok(document.startsWith("<html><body>hi</body></html>"));
  assert.match(document, /data-artiflow-interior="artiflow-comments"/);
  assert.ok(document.includes(nonce));
  assert.match(document, /artboard:hit-test/);
});

test("an artboard with no source adds no bridge", () => {
  assert.equal(interiorDocumentOf("", nonce), "");
});

test("a pointer over the artboard maps to frame coordinates through the surface zoom", () => {
  const rect = { left: 100, top: 50, width: 195, height: 320 };
  assert.deepEqual(interiorPointOf(rect, { clientX: 100, clientY: 50 }, { w: 390, h: 640 }), { x: 0, y: 0 });
  assert.deepEqual(interiorPointOf(rect, { clientX: 197.5, clientY: 210 }, { w: 390, h: 640 }), { x: 195, y: 320 });
});

test("a pointer outside the artboard frame has no hit point", () => {
  const rect = { left: 100, top: 50, width: 195, height: 320 };
  assert.equal(interiorPointOf(rect, { clientX: 99, clientY: 60 }, { w: 390, h: 640 }), null);
  assert.equal(interiorPointOf(rect, { clientX: 150, clientY: 371 }, { w: 390, h: 640 }), null);
  assert.equal(
    interiorPointOf({ left: 0, top: 0, width: 0, height: 0 }, { clientX: 0, clientY: 0 }, { w: 390, h: 640 }),
    null,
  );
  assert.equal(interiorPointOf(rect, { clientX: 150, clientY: 150 }, { w: 0, h: 0 }), null);
});

test("hover hit-tests are throttled to the interval", () => {
  assert.equal(interiorHoverDue(null, 1_000), true);
  assert.equal(interiorHoverDue(1_000, 1_000 + INTERIOR_HOVER_INTERVAL_MS - 1), false);
  assert.equal(interiorHoverDue(1_000, 1_000 + INTERIOR_HOVER_INTERVAL_MS), true);
  assert.equal(interiorHoverDue(Number.NaN, 1_000), true);
});

test("request ids carry the intent and stay under the protocol limit", () => {
  assert.equal(interiorRequestIdOf("hover", 3), "hover:3");
  assert.equal(interiorRequestIdOf("select", 0), "select:0");
  assert.ok(interiorRequestIdOf("hover", 1_000_000).length <= 128);
  assert.equal(interiorRequestKindOf("hover:3"), "hover");
  assert.equal(interiorRequestKindOf("select:0"), "select");
  assert.equal(interiorRequestKindOf("3"), null);
  assert.equal(interiorRequestKindOf("snapshot:1"), "snapshot");
  assert.equal(interiorRequestKindOf("patch:9"), "patch");
});

test("a hit reply from the artboard bridge is accepted only for this nonce and frame", () => {
  const frame = {};
  const context = { nonce, source: frame, frame };
  const reply = envelope({
    type: "artboard:hit-test:result",
    requestId: "hover:1",
    hit: hitOf({ x: 1, y: 2, width: 3, height: 4 }),
  });
  assert.deepEqual(interiorBridgeReplyOf(reply, context), {
    kind: "hit",
    requestId: "hover:1",
    hit: hitOf({ x: 1, y: 2, width: 3, height: 4 }),
  });
  assert.equal(interiorBridgeReplyOf(reply, { ...context, nonce: "other" }), null);
  assert.equal(interiorBridgeReplyOf(reply, { ...context, source: {} }), null);
  assert.equal(interiorBridgeReplyOf({ ...reply, channel: "elsewhere" }, context), null);
  assert.equal(interiorBridgeReplyOf({ ...reply, version: 1 }, context), null);
});

test("the bridge ready message is recognised and empty hits come back as null", () => {
  const frame = {};
  const context = { nonce, source: frame, frame };
  assert.deepEqual(interiorBridgeReplyOf(envelope({ type: "artboard:ready", requestId: "artboard:ready" }), context), {
    kind: "ready",
  });
  assert.deepEqual(
    interiorBridgeReplyOf(envelope({ type: "artboard:hit-test:result", requestId: "select:2", hit: null }), context),
    { kind: "hit", requestId: "select:2", hit: null },
  );
});

test("a malformed or unexpected reply never reaches the canvas state", () => {
  const frame = {};
  const context = { nonce, source: frame, frame };
  const negative = envelope({
    type: "artboard:hit-test:result",
    requestId: "hover:1",
    hit: { id: "0/1", ancestors: ["0"], tag: "h1", box: { x: 0, y: 0, width: -2, height: 4 } },
  });
  assert.equal(interiorBridgeReplyOf(negative, context), null);
  const unknown = envelope({ type: "artboard:snapshot:result", requestId: "snapshot:1", snapshot: {} });
  assert.equal(interiorBridgeReplyOf(unknown, context), null);
  assert.equal(interiorBridgeReplyOf("hit", context), null);
  assert.equal(interiorBridgeReplyOf(null, context), null);
  const error = envelope({ type: "artboard:error", requestId: "patch:1", reason: "conflict" });
  assert.equal(interiorBridgeReplyOf(error, context), null);
});

test("a snapshot, a patch result and a refusal reach the editor through the same guard", () => {
  const frame = {};
  const context = { nonce, source: frame, frame };
  const snapshot = {
    root: {
      id: "0",
      tag: "html",
      role: "row",
      box: { x: 0, y: 0, width: 10, height: 10 },
      text: "",
      styles: {},
      inline: "",
      children: [],
    },
    digest: "0123456789abcdef",
    nodes: 1,
    depth: 1,
    bytes: 32,
    truncated: false,
    truncation: [],
  };
  assert.deepEqual(
    interiorBridgeReplyOf(envelope({ type: "artboard:snapshot:result", requestId: "snapshot:4", snapshot }), context),
    { kind: "snapshot", requestId: "snapshot:4", snapshot },
  );
  assert.equal(
    interiorBridgeReplyOf(
      envelope({ type: "artboard:snapshot:result", requestId: "snapshot:4", snapshot: {} }),
      context,
    ),
    null,
  );
  const patch = envelope({
    type: "artboard:patch:result",
    requestId: "patch:5",
    nodeId: "0/1",
    digest: "fedcba9876543210",
    changed: true,
  });
  assert.deepEqual(interiorBridgeReplyOf(patch, context), {
    kind: "patch",
    requestId: "patch:5",
    nodeId: "0/1",
    digest: "fedcba9876543210",
    changed: true,
  });
  assert.equal(interiorBridgeReplyOf({ ...patch, changed: "yes" }, context), null);
  assert.deepEqual(
    interiorBridgeReplyOf(envelope({ type: "artboard:error", requestId: "patch:5", reason: "stale" }), context),
    { kind: "error", requestId: "patch:5", reason: "stale" },
  );
});

test("a patch request leaves the editor only when the domain DSL accepts it", () => {
  assert.deepEqual(
    interiorPatchRequestOf("0/1", "0123456789abcdef", [{ kind: "inline-style", name: "gap", value: "8px" }]),
    {
      nodeId: "0/1",
      digest: "0123456789abcdef",
      ops: [{ kind: "inline-style", name: "gap", value: "8px" }],
    },
  );
  assert.equal(interiorPatchRequestOf("0/1", "nope", [{ kind: "text", value: "x" }]), null);
  assert.equal(interiorPatchRequestOf("0/1", "0123456789abcdef", []), null);
  assert.equal(
    interiorPatchRequestOf("0/1", "0123456789abcdef", [{ kind: "inline-style", name: "position", value: "fixed" }]),
    null,
  );
});

test("the outline and the corner handles land on the element box in canvas coordinates", () => {
  const overlay = interiorOverlayOf({
    box: { x: 10, y: 30, width: 100, height: 40 },
    placement: { x: 200, y: 400 },
    scale: 2,
  });
  assert.deepEqual(overlay.outline, { x: 210, y: 430, width: 100, height: 40 });
  assert.deepEqual(
    overlay.handles.map((handle) => [handle.corner, handle.rect.width]),
    [
      ["nw", 3.5],
      ["ne", 3.5],
      ["sw", 3.5],
      ["se", 3.5],
    ],
  );
  const corners = overlay.handles.map((handle) => [handle.rect.x, handle.rect.y]);
  assert.deepEqual(corners, [
    [208.25, 428.25],
    [308.25, 428.25],
    [208.25, 468.25],
    [308.25, 468.25],
  ]);
});

test("the quick bar sits above the element and drops below when the frame top is close", () => {
  const above = interiorOverlayOf({
    box: { x: 10, y: 100, width: 100, height: 40 },
    placement: { x: 0, y: 0 },
    scale: 1,
  });
  assert.equal(above.quickBar.anchor, "above");
  assert.deepEqual(above.quickBar, { left: 10, top: 92, anchor: "above" });
  const below = interiorOverlayOf({
    box: { x: 10, y: 10, width: 100, height: 40 },
    placement: { x: 0, y: 0 },
    scale: 1,
  });
  assert.equal(below.quickBar.anchor, "below");
  assert.deepEqual(below.quickBar, { left: 10, top: 58, anchor: "below" });
});

test("zoom keeps the handles at a constant screen size", () => {
  const box = { x: 0, y: 200, width: 50, height: 50 };
  const half = interiorOverlayOf({ box, placement: { x: 0, y: 0 }, scale: 2 });
  const quarter = interiorOverlayOf({ box, placement: { x: 0, y: 0 }, scale: 0.5 });
  assert.equal(half.handles[0]?.rect.width ?? 0, 3.5);
  assert.equal(quarter.handles[0]?.rect.width ?? 0, 14);
  assert.equal((half.handles[0]?.rect.width ?? 0) * 2, (quarter.handles[0]?.rect.width ?? 0) * 0.5);
});

test("a degenerate zoom still produces a usable overlay", () => {
  const overlay = interiorOverlayOf({
    box: { x: 0, y: 0, width: 10, height: 10 },
    placement: { x: 0, y: 0 },
    scale: 0,
  });
  assert.ok(overlay.handles.every((handle) => Number.isFinite(handle.rect.width) && handle.rect.width > 0));
  assert.ok(Number.isFinite(overlay.quickBar.top));
});

test("interact mode on the artboard turns interior editing off, and another frame does not", () => {
  assert.equal(interiorEditingIn({ frameId: null, pageId: null }, null), false);
  assert.equal(interiorEditingIn({ frameId: "frame-1", pageId: "page-1" }, null), true);
  assert.equal(interiorEditingIn({ frameId: "frame-1", pageId: "page-1" }, { frameId: "frame-1" }), false);
  assert.equal(interiorEditingIn({ frameId: "frame-1", pageId: "page-1" }, { frameId: "frame-2" }), true);
});

test("the selection follows its element when a removal is undone or redone", () => {
  const at = (id: string): InteriorSelection => ({
    frameId: "frame-1",
    pageId: "page-1",
    hit: { ...hitOf({ x: 0, y: 0, width: 10, height: 10 }), id },
  });
  const restore = { kind: "restore", parentId: "0/1", index: 2, offset: 0, html: "<p></p>" } as const;
  const remove = { kind: "remove", nodeId: "0/1/2" } as const;
  for (const [removed, whole] of [
    ["0/1/2", "0/1/3"],
    ["0/1/10/4", "0/1/11/4"],
  ] as const) {
    const undone = interiorFollowedSelectionOf(at(removed), "frame-1", restore);
    assert.equal(undone?.hit.id, whole);
    assert.deepEqual(undone?.hit.ancestors.slice(0, 2), ["0", "0/1"]);
    assert.equal(interiorFollowedSelectionOf(undone, "frame-1", remove)?.hit.id, removed);
  }
  for (const id of ["0", "0/1", "0/1/1", "0/1/1/5", "0/2/3", "0/11/2"]) {
    const selection = at(id);
    assert.equal(interiorFollowedSelectionOf(selection, "frame-1", restore), selection, id);
    assert.equal(interiorFollowedSelectionOf(selection, "frame-1", remove), selection, id);
  }
  for (const id of ["0/1/2", "0/1/2/0"]) assert.equal(interiorFollowedSelectionOf(at(id), "frame-1", remove), null, id);
  const elsewhere = at("0/1/2");
  assert.equal(interiorFollowedSelectionOf(elsewhere, "frame-2", restore), elsewhere);
  assert.equal(interiorFollowedSelectionOf(null, "frame-1", restore), null);
});

test("a new reading measures the selected element again and keeps everything else", () => {
  const selection: InteriorSelection = {
    frameId: "frame-1",
    pageId: "page-1",
    hit: { id: "0/0", ancestors: ["0"], tag: "main", box: { x: 24, y: 24, width: 592, height: 80 } },
  };
  const node = (id: string, tag: string, height: number, children: readonly InteriorNode[] = []) =>
    ({ id, tag, box: { x: 24, y: 24, width: 592, height }, children }) as unknown as InteriorNode;
  const reading = (tag: string, height: number) =>
    ({ digest: "digest", root: node("0", "body", 420, [node("0/0", tag, height)]) }) as InteriorSnapshot;
  assert.deepEqual(interiorMeasuredSelectionOf(selection, "frame-1", reading("main", 160)), {
    ...selection,
    hit: { ...selection.hit, box: { x: 24, y: 24, width: 592, height: 160 } },
  });
  assert.equal(interiorMeasuredSelectionOf(selection, "frame-1", reading("main", 80)), selection);
  assert.equal(interiorMeasuredSelectionOf(selection, "frame-1", reading("p", 160)), selection);
  assert.equal(interiorMeasuredSelectionOf(selection, "frame-2", reading("main", 160)), selection);
  assert.equal(interiorMeasuredSelectionOf(selection, "frame-1", null), selection);
  assert.equal(interiorMeasuredSelectionOf(null, "frame-1", reading("main", 160)), null);
});

test("switching page or frame drops the interior selection", () => {
  const selection: InteriorSelection = {
    frameId: "frame-1",
    pageId: "page-1",
    hit: hitOf({ x: 0, y: 0, width: 10, height: 10 }),
  };
  assert.equal(interiorSelectionHeldOn(selection, { frameId: "frame-1", pageId: "page-1" }), selection);
  assert.equal(interiorSelectionHeldOn(selection, { frameId: "frame-2", pageId: "page-1" }), null);
  assert.equal(interiorSelectionHeldOn(selection, { frameId: "frame-1", pageId: "page-2" }), null);
  assert.equal(interiorSelectionHeldOn(null, { frameId: "frame-1", pageId: "page-1" }), null);
});

test("the element properties section keeps its heading", () => {
  assert.equal(INTERIOR_ELEMENT_PROPERTIES, "Element properties");
});

test("a double click asks for the node under the pointer with its own request kind", () => {
  assert.equal(interiorRequestIdOf("edit", 4), "edit:4");
  assert.equal(interiorRequestKindOf("edit:4"), "edit");
  assert.equal(interiorRequestKindOf("text:4"), null);
  assert.equal(interiorTextSessionIdOf(4), "text:4");
  assert.equal(interiorTextSessionIdOf(-3), "text:0");
});

test("the text tool state only reaches the session that opened it", () => {
  const frame = {};
  const context = { nonce, source: frame, frame };
  const state = interiorTextEmptyStateOf("0/1/2", "p");
  const reply = envelope({
    type: "artboard:edit-text:state",
    requestId: "text:1",
    state: { ...state, text: "Hola", range: { start: 0, end: 4 } },
  });
  assert.deepEqual(interiorBridgeReplyOf(reply, context), {
    kind: "text-state",
    requestId: "text:1",
    state: { ...state, text: "Hola", range: { start: 0, end: 4 } },
  });
  assert.equal(interiorBridgeReplyOf(reply, { ...context, nonce: "other" }), null);
  assert.equal(interiorBridgeReplyOf({ ...reply, state: { editing: true } }, context), null);
});

test("the typed text, the format outcome and the editing stop all arrive as their own reply", () => {
  const frame = {};
  const context = { nonce, source: frame, frame };
  assert.deepEqual(
    interiorBridgeReplyOf(
      envelope({ type: "artboard:set-text", requestId: "text:2", id: "0/1", text: "Cobrá" }),
      context,
    ),
    { kind: "text", requestId: "text:2", id: "0/1", text: "Cobrá" },
  );
  assert.deepEqual(
    interiorBridgeReplyOf(
      envelope({ type: "artboard:format:result", requestId: "text:2", outcome: "no-selection" }),
      context,
    ),
    { kind: "format", requestId: "text:2", outcome: "no-selection" },
  );
  for (const rejected of [
    envelope({ type: "artboard:set-text", requestId: "text:2", id: "hero", text: "x" }),
    envelope({ type: "artboard:format:result", requestId: "text:2", outcome: "fine" }),
    envelope({ type: "artboard:edit-text:state", requestId: "text:2", state: null }),
  ]) {
    assert.equal(interiorBridgeReplyOf(rejected, context), null, JSON.stringify(rejected));
  }
});

test("the floating text toolbar sits over the node in canvas coordinates", () => {
  const placement = { frameId: "frame-1", x: 120, y: 80 };
  const box = { x: 10, y: 30, width: 200, height: 40 };
  const above = interiorTextToolbarOf({ box: { ...box, y: 100 }, placement, scale: 1 });
  assert.equal(above.anchor, "above");
  assert.equal(above.left, 130);
  assert.equal(above.top, 80 + 100 - 10);
  assert.equal(above.inverse, 1);
  const zoomed = interiorTextToolbarOf({ box: { ...box, y: 50 }, placement, scale: 2 });
  assert.equal(zoomed.anchor, "above");
  assert.equal(zoomed.top, 80 + 50 - 5);
  assert.equal(zoomed.inverse, 0.5);
  const below = interiorTextToolbarOf({ box: { ...box, y: 4 }, placement, scale: 1 });
  assert.equal(below.anchor, "below");
  assert.equal(below.left, 130);
  assert.equal(below.top, 80 + 4 + 40 + 10);
  const degenerate = interiorTextToolbarOf({ box, placement, scale: 0 });
  assert.equal(degenerate.inverse, 1);
  assert.equal(degenerate.anchor, "below");
  assert.equal(degenerate.top, 80 + 30 + 40 + 10);
});

test("a text edit is dropped when the page or the frame it belongs to changes", () => {
  const edit: InteriorTextEdit = {
    frameId: "frame-1",
    pageId: "page-1",
    hit: hitOf({ x: 0, y: 0, width: 10, height: 10 }),
    requestId: "text:1",
    state: null,
    text: "",
    notice: null,
  };
  assert.equal(interiorTextEditHeldOn(edit, { frameId: "frame-1", pageId: "page-1" }), edit);
  assert.equal(interiorTextEditHeldOn(edit, { frameId: "frame-1", pageId: "page-2" }), null);
  assert.equal(interiorTextEditHeldOn(edit, { frameId: "frame-2", pageId: "page-1" }), null);
  assert.equal(interiorTextEditHeldOn(null, { frameId: "frame-1", pageId: "page-1" }), null);
});

test("a move reply travels back with the new path and the digest", () => {
  const frame = {};
  const context = { nonce, source: frame, frame };
  const reply = envelope({
    type: "artboard:move:result",
    requestId: "move:7",
    nodeId: "0/0/0/1",
    parentId: "0/0/0",
    index: 1,
    digest: "0123456789abcdef",
    changed: true,
  });
  assert.deepEqual(interiorBridgeReplyOf(reply, context), {
    kind: "move",
    requestId: "move:7",
    nodeId: "0/0/0/1",
    parentId: "0/0/0",
    index: 1,
    digest: "0123456789abcdef",
    changed: true,
  });
  assert.equal(interiorBridgeReplyOf({ ...reply, nodeId: "0/x" }, context), null);
  assert.equal(interiorBridgeReplyOf({ ...reply, index: -1 }, context), null);
  assert.equal(interiorBridgeReplyOf({ ...reply, changed: "yes" }, context), null);
  assert.equal(interiorRequestKindOf("move:7"), "move");
  assert.equal(interiorRequestIdOf("move", 7), "move:7");
});

test("the selection follows the moved element and every refusal has words", () => {
  const selection: InteriorSelection = {
    frameId: "frame-1",
    pageId: null,
    hit: hitOf({ x: 0, y: 0, width: 10, height: 10 }),
  };
  assert.deepEqual(interiorMovedSelectionOf(selection, "0/0/1")?.hit.id, "0/0/1");
  assert.equal(interiorMovedSelectionOf(selection, "0/0/1")?.frameId, "frame-1");
  assert.equal(interiorMovedSelectionOf(null, "0/0/1"), null);
  assert.match(interiorMoveRefusalOf("guarded"), /form field|editable/);
  assert.match(interiorMoveRefusalOf("too-deep"), /deeper/);
  assert.match(interiorMoveRefusalOf("cycle"), /inside itself/);
  assert.match(interiorMoveRefusalOf("missing-node"), /no longer has that element/);
  assert.match(interiorMoveRefusalOf("invalid-edit"), /cannot move there/);
});

test("a forwarded escape is accepted only from this artboard's frame and nonce", () => {
  const frame = {};
  const context = { nonce, source: frame, frame };
  const reply = envelope({ type: "artboard:escape", requestId: "artboard:escape" });
  assert.deepEqual(interiorBridgeReplyOf(reply, context), { kind: "escape" });
  assert.equal(interiorBridgeReplyOf(reply, { ...context, nonce: "other" }), null);
  assert.equal(interiorBridgeReplyOf(reply, { ...context, source: {} }), null);
});

test("a press on the artboard's own body selects the artboard, not an element", () => {
  const hit = (tag: string) => ({ id: "0", ancestors: [], tag, box: { x: 0, y: 0, width: 1, height: 1 } });
  assert.equal(interiorHitSelectsArtboard(null), true);
  assert.equal(interiorHitSelectsArtboard(hit("BODY") as never), true);
  assert.equal(interiorHitSelectsArtboard(hit("html") as never), true);
  assert.equal(interiorHitSelectsArtboard(hit("button") as never), false);
});
