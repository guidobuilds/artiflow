import assert from "node:assert/strict";
import test from "node:test";

import {
  applyArtboardOps,
  artboardElementLocationAfter,
  artboardElementLocationOf,
  artboardRemovedElementOf,
  type ArtboardOp,
} from "@artiflow/domain/artboard-ops";
import { artboardAttributeOf, parseArtboardDocument } from "@artiflow/domain/artboard-serialize";

const SOURCE =
  '<html><head></head><body><main><div id="one"><p data-target="marker">Target</p><p>Peer</p></div><div id="two"><span>Other</span></div></main></body></html>';
const TARGET = "0/1/0/0/0";
const PEER = "0/1/0/0/1";
const DIV_ONE = "0/1/0/0";
const DIV_TWO = "0/1/0/1";
const MAIN = "0/1/0";

const markerOf = (source: string) =>
  parseArtboardDocument(source).elements.find(
    (element) => artboardAttributeOf(element, "data-target")?.value === "marker",
  ) ?? null;

const check = (op: ArtboardOp, source = SOURCE, target = TARGET, label = JSON.stringify(op)) => {
  const written = applyArtboardOps(source, [op]);
  assert.equal(written.rejection, null, `${label}: ${JSON.stringify(written.rejection)}`);
  const marker = markerOf(written.html);
  const expected = marker === null ? null : artboardElementLocationOf(written.html, marker.path);
  const actual = artboardElementLocationAfter(source, target, op);
  assert.deepEqual(actual, expected, label);
};

const checkOps = (ops: readonly ArtboardOp[], source = SOURCE) => {
  for (const op of ops) check(op, source);
  return ops;
};

test("artboardElementLocationOf reports the element's own source gap and markup", () => {
  assert.deepEqual(artboardElementLocationOf(SOURCE, TARGET), {
    parentId: DIV_ONE,
    index: 0,
    offset: 0,
    html: '<p data-target="marker">Target</p>',
  });
  assert.equal(artboardElementLocationOf(SOURCE, "0/9"), null);
});

test("element identity follows patch, content and tag operations on the element, siblings and ancestors", () => {
  checkOps([
    { kind: "patch", nodeId: TARGET, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] },
    { kind: "patch", nodeId: TARGET, ops: [{ kind: "text", value: "Changed" }] },
    { kind: "patch", nodeId: PEER, ops: [{ kind: "inline-style", name: "color", value: "#00ff00" }] },
    { kind: "patch", nodeId: DIV_ONE, ops: [{ kind: "inline-style", name: "padding-top", value: "12px" }] },
    { kind: "patch", nodeId: MAIN, ops: [{ kind: "inline-style", name: "color", value: "#123456" }] },
    { kind: "patch", nodeId: DIV_ONE, ops: [{ kind: "text", value: "Replaced children" }] },
    { kind: "content", nodeId: TARGET, html: "<strong>Bold</strong>" },
    { kind: "content", nodeId: PEER, html: "<em>Peer</em>" },
    { kind: "content", nodeId: DIV_ONE, html: "<span>Replaced</span>" },
    { kind: "tag", nodeId: TARGET, tag: "h2" },
    { kind: "tag", nodeId: PEER, tag: "div" },
    { kind: "tag", nodeId: DIV_ONE, tag: "div" },
    { kind: "tag", nodeId: MAIN, tag: "div" },
  ]);
});

test("element identity follows insert for every piece and position, including wrapping", () => {
  for (const piece of ["text", "rect", "stack", "grid", "link"] as const) {
    for (const position of ["before", "after", "into"] as const) {
      for (const anchorId of [TARGET, PEER, DIV_ONE, MAIN]) {
        check({ kind: "insert", anchorId, position, piece }, SOURCE, TARGET, `insert ${piece} ${position} ${anchorId}`);
      }
    }
  }
});

test("element identity follows duplicate, remove, move and restore of siblings and ancestors", () => {
  checkOps([
    { kind: "duplicate", nodeId: TARGET },
    { kind: "duplicate", nodeId: PEER },
    { kind: "duplicate", nodeId: DIV_ONE },
    { kind: "duplicate", nodeId: DIV_TWO },
    { kind: "remove", nodeId: TARGET },
    { kind: "remove", nodeId: PEER },
    { kind: "remove", nodeId: DIV_TWO },
    { kind: "remove", nodeId: DIV_ONE },
    { kind: "move", nodeId: TARGET, parentId: DIV_ONE, index: 1 },
    { kind: "move", nodeId: PEER, parentId: MAIN, index: 0 },
    { kind: "move", nodeId: DIV_TWO, parentId: MAIN, index: 0 },
    { kind: "move", nodeId: DIV_ONE, parentId: MAIN, index: 1 },
    { kind: "move", nodeId: TARGET, parentId: DIV_TWO, index: 0 },
    { kind: "move", nodeId: MAIN, parentId: "0/1", index: 0 },
  ]);

  const removedPeer = artboardRemovedElementOf(SOURCE, { kind: "remove", nodeId: PEER });
  assert.notEqual(removedPeer, null);
  const withoutPeer = applyArtboardOps(SOURCE, [{ kind: "remove", nodeId: PEER }]).html;
  check({ kind: "restore", ...removedPeer! }, withoutPeer, TARGET, "restore sibling after target");

  const sourceWithBefore =
    '<html><head></head><body><main><div id="one"><p>Before</p><p data-target="marker">Target</p></div></main></body></html>';
  const beforePath = "0/1/0/0/0";
  const removedBefore = artboardRemovedElementOf(sourceWithBefore, { kind: "remove", nodeId: beforePath });
  assert.notEqual(removedBefore, null);
  const withoutBefore = applyArtboardOps(sourceWithBefore, [{ kind: "remove", nodeId: beforePath }]).html;
  check({ kind: "restore", ...removedBefore! }, withoutBefore, "0/1/0/0/0", "restore sibling before target");
});
