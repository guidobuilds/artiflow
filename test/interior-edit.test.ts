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
import { applyStyleDeclarations, serializeArtboardLive } from "../packages/domain/src/scene/artboard-serialize.ts";
import * as interiorEditModule from "../packages/domain/src/html/interior-edit.ts";
import { interiorBridgeBody } from "../packages/domain/src/bridge/interior-bridge.ts";
import { INTERIOR_CHANNEL, INTERIOR_VERSION } from "../packages/domain/src/html/interior-protocol.ts";
import { createFakeFrame, runBridge } from "./helpers/interior-dom.ts";

const digest = interiorDigestOf("artboard");

const patch = (ops: readonly InteriorPatchOp[], extra: Partial<{ nodeId: string; digest: string }> = {}) => ({
  nodeId: extra.nodeId ?? "0/1/2",
  digest: extra.digest ?? digest,
  ops,
});

const inlineStyleOp = (name: string, value: string | null): InteriorPatchOp => ({ kind: "inline-style", name, value });

const bridgeStyleAfter = (raw: string, ops: readonly InteriorPatchOp[]): string => {
  const nonce = "nonce-style-table";
  const frame = createFakeFrame({
    tag: "html",
    children: [{ tag: "body", children: [{ tag: "p", attrs: { style: raw } }] }],
  });
  runBridge(interiorBridgeBody({ nonce }), frame);
  frame.send({
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce,
    type: "artboard:snapshot",
    requestId: "snap-style-table",
  });
  const snapshot = (frame.posted.at(-1) as { snapshot: { digest: string } }).snapshot;
  frame.send({
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce,
    type: "artboard:patch",
    requestId: "patch-style-table",
    nodeId: "0/0/0",
    digest: snapshot.digest,
    ops,
  });
  const result = frame.posted.at(-1) as { readonly type?: string };
  assert.equal(result.type, "artboard:patch:result");
  return frame.root.children[0]?.children[0]?.getAttribute("style") ?? "";
};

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

test("removing the last inline declaration leaves no style attribute behind", () => {
  assert.equal(interiorInlineStyleOf("color: red", [inlineStyleOp("color", null)]), "");
  assert.equal(interiorInlineStyleOf("color: red; ", [inlineStyleOp("color", null)]).trim(), "");
  const frame = createFakeFrame({
    tag: "html",
    children: [{ tag: "body", children: [{ tag: "p", attrs: { style: "color: red" } }] }],
  });
  runBridge(interiorBridgeBody({ nonce: "nonce-remove-style" }), frame);
  frame.send({
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce: "nonce-remove-style",
    type: "artboard:snapshot",
    requestId: "snap-remove-style",
  });
  const snapshot = (frame.posted.at(-1) as { snapshot: { digest: string } }).snapshot;
  frame.send({
    channel: INTERIOR_CHANNEL,
    version: INTERIOR_VERSION,
    nonce: "nonce-remove-style",
    type: "artboard:patch",
    requestId: "patch-remove-style",
    nodeId: "0/0/0",
    digest: snapshot.digest,
    ops: [inlineStyleOp("color", null)],
  });
  assert.equal(
    frame.root.children[0]?.children[0]?.attributes.has("style"),
    false,
    'the bridge removes the attribute instead of writing style=""',
  );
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

test("the new border, radius and shadow properties are whitelisted and strictly validated", () => {
  const accepted: [string, string][] = [
    ["border-width", "2px"],
    ["border-width", "0"],
    ["border-width", "2px 0px 2px 0px"],
    ["border-width", "9999px"],
    ["border-width", "1.25px"],
    ["border-style", "solid"],
    ["border-style", "solid none solid none"],
    ["border-color", "#fff"],
    ["border-color", "#ffff"],
    ["border-color", "#ffffff"],
    ["border-color", "#ffffffff"],
    ["border-color", "transparent"],
    ["border-color", "rgb(1, 2, 3)"],
    ["border-color", "rgba(1, 2, 3, 0.5)"],
    ["border-color", "rgb(1 2 3 / 50%)"],
    ["border-top-width", "0"],
    ["border-right-width", "4px"],
    ["border-bottom-style", "dotted"],
    ["border-left-style", "double"],
    ["border-top-color", "rgba(10, 20, 30, 0.5)"],
    ["border-top-left-radius", "0"],
    ["border-top-right-radius", "8px"],
    ["border-bottom-right-radius", "8.25px"],
    ["border-bottom-left-radius", "9999px"],
    ["box-shadow", "none"],
    ["box-shadow", "0px 4px 12px #000000"],
    ["box-shadow", "0px 4px 12px 0px #000000"],
    ["box-shadow", "rgb(0, 0, 0) 0px 4px 12px 0px"],
    ["box-shadow", "4px -4px 0px rgba(0, 0, 0, 0.5)"],
  ];
  for (const [name, value] of accepted)
    assert.equal(interiorStyleValueIsAllowed(name, value), true, `${name}: ${value}`);
  for (const name of [
    "border-width",
    "border-style",
    "border-color",
    "border-top-width",
    "border-top-style",
    "border-top-color",
    "border-top-left-radius",
    "box-shadow",
  ]) {
    assert.ok((INTERIOR_EDIT_STYLE_PROPERTIES as readonly string[]).includes(name), name);
  }
  const refused: [string, string][] = [
    ["border-width", "calc(100% - 8px)"],
    ["border-width", "var(--w)"],
    ["border-width", "NaN"],
    ["border-width", "1e9px"],
    ["border-width", "10000px"],
    ["border-width", "-1px"],
    ["border-width", "1.234px"],
    ["border-width", "2px 2px 2px 2px 2px"],
    ["border-width", "url(https://e.test/a.png)"],
    ["border-width", "expression(alert(1))"],
    ["border-width", "2px; color: red"],
    ["border-width", "2px } body { color: red"],
    ["border-width", "2px /* x */"],
    ["border-width", "a".repeat(INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES + 1)],
    ["border-width", "\\75 rl(a)"],
    ["border-style", "groove"],
    ["border-style", "solid none solid none double solid"],
    ["border-top-style", "solid none"],
    ["border-color", "red"],
    ["border-color", "#ff"],
    ["border-color", "#fffff"],
    ["border-color", "rgb(256, 0, 0)"],
    ["border-color", "rgba(0, 0, 0, 1.5)"],
    ["border-color", "rgb(1,2)"],
    ["border-color", "#fff #fff"],
    ["border-top-color", "rgb(1, 2)"],
    ["border-top-left-radius", "50%"],
    ["border-top-left-radius", "8px 8px"],
    ["border-top-left-radius", "calc(8px)"],
    ["border-top-right-radius", "-1px"],
    ["border-bottom-right-radius", "NaN"],
    ["border-bottom-left-radius", "var(--r)"],
    ["box-shadow", "inset 0px 0px 4px #000000"],
    ["box-shadow", "0px 1px 2px #000000, 0px 1px 2px #000000"],
    ["box-shadow", "0px 4px 12px #000000; color: red"],
    ["box-shadow", "513px 0px 0px #000000"],
    ["box-shadow", "0px 0px 513px #000000"],
    ["box-shadow", "0px 0px -1px #000000"],
    ["box-shadow", "0px 0px 0px red"],
    ["box-shadow", "0px 0px #000000"],
    ["box-shadow", "none none"],
    ["box-shadow", "url(https://e.test/a.png)"],
  ];
  for (const [name, value] of refused)
    assert.equal(interiorStyleValueIsAllowed(name, value), false, `${name}: ${value}`);
  for (const [name, value] of [
    ["color", "red"],
    ["width", "calc(100% - 8px)"],
    ["gap", "var(--gap)"],
    ["background-color", "rgb(1, 2, 3)"],
  ] as const)
    assert.equal(interiorStyleValueIsAllowed(name, value), true, `${name} keeps accepting ${value}`);
});

test("the bridge script and the domain function agree on valid and hostile values", () => {
  const frame = createFakeFrame({ tag: "html", children: [] });
  const nonce = "nonce-edit-agreement";
  runBridge(interiorBridgeBody({ nonce }), frame);
  const bridgeAccepts = (name: string, value: string): boolean => {
    frame.send({
      channel: INTERIOR_CHANNEL,
      version: INTERIOR_VERSION,
      nonce,
      type: "artboard:patch",
      requestId: "agreement",
      nodeId: "0/99",
      digest: "0123456789abcdef",
      ops: [{ kind: "inline-style", name, value }],
    });
    const reply = frame.posted.at(-1) as { readonly type?: string; readonly reason?: string };
    assert.equal(reply?.type, "artboard:error");
    assert.ok(reply?.reason === "missing-node" || reply?.reason === "invalid-edit");
    return reply.reason === "missing-node";
  };
  const huge = "a".repeat(INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES + 1);
  const shared: [string, string, boolean][] = [
    ["border-width", "2px", true],
    ["border-width", "2px 0px 2px 0px", true],
    ["border-width", "0", true],
    ["border-width", "calc(100% - 8px)", false],
    ["border-width", "var(--w)", false],
    ["border-width", "NaN", false],
    ["border-width", "1e9px", false],
    ["border-width", "url(https://e.test/a.png)", false],
    ["border-width", "expression(alert(1))", false],
    ["border-width", "2px; color: red", false],
    ["border-width", "2px } body { color: red", false],
    ["border-width", "2px /* x */", false],
    ["border-width", huge, false],
    ["border-width", "\\75 rl(a)", false],
    ["border-style", "solid none solid none", true],
    ["border-style", "groove", false],
    ["border-top-style", "dotted", true],
    ["border-top-style", "none solid", false],
    ["border-color", "#ffffff", true],
    ["border-color", "rgb(1 2 3 / 50%)", true],
    ["border-color", "transparent", true],
    ["border-color", "rgb(256, 0, 0)", false],
    ["border-color", "red", false],
    ["border-color", huge, false],
    ["border-top-left-radius", "8.25px", true],
    ["border-top-left-radius", "50%", false],
    ["box-shadow", "none", true],
    ["box-shadow", "0px 4px 12px #000000", true],
    ["box-shadow", "rgb(0, 0, 0) 0px 4px 12px 0px", true],
    ["box-shadow", "inset 0px 0px 4px #000000", false],
    ["box-shadow", "0px 1px 2px #000000, 0px 1px 2px #000000", false],
    ["box-shadow", "513px 0px 0px #000000", false],
    ["box-shadow", "0px 0px -1px #000000", false],
    ["box-shadow", "calc(1px) 0px 0px #000000", false],
    ["box-shadow", huge, false],
    ["color", "red", true],
    ["color", "calc(100% - 1px)", true],
    ["color", "url(https://e.test/a.png)", false],
    ["color", "expression(alert(1))", false],
    ["color", "red; color: blue", false],
    ["width", "calc(100% - 8px)", true],
    ["width", "var(--size)", true],
    ["width", "NaN", true],
    ["width", "1e9px", true],
    ["gap", "var(--gap)", true],
    ["gap", huge, false],
    ["gap", "/* x */", false],
    ["gap", "\\75 rl(a)", false],
  ];
  for (const [name, value, expected] of shared) {
    const domainFailure = interiorPatchFailureOf(patch([{ kind: "inline-style", name, value }]));
    assert.equal(domainFailure === null, expected, `domain ${name}: ${value.slice(0, 30)}`);
    assert.equal(bridgeAccepts(name, value), expected, `bridge ${name}: ${value.slice(0, 30)}`);
    assert.equal(bridgeAccepts(name, value), domainFailure === null, `${name}: ${value.slice(0, 30)}`);
  }
});

test("a longhand after a later shorthand moves to the end instead of losing", () => {
  const cases: [string, string, string][] = [
    [
      "border-top-width: 1px; border: 2px solid red",
      "border-top-width",
      "border: 2px solid red; border-top-width: 2px",
    ],
    ["border-width: 1px; border-top: 3px solid red", "border-width", "border-top: 3px solid red; border-width: 2px"],
    ["border-width: 1px; border-top-width: 3px", "border-width", "border-top-width: 3px; border-width: 2px"],
    [
      "border-style: solid; border-left: 3px solid red",
      "border-style",
      "border-left: 3px solid red; border-style: dashed",
    ],
    [
      "border-color: red; border-bottom-color: blue",
      "border-color",
      "border-bottom-color: blue; border-color: #00ff00",
    ],
    ["font-size: 12px; font: 16px sans-serif", "font-size", "font: 16px sans-serif; font-size: 18px"],
    ["padding-top: 4px; padding: 8px", "padding-top", "padding: 8px; padding-top: 10px"],
    ["color: red; all: initial", "color", "all: initial; color: blue"],
  ];
  const values: Record<string, string> = {
    "border-top-width": "2px",
    "border-width": "2px",
    "border-style": "dashed",
    "border-color": "#00ff00",
    "font-size": "18px",
    "padding-top": "10px",
    color: "blue",
  };
  for (const [raw, name, expected] of cases) {
    const ops: InteriorPatchOp[] = [{ kind: "inline-style", name, value: values[name] ?? null }];
    assert.equal(interiorInlineStyleOf(raw, ops).trim(), expected, raw);
    assert.equal(applyStyleDeclarations(raw, { [name]: values[name] ?? null }).trim(), expected, raw);
  }
  const earlier = "background: red";
  const appended = interiorInlineStyleOf(earlier, [
    { kind: "inline-style", name: "background-color", value: "#00ff00" },
  ]);
  assert.equal(appended.trim(), "background: red; background-color: #00ff00");
  assert.equal(
    applyStyleDeclarations(earlier, { "background-color": "#00ff00" }).trim(),
    "background: red; background-color: #00ff00",
  );
  const kept = "border: 2px solid red; border-top-width: 1px";
  assert.equal(
    interiorInlineStyleOf(kept, [{ kind: "inline-style", name: "border-top-width", value: "2px" }]),
    "border: 2px solid red; border-top-width: 2px",
  );
});

test("the edit module exports no redundant rule aliases", () => {
  for (const name of [
    "INTERIOR_EDIT_STYLE_LIMITS",
    "INTERIOR_EDIT_STYLE_PATTERNS",
    "INTERIOR_EDIT_STYLE_PROPERTY_RULES",
  ])
    assert.equal(name in interiorEditModule, false, name);
});

test("the bridge merges a longhand after a later shorthand the same way", () => {
  const nonce = "nonce-edit-shorthand";
  const cases: [string, string, string, string][] = [
    [
      "border-top-width: 1px; border: 2px solid red",
      "border-top-width",
      "2px",
      "border: 2px solid red; border-top-width: 2px",
    ],
    [
      "border-width: 1px; border-top: 3px solid red",
      "border-width",
      "2px",
      "border-top: 3px solid red; border-width: 2px",
    ],
    ["border-width: 1px; border-top-width: 3px", "border-width", "2px", "border-top-width: 3px; border-width: 2px"],
  ];
  for (const [initial, name, value, expected] of cases) {
    const frame = createFakeFrame({
      tag: "html",
      children: [
        {
          tag: "body",
          children: [{ tag: "p", attrs: { style: initial } }],
        },
      ],
    });
    runBridge(interiorBridgeBody({ nonce }), frame);
    frame.send({
      channel: INTERIOR_CHANNEL,
      version: INTERIOR_VERSION,
      nonce,
      type: "artboard:snapshot",
      requestId: "snap",
    });
    const snapshot = (frame.posted.at(-1) as { snapshot: { digest: string } }).snapshot;
    frame.send({
      channel: INTERIOR_CHANNEL,
      version: INTERIOR_VERSION,
      nonce,
      type: "artboard:patch",
      requestId: "patch",
      nodeId: "0/0/0",
      digest: snapshot.digest,
      ops: [{ kind: "inline-style", name, value }],
    });
    const result = frame.posted.at(-1) as { type?: string };
    assert.equal(result.type, "artboard:patch:result", initial);
    assert.equal(frame.root.children[0]?.children[0]?.getAttribute("style")?.trim(), expected, initial);
  }
});

test("the three style merges keep byte-identical results", () => {
  const cases: [string, InteriorPatchOp[], string][] = [
    ["padding: 24px 16px; color: red", [inlineStyleOp("color", "blue")], "padding: 24px 16px; color: blue"],
    ["color: red; padding-top: 4px", [inlineStyleOp("padding-top", "10px")], "color: red; padding-top: 10px"],
    ["color: red; color: green; gap: 4px", [inlineStyleOp("color", "blue")], "color: blue; color: green; gap: 4px"],
    [
      "padding-top: 1px; padding-top: 2px; padding: 0; color: red",
      [inlineStyleOp("padding-top", "10px")],
      " padding: 0; color: red; padding-top: 10px",
    ],
    ["padding-top: 1px; padding: 0", [inlineStyleOp("padding-top", null)], " padding: 0"],
    ["color: red; color: green; gap: 4px", [inlineStyleOp("color", null)], " color: green; gap: 4px"],
    ["color: red; all: initial", [inlineStyleOp("color", "blue")], " all: initial; color: blue"],
    ["all: initial; color: red", [inlineStyleOp("color", "blue")], "all: initial; color: blue"],
    [
      "COLOR: red; Padding-Top: 4px",
      [inlineStyleOp("padding-top", "10px"), inlineStyleOp("color", "blue")],
      "COLOR: blue; Padding-Top: 10px",
    ],
    [
      "color: red; padding-top: 4px; padding: 8px; gap: 2px",
      [inlineStyleOp("color", "blue"), inlineStyleOp("padding-top", "10px"), inlineStyleOp("gap", null)],
      "color: blue; padding: 8px; padding-top: 10px",
    ],
    [
      "border-top-width: 1px; border-width: 2px",
      [inlineStyleOp("border-top-width", "3px"), inlineStyleOp("border-width", "4px")],
      " border-width: 4px; border-top-width: 3px",
    ],
    [
      "border-width: 2px; border-top-width: 1px",
      [inlineStyleOp("border-top-width", "3px"), inlineStyleOp("border-width", "4px")],
      " border-top-width: 3px; border-width: 4px",
    ],
    [
      "border: 2px solid red; border-top-width: 1px",
      [inlineStyleOp("border-top-width", "5px"), inlineStyleOp("border-width", "3px")],
      "border: 2px solid red; border-top-width: 5px; border-width: 3px",
    ],
    ["color: red /* keep me */; gap: 4px", [inlineStyleOp("color", "blue")], "color: blue; gap: 4px"],
    ["/* top */ color: red; gap: 4px", [inlineStyleOp("color", "blue")], "/* top */ color: red; gap: 4px; color: blue"],
    ["color: red /* ; */; gap: 4px", [inlineStyleOp("color", "blue")], "color: blue ; */; gap: 4px"],
    ["font-family: 'x;y'; color: red", [inlineStyleOp("color", "blue")], "font-family: 'x;y'; color: blue"],
    ['font-family: "a;b"; color: red', [inlineStyleOp("color", "blue")], 'font-family: "a;b"; color: blue'],
    [
      "background-image: url(data:image/svg+xml;utf8,<svg></svg>); color: red",
      [inlineStyleOp("color", "blue")],
      "background-image: url(data:image/svg+xml;utf8,<svg></svg>); color: blue",
    ],
    [
      'background-image: url("a;b.png"); color: red',
      [inlineStyleOp("color", "blue")],
      'background-image: url("a;b.png"); color: blue',
    ],
    [
      "",
      [inlineStyleOp("color", "blue"), inlineStyleOp("gap", null), inlineStyleOp("padding-top", "10px")],
      "color: blue; padding-top: 10px",
    ],
    ["   \n ", [inlineStyleOp("color", "blue"), inlineStyleOp("gap", null)], "color: blue"],
    ["color: red;", [inlineStyleOp("gap", "4px")], "color: red; gap: 4px;"],
    ["color: red;  ", [inlineStyleOp("gap", "4px")], "color: red; gap: 4px;  "],
    ["color: red", [inlineStyleOp("color", null)], ""],
    ["color: red; gap: 4px; ", [inlineStyleOp("color", null)], " gap: 4px; "],
    [
      "color red; color: red; : blue; gap 4px",
      [inlineStyleOp("color", "blue")],
      "color red; color: blue; : blue; gap 4px",
    ],
    [
      "\n  Padding-Top :\t 1px \n; color:red",
      [inlineStyleOp("padding-top", "10px")],
      "\n  Padding-Top :\t 10px \n; color:red",
    ],
    [
      "margin-top: 1px; margin: 2px; margin-top: 3px",
      [inlineStyleOp("margin-top", "10px")],
      " margin: 2px; margin-top: 10px",
    ],
    ["PADDING-TOP: 4px; PADDING: 8px", [inlineStyleOp("padding-top", "10px")], " PADDING: 8px; padding-top: 10px"],
    [
      "border-top-width: 1px; border-left-width: 2px",
      [inlineStyleOp("border-top-width", "3px")],
      "border-top-width: 3px; border-left-width: 2px",
    ],
    ["row-gap: 2px; gap: 4px", [inlineStyleOp("gap", "6px")], "row-gap: 2px; gap: 6px"],
    ["row-gap: 2px; gap: 4px", [inlineStyleOp("row-gap", "6px")], " gap: 4px; row-gap: 6px"],
    [
      "flex-direction: row; flex-flow: row wrap",
      [inlineStyleOp("flex-direction", "column")],
      " flex-flow: row wrap; flex-direction: column",
    ],
    ["color: red", [{ kind: "text", value: "hola" }], "color: red"],
    ["color: red", [inlineStyleOp("color", "blue"), inlineStyleOp("color", "green")], "color: green"],
    ["color: red; all: initial", [inlineStyleOp("color", null)], " all: initial"],
    ['content: "a:b;c"; color: red', [inlineStyleOp("color", "blue")], 'content: "a:b;c"; color: blue'],
    [
      "background-image: linear-gradient(rgba(0, 0, 0, 0.5), red); color: red",
      [inlineStyleOp("color", "blue")],
      "background-image: linear-gradient(rgba(0, 0, 0, 0.5), red); color: blue",
    ],
  ];
  for (const [raw, ops, expected] of cases) {
    const declarations: Record<string, string | null> = {};
    for (const op of ops) if (op.kind === "inline-style") declarations[op.name] = op.value;
    assert.equal(interiorInlineStyleOf(raw, ops), expected, `inline: ${raw}`);
    assert.equal(applyStyleDeclarations(raw, declarations), expected, `serializer: ${raw}`);
    assert.equal(bridgeStyleAfter(raw, ops), expected, `bridge: ${raw}`);
  }
});

const repeatedStyle = (count: number): string => "padding-top:1px;".repeat(count) + "padding:0";

const elapsedOf = (run: (raw: string) => string, raw: string): number => {
  const startedAt = performance.now();
  run(raw);
  return performance.now() - startedAt;
};

const growthRatio = (run: (raw: string) => string, pairs = 8): number => {
  const short = repeatedStyle(20_000);
  const long = repeatedStyle(160_000);
  run(short);
  let shortMs = Number.POSITIVE_INFINITY;
  let longMs = Number.POSITIVE_INFINITY;
  for (let index = 0; index < pairs; index += 1) {
    shortMs = Math.min(shortMs, elapsedOf(run, short));
    longMs = Math.min(longMs, elapsedOf(run, long));
  }
  return longMs / Math.max(shortMs, 0.05);
};

test("the growth ratio still catches a merge that is not linear", () => {
  const quadratic = (raw: string): string => {
    const parts = raw.split(";");
    let seen = 0;
    for (let outer = 0; outer < parts.length; outer += 200) for (const part of parts) seen += part.length;
    return String(seen);
  };
  assert.ok(growthRatio(quadratic, 3) >= 20);
});

test("the bridge, the domain merge and the serializer agree on style attribute presence", () => {
  const cases: [string, string, InteriorPatchOp[], Record<string, string | null>, string, boolean][] = [
    [
      "no attribute",
      "<div><p>Hi</p></div>",
      [inlineStyleOp("gap", null)],
      { gap: null },
      "<div><p>Hi</p></div>",
      false,
    ],
    [
      "empty attribute",
      '<div><p style="">Hi</p></div>',
      [inlineStyleOp("gap", null)],
      { gap: null },
      '<div><p style="">Hi</p></div>',
      true,
    ],
    [
      "one declaration removed",
      '<div><p style="color: red">Hi</p></div>',
      [inlineStyleOp("color", null)],
      { color: null },
      "<div><p>Hi</p></div>",
      false,
    ],
    [
      "nothing changed",
      '<div><p style="color: red">Hi</p></div>',
      [inlineStyleOp("color", "red")],
      { color: "red" },
      '<div><p style="color: red">Hi</p></div>',
      true,
    ],
  ];
  for (const [name, source, ops, declarations, expectedHtml, present] of cases) {
    const raw = /style="([^"]*)"/.exec(source)?.[1] ?? "";
    const expectedStyle = /style="([^"]*)"/.exec(expectedHtml)?.[1] ?? "";
    assert.equal(interiorInlineStyleOf(raw, ops), expectedStyle, `${name}: domain merge`);
    assert.equal(applyStyleDeclarations(raw, declarations), expectedStyle, `${name}: serializer merge`);
    assert.equal(
      serializeArtboardLive(source, [{ kind: "style", path: "0/0", declarations }]).html,
      expectedHtml,
      `${name}: serializer attributes`,
    );
    const frame = createFakeFrame({
      tag: "html",
      children: [
        { tag: "body", children: [{ tag: "p", ...(source.includes('style="') ? { attrs: { style: raw } } : {}) }] },
      ],
    });
    runBridge(interiorBridgeBody({ nonce: "nonce-style-presence" }), frame);
    frame.send({
      channel: INTERIOR_CHANNEL,
      version: INTERIOR_VERSION,
      nonce: "nonce-style-presence",
      type: "artboard:snapshot",
      requestId: "snap-style-presence",
    });
    const snapshot = (frame.posted.at(-1) as { snapshot: { digest: string } }).snapshot;
    frame.send({
      channel: INTERIOR_CHANNEL,
      version: INTERIOR_VERSION,
      nonce: "nonce-style-presence",
      type: "artboard:patch",
      requestId: "patch-style-presence",
      nodeId: "0/0/0",
      digest: snapshot.digest,
      ops,
    });
    const element = frame.root.children[0]?.children[0];
    assert.equal(element?.attributes.has("style"), present, `${name}: bridge attribute presence`);
    assert.equal(interiorInlineStyleOf(raw, ops), expectedStyle, `${name}: bridge agrees`);
  }
});

test("the serializer style merge scales linearly with repeated declarations", () => {
  const ratio = growthRatio((raw) => applyStyleDeclarations(raw, { "padding-top": "10px" }));
  assert.ok(ratio < 20, `serializer growth ratio ${ratio.toFixed(1)}`);
});

test("the inline style merge scales linearly with repeated declarations", () => {
  const ratio = growthRatio((raw) => interiorInlineStyleOf(raw, [inlineStyleOp("padding-top", "10px")]));
  assert.ok(ratio < 20, `inline growth ratio ${ratio.toFixed(1)}`);
});

test("the bridge style merge scales linearly with repeated declarations", () => {
  const ratio = growthRatio((raw) => bridgeStyleAfter(raw, [inlineStyleOp("padding-top", "10px")]));
  assert.ok(ratio < 20, `bridge growth ratio ${ratio.toFixed(1)}`);
});

test("a one megabyte inline style stays editable in the three style merges", () => {
  const raw = repeatedStyle(62_500);
  assert.ok(raw.length >= 1_000_000);
  const ops = [inlineStyleOp("padding-top", "10px")];
  const expected = "padding:0; padding-top: 10px";
  const runs: [string, () => string][] = [
    ["serializer", () => applyStyleDeclarations(raw, { "padding-top": "10px" })],
    ["inline", () => interiorInlineStyleOf(raw, ops)],
    ["bridge", () => bridgeStyleAfter(raw, ops)],
  ];
  for (const [name, run] of runs) {
    const startedAt = performance.now();
    assert.equal(run(), expected, name);
    const elapsed = performance.now() - startedAt;
    assert.ok(elapsed < 5_000, `${name} took ${elapsed}ms for ${raw.length} bytes`);
  }
});

test("a long run of spaces inside one value stays fast in the three style merges", () => {
  const raw = "color: a" + " ".repeat(200_000) + "b";
  const ops = [inlineStyleOp("color", "red")];
  const runs: [string, () => string][] = [
    ["serializer", () => applyStyleDeclarations(raw, { color: "red" })],
    ["inline", () => interiorInlineStyleOf(raw, ops)],
    ["bridge", () => bridgeStyleAfter(raw, ops)],
  ];
  for (const [name, run] of runs) {
    const startedAt = performance.now();
    assert.equal(run(), "color: red", name);
    const elapsed = performance.now() - startedAt;
    assert.ok(elapsed < 1_000, `${name} took ${elapsed}ms`);
  }
});
