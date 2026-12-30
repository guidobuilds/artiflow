import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTERIOR_LIMITS,
  INTERIOR_MAX_BYTES,
  INTERIOR_MAX_DEPTH,
  INTERIOR_MAX_NODES,
  INTERIOR_FAILURES,
  INTERIOR_NAMING_MAX_LENGTH,
  INTERIOR_NAMING_TEXT_LIMIT,
  INTERIOR_TEXT_LIMIT,
  encodeInteriorCommand,
  interiorAncestorsOf,
  interiorBoxOf,
  interiorByteLength,
  interiorClampSnapshot,
  interiorHitTestIsValid,
  interiorLimitsOf,
  interiorGraphemeCountOf,
  interiorMeasureOf,
  interiorNamingTextOf,
  interiorNodeBytesOf,
  interiorPathIdOf,
  interiorPathOf,
  interiorReplyIsValid,
  interiorRoleOf,
  interiorSnapshotIsValid,
  interiorStylesOf,
  interiorTextOf,
  parseInteriorMessage,
  type InteriorNaming,
  type InteriorNode,
  type InteriorSnapshot,
} from "../packages/domain/src/html/interior-protocol.ts";
import { interiorDigestOf } from "../packages/domain/src/html/interior-edit.ts";

const nonce = "nonce-1";

const node = (id: string, children: InteriorNode[] = [], text = ""): InteriorNode => ({
  id,
  tag: "div",
  role: "column",
  box: { x: 0, y: 0, width: 10, height: 10 },
  text,
  styles: {},
  inline: "",
  children,
});

const ownBytes = (value: InteriorNode): number =>
  interiorNodeBytesOf({
    id: value.id,
    tag: value.tag,
    role: value.role,
    box: value.box,
    text: value.text,
    styles: value.styles,
    inline: value.inline,
  });

const snapshotOf = (root: InteriorNode): InteriorSnapshot => {
  const measured = interiorMeasureOf(root);
  return { root, digest: interiorDigestOf("snapshot"), ...measured, truncated: false, truncation: [] };
};

test("a flex container is a row unless its direction says column", () => {
  assert.equal(interiorRoleOf({ tag: "div", display: "flex" }), "row");
  assert.equal(interiorRoleOf({ tag: "div", display: "flex", flexDirection: "row-reverse" }), "row");
  assert.equal(interiorRoleOf({ tag: "div", display: "flex", flexDirection: "column" }), "column");
  assert.equal(interiorRoleOf({ tag: "div", display: "inline-flex", flexDirection: "column-reverse" }), "column");
  assert.equal(interiorRoleOf({ tag: "div", display: "inline-flex" }), "row");
});

test("a grid container is a row and an inline box is text", () => {
  assert.equal(interiorRoleOf({ tag: "div", display: "grid" }), "row");
  assert.equal(interiorRoleOf({ tag: "span", display: "inline-grid" }), "row");
  assert.equal(interiorRoleOf({ tag: "span", display: "inline" }), "text");
  assert.equal(interiorRoleOf({ tag: "span", display: "inline-block", hasElementChildren: true }), "text");
});

test("a block with element children is a column and a leaf block is text", () => {
  assert.equal(interiorRoleOf({ tag: "div", display: "block", hasElementChildren: true }), "column");
  assert.equal(interiorRoleOf({ tag: "p", display: "block" }), "text");
  assert.equal(interiorRoleOf({ tag: "div" }), "text");
});

test("buttons, links and declared roles win over display", () => {
  assert.equal(interiorRoleOf({ tag: "button", display: "flex" }), "button");
  assert.equal(interiorRoleOf({ tag: "a", display: "flex", href: "/docs" }), "button");
  assert.equal(interiorRoleOf({ tag: "a", display: "flex", href: null }), "text");
  assert.equal(interiorRoleOf({ tag: "a", display: "flex", href: "" }), "text");
  assert.equal(interiorRoleOf({ tag: "div", display: "flex", declaredRole: "button" }), "button");
  assert.equal(interiorRoleOf({ tag: "li", display: "flex", declaredRole: "tab" }), "button");
});

test("graphics keep their role whatever their display is", () => {
  for (const tag of ["svg", "img", "canvas", "video", "iframe", "picture", "object", "embed", "path", "g"]) {
    assert.equal(interiorRoleOf({ tag, display: "flex", hasElementChildren: true }), "graphic", tag);
  }
  assert.equal(interiorRoleOf({ tag: "SVG", display: "inline" }), "graphic");
});

test("only the allowlisted style properties are captured, trimmed and never empty", () => {
  const declared: Record<string, string> = {
    display: "  flex ",
    "flex-direction": "row",
    padding: "8px",
    "padding-left": "  8px  ",
    color: "",
    "font-family": "  Inter, sans-serif ",
  };
  const styles = interiorStylesOf((property) => declared[property]);
  assert.deepEqual(styles, {
    display: "flex",
    "flex-direction": "row",
    "padding-left": "8px",
    "font-family": "Inter, sans-serif",
  });
  assert.deepEqual(
    interiorStylesOf(() => undefined),
    {},
  );
});

test("the style allowlist covers the interior spec groups and nothing else", () => {
  const properties = interiorStylesOf((property) => property);
  const keys = Object.keys(properties);
  for (const expected of [
    "width",
    "height",
    "min-width",
    "max-width",
    "min-height",
    "max-height",
    "display",
    "flex-direction",
    "gap",
    "align-items",
    "justify-content",
    "padding-top",
    "margin-top",
    "background-color",
    "color",
    "border-radius",
    "opacity",
    "overflow-x",
    "position",
    "cursor",
  ]) {
    assert.ok(keys.includes(expected), expected);
  }
  for (const inherited of ["font-family", "font-size"]) assert.ok(keys.includes(inherited), inherited);
  for (const added of ["box-shadow", "font-weight", "text-align"]) assert.ok(keys.includes(added), added);
  assert.ok(!keys.includes("transform"));
});

test("a long multi-shadow style value over the snapshot style limit is rejected like any other style", () => {
  const long = Array.from({ length: 40 }, (_, index) => `0px ${index}px 2px #000000`).join(", ");
  assert.ok(long.length > 512);
  const root = node("0", [], "root");
  const snapshot = snapshotOf(root);
  const withShadow = {
    ...snapshot,
    root: { ...snapshot.root, styles: { "box-shadow": long } },
  };
  assert.equal(interiorSnapshotIsValid(withShadow), false);
  const withLongDisplay = {
    ...snapshot,
    root: { ...snapshot.root, styles: { display: "x".repeat(513) } },
  };
  assert.equal(interiorSnapshotIsValid(withLongDisplay), false);
});

test("node text collapses whitespace and stops at 400 characters", () => {
  assert.equal(interiorTextOf("  a\n\n  b\tc  "), "a b c");
  const long = "x".repeat(500);
  assert.equal(interiorTextOf(long).length, INTERIOR_TEXT_LIMIT);
  assert.equal(interiorTextOf(long, 10).length, 10);
});

test("boxes are frame coordinates rounded to two decimals", () => {
  assert.deepEqual(interiorBoxOf({ left: 10.005, top: 4.444, width: 100.333, height: 0 }), {
    x: 10.01,
    y: 4.44,
    width: 100.33,
    height: 0,
  });
  assert.deepEqual(interiorBoxOf({ left: 1, top: 2, width: 3, height: 4 }, { x: 5, y: 6 }), {
    x: 6,
    y: 8,
    width: 3,
    height: 4,
  });
});

test("node ids are element paths rooted at the document element", () => {
  assert.equal(interiorPathIdOf([]), "0");
  assert.equal(interiorPathIdOf([0]), "0/0");
  assert.equal(interiorPathIdOf([2, 1, 0]), "0/2/1/0");
  assert.deepEqual(interiorPathOf("0"), []);
  assert.deepEqual(interiorPathOf("0/2/1"), [2, 1]);
  assert.equal(interiorPathOf("2/1"), null);
  assert.equal(interiorPathOf("0/a"), null);
  assert.equal(interiorPathOf(""), null);
});

test("ancestors are the ids from the root down to the parent", () => {
  assert.deepEqual(interiorAncestorsOf("0"), []);
  assert.deepEqual(interiorAncestorsOf("0/3"), ["0"]);
  assert.deepEqual(interiorAncestorsOf("0/2/1"), ["0", "0/2"]);
  assert.deepEqual(interiorAncestorsOf("nonsense"), []);
});

test("limits can shrink a request but never raise it above the protocol ceilings", () => {
  assert.deepEqual(interiorLimitsOf(), INTERIOR_LIMITS);
  assert.deepEqual(interiorLimitsOf({ maxDepth: 4, maxNodes: 10, maxBytes: 2048, textLimit: 12 }), {
    maxDepth: 4,
    maxNodes: 10,
    maxBytes: 2048,
    textLimit: 12,
  });
  assert.deepEqual(interiorLimitsOf({ maxDepth: 9_999, maxNodes: 10 ** 9, maxBytes: 10 ** 9, textLimit: 10 ** 6 }), {
    maxDepth: INTERIOR_MAX_DEPTH,
    maxNodes: INTERIOR_MAX_NODES,
    maxBytes: INTERIOR_MAX_BYTES,
    textLimit: INTERIOR_TEXT_LIMIT,
  });
  assert.deepEqual(interiorLimitsOf({ maxDepth: 0, maxNodes: -4 }).maxDepth, 1);
  assert.deepEqual(interiorLimitsOf({ maxDepth: 2.9 }).maxDepth, 2);
});

test("commands round-trip on the shared bridge channel with a correlation id", () => {
  const encoded = encodeInteriorCommand({ type: "artboard:hit-test", requestId: "r1", x: 12, y: 30 }, nonce);
  const parsed = parseInteriorMessage(encoded, { nonce });
  assert.equal(parsed.ok, true);
  if (parsed.ok) assert.deepEqual(parsed.message, encoded);
  const snapshotCommand = encodeInteriorCommand(
    { type: "artboard:snapshot", requestId: "r2", limits: { maxNodes: 64 } },
    nonce,
  );
  assert.equal(parseInteriorMessage(snapshotCommand, { nonce }).ok, true);
});

test("a command from a foreign source, channel, version or nonce is rejected", () => {
  const command = encodeInteriorCommand({ type: "artboard:snapshot", requestId: "r1" }, nonce);
  assert.deepEqual(parseInteriorMessage("nope", { nonce }), { ok: false, reason: "not-an-object" });
  assert.deepEqual(parseInteriorMessage({ ...command, channel: "other" }, { nonce }), {
    ok: false,
    reason: "wrong-channel",
  });
  assert.deepEqual(parseInteriorMessage({ ...command, version: 99 }, { nonce }), {
    ok: false,
    reason: "wrong-version",
  });
  assert.deepEqual(parseInteriorMessage({ ...command, nonce: "other" }, { nonce }), {
    ok: false,
    reason: "wrong-nonce",
  });
  const frame = {};
  assert.deepEqual(parseInteriorMessage(command, { nonce, frame, source: {} }), { ok: false, reason: "wrong-source" });
  assert.equal(parseInteriorMessage(command, { nonce, frame, source: frame }).ok, true);
});

test("a malformed command is a schema failure and the budget is consumed first", () => {
  const base = { channel: "artiflow-comments", version: 2, nonce, type: "artboard:snapshot" };
  assert.deepEqual(parseInteriorMessage({ ...base }, { nonce }), { ok: false, reason: "schema" });
  assert.deepEqual(parseInteriorMessage({ ...base, requestId: "" }, { nonce }), { ok: false, reason: "schema" });
  assert.deepEqual(parseInteriorMessage({ ...base, requestId: "r", extra: 1 }, { nonce }), {
    ok: false,
    reason: "schema",
  });
  assert.deepEqual(parseInteriorMessage({ ...base, requestId: "r", x: 1, y: 1 }, { nonce }), {
    ok: false,
    reason: "schema",
  });
  assert.equal(parseInteriorMessage({ ...base, requestId: "r" }, { nonce, budget: { take: () => true } }).ok, true);
  assert.deepEqual(parseInteriorMessage({ ...base, requestId: "r" }, { nonce, budget: { take: () => false } }), {
    ok: false,
    reason: "budget",
  });
});

test("a snapshot reply is accepted only inside the protocol limits", () => {
  const root = node("0", [node("0/0"), node("0/1", [], "hello")], "root");
  const snapshot = snapshotOf(root);
  assert.equal(interiorSnapshotIsValid(snapshot), true);
  assert.equal(interiorReplyIsValid({ type: "artboard:snapshot:result", requestId: "r1", snapshot }), true);
  assert.equal(interiorReplyIsValid({ type: "artboard:ready", requestId: "artboard:ready" }), true);
  assert.equal(interiorReplyIsValid({ type: "artboard:snapshot:result", requestId: "", snapshot }), false);
});

test("a snapshot reply with an unknown role, an unknown key or too much text is rejected", () => {
  const root = node("0", [node("0/0")]);
  const snapshot = snapshotOf(root);
  const patched = (value: Record<string, unknown>) => ({
    ...snapshot,
    root: { ...snapshot.root, ...value },
  });
  assert.equal(interiorSnapshotIsValid(patched({ role: "table" })), false);
  assert.equal(interiorSnapshotIsValid(patched({ surprise: true })), false);
  assert.equal(interiorSnapshotIsValid(patched({ text: "x".repeat(INTERIOR_TEXT_LIMIT + 1) })), false);
  assert.equal(interiorSnapshotIsValid(patched({ id: "1/2" })), false);
  assert.equal(interiorSnapshotIsValid(patched({ box: { x: 0, y: 0, width: -1, height: 10 } })), false);
  assert.equal(interiorSnapshotIsValid(patched({ styles: { display: 1 } })), false);
});

test("a snapshot reply deeper than the protocol or bigger than the budget is rejected", () => {
  const chain = (levels: number): InteriorNode => {
    let current = node("0");
    let path = "0";
    for (let index = 0; index < levels; index += 1) {
      path = `${path}/0`;
      current = node("0", [current]);
    }
    return current;
  };
  const deep = chain(INTERIOR_MAX_DEPTH + 1);
  assert.equal(interiorSnapshotIsValid(snapshotOf(deep)), false);
  const wide = node(
    "0",
    Array.from({ length: INTERIOR_MAX_NODES + 1 }, (_, index) => node(`0/${index}`)),
  );
  assert.equal(interiorSnapshotIsValid(snapshotOf(wide)), false);
});

test("hit-test replies carry the top node, its ancestor chain and its box", () => {
  const hit = { id: "0/1/2", ancestors: ["0", "0/1"], tag: "div", box: { x: 0, y: 0, width: 4, height: 4 } };
  assert.equal(interiorHitTestIsValid(hit), true);
  assert.equal(interiorReplyIsValid({ type: "artboard:hit-test:result", requestId: "r", hit }), true);
  assert.equal(interiorReplyIsValid({ type: "artboard:hit-test:result", requestId: "r", hit: null }), true);
  assert.equal(interiorHitTestIsValid({ ...hit, ancestors: ["0", "nope"] }), false);
  assert.equal(interiorHitTestIsValid({ ...hit, box: { x: 0, y: 0, width: "4", height: 4 } }), false);
});

test("a snapshot is clamped on the parent side with explicit truncation reasons", () => {
  const wide = node(
    "0",
    Array.from({ length: 5 }, (_, index) => node(`0/${index}`)),
  );
  const clamped = interiorClampSnapshot(snapshotOf(wide), { maxNodes: 3 });
  assert.equal(clamped.snapshot.root.children.length, 2);
  assert.equal(clamped.snapshot.nodes, 3);
  assert.equal(clamped.snapshot.truncated, true);
  assert.deepEqual(clamped.truncation, ["nodes"]);
  const deep = node("0", [node("0/0", [node("0/0/0")])]);
  const shallow = interiorClampSnapshot(snapshotOf(deep), { maxDepth: 2 });
  assert.equal(shallow.snapshot.root.children[0]?.children.length, 0);
  assert.deepEqual(shallow.truncation, ["depth"]);
  const tiny = interiorClampSnapshot(snapshotOf(node("0", [node("0/0")])), { maxBytes: 10 });
  assert.deepEqual(tiny.truncation, ["bytes"]);
  assert.equal(tiny.snapshot.nodes, 0);
  assert.deepEqual(interiorClampSnapshot(snapshotOf(node("0"))).truncation, []);
});

test("node bytes are measured on the node alone so traversal cost stays linear", () => {
  const leaf = node("0/0", [], "leaf");
  const parent = node("0", [leaf]);
  const own = ownBytes(leaf);
  assert.equal(
    own,
    interiorByteLength(
      JSON.stringify({
        id: leaf.id,
        tag: leaf.tag,
        role: leaf.role,
        box: leaf.box,
        text: leaf.text,
        styles: leaf.styles,
        inline: leaf.inline,
      }),
    ),
  );
  const measured = interiorMeasureOf(parent);
  assert.equal(measured.nodes, 2);
  assert.equal(measured.depth, 2);
  assert.equal(measured.bytes, ownBytes(parent) + own);
});

test("a patch command needs a node, a digest and allowed operations", () => {
  const command = encodeInteriorCommand(
    {
      type: "artboard:patch",
      requestId: "p1",
      nodeId: "0/0/1",
      digest: "0123456789abcdef",
      ops: [
        { kind: "inline-style", name: "gap", value: "12px" },
        { kind: "text", value: "Hola" },
      ],
    },
    nonce,
  );
  const parsed = parseInteriorMessage(command, { nonce });
  assert.equal(parsed.ok, true);
  if (parsed.ok) assert.deepEqual(parsed.message, command);
  const rejected = (patch: Record<string, unknown>) => parseInteriorMessage({ ...command, ...patch }, { nonce }).ok;
  assert.equal(rejected({ nodeId: "1/2" }), false);
  assert.equal(rejected({ digest: "" }), false);
  assert.equal(rejected({ digest: "ABCDEF0123456789" }), false);
  assert.equal(rejected({ ops: [] }), false);
  assert.equal(rejected({ ops: [{ kind: "inline-style", name: "position", value: "fixed" }] }), false);
  assert.equal(rejected({ ops: [{ kind: "inline-style", name: "gap", value: "8px; color: red" }] }), false);
  assert.equal(rejected({ ops: [{ kind: "attribute", name: "class", value: "x" }] }), false);
  assert.equal(rejected({ limits: { maxNodes: 4 } }), false);
  assert.equal(rejected({ x: 4 }), false);
});

test("a node may carry valid bounded naming data and the snapshot remains valid", () => {
  const naming: InteriorNaming = {
    label: "View order",
    text: "View order",
    role: "button",
    name: "Confirm",
    hidden: true,
    inputType: "text",
    hasText: true,
    assistive: true,
  };
  const root = { ...node("0"), naming };
  assert.equal(interiorSnapshotIsValid(snapshotOf(root)), true);
  assert.equal(interiorSnapshotIsValid(snapshotOf(node("0"))), true);
  const withNaming = interiorNodeBytesOf(root);
  const withoutNaming = interiorNodeBytesOf(node("0"));
  assert.ok(withNaming > withoutNaming, "naming bytes are measured on the wire");
  assert.equal(
    withNaming,
    interiorByteLength(
      JSON.stringify({
        id: root.id,
        tag: root.tag,
        role: root.role,
        box: root.box,
        text: root.text,
        styles: root.styles,
        inline: root.inline,
        naming,
      }),
    ),
  );
});

test("unknown, ill-typed or oversized naming data rejects the whole snapshot", () => {
  const bad = (naming: unknown): boolean =>
    interiorSnapshotIsValid(snapshotOf({ ...node("0"), naming } as InteriorNode));
  assert.equal(bad({ unknown: "x" }), false);
  assert.equal(bad({ label: 7 }), false);
  assert.equal(bad({ label: "x".repeat(INTERIOR_NAMING_MAX_LENGTH + 1) }), false);
  assert.equal(bad({ label: "😀".repeat(INTERIOR_NAMING_TEXT_LIMIT + 2) }), false);
  assert.equal(bad({ hidden: "yes" }), false);
  assert.equal(bad({ hasText: 1 }), false);
  assert.equal(bad({ role: "region" }), false);
  assert.equal(bad({ role: "group" }), false);
  assert.equal(bad({ inputType: "x".repeat(33) }), false);
  assert.equal(bad({ label: "a".repeat(INTERIOR_NAMING_TEXT_LIMIT) + "…" }), true);
  assert.equal(bad({ label: "😀".repeat(INTERIOR_NAMING_TEXT_LIMIT) + "…" }), true);
  assert.equal(bad(null), false);
});

test("clamping keeps naming data and cuts names on the protocol limits", () => {
  const original: InteriorNode = {
    ...node("0", [node("0/0")]),
    naming: {
      label: "x".repeat(200),
      text: "  Hello   there  ",
      name: "Explicit",
      role: "button",
      hidden: true,
      hasText: true,
    },
  };
  const clamped = interiorClampSnapshot(snapshotOf(original), { maxNodes: 10 });
  assert.equal(clamped.snapshot.root.naming?.label, `${"x".repeat(INTERIOR_NAMING_TEXT_LIMIT)}…`);
  assert.equal(clamped.snapshot.root.naming?.text, "Hello there");
  assert.equal(clamped.snapshot.root.naming?.name, "Explicit");
  assert.equal(clamped.snapshot.root.naming?.role, "button");
  assert.equal(clamped.snapshot.root.naming?.hidden, true);
  assert.equal(clamped.snapshot.root.naming?.hasText, true);
  assert.equal(clamped.snapshot.bytes, interiorNodeBytesOf(clamped.snapshot.root) + interiorNodeBytesOf(node("0/0")));
  const invalidRole = interiorClampSnapshot(
    snapshotOf({ ...node("0"), naming: { label: "Name", role: "region" as InteriorNaming["role"] } }),
  );
  assert.equal(invalidRole.snapshot.root.naming?.label, "Name");
  assert.equal(invalidRole.snapshot.root.naming?.role, undefined);
});

test("naming text cuts at exactly eighty graphemes without splitting an emoji or a combined character", () => {
  const family = "👨‍👩‍👧‍👦";
  const combined = "e\u0301";
  assert.equal(interiorNamingTextOf("a".repeat(80)), "a".repeat(80));
  assert.equal(interiorNamingTextOf("a".repeat(81)), `${"a".repeat(80)}…`);
  assert.equal(interiorNamingTextOf(family.repeat(80)), family.repeat(80));
  assert.equal(interiorNamingTextOf(family.repeat(81)), `${family.repeat(80)}…`);
  assert.equal(interiorNamingTextOf(combined.repeat(80)), combined.repeat(80));
  assert.equal(interiorNamingTextOf(combined.repeat(81)), `${combined.repeat(80)}…`);
  assert.equal(interiorGraphemeCountOf(interiorNamingTextOf(family.repeat(81))), 81);
  assert.equal(interiorNamingTextOf("  مرحبا   بالعالم "), "مرحبا بالعالم");
  assert.equal(interiorNamingTextOf("שלום עולם"), "שלום עולם");
  assert.equal(interiorNamingTextOf("   "), "");
});

test("clamping keeps assistive and input type naming and drops empty or unknown fields", () => {
  const original: InteriorNode = {
    ...node("0"),
    naming: {
      label: "   ",
      text: "  Hello   there  ",
      name: "",
      inputType: "x".repeat(INTERIOR_NAMING_MAX_LENGTH),
      hidden: false,
      hasText: true,
      assistive: true,
    } as InteriorNaming,
  };
  const clamped = interiorClampSnapshot(snapshotOf(original), { maxNodes: 10 });
  assert.deepEqual(clamped.snapshot.root.naming, {
    text: "Hello there",
    inputType: "x".repeat(32),
    hasText: true,
    assistive: true,
  });
  const unknown = interiorClampSnapshot(
    snapshotOf({ ...node("0"), naming: { label: "Name", surprise: "x" } as unknown as InteriorNaming }),
  );
  assert.deepEqual(unknown.snapshot.root.naming, { label: "Name" });
  assert.equal(interiorClampSnapshot(snapshotOf({ ...node("0"), naming: {} })).snapshot.root.naming, undefined);
});

test("a patch result carries the node, the new digest and whether it changed", () => {
  const reply = {
    type: "artboard:patch:result",
    requestId: "p1",
    nodeId: "0/0/1",
    digest: "0123456789abcdef",
    changed: true,
  };
  assert.equal(interiorReplyIsValid(reply), true);
  assert.equal(interiorReplyIsValid({ ...reply, changed: "yes" }), false);
  assert.equal(interiorReplyIsValid({ ...reply, digest: "nope" }), false);
  assert.equal(interiorReplyIsValid({ ...reply, nodeId: "a" }), false);
  assert.equal(interiorReplyIsValid({ type: "artboard:patch:result", requestId: "p1", nodeId: "0/1" }), false);
});

test("an error reply names one of the failures the bridge can report", () => {
  for (const reason of INTERIOR_FAILURES) {
    assert.equal(interiorReplyIsValid({ type: "artboard:error", requestId: "r1", reason }), true);
  }
  assert.equal(interiorReplyIsValid({ type: "artboard:error", requestId: "r1", reason: "conflict" }), false);
});
