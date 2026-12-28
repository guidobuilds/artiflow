import assert from "node:assert/strict";
import { test } from "node:test";

import { interiorBridgeBody } from "../packages/domain/src/bridge/interior-bridge.ts";
import {
  INTERIOR_INSERT_KINDS,
  encodeInteriorInsertCommand,
  interiorInsertBridgeBody,
  interiorInsertBridgeScript,
  interiorInsertCommandOf,
  interiorInsertPositionOf,
  interiorInsertReplyIsValid,
  INTERIOR_INSERT_PIECES,
  encodeInteriorStructureCommand,
  interiorStructureCommandOf,
  interiorStructureReplyIsValid,
} from "../packages/domain/src/bridge/interior-insert.ts";
import { INTERIOR_CHANNEL, INTERIOR_VERSION } from "../packages/domain/src/html/interior-protocol.ts";
import { createFakeFrame, runBridge, type FakeElement, type FakeFrame, type FakeSpec } from "./helpers/interior-dom.ts";

const nonce = "nonce-insert-bridge";

const fixture: FakeSpec = {
  tag: "html",
  rect: { left: 0, top: 0, width: 800, height: 600 },
  children: [
    {
      tag: "body",
      children: [
        {
          tag: "div",
          attrs: { id: "card" },
          styles: { display: "flex", "flex-direction": "column" },
          children: [
            { tag: "p", attrs: { id: "line" }, text: "Hola" },
            { tag: "span", attrs: { id: "raw" } },
          ],
        },
      ],
    },
  ],
};

const CARD = "0/0/0";
const LINE = "0/0/0/0";
const RAW = "0/0/0/1";

const at = (frame: FakeFrame, id: string): FakeElement | null => {
  let current: FakeElement | null = frame.root;
  if (id === "0") return current;
  for (const segment of id.slice(2).split("/")) {
    if (current === null) return null;
    const index = Number(segment);
    const children: FakeElement[] = current.children;
    current = children[index] ?? null;
  }
  return current;
};

const results = (frame: FakeFrame) =>
  frame.posted.filter((entry) => (entry as { type?: string }).type === "artboard:insert:result");

const errors = (frame: FakeFrame) =>
  frame.posted.filter((entry) => (entry as { type?: string }).type === "artboard:error");

const insert = (
  frame: FakeFrame,
  request: { kind: string; anchorNodeId: string; position: string },
  requestId = "insert:1",
): void => {
  frame.send({
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce,
    type: "artboard:insert",
    requestId,
    ...request,
  });
};

const snapshotDigest = (frame: FakeFrame): string => {
  frame.send({
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce,
    type: "artboard:snapshot",
    requestId: "snap:1",
  });
  const found = frame.posted.filter((entry) => (entry as { type?: string }).type === "artboard:snapshot:result");
  const last = found[found.length - 1] as { snapshot?: { digest?: string } } | undefined;
  return last?.snapshot?.digest ?? "";
};

const load = (): FakeFrame => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorInsertBridgeBody({ nonce }), frame);
  return frame;
};

test("the insert command accepts only the declared kinds, positions and anchors", () => {
  const command = interiorInsertCommandOf({
    requestId: "insert:3",
    kind: "stack",
    anchorNodeId: LINE,
    position: "after",
  });
  assert.deepEqual(command, {
    type: "artboard:insert",
    requestId: "insert:3",
    kind: "stack",
    anchorNodeId: LINE,
    position: "after",
  });
  const invalid: unknown[] = [
    { requestId: "insert:3", kind: "video", anchorNodeId: LINE, position: "after" },
    { requestId: "insert:3", kind: "text", anchorNodeId: LINE, position: "around" },
    { requestId: "insert:3", kind: "text", anchorNodeId: "line", position: "after" },
    { requestId: "", kind: "text", anchorNodeId: LINE, position: "after" },
    { requestId: "x".repeat(129), kind: "text", anchorNodeId: LINE, position: "after" },
  ];
  for (const raw of invalid) assert.equal(interiorInsertCommandOf(raw), null);
});

test("an insert reply is accepted only with a path node id and a sixteen-digit digest", () => {
  assert.equal(
    interiorInsertReplyIsValid({
      type: "artboard:insert:result",
      requestId: "insert:1",
      kind: "rect",
      nodeId: RAW,
      digest: "0123456789abcdef",
    }),
    true,
  );
  assert.equal(
    interiorInsertReplyIsValid({
      type: "artboard:insert:result",
      requestId: "insert:1",
      kind: "rect",
      nodeId: RAW,
      digest: "abc",
    }),
    false,
  );
  assert.equal(
    interiorInsertReplyIsValid({
      type: "artboard:insert:result",
      requestId: "insert:1",
      kind: "rect",
      nodeId: "card",
      digest: "0123456789abcdef",
    }),
    false,
  );
});

test("a text piece lands as the last flow child of the container anchor", () => {
  const frame = load();
  insert(frame, { kind: "text", anchorNodeId: CARD, position: "into" });
  const [reply] = results(frame) as { type: string; kind: string; nodeId: string; digest: string }[];
  assert.equal(reply?.nodeId, "0/0/0/2");
  assert.equal(reply?.kind, "text");
  assert.match(String(reply?.digest), /^[0-9a-f]{16}$/);
  const card = at(frame, CARD) as FakeElement;
  const piece = card.children[2] as FakeElement;
  assert.equal(piece.tagName, "P");
  assert.equal(piece.textContent, "Text");
  assert.equal(piece.style.getPropertyValue("font-size"), "15px");
  assert.equal(piece.style.getPropertyValue("margin"), "0px");
  assert.equal(piece.style.getPropertyValue("position"), "");
});

test("wrapping the selection in a stack moves the anchor inside the new flex container", () => {
  const frame = load();
  const before = at(frame, LINE);
  insert(frame, { kind: "stack", anchorNodeId: LINE, position: "after" });
  const [reply] = results(frame) as { nodeId: string }[];
  assert.equal(reply?.nodeId, LINE);
  const container = at(frame, LINE) as FakeElement;
  assert.equal(container.tagName, "DIV");
  assert.equal(container.style.getPropertyValue("display"), "flex");
  assert.equal(container.style.getPropertyValue("flex-direction"), "column");
  assert.equal(container.style.getPropertyValue("gap"), "8px");
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0], before);
  assert.equal((at(frame, CARD) as FakeElement).children.length, 2);
  assert.equal((at(frame, CARD) as FakeElement).children[0], container);
  assert.equal((at(frame, CARD) as FakeElement).children[1]?.getAttribute("id"), "raw");
});

test("wrapping the selection in a grid writes the two-column template", () => {
  const frame = load();
  insert(frame, { kind: "grid", anchorNodeId: LINE, position: "after" });
  const container = at(frame, LINE) as FakeElement;
  assert.equal(container.style.getPropertyValue("display"), "grid");
  assert.equal(container.style.getPropertyValue("grid-template-columns"), "repeat(2, minmax(0, 1fr))");
  assert.equal(container.children[0]?.getAttribute("id"), "line");
});

test("wrapping the selection in a link writes a local href over the anchor", () => {
  const frame = load();
  insert(frame, { kind: "link", anchorNodeId: LINE, position: "after" });
  const link = at(frame, LINE) as FakeElement;
  assert.equal(link.tagName, "A");
  assert.equal(link.getAttribute("href"), "#");
  assert.equal(link.style.getPropertyValue("text-decoration"), "underline");
  assert.equal(link.children[0]?.getAttribute("id"), "line");
});

test("a rectangle honours the before and after positions", () => {
  const after = load();
  insert(after, { kind: "rect", anchorNodeId: LINE, position: "after" });
  const [afterReply] = results(after) as { nodeId: string }[];
  assert.equal(afterReply?.nodeId, "0/0/0/1");
  const afterPiece = at(after, "0/0/0/1") as FakeElement;
  assert.equal(afterPiece.style.getPropertyValue("width"), "160px");
  assert.equal(afterPiece.style.getPropertyValue("height"), "120px");
  assert.equal((at(after, CARD) as FakeElement).children[1], afterPiece);

  const before = load();
  insert(before, { kind: "rect", anchorNodeId: LINE, position: "before" });
  const [beforeReply] = results(before) as { nodeId: string }[];
  assert.equal(beforeReply?.nodeId, "0/0/0/0");
  assert.equal((at(before, CARD) as FakeElement).children[1]?.getAttribute("id"), "line");
});

test("a kind outside the contract is refused and the document keeps its shape", () => {
  const frame = load();
  insert(frame, { kind: "video", anchorNodeId: CARD, position: "into" });
  assert.equal(results(frame).length, 0);
  assert.equal((errors(frame)[0] as { reason: string }).reason, "unsupported");
  assert.equal((at(frame, CARD) as FakeElement).children.length, 2);
});

test("an anchor outside the document is refused and nothing is inserted", () => {
  const frame = load();
  insert(frame, { kind: "rect", anchorNodeId: "0/0/0/7", position: "after" });
  assert.equal(results(frame).length, 0);
  assert.equal((errors(frame)[0] as { reason: string }).reason, "out-of-frame");
  assert.equal((at(frame, CARD) as FakeElement).children.length, 2);
});

test("a message from another window or nonce is ignored", () => {
  const frame = load();
  frame.sendFrom(
    { id: "other" },
    {
      channel: INTERIOR_CHANNEL,
      version: INTERIOR_VERSION,
      nonce,
      type: "artboard:insert",
      requestId: "insert:9",
      kind: "rect",
      anchorNodeId: CARD,
      position: "into",
    },
  );
  frame.send({
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce: "another-nonce",
    type: "artboard:insert",
    requestId: "insert:10",
    kind: "rect",
    anchorNodeId: CARD,
    position: "into",
  });
  assert.equal(frame.posted.length, 0);
  assert.equal((at(frame, CARD) as FakeElement).children.length, 2);
});

test("the reported digest matches the read bridge digest after the insert", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorBridgeBody({ nonce }), frame);
  runBridge(interiorInsertBridgeBody({ nonce }), frame);
  const before = snapshotDigest(frame);
  insert(frame, { kind: "text", anchorNodeId: CARD, position: "into" });
  const [reply] = results(frame) as { digest: string }[];
  const after = snapshotDigest(frame);
  assert.notEqual(before, after);
  assert.equal(reply?.digest, after);
});

test("every insert kind declares a tag and no hostile inline value", () => {
  for (const kind of INTERIOR_INSERT_KINDS) {
    const piece = INTERIOR_INSERT_PIECES[kind];
    assert.ok(piece.tag.length > 0);
    for (const value of Object.values(piece.styles)) assert.ok(!/[<>"]/.test(value), `${kind} writes a hostile value`);
  }
});

test("the composed command carries the channel, the version and the nonce", () => {
  const message = encodeInteriorInsertCommand(
    { type: "artboard:insert", requestId: "insert:4", kind: "rect", anchorNodeId: CARD, position: "into" },
    nonce,
  );
  assert.deepEqual(message, {
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce,
    type: "artboard:insert",
    requestId: "insert:4",
    kind: "rect",
    anchorNodeId: CARD,
    position: "into",
  });
});

test("the insert script is self-contained and refuses a hostile nonce", () => {
  const script = interiorInsertBridgeScript({ nonce });
  assert.ok(script.includes("artboard:insert"));
  assert.ok(script.includes(`data-nonce="${nonce}"`));
  const hostile = interiorInsertBridgeScript({ nonce: "</script><img src=x onerror=alert(1)>" });
  assert.ok(!hostile.includes("</script><img"));
});

test("the insert position follows the anchor role and the kind", () => {
  assert.equal(interiorInsertPositionOf("text", "column"), "into");
  assert.equal(interiorInsertPositionOf("rect", "row"), "into");
  assert.equal(interiorInsertPositionOf("text", "text"), "after");
  assert.equal(interiorInsertPositionOf("text", null), "after");
  assert.equal(interiorInsertPositionOf("stack", "column"), "after");
  assert.equal(interiorInsertPositionOf("link", "row"), "after");
});

const structure = (frame: FakeFrame, op: string, nodeId: string, requestId = "structure:1"): void => {
  frame.send({
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce,
    type: "artboard:structure",
    requestId,
    op,
    nodeId,
  });
};

const structured = (frame: FakeFrame) =>
  frame.posted.filter((entry) => (entry as { type?: string }).type === "artboard:structure:result") as {
    op: string;
    nodeId: string;
    digest: string;
  }[];

test("duplicating an element places a deep copy right after it and reports the copy", () => {
  const frame = load();
  structure(frame, "duplicate", LINE);
  const [reply] = structured(frame);
  assert.equal(reply?.op, "duplicate");
  assert.equal(reply?.nodeId, RAW);
  assert.equal(at(frame, RAW)?.textContent, "Hola", "the copy carries the text");
  assert.equal(at(frame, RAW)?.getAttribute("id"), "line");
  assert.equal(at(frame, "0/0/0/2")?.getAttribute("id"), "raw", "the next sibling moves one place down");
  assert.ok(interiorStructureReplyIsValid({ type: "artboard:structure:result", requestId: "structure:1", ...reply }));
});

test("removing an element drops it and hands the selection to its parent", () => {
  const frame = createFakeFrame(fixture);
  runBridge(interiorBridgeBody({ nonce }), frame);
  runBridge(interiorInsertBridgeBody({ nonce }), frame);
  structure(frame, "remove", LINE);
  const [reply] = structured(frame);
  assert.equal(reply?.nodeId, CARD);
  assert.equal(at(frame, CARD)?.children.length, 1);
  assert.equal(at(frame, LINE)?.getAttribute("id"), "raw");
  assert.equal(reply?.digest, snapshotDigest(frame), "the digest matches the read bridge after the change");
});

test("the body and the document root can be neither duplicated nor removed", () => {
  const frame = load();
  structure(frame, "remove", "0/0");
  structure(frame, "duplicate", "0", "structure:2");
  structure(frame, "explode", LINE, "structure:3");
  assert.equal(structured(frame).length, 0);
  assert.equal(errors(frame).length, 3);
  assert.equal(at(frame, CARD)?.children.length, 2, "nothing changed");
});

test("a structure command is accepted only with a declared op and a path node id", () => {
  assert.deepEqual(interiorStructureCommandOf({ requestId: "s:1", op: "remove", nodeId: LINE }), {
    type: "artboard:structure",
    requestId: "s:1",
    op: "remove",
    nodeId: LINE,
  });
  assert.equal(interiorStructureCommandOf({ requestId: "s:1", op: "wipe", nodeId: LINE }), null);
  assert.equal(interiorStructureCommandOf({ requestId: "s:1", op: "remove", nodeId: "body" }), null);
  assert.equal(
    encodeInteriorStructureCommand(
      { type: "artboard:structure", requestId: "s:1", op: "duplicate", nodeId: LINE },
      nonce,
    ).nonce,
    nonce,
  );
});
