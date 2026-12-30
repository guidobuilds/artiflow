import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HIDDEN_INTERIOR_LOCATOR,
  redactInteriorAnchor,
  type InteriorPointAnchor,
} from "@artiflow/domain/comment-anchors";
import {
  interiorAnchorAtPointOf,
  interiorAnchorIsHidden,
  interiorAnchorNeedsRedactionOf,
  interiorAnchorNodeOf,
  interiorAnchorStatusOf,
  interiorNodeAtPointOf,
  interiorNodeDigestOf,
  interiorNodesOf,
  interiorThreadPlacement,
  interiorThreadsToResolve,
} from "@artiflow/domain/interior-anchors";
import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";

const frameId = "frame-home";

const node = (
  id: string,
  overrides: Partial<Omit<InteriorNode, "children">> = {},
  children: readonly InteriorNode[] = [],
): InteriorNode => ({
  id,
  tag: "div",
  role: "column",
  box: { x: 0, y: 0, width: 400, height: 300 },
  text: "",
  styles: {},
  inline: "",
  children,
  ...overrides,
});

const snapshotOf = (root: InteriorNode, truncated = false): InteriorSnapshot => ({
  root,
  digest: "0123456789abcdef",
  nodes: interiorNodesOf({ root, digest: "", nodes: 0, depth: 0, bytes: 0, truncated, truncation: [] }).length,
  depth: 2,
  bytes: 1,
  truncated,
  truncation: [],
});

const anchorOn = (target: InteriorNode, point = { x: 0.5, y: 0.5 }): InteriorPointAnchor => ({
  kind: "interior-point",
  frameId,
  nodeId: target.id,
  tag: target.tag,
  digest: interiorNodeDigestOf(target),
  point,
});

const heading = (
  id: string,
  text: string,
  box: Partial<InteriorNode["box"]> = {},
  overrides: Partial<Omit<InteriorNode, "children">> = {},
): InteriorNode =>
  node(id, { tag: "h1", role: "text", text, box: { x: 40, y: 24, width: 200, height: 40, ...box }, ...overrides });

const flat = (children: readonly InteriorNode[]): InteriorSnapshot =>
  snapshotOf(node("0", { box: { x: 0, y: 0, width: 400, height: 300 } }, children));

test("moving or resizing an element keeps the thread anchored, because geometry is not content", () => {
  const target = heading(
    "0/1",
    "Start free",
    { x: 40, y: 24, width: 200, height: 40 },
    {
      styles: { width: "200px", height: "40px", "margin-top": "0px", color: "#111111" },
      inline: "width:200px;height:40px;margin:0;color:#111111",
    },
  );
  const anchor = anchorOn(target);
  const resized = flat([
    node("0/0"),
    heading(
      "0/1",
      "Start free",
      { x: 90, y: 200, width: 320, height: 64 },
      {
        styles: { width: "320px", height: "64px", "margin-top": "24px", color: "#111111" },
        inline: "width:320px;height:64px;margin:24px 0;color:#111111",
      },
    ),
  ]);
  assert.equal(interiorAnchorStatusOf(frameId, resized, anchor), "anchored");
  assert.equal(interiorNodeDigestOf(target), interiorNodeDigestOf(interiorNodesOf(resized)[2] as InteriorNode));
  const placement = interiorThreadPlacement(resized, frameId, [{ id: "thread-1", anchor }]);
  assert.deepEqual(
    placement.pins.map((pin) => [pin.number, pin.left, pin.top, pin.changed]),
    [[1, 90 + 0.5 * 320, 200 + 0.5 * 64, false]],
    "the pin follows the element to its new box with no notice",
  );
  assert.deepEqual(placement.changed, []);
});

test("changing a visual style still marks the thread changed, while geometry does not", () => {
  const target = heading(
    "0/1",
    "Start free",
    {},
    {
      styles: { width: "200px", "background-color": "#ffffff", "border-radius": "0px", opacity: "1" },
      inline: "width:200px;background-color:#ffffff;border-radius:0px;opacity:1",
    },
  );
  const anchor = anchorOn(target);
  const resized = flat([
    node("0/0"),
    heading(
      "0/1",
      "Start free",
      {},
      {
        styles: {
          width: "320px",
          height: "64px",
          "margin-top": "24px",
          "background-color": "#ffffff",
          "border-radius": "0px",
          opacity: "1",
        },
        inline: "width:320px;height:64px;margin-top:24px;background-color:#ffffff;border-radius:0px;opacity:1",
      },
    ),
  ]);
  assert.equal(interiorAnchorStatusOf(frameId, resized, anchor), "anchored", "size and margins are not content");
  assert.equal(interiorNodeDigestOf(target), interiorNodeDigestOf(interiorNodesOf(resized)[2] as InteriorNode));
  for (const [label, styles] of [
    ["background", { "background-color": "#ff0000" }],
    ["radius", { "border-radius": "12px" }],
    ["opacity", { opacity: "0.5" }],
  ] as const) {
    const changed = flat([
      node("0/0"),
      heading(
        "0/1",
        "Start free",
        {},
        {
          styles: { ...target.styles, ...styles },
          inline: target.inline,
        },
      ),
    ]);
    assert.notEqual(
      interiorNodeDigestOf(target),
      interiorNodeDigestOf(interiorNodesOf(changed)[1] as InteriorNode),
      `${label} changed the digest`,
    );
  }
});

test("captured shadow and text style styles are ignored while inline ones stay in the digest", () => {
  const baseStyles = { width: "200px", "background-color": "#ffffff", "border-radius": "0px", opacity: "1" };
  const captured = { "box-shadow": "0px 4px 12px #000000", "font-weight": "700", "text-align": "center" };
  const baseInline = "width:200px;background-color:#ffffff;border-radius:0px;opacity:1";
  const styledInline = `${baseInline};font-weight:700;text-align:center;box-shadow:0px 4px 12px #000000`;
  const base = node("0/1", { tag: "h1", role: "text", text: "Start free", styles: baseStyles, inline: baseInline });
  const baseCaptured = node("0/1", {
    tag: "h1",
    role: "text",
    text: "Start free",
    styles: { ...baseStyles, ...captured },
    inline: baseInline,
  });
  assert.equal(interiorNodeDigestOf(base), "ac20444f50bc8a73");
  assert.equal(interiorNodeDigestOf(baseCaptured), "ac20444f50bc8a73");
  const styled = node("0/1", { tag: "h1", role: "text", text: "Start free", styles: baseStyles, inline: styledInline });
  const styledCaptured = node("0/1", {
    tag: "h1",
    role: "text",
    text: "Start free",
    styles: { ...baseStyles, ...captured },
    inline: styledInline,
  });
  assert.equal(interiorNodeDigestOf(styled), "e1e09a6d01c0a2bb");
  assert.equal(interiorNodeDigestOf(styledCaptured), "e1e09a6d01c0a2bb");
  assert.notEqual(interiorNodeDigestOf(styled), interiorNodeDigestOf(base));
});

test("the same content at a new path is a move, so the thread follows it without a notice", () => {
  const before = snapshotOf(node("0", {}, [node("0/0", {}, [heading("0/0/0", "Start free")])]));
  const anchor = anchorOn(interiorNodesOf(before).find((entry) => entry.id === "0/0/0") as InteriorNode);
  const after = snapshotOf(node("0", {}, [node("0/0", {}), node("0/1", {}, [heading("0/1/0", "Start free")])]));
  assert.equal(interiorAnchorStatusOf(frameId, after, anchor), "moved");
  assert.equal(interiorAnchorNodeOf(frameId, after, anchor)?.id, "0/1/0");
  const placement = interiorThreadPlacement(after, frameId, [{ id: "thread-2", anchor }]);
  assert.deepEqual(
    placement.pins.map((pin) => [pin.nodeId, pin.changed]),
    [["0/1/0", false]],
  );
  assert.deepEqual(placement.changed, []);
});

test("editing the content keeps the pin on the element with the changed notice and the thread open", () => {
  const target = heading("0/1", "Start free");
  const anchor = anchorOn(target);
  const edited = flat([node("0/0"), heading("0/1", "Start now")]);
  assert.equal(interiorAnchorStatusOf(frameId, edited, anchor), "target_changed");
  const placement = interiorThreadPlacement(edited, frameId, [{ id: "thread-3", anchor }]);
  assert.deepEqual(
    placement.pins.map((pin) => [pin.nodeId, pin.changed]),
    [["0/1", true]],
  );
  assert.deepEqual(placement.changed, [{ id: "thread-3", number: 1 }]);
  assert.equal(interiorAnchorNodeOf(frameId, edited, anchor)?.id, "0/1", "the pin still names the element");
});

test("a confirmed snapshot without the element resolves the thread once, keeping it as history", () => {
  const anchor = anchorOn(heading("0/1", "Start free"));
  const gone = flat([node("0/0"), node("0/2", { tag: "p", role: "text", text: "Other copy" })]);
  assert.equal(interiorAnchorStatusOf(frameId, gone, anchor), "detached");
  assert.deepEqual(
    interiorThreadsToResolve({ snapshot: gone, frameId, threads: [{ id: "thread-7", anchor }], confirmed: true }),
    ["thread-7"],
  );
  assert.deepEqual(interiorThreadPlacement(gone, frameId, [{ id: "thread-7", anchor }]).pins, []);
});

test("nothing is resolved without a confirmed, complete snapshot or after a failed read", () => {
  const anchor = anchorOn(heading("0/1", "Start free"));
  const gone = flat([node("0/0")]);
  for (const input of [
    { snapshot: null, confirmed: true },
    { snapshot: gone, confirmed: false },
    { snapshot: snapshotOf(gone.root, true), confirmed: true },
  ])
    assert.deepEqual(
      interiorThreadsToResolve({ ...input, frameId, threads: [{ id: "thread-8", anchor }] }),
      [],
      "an unreliable snapshot never resolves a thread",
    );
});

test("content that still exists under another path, or twice, is never treated as a disappearance", () => {
  const anchor = anchorOn(heading("0/1", "Start free"));
  const moved = flat([heading("0/3", "Start free")]);
  assert.deepEqual(
    interiorThreadsToResolve({ snapshot: moved, frameId, threads: [{ id: "thread-9", anchor }], confirmed: true }),
    [],
  );
  const ambiguous = flat([heading("0/2", "Start free"), heading("0/3", "Start free")]);
  assert.deepEqual(
    interiorThreadsToResolve({ snapshot: ambiguous, frameId, threads: [{ id: "thread-10", anchor }], confirmed: true }),
    [],
    "an ambiguous digest cannot confirm a disappearance",
  );
});

test("several threads on one element at different points keep their own pins", () => {
  const target = heading("0/1", "Start free", { x: 40, y: 24, width: 200, height: 80 });
  const first = anchorOn(target, { x: 0.25, y: 0.25 });
  const second = anchorOn(target, { x: 0.75, y: 0.75 });
  assert.notEqual(interiorNodeDigestOf(target), "");
  const placement = interiorThreadPlacement(flat([node("0/0"), target]), frameId, [
    { id: "thread-a", anchor: first },
    { id: "thread-b", anchor: second },
  ]);
  assert.deepEqual(
    placement.pins.map((pin) => [pin.id, pin.number, pin.left, pin.top]),
    [
      ["thread-a", 1, 40 + 0.25 * 200, 24 + 0.25 * 80],
      ["thread-b", 2, 40 + 0.75 * 200, 24 + 0.75 * 80],
    ],
  );
});

test("threads of another frame or without an interior anchor are not placed", () => {
  const target = heading("0/1", "Start free");
  const anchor = anchorOn(target);
  const other = interiorThreadPlacement(flat([target]), "frame-away", [{ id: "thread-3", anchor }]);
  assert.deepEqual(other, { pins: [], changed: [] });
  const mixed = interiorThreadPlacement(flat([target]), frameId, [
    { id: "thread-4", anchor: { kind: "board-point", boardId: frameId, nodeId: "node-live", x: 0.5, y: 0.5 } },
    { id: "thread-5" },
    { id: "thread-6", anchor },
  ]);
  assert.deepEqual(
    mixed.pins.map((pin) => pin.id),
    ["thread-6"],
  );
  assert.equal(mixed.pins[0]?.number, 3, "the thread keeps the position it has in the thread list");
});

test("a redacted anchor names no element, is never placed and never resolves", () => {
  const anchor = anchorOn(heading("0/1", "Start free"));
  const hidden = redactInteriorAnchor(anchor);
  assert.equal(hidden.nodeId, HIDDEN_INTERIOR_LOCATOR);
  assert.equal(interiorAnchorIsHidden(hidden), true);
  assert.equal(interiorAnchorStatusOf(frameId, flat([heading("0/1", "Start free")]), hidden), "detached");
  assert.equal(interiorAnchorNodeOf(frameId, flat([heading("0/1", "Start free")]), hidden), null);
  assert.deepEqual(
    interiorThreadsToResolve({
      snapshot: flat([node("0/0")]),
      frameId,
      threads: [{ id: "thread-11", anchor: hidden }],
      confirmed: true,
    }),
    [],
  );
});

test("redaction fails closed for a frame whose source the reader may not read", () => {
  const readable = () => true;
  const unreadable = () => false;
  assert.equal(interiorAnchorNeedsRedactionOf(undefined, readable), true, "a frame that does not exist proves nothing");
  assert.equal(interiorAnchorNeedsRedactionOf({ kind: "inline", htmlDigest: "a".repeat(64) }, unreadable), false);
  assert.equal(
    interiorAnchorNeedsRedactionOf(
      { kind: "source", artifactId: "artifact-source", revisionId: "revision-7" },
      readable,
    ),
    false,
  );
  assert.equal(
    interiorAnchorNeedsRedactionOf(
      { kind: "source", artifactId: "artifact-secret", revisionId: "revision-7" },
      unreadable,
    ),
    true,
    "a reader who cannot read the source never sees where the thread points",
  );
});

test("the element under a point is the deepest one and the anchor keeps a ratio of its box", () => {
  const inner = heading("0/1/0", "Start free", { x: 60, y: 40, width: 100, height: 50 });
  const snapshot = snapshotOf(
    node("0", { box: { x: 0, y: 0, width: 400, height: 300 } }, [
      node("0/1", { box: { x: 40, y: 20, width: 200, height: 120 } }, [inner]),
    ]),
  );
  const at = interiorNodeAtPointOf(snapshot, { x: 110, y: 65 });
  assert.equal(at?.id, "0/1/0");
  assert.equal(interiorNodeAtPointOf(snapshot, { x: 500, y: 500 }), null);
  const anchor = interiorAnchorAtPointOf({ frameId, node: inner, point: { x: 110, y: 65 } });
  assert.deepEqual(anchor, {
    kind: "interior-point",
    frameId,
    nodeId: "0/1/0",
    tag: inner.tag,
    digest: interiorNodeDigestOf(inner),
    point: { x: 0.5, y: 0.5 },
  });
  assert.deepEqual(
    interiorAnchorAtPointOf({ frameId, node: inner, point: { x: -10, y: 500 } })?.point,
    { x: 0, y: 1 },
    "a point outside the box is clamped into it",
  );
});

test("an empty tree never resolves a disappearance", () => {
  const empty = snapshotOf(node("0"));
  assert.deepEqual(
    interiorThreadsToResolve({
      snapshot: empty,
      frameId,
      threads: [{ id: "thread-empty", anchor: anchorOn(heading("0/1", "Start free")) }],
      confirmed: true,
    }),
    [],
    "a tree without children cannot confirm that an element disappeared",
  );
});

test("deleting the title while a sibling reindexes onto its route resolves the thread, never pins the sibling", () => {
  const title = heading("0/1/0", "Start free");
  const paragraph = node("0/1/1", {
    tag: "p",
    role: "text",
    text: "Other copy",
    box: { x: 40, y: 80, width: 200, height: 40 },
  });
  const before = snapshotOf(node("0", {}, [node("0/1", {}, [title, paragraph])]));
  const anchor = anchorOn(interiorNodesOf(before).find((entry) => entry.id === "0/1/0") as InteriorNode);
  assert.equal(interiorAnchorStatusOf(frameId, before, anchor), "anchored");
  const after = snapshotOf(node("0", {}, [node("0/1", {}, [paragraph])]));
  assert.equal(
    interiorAnchorStatusOf(frameId, after, anchor),
    "detached",
    "another tag on the route is not the element",
  );
  assert.equal(interiorAnchorNodeOf(frameId, after, anchor), null);
  assert.deepEqual(interiorThreadPlacement(after, frameId, [{ id: "thread-1", anchor }]).pins, []);
  assert.deepEqual(
    interiorThreadsToResolve({ snapshot: after, frameId, threads: [{ id: "thread-1", anchor }], confirmed: true }),
    ["thread-1"],
    "the disappeared title resolves once",
  );
});

test("adding captured naming data keeps an existing comment anchored", () => {
  const before = heading("0/1", "Start free");
  const anchor = anchorOn(before);
  const withNaming = heading(
    "0/1",
    "Start free",
    {},
    {
      naming: { label: "Start free", text: "Start free", hasText: true },
    },
  );
  const snapshot = flat([node("0/0"), withNaming]);
  assert.equal(interiorNodeDigestOf(before), interiorNodeDigestOf(withNaming));
  assert.equal(interiorAnchorStatusOf(frameId, snapshot, anchor), "anchored");
  assert.deepEqual(
    interiorThreadPlacement(snapshot, frameId, [{ id: "thread-naming", anchor }]).pins.map((pin) => pin.changed),
    [false],
  );
});

test("hidden, role, input type and assistive naming never move an existing comment anchor", () => {
  const before = heading("0/1", "Start free");
  const anchor = anchorOn(before);
  const withNaming = heading(
    "0/1",
    "Start free",
    {},
    {
      naming: {
        label: "Label",
        text: "Start free",
        name: "Explicit",
        role: "button",
        inputType: "password",
        hidden: true,
        hasText: true,
        assistive: true,
      },
    },
  );
  const snapshot = flat([node("0/0"), withNaming]);
  assert.equal(interiorNodeDigestOf(before), interiorNodeDigestOf(withNaming));
  assert.equal(interiorAnchorStatusOf(frameId, snapshot, anchor), "anchored");
  assert.deepEqual(
    interiorThreadPlacement(snapshot, frameId, [{ id: "thread-naming-full", anchor }]).pins.map((pin) => pin.changed),
    [false],
  );
});

test("a unique digest elsewhere is a move even when the route holds another element of the same tag", () => {
  const title = heading("0/1/0", "Start free");
  const anchor = anchorOn(title);
  const other = heading("0/1/0", "Other heading");
  const moved = heading("0/1/2", "Start free");
  const after = snapshotOf(node("0", {}, [node("0/1", {}, [other, node("0/1/1"), moved])]));
  assert.equal(interiorAnchorStatusOf(frameId, after, anchor), "moved", "the content identity wins over the route");
  assert.equal(interiorAnchorNodeOf(frameId, after, anchor)?.id, "0/1/2");
  assert.deepEqual(
    interiorThreadPlacement(after, frameId, [{ id: "thread-2", anchor }]).pins.map((pin) => [pin.nodeId, pin.changed]),
    [["0/1/2", false]],
  );
});
