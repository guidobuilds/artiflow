import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTERIOR_DROP_EDGE_RATIO,
  INTERIOR_GUARDED_PARENT_TAGS,
  interiorDropPlacementOf,
  interiorGuardedTagsOf,
  interiorMoveFailureOf,
  interiorMoveTargetOf,
  interiorMovedPathOf,
  interiorParentIdOf,
  interiorSiblingMoveOf,
  interiorSubtreeHeightOf,
} from "../packages/domain/src/html/interior-move.ts";
import {
  INTERIOR_CHANNEL,
  INTERIOR_MAX_DEPTH,
  INTERIOR_VERSION,
  interiorPathIdOf,
  interiorReplyIsValid,
  interiorSnapshotIsValid,
  type InteriorNode,
  type InteriorSnapshot,
} from "../packages/domain/src/html/interior-protocol.ts";
import { interiorBridgeBody } from "../packages/domain/src/bridge/interior-bridge.ts";
import { interiorDisplayedTreeOf } from "../packages/domain/src/html/interior-names.ts";
import { createFakeFrame, runBridge, type FakeFrame, type FakeSpec } from "./helpers/interior-dom.ts";

const node = (
  path: readonly number[],
  tag: string,
  children: readonly InteriorNode[] = [],
  role: InteriorNode["role"] = children.length > 0 ? "column" : "text",
): InteriorNode => ({
  id: interiorPathIdOf(path),
  tag,
  role,
  box: { x: 0, y: 0, width: 10, height: 10 },
  text: "",
  styles: {},
  inline: "",
  children,
});

const snapshotOf = (root: InteriorNode): InteriorSnapshot => {
  const count = (entry: InteriorNode): number => 1 + entry.children.reduce((total, child) => total + count(child), 0);
  const depth = (entry: InteriorNode): number =>
    entry.children.length === 0 ? 1 : 1 + Math.max(...entry.children.map(depth));
  return {
    root,
    digest: "0123456789abcdef",
    nodes: count(root),
    depth: depth(root),
    bytes: 128,
    truncated: false,
    truncation: [],
  };
};

const tree = snapshotOf(
  node([0], "html", [
    node([0, 0], "header", [node([0, 0, 0], "h1"), node([0, 0, 1], "p")], "row"),
    node([0, 1], "main", [
      node([0, 1, 0], "div", [node([0, 1, 0, 0], "span"), node([0, 1, 0, 1], "span")], "row"),
      node([0, 1, 1], "input"),
      node([0, 1, 2], "form", [node([0, 1, 2, 0], "textarea")], "column"),
      node([0, 1, 3], "select", [node([0, 1, 3, 0], "option")], "column"),
    ]),
  ]),
);

test("the pointer decides before, inside and after on a row that takes children", () => {
  const box = { x: 0, y: 0, width: 100, height: 40 };
  const at = (y: number) => interiorDropPlacementOf({ pointer: { x: 50, y }, box, container: true });
  assert.equal(at(1), "before");
  assert.equal(at(9), "before");
  assert.equal(at(20), "inside");
  assert.equal(at(31), "after");
  assert.equal(at(39), "after");
  assert.equal(
    interiorDropPlacementOf({ pointer: { x: 50, y: box.height * INTERIOR_DROP_EDGE_RATIO }, box, container: true }),
    "inside",
  );
});

test("a leaf row only offers its two halves instead of pretending to take children", () => {
  const box = { x: 0, y: 100, width: 100, height: 40 };
  const at = (y: number) => interiorDropPlacementOf({ pointer: { x: 50, y }, box, container: false });
  assert.equal(at(105), "before");
  assert.equal(at(119), "before");
  assert.equal(at(121), "after");
  assert.equal(at(150), "after");
});

test("a pointer outside the row clamps to the nearest half instead of inventing a placement", () => {
  const box = { x: 0, y: 100, width: 100, height: 40 };
  assert.equal(interiorDropPlacementOf({ pointer: { x: 0, y: -50 }, box, container: false }), "before");
  assert.equal(interiorDropPlacementOf({ pointer: { x: 0, y: 900 }, box, container: false }), "after");
  assert.equal(interiorDropPlacementOf({ pointer: { x: 0, y: 900 }, box, container: true }), "after");
});

test("a zero height row still resolves a placement", () => {
  const box = { x: 0, y: 0, width: 10, height: 0 };
  assert.equal(interiorDropPlacementOf({ pointer: { x: 0, y: 0 }, box, container: true }), "inside");
});

test("a child promoted out of a wrapper moves with its real id and its real parent", () => {
  const root = node(
    [],
    "html",
    [
      node(
        [0],
        "body",
        [node([0, 0], "div", [node([0, 0, 0], "button", [], "button")], "column"), node([0, 1], "p", [], "text")],
        "column",
      ),
    ],
    "column",
  );
  const snapshot = snapshotOf(root);
  const displayed = interiorDisplayedTreeOf({ root });
  assert.deepEqual(
    displayed.root.children.map((row) => row.id),
    ["0/0/0/0", "0/0/1"],
  );
  const resolved = interiorMoveTargetOf({
    snapshot,
    nodeId: "0/0/1",
    targetId: "0/0/0/0",
    placement: "before",
  });
  assert.deepEqual(resolved, {
    ok: true,
    request: { nodeId: "0/0/1", parentId: "0/0/0", index: 0 },
  });
});

test("dropping after a promoted child and moving a promoted child both use the real parent", () => {
  const root = node(
    [],
    "html",
    [
      node(
        [0],
        "body",
        [node([0, 0], "div", [node([0, 0, 0], "button", [], "button")], "column"), node([0, 1], "p", [], "text")],
        "column",
      ),
    ],
    "column",
  );
  const snapshot = snapshotOf(root);
  assert.deepEqual(interiorMoveTargetOf({ snapshot, nodeId: "0/0/1", targetId: "0/0/0/0", placement: "after" }), {
    ok: true,
    request: { nodeId: "0/0/1", parentId: "0/0/0", index: 1 },
  });
  assert.deepEqual(interiorMoveTargetOf({ snapshot, nodeId: "0/0/0/0", targetId: "0/0/1", placement: "after" }), {
    ok: true,
    request: { nodeId: "0/0/0/0", parentId: "0/0", index: 2 },
  });
  assert.deepEqual(interiorMoveTargetOf({ snapshot, nodeId: "0/0/0/0", targetId: "0/0/1", placement: "before" }), {
    ok: true,
    request: { nodeId: "0/0/0/0", parentId: "0/0", index: 1 },
  });
});

test("dropping a row before a sibling of another branch asks the bridge for that parent and index", () => {
  const resolved = interiorMoveTargetOf({ snapshot: tree, nodeId: "0/1/0", targetId: "0/0", placement: "before" });
  assert.deepEqual(resolved, { ok: true, request: { nodeId: "0/1/0", parentId: "0", index: 0 } });
});

test("dropping down inside the same parent subtracts the node that already left the list", () => {
  const resolved = interiorMoveTargetOf({ snapshot: tree, nodeId: "0/0", targetId: "0/1", placement: "after" });
  assert.deepEqual(resolved, { ok: true, request: { nodeId: "0/0", parentId: "0", index: 1 } });
});

test("dropping up inside the same parent keeps the index the drop names", () => {
  const resolved = interiorMoveTargetOf({ snapshot: tree, nodeId: "0/1", targetId: "0/0", placement: "before" });
  assert.deepEqual(resolved, { ok: true, request: { nodeId: "0/1", parentId: "0", index: 0 } });
});

test("dropping inside a container appends the node to its children", () => {
  const resolved = interiorMoveTargetOf({ snapshot: tree, nodeId: "0/0/0", targetId: "0/1/0", placement: "inside" });
  assert.deepEqual(resolved, { ok: true, request: { nodeId: "0/0/0", parentId: "0/1/0", index: 2 } });
});

test("dropping inside a leaf falls back to placing the node after it", () => {
  const resolved = interiorMoveTargetOf({ snapshot: tree, nodeId: "0/0/0", targetId: "0/1/0/0", placement: "inside" });
  assert.deepEqual(resolved, { ok: true, request: { nodeId: "0/0/0", parentId: "0/1/0", index: 1 } });
});

test("a node cannot be dropped inside itself or inside its own subtree", () => {
  assert.deepEqual(interiorMoveTargetOf({ snapshot: tree, nodeId: "0/1", targetId: "0/1", placement: "after" }), {
    ok: false,
    failure: "same-node",
  });
  assert.deepEqual(interiorMoveTargetOf({ snapshot: tree, nodeId: "0/1", targetId: "0/1/0", placement: "after" }), {
    ok: false,
    failure: "cycle",
  });
  assert.deepEqual(interiorMoveTargetOf({ snapshot: tree, nodeId: "0/1", targetId: "0/1/0", placement: "inside" }), {
    ok: false,
    failure: "cycle",
  });
});

test("no reparenting into a form field or anywhere below it", () => {
  assert.deepEqual(interiorMoveTargetOf({ snapshot: tree, nodeId: "0/0/0", targetId: "0/1/3", placement: "inside" }), {
    ok: false,
    failure: "guarded",
  });
  assert.deepEqual(interiorMoveTargetOf({ snapshot: tree, nodeId: "0/0/0", targetId: "0/1/3/0", placement: "after" }), {
    ok: false,
    failure: "guarded",
  });
  assert.equal(interiorGuardedTagsOf(INTERIOR_GUARDED_PARENT_TAGS).textarea, true);
});

test("a field that cannot hold children never becomes a parent by falling back to its sibling spot", () => {
  assert.deepEqual(interiorMoveTargetOf({ snapshot: tree, nodeId: "0/0/0", targetId: "0/1/1", placement: "inside" }), {
    ok: true,
    request: { nodeId: "0/0/0", parentId: "0/1", index: 2 },
  });
});

test("dropping a node where it already sits reports no change instead of a move", () => {
  assert.deepEqual(interiorMoveTargetOf({ snapshot: tree, nodeId: "0/0/1", targetId: "0/0/0", placement: "after" }), {
    ok: false,
    failure: "unchanged",
  });
});

test("a move that would push the subtree past the depth limit is refused", () => {
  const deep = deepTree(node([0, 1], "section", [node([0, 1, 0], "div", [node([0, 1, 0, 0], "p")])], "column"));
  const resolved = interiorMoveTargetOf({
    snapshot: deep,
    nodeId: "0/1",
    targetId: deepParentId(),
    placement: "inside",
  });
  assert.deepEqual(resolved, { ok: false, failure: "too-deep" });
});

test("a subtree that still fits under the depth limit is moved", () => {
  const deep = deepTree(node([0, 1], "section", [node([0, 1, 0], "p")], "column"));
  assert.equal(INNER_DEPTH + 3, INTERIOR_MAX_DEPTH);
  const resolved = interiorMoveTargetOf({
    snapshot: deep,
    nodeId: "0/1",
    targetId: deepParentId(),
    placement: "inside",
  });
  assert.deepEqual(resolved, { ok: true, request: { nodeId: "0/1", parentId: deepParentId(), index: 0 } });
});

test("a missing node or target is reported as missing instead of guessed", () => {
  assert.deepEqual(interiorMoveTargetOf({ snapshot: tree, nodeId: "0/9", targetId: "0/0", placement: "before" }), {
    ok: false,
    failure: "invalid-node",
  });
  assert.deepEqual(interiorMoveTargetOf({ snapshot: tree, nodeId: "0/0", targetId: "0/9", placement: "before" }), {
    ok: false,
    failure: "missing-node",
  });
});

test("the keyboard walks the selection through its siblings", () => {
  assert.deepEqual(interiorSiblingMoveOf({ snapshot: tree, nodeId: "0/1/1", delta: -1 }), {
    ok: true,
    request: { nodeId: "0/1/1", parentId: "0/1", index: 0 },
  });
  assert.deepEqual(interiorSiblingMoveOf({ snapshot: tree, nodeId: "0/1/1", delta: 1 }), {
    ok: true,
    request: { nodeId: "0/1/1", parentId: "0/1", index: 2 },
  });
  assert.deepEqual(interiorSiblingMoveOf({ snapshot: tree, nodeId: "0/1/0", delta: 1 }), {
    ok: true,
    request: { nodeId: "0/1/0", parentId: "0/1", index: 1 },
  });
  assert.deepEqual(interiorSiblingMoveOf({ snapshot: tree, nodeId: "0/0/0", delta: 1 }), {
    ok: true,
    request: { nodeId: "0/0/0", parentId: "0/0", index: 1 },
  });
});

test("the keyboard stops at the edges, on the root and on an unknown node", () => {
  assert.deepEqual(interiorSiblingMoveOf({ snapshot: tree, nodeId: "0/0", delta: -1 }), {
    ok: false,
    failure: "unchanged",
  });
  assert.deepEqual(interiorSiblingMoveOf({ snapshot: tree, nodeId: "0/1/3", delta: 1 }), {
    ok: false,
    failure: "unchanged",
  });
  assert.deepEqual(interiorSiblingMoveOf({ snapshot: tree, nodeId: "0", delta: 1 }), {
    ok: false,
    failure: "invalid-node",
  });
  assert.deepEqual(interiorSiblingMoveOf({ snapshot: tree, nodeId: "9/9", delta: 1 }), {
    ok: false,
    failure: "invalid-node",
  });
});

test("a move request is only accepted with a real node path, a real parent and a whole index", () => {
  assert.equal(interiorMoveFailureOf({ nodeId: "0/1", parentId: "0", index: 0 }), null);
  assert.equal(interiorMoveFailureOf({ nodeId: "0", parentId: "0", index: 0 }), "invalid-node");
  assert.equal(interiorMoveFailureOf({ nodeId: "x", parentId: "0", index: 0 }), "invalid-node");
  assert.equal(interiorMoveFailureOf({ nodeId: "0/1", parentId: "x", index: 0 }), "invalid-parent");
  assert.equal(interiorMoveFailureOf({ nodeId: "0/1", parentId: "0", index: -1 }), "invalid-index");
  assert.equal(interiorMoveFailureOf({ nodeId: "0/1", parentId: "0", index: 1.5 }), "invalid-index");
  assert.equal(interiorMoveFailureOf({ nodeId: "0/1", parentId: "0/1", index: 0 }), "same-node");
  assert.equal(interiorMoveFailureOf(null), "invalid-node");
});

test("the helpers keep the path arithmetic the panels rely on", () => {
  assert.equal(interiorParentIdOf("0/1/2"), "0/1");
  assert.equal(interiorParentIdOf("0/1"), "0");
  assert.equal(interiorParentIdOf("0"), null);
  assert.equal(interiorMovedPathOf("0", 2), "0/2");
  assert.equal(interiorMovedPathOf("0/1/0", 1), "0/1/0/1");
  assert.equal(interiorSubtreeHeightOf(tree.root.children[0] ?? tree.root), 2);
  assert.equal(interiorSubtreeHeightOf(tree.root), 4);
});

test("the fixtures used above are the snapshots the protocol validates", () => {
  assert.equal(interiorSnapshotIsValid(tree), true);
});

const INNER_DEPTH = 21;

const pathId = (length: number): string => interiorPathIdOf(Array.from({ length }, () => 0));

const deepParentId = (): string => pathId(INNER_DEPTH);

const nestChain = (length: number): InteriorNode => {
  const path = Array.from({ length }, () => 0);
  const children = length === INNER_DEPTH ? [] : [nestChain(length + 1)];
  return node(path, "div", children, "column");
};

const deepTree = (mover: InteriorNode): InteriorSnapshot =>
  snapshotOf(node([0], "html", [nestChain(1), mover], "column"));

const bridgeNonce = "nonce-move";
const bridgeBody = interiorBridgeBody({ nonce: bridgeNonce });

const moveFixture: FakeSpec = {
  tag: "html",
  rect: { left: 0, top: 0, width: 800, height: 600 },
  children: [
    {
      tag: "body",
      rect: { left: 0, top: 0, width: 800, height: 600 },
      children: [
        {
          tag: "header",
          attrs: { id: "header" },
          styles: { display: "flex" },
          children: [{ tag: "h1", attrs: { id: "title" }, text: "Panel" }],
        },
        {
          tag: "main",
          attrs: { id: "main" },
          styles: { display: "flex", "flex-direction": "column" },
          children: [
            { tag: "div", attrs: { id: "card" }, children: [{ tag: "p", attrs: { id: "note" }, text: "note" }] },
            {
              tag: "div",
              attrs: { id: "editable", contenteditable: "true" },
              children: [{ tag: "span", attrs: { id: "caption" } }],
            },
            { tag: "input", attrs: { id: "field" } },
          ],
        },
      ],
    },
  ],
};

const wired = (): FakeFrame => {
  const frame = createFakeFrame(moveFixture);
  runBridge(bridgeBody, frame);
  return frame;
};

const send = (frame: FakeFrame, data: Record<string, unknown>): void => {
  frame.send({ channel: INTERIOR_CHANNEL, version: INTERIOR_VERSION, nonce: bridgeNonce, ...data });
};

const lastReply = (frame: FakeFrame): Record<string, unknown> => {
  const reply = frame.posted[frame.posted.length - 1];
  assert.ok(reply !== undefined);
  return reply as Record<string, unknown>;
};

const snapshotDigestOf = (frame: FakeFrame): string => {
  send(frame, { type: "artboard:snapshot", requestId: "snap:1" });
  const reply = lastReply(frame);
  assert.equal(reply.type, "artboard:snapshot:result");
  return (reply.snapshot as InteriorSnapshot).digest;
};

const orderOf = (frame: FakeFrame, id: string): string[] => {
  const parent = frame.elementAt(id);
  return parent.children.map((child) => child.id);
};

test("a move reorders the document and answers with the digest of what it left behind", () => {
  const frame = wired();
  const before = snapshotDigestOf(frame);
  send(frame, { type: "artboard:move", requestId: "move:1", nodeId: "0/0/1/0", parentId: "0/0/0", index: 1 });
  const reply = lastReply(frame);
  assert.equal(interiorReplyIsValid(reply), true);
  assert.deepEqual(
    {
      type: reply.type,
      requestId: reply.requestId,
      nodeId: reply.nodeId,
      parentId: reply.parentId,
      index: reply.index,
      changed: reply.changed,
    },
    {
      type: "artboard:move:result",
      requestId: "move:1",
      nodeId: "0/0/0/1",
      parentId: "0/0/0",
      index: 1,
      changed: true,
    },
  );
  assert.notEqual(reply.digest, before);
  assert.deepEqual(orderOf(frame, "header"), ["title", "card"]);
  assert.deepEqual(orderOf(frame, "main"), ["editable", "field"]);
});

test("a move inside the same parent lands where the index says and skips the orphan slot", () => {
  const frame = wired();
  send(frame, { type: "artboard:move", requestId: "move:1", nodeId: "0/0/1/2", parentId: "0/0/1", index: 0 });
  assert.deepEqual(orderOf(frame, "main"), ["field", "card", "editable"]);
  assert.equal(lastReply(frame).nodeId, "0/0/1/0");
  send(frame, { type: "artboard:move", requestId: "move:2", nodeId: "0/0/1/0", parentId: "0/0/1", index: 2 });
  assert.deepEqual(orderOf(frame, "main"), ["card", "editable", "field"]);
  assert.equal(lastReply(frame).nodeId, "0/0/1/2");
});

test("a move that names the slot the node already fills reports no change", () => {
  const frame = wired();
  const before = snapshotDigestOf(frame);
  send(frame, { type: "artboard:move", requestId: "move:1", nodeId: "0/0/1/0", parentId: "0/0/1", index: 0 });
  const reply = lastReply(frame);
  assert.equal(reply.changed, false);
  assert.equal(reply.digest, before);
  assert.deepEqual(orderOf(frame, "main"), ["card", "editable", "field"]);
});

test("no move into a contenteditable subtree or into a form field leaves the document untouched", () => {
  const frame = wired();
  send(frame, { type: "artboard:move", requestId: "move:1", nodeId: "0/0/1/0", parentId: "0/0/1/1", index: 0 });
  const refused = lastReply(frame);
  assert.deepEqual(
    { type: refused.type, requestId: refused.requestId, reason: refused.reason },
    { type: "artboard:error", requestId: "move:1", reason: "invalid-edit" },
  );
  send(frame, { type: "artboard:move", requestId: "move:2", nodeId: "0/0/1/0", parentId: "0/0/1/1/0", index: 0 });
  assert.equal(lastReply(frame).reason, "invalid-edit");
  send(frame, { type: "artboard:move", requestId: "move:3", nodeId: "0/0/1/0", parentId: "0/0/1/2", index: 0 });
  assert.equal(lastReply(frame).reason, "invalid-edit");
  assert.deepEqual(orderOf(frame, "main"), ["card", "editable", "field"]);
});

test("a node cannot move into its own subtree, itself or the root", () => {
  const frame = wired();
  send(frame, { type: "artboard:move", requestId: "move:1", nodeId: "0/0/1", parentId: "0/0/1/0", index: 0 });
  assert.equal(lastReply(frame).reason, "invalid-edit");
  send(frame, { type: "artboard:move", requestId: "move:2", nodeId: "0/0/1", parentId: "0/0/1", index: 0 });
  assert.equal(lastReply(frame).reason, "invalid-edit");
  send(frame, { type: "artboard:move", requestId: "move:3", nodeId: "0", parentId: "0/0/1", index: 0 });
  assert.equal(lastReply(frame).reason, "invalid-edit");
  assert.deepEqual(orderOf(frame, "main"), ["card", "editable", "field"]);
});

test("a node or parent the document does not have is reported as missing", () => {
  const frame = wired();
  send(frame, { type: "artboard:move", requestId: "move:1", nodeId: "0/0/9", parentId: "0/0/0", index: 0 });
  assert.equal(lastReply(frame).reason, "missing-node");
  send(frame, { type: "artboard:move", requestId: "move:2", nodeId: "0/0/1/0", parentId: "0/0/9", index: 0 });
  assert.equal(lastReply(frame).reason, "missing-node");
});

test("an index past the end of the parent, a negative index or a fractional one never reaches the document", () => {
  const frame = wired();
  send(frame, { type: "artboard:move", requestId: "move:1", nodeId: "0/0/1/0", parentId: "0/0/0", index: 5 });
  assert.equal(lastReply(frame).reason, "invalid-edit");
  send(frame, { type: "artboard:move", requestId: "move:2", nodeId: "0/0/1/0", parentId: "0/0/0", index: -1 });
  assert.equal(lastReply(frame).reason, "invalid-edit");
  send(frame, { type: "artboard:move", requestId: "move:3", nodeId: "0/0/1/0", parentId: "0/0/0", index: 0.5 });
  assert.equal(lastReply(frame).reason, "invalid-edit");
  assert.deepEqual(orderOf(frame, "header"), ["title"]);
});

test("a move under the document root is allowed and the new path comes back in the reply", () => {
  const frame = wired();
  send(frame, { type: "artboard:move", requestId: "move:1", nodeId: "0/0/1/0", parentId: "0", index: 0 });
  const reply = lastReply(frame);
  assert.equal(reply.type, "artboard:move:result");
  assert.equal(reply.parentId, "0");
  assert.equal(reply.nodeId, "0/0");
  assert.equal(reply.index, 0);
});

test("a move that would push the subtree past the depth limit is refused by the bridge", () => {
  const nest = (levels: number): FakeSpec => {
    let spec: FakeSpec = { tag: "div" };
    for (let level = 0; level < levels; level += 1) spec = { tag: "div", children: [spec] };
    return spec;
  };
  const frame = createFakeFrame({
    tag: "html",
    children: [
      {
        tag: "body",
        children: [nest(INTERIOR_MAX_DEPTH - 3), { tag: "div", attrs: { id: "mover" }, children: [{ tag: "p" }] }],
      },
    ],
  });
  runBridge(bridgeBody, frame);
  const level = (depth: number): string => `0/0${"/0".repeat(depth)}`;
  send(frame, {
    type: "artboard:move",
    requestId: "move:1",
    nodeId: "0/0/1",
    parentId: level(INTERIOR_MAX_DEPTH - 3),
    index: 0,
  });
  assert.equal(lastReply(frame).reason, "invalid-edit");
  assert.equal(frame.root.children[0]?.children[1]?.id, "mover");
  send(frame, {
    type: "artboard:move",
    requestId: "move:2",
    nodeId: "0/0/1",
    parentId: level(INTERIOR_MAX_DEPTH - 4),
    index: 0,
  });
  assert.equal(lastReply(frame).type, "artboard:move:result");
});
