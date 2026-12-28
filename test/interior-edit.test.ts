import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTERIOR_EDIT_MAX_OPS,
  INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES,
  INTERIOR_EDIT_MAX_TEXT_BYTES,
  INTERIOR_EDIT_STYLE_PROPERTIES,
  interiorDigestOf,
  interiorEditDigestIsValid,
  interiorEditNodeIdIsValid,
  interiorInlineStyleOf,
  interiorPatchFailureOf,
  interiorStyleValueIsAllowed,
  interiorTextValueIsAllowed,
  type InteriorPatchOp,
} from "../packages/domain/src/html/interior-edit.ts";
import { applyStyleDeclarations } from "../packages/domain/src/scene/artboard-serialize.ts";

const digest = interiorDigestOf("artboard");

const patch = (ops: readonly InteriorPatchOp[], extra: Partial<{ nodeId: string; digest: string }> = {}) => ({
  nodeId: extra.nodeId ?? "0/1/2",
  digest: extra.digest ?? digest,
  ops,
});

test("the document digest is stable, sixteen hex digits and sensitive to one character", () => {
  assert.equal(interiorDigestOf("hola"), interiorDigestOf("hola"));
  assert.match(interiorDigestOf("hola"), /^[0-9a-f]{16}$/);
  assert.notEqual(interiorDigestOf("hola"), interiorDigestOf("holb"));
  assert.notEqual(interiorDigestOf("<p>a</p>"), interiorDigestOf("<p>b</p>"));
  assert.equal(interiorEditDigestIsValid(interiorDigestOf("")), true);
  assert.equal(interiorEditDigestIsValid("0123456789ABCDEF"), false);
  assert.equal(interiorEditDigestIsValid("0123456789abcde"), false);
});

test("a node id is the same element path the snapshot uses", () => {
  assert.equal(interiorEditNodeIdIsValid("0"), true);
  assert.equal(interiorEditNodeIdIsValid("0/0/1"), true);
  assert.equal(interiorEditNodeIdIsValid("1/2"), false);
  assert.equal(interiorEditNodeIdIsValid("0/a"), false);
  assert.equal(interiorEditNodeIdIsValid(""), false);
});

test("the style whitelist accepts the layout properties the panel writes and nothing else", () => {
  for (const name of ["width", "height", "flex-direction", "gap", "align-items", "justify-content", "padding-top"]) {
    assert.equal(interiorStyleValueIsAllowed(name, "12px"), true);
  }
  for (const name of ["position", "font-family", "transition", "constructor", ""]) {
    assert.equal(interiorStyleValueIsAllowed(name, "12px"), false);
  }
  assert.equal((INTERIOR_EDIT_STYLE_PROPERTIES as readonly string[]).includes("font-family"), false);
});

test("a style value never carries a declaration break, markup or a remote fetch", () => {
  for (const value of ["12px; color: red", "red } body { color: blue", "<script>", "url(https://e.test/a.png)"]) {
    assert.equal(interiorStyleValueIsAllowed("color", value), false);
  }
  for (const value of ["expression(alert(1))", "javascript:alert(1)", "@import 'x'", "/* x */"]) {
    assert.equal(interiorStyleValueIsAllowed("width", value), false);
  }
  assert.equal(interiorStyleValueIsAllowed("color", "red"), true);
  assert.equal(interiorStyleValueIsAllowed("background-color", "rgb(1, 2, 3)"), true);
  assert.equal(interiorStyleValueIsAllowed("width", "calc(100% - 8px)"), true);
  assert.equal(interiorStyleValueIsAllowed("width", "   "), false);
  assert.equal("padding".length > 0, true);
});

test("a style or text value over the byte budget is refused", () => {
  const long = "a".repeat(INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES + 1);
  assert.equal(interiorStyleValueIsAllowed("color", long), false);
  assert.equal(interiorTextValueIsAllowed("a".repeat(INTERIOR_EDIT_MAX_TEXT_BYTES)), true);
  assert.equal(interiorTextValueIsAllowed("a".repeat(INTERIOR_EDIT_MAX_TEXT_BYTES + 1)), false);
  assert.equal(interiorTextValueIsAllowed("a\u0000b"), false);
});

test("a patch is accepted when every operation is inside the DSL", () => {
  assert.equal(
    interiorPatchFailureOf(
      patch([
        { kind: "inline-style", name: "gap", value: "12px" },
        { kind: "inline-style", name: "padding-top", value: null },
        { kind: "text", value: "Pagar ahora" },
      ]),
    ),
    null,
  );
});

test("a patch names the failure that stopped it", () => {
  const cases: [unknown, string][] = [
    [{ ops: [] }, "invalid-node"],
    [patch([], { nodeId: "9" }), "invalid-node"],
    [patch([], { digest: "nope" }), "invalid-digest"],
    [patch([]), "empty-ops"],
    [patch(Array.from({ length: INTERIOR_EDIT_MAX_OPS + 1 }, () => ({ kind: "text", value: "a" }))), "too-many-ops"],
    [patch([{ kind: "attribute", value: "x" } as unknown as InteriorPatchOp]), "unknown-op"],
    [patch([{ kind: "inline-style", name: "position", value: "fixed" }]), "unknown-property"],
    [patch([{ kind: "inline-style", name: "color", value: "red; top: 0" }]), "invalid-value"],
    [patch([{ kind: "inline-style", name: "color", value: 12 } as unknown as InteriorPatchOp]), "invalid-value"],
    [patch([{ kind: "text", value: "x".repeat(INTERIOR_EDIT_MAX_TEXT_BYTES + 1) }]), "too-long"],
  ];
  for (const [value, reason] of cases) assert.equal(interiorPatchFailureOf(value), reason);
  assert.equal(interiorPatchFailureOf(null), "invalid-node");
  assert.equal(interiorPatchFailureOf("nope"), "invalid-node");
});

test("an inline style patch adds a declaration to a node that had no style", () => {
  assert.equal(interiorInlineStyleOf("", [{ kind: "inline-style", name: "gap", value: "8px" }]), "gap: 8px");
});

test("an inline style patch replaces only the declaration it names", () => {
  const raw = "padding: 24px 16px; color: red";
  const next = interiorInlineStyleOf(raw, [{ kind: "inline-style", name: "gap", value: "12px" }]);
  assert.equal(next, "padding: 24px 16px; color: red; gap: 12px");
  const replaced = interiorInlineStyleOf(raw, [{ kind: "inline-style", name: "color", value: "blue" }]);
  assert.equal(replaced, "padding: 24px 16px; color: blue");
});

test("a null value removes the declaration and a repeated patch is idempotent", () => {
  const raw = "padding-top: 4px; gap: 8px";
  const removed = interiorInlineStyleOf(raw, [{ kind: "inline-style", name: "padding-top", value: null }]);
  assert.equal(removed.trim(), "gap: 8px");
  assert.equal(removed, applyStyleDeclarations(raw, { "padding-top": null }));
  const once = interiorInlineStyleOf(raw, [{ kind: "inline-style", name: "color", value: "red" }]);
  assert.equal(interiorInlineStyleOf(once, [{ kind: "inline-style", name: "color", value: "red" }]), once);
});

test("the bridge and the serializer merge a style the same way", () => {
  const cases: [string, string, string | null][] = [
    ["", "gap", "8px"],
    ["padding: 4px", "color", "red"],
    ["padding: 4px", "padding", null],
    ['background-image: url("a;b.png")', "gap", "2px"],
    ["color: red; padding: 8px", "padding", null],
  ];
  for (const [raw, name, value] of cases) {
    const ops: InteriorPatchOp[] = [{ kind: "inline-style", name, value }];
    assert.equal(interiorInlineStyleOf(raw, ops), applyStyleDeclarations(raw, { [name]: value }));
  }
});

test("a declaration inside a quoted or parenthesised value is never split", () => {
  const raw = "background-image: url(\"a;b.png\"); font-family: 'x;y'";
  const next = interiorInlineStyleOf(raw, [{ kind: "inline-style", name: "gap", value: "4px" }]);
  assert.equal(next, "background-image: url(\"a;b.png\"); font-family: 'x;y'; gap: 4px");
});

test("a replaced declaration keeps the spacing its author wrote around it", () => {
  const color: InteriorPatchOp[] = [{ kind: "inline-style", name: "color", value: " blue " }];
  const cases: [string, string][] = [
    ["\n  color :\t red \n; gap: 8px", "\n  color :\t blue \n; gap: 8px"],
    ["COLOR:red", "COLOR:blue"],
    ["color:   ; gap: 8px", "color:   blue; gap: 8px"],
    ["color: blue  ; gap: 8px", "color: blue  ; gap: 8px"],
    ["color red; gap: 8px", "color red; gap: 8px; color: blue"],
  ];
  for (const [raw, expected] of cases) assert.equal(interiorInlineStyleOf(raw, color), expected);
});

test("a long run of spaces inside a value does not slow the style merge down", () => {
  const raw = "color: a" + " ".repeat(200_000) + "b";
  const startedAt = performance.now();
  assert.equal(interiorInlineStyleOf(raw, [{ kind: "inline-style", name: "color", value: "red" }]), "color: red");
  assert.ok(performance.now() - startedAt < 1_000);
});

test("a text operation never touches the inline style", () => {
  const ops: InteriorPatchOp[] = [{ kind: "text", value: "Hola" }];
  assert.equal(interiorInlineStyleOf("gap: 8px", ops), "gap: 8px");
});
