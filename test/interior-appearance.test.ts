import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTERIOR_APPEARANCE_DEFAULT,
  INTERIOR_APPEARANCE_LIMITS,
  INTERIOR_APPEARANCE_PATTERNS,
  INTERIOR_APPEARANCE_RULES,
  interiorAppearanceBridgeBody,
  interiorAppearanceBridgeScript,
  interiorAppearanceOf,
  interiorAppearancePatchOf,
  interiorAppearanceReplyIsValid,
  interiorAppearanceValueIsValid,
  interiorInlineDeclarationsOf,
  interiorStylePatchIsValid,
  type InteriorAppearance,
} from "../packages/domain/src/bridge/interior-appearance.ts";

const nonce = "nonce-appearance";
const body = interiorAppearanceBridgeBody({ nonce });

const appearance = (overrides: Partial<InteriorAppearance> = {}): InteriorAppearance => ({
  ...INTERIOR_APPEARANCE_DEFAULT,
  ...overrides,
});

const propertiesOf = (): string[] => INTERIOR_APPEARANCE_RULES.map((rule) => rule.property);

test("the appearance whitelist covers fill, opacity, radius, border and one shadow", () => {
  const properties = propertiesOf();
  for (const property of [
    "background-color",
    "opacity",
    "border-radius",
    "border-top-left-radius",
    "border-bottom-right-radius",
    "border-width",
    "border-style",
    "border-color",
    "border-top-width",
    "border-right-style",
    "border-bottom-color",
    "border-left-width",
    "box-shadow",
  ]) {
    assert.ok(properties.includes(property), `${property} is writable`);
  }
  assert.equal(new Set(properties).size, properties.length, "no property is listed twice");
  assert.ok(properties.length <= INTERIOR_APPEARANCE_LIMITS.maxDeclarations, "a full patch fits the declaration limit");
  assert.equal(properties.includes("font-size"), false, "the whitelist is not a general style editor");
});

test("colour values are hex only and None removes the fill declaration", () => {
  assert.equal(interiorAppearanceValueIsValid("background-color", "#0f172a"), true);
  assert.equal(interiorAppearanceValueIsValid("background-color", "#0f1"), true);
  assert.equal(interiorAppearanceValueIsValid("background-color", "#0f172a80"), true);
  assert.equal(interiorAppearanceValueIsValid("background-color", "red"), false);
  assert.equal(interiorAppearanceValueIsValid("background-color", "rgba(0, 0, 0, 0.5)"), false);
  assert.equal(interiorAppearanceValueIsValid("background-color", "#0f172a; color: red"), false);
  assert.equal(interiorAppearanceValueIsValid("background-color", "#0F172A"), false);
  assert.equal(
    interiorAppearancePatchOf(appearance({ fill: "#0f172a" }))["background-color"],
    "#0f172a",
    "a picked colour is written as written",
  );
  assert.equal(
    interiorAppearancePatchOf(appearance({ fill: null }))["background-color"],
    null,
    "None clears the declaration instead of writing transparent",
  );
});

test("opacity maps a percentage to the zero to one property", () => {
  assert.equal(interiorAppearancePatchOf(appearance({ opacity: 42 })).opacity, "0.42");
  assert.equal(interiorAppearancePatchOf(appearance({ opacity: 0 })).opacity, "0");
  assert.equal(
    interiorAppearancePatchOf(appearance({ opacity: 100 })).opacity,
    null,
    "a full opacity is the property default, so it is not written",
  );
  assert.equal(interiorAppearancePatchOf(appearance({ opacity: null })).opacity, null);
  assert.equal(interiorAppearanceValueIsValid("opacity", "0.42"), true);
  assert.equal(interiorAppearanceValueIsValid("opacity", "1"), true);
  assert.equal(interiorAppearanceValueIsValid("opacity", "42"), false);
});

test("radius writes one uniform value or the four corners", () => {
  const uniform = interiorAppearancePatchOf(
    appearance({ radius: { uniform: true, topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 } }),
  );
  assert.equal(uniform["border-radius"], "8px");
  assert.equal(uniform["border-top-left-radius"], null);
  assert.equal(uniform["border-bottom-right-radius"], null);

  const perCorner = interiorAppearancePatchOf(
    appearance({ radius: { uniform: false, topLeft: 4, topRight: 0, bottomRight: 12, bottomLeft: 2 } }),
  );
  assert.equal(perCorner["border-radius"], null, "the shorthand is cleared so the corners win");
  assert.equal(perCorner["border-top-left-radius"], "4px");
  assert.equal(perCorner["border-top-right-radius"], "0px");
  assert.equal(perCorner["border-bottom-right-radius"], "12px");
  assert.equal(perCorner["border-bottom-left-radius"], "2px");
  assert.equal(interiorAppearanceValueIsValid("border-radius", "8px"), true);
  assert.equal(interiorAppearanceValueIsValid("border-radius", "8px 4px 8px 4px"), true);
  assert.equal(interiorAppearanceValueIsValid("border-radius", "8px 4px 8px 4px 2px"), false);
  assert.equal(interiorAppearanceValueIsValid("border-radius", "8"), false);
  assert.equal(interiorAppearanceValueIsValid("border-radius", "8em"), false);
});

test("border writes nothing, one box or the chosen sides", () => {
  const none = interiorAppearancePatchOf(appearance());
  assert.equal(none["border-width"], null);
  assert.equal(none["border-top-width"], null);

  const uniform = interiorAppearancePatchOf(
    appearance({
      border: {
        mode: "uniform",
        width: 2,
        style: "solid",
        color: "#111111",
        sides: ["top", "right", "bottom", "left"],
      },
    }),
  );
  assert.equal(uniform["border-width"], "2px");
  assert.equal(uniform["border-style"], "solid");
  assert.equal(uniform["border-color"], "#111111");
  assert.equal(uniform["border-left-width"], null, "the per-side family stays clear");

  const sides = interiorAppearancePatchOf(
    appearance({
      border: { mode: "sides", width: 1, style: "dashed", color: "#222222", sides: ["bottom", "left"] },
    }),
  );
  assert.equal(sides["border-width"], null, "the shorthand is cleared so the sides win");
  assert.equal(sides["border-bottom-width"], "1px");
  assert.equal(sides["border-bottom-style"], "dashed");
  assert.equal(sides["border-left-color"], "#222222");
  assert.equal(sides["border-top-width"], null);
  assert.equal(sides["border-right-style"], null);
  assert.equal(interiorAppearanceValueIsValid("border-style", "dotted"), true);
  assert.equal(interiorAppearanceValueIsValid("border-style", "groove"), false);
});

test("effects write a single box shadow in string form", () => {
  const shadow = interiorAppearancePatchOf(
    appearance({ shadow: { offsetX: 0, offsetY: 4, blur: 12, color: "#000000" } }),
  );
  assert.equal(shadow["box-shadow"], "0px 4px 12px #000000");
  assert.equal(interiorAppearanceValueIsValid("box-shadow", "0px 4px 12px #000000"), true);
  assert.equal(interiorAppearanceValueIsValid("box-shadow", "-2px -2px 6px #ffffff"), true);
  assert.equal(interiorAppearanceValueIsValid("box-shadow", "0px 4px 12px #000, 0 0 0 red"), false);
  assert.equal(interiorAppearanceValueIsValid("box-shadow", "0px 4px 12px rgb(0 0 0)"), false);
  assert.equal(
    interiorAppearancePatchOf(appearance({ shadow: null }))["box-shadow"],
    null,
    "the panel keeps at most one shadow, so clearing writes None",
  );
});

test("a patch is valid only when every declaration is whitelisted and inside the limits", () => {
  assert.equal(interiorStylePatchIsValid(interiorAppearancePatchOf(INTERIOR_APPEARANCE_DEFAULT)), true);
  assert.equal(interiorStylePatchIsValid({}), true, "an empty patch is a no-op");
  assert.equal(interiorStylePatchIsValid({ "font-size": "40px" }), false);
  assert.equal(interiorStylePatchIsValid({ "background-color": "url(javascript:alert(1))" }), false);
  assert.equal(interiorStylePatchIsValid({ "background-color": 12 }), false);
  assert.equal(interiorStylePatchIsValid({ "border-radius": `${"9".repeat(140)}px` }), false);
  assert.equal(interiorStylePatchIsValid(null), false);
  assert.equal(interiorStylePatchIsValid("fill"), false);
  const crowded: Record<string, string | null> = {};
  for (let index = 0; index <= INTERIOR_APPEARANCE_LIMITS.maxDeclarations; index += 1) {
    crowded[`border-${index}-width`] = null;
  }
  assert.equal(interiorStylePatchIsValid(crowded), false, "a patch cannot smuggle more declarations than the limit");
});

test("values outside the numeric limits never reach the patch", () => {
  const clamped = interiorAppearancePatchOf(
    appearance({
      radius: { uniform: true, topLeft: 99_999, topRight: 99_999, bottomRight: 99_999, bottomLeft: 99_999 },
      border: { mode: "uniform", width: -4, style: "solid", color: "#000000", sides: [] },
      shadow: { offsetX: 9_000, offsetY: 0, blur: -3, color: "red" },
      opacity: 340,
    }),
  );
  assert.equal(clamped["border-radius"], `${INTERIOR_APPEARANCE_LIMITS.maxLengthPx}px`);
  assert.equal(clamped["border-width"], null, "a negative width is not a border");
  assert.equal(clamped["box-shadow"], null, "a shadow without a hex colour is not written");
  assert.equal(clamped.opacity, null);
  assert.equal(interiorStylePatchIsValid(clamped), true);
});

test("appearance values read back from the inline attribute before the computed styles", () => {
  const written = appearance({
    fill: "#0f172a",
    opacity: 40,
    radius: { uniform: false, topLeft: 2, topRight: 4, bottomRight: 6, bottomLeft: 8 },
    border: { mode: "sides", width: 3, style: "solid", color: "#ff0000", sides: ["top", "left"] },
    shadow: { offsetX: 1, offsetY: 2, blur: 3, color: "#00ff00" },
  });
  const patch = interiorAppearancePatchOf(written);
  const inline = Object.entries(patch)
    .filter(([, value]) => value !== null)
    .map(([property, value]) => `${property}: ${value}`)
    .join("; ");
  assert.deepEqual(interiorAppearanceOf({ inline, styles: {} }), written);
  assert.deepEqual(
    interiorAppearanceOf({
      inline: "background-color: #0f172a",
      styles: { "background-color": "rgb(1, 2, 3)", opacity: "0.25", "border-radius": "5px" },
    }),
    appearance({
      fill: "#0f172a",
      opacity: 25,
      radius: { uniform: true, topLeft: 5, topRight: 5, bottomRight: 5, bottomLeft: 5 },
    }),
    "the inline value wins and the computed styles fill the rest",
  );
});

test("a declaration nobody can use is ignored instead of guessed", () => {
  assert.deepEqual(interiorInlineDeclarationsOf("padding: 4px; ; : 2px; color"), { padding: "4px" });
  assert.deepEqual(interiorAppearanceOf({ inline: "", styles: { "background-color": "rgb(0, 0, 0)" } }).fill, null);
  assert.deepEqual(interiorAppearanceOf({ inline: "opacity: 4" }).opacity, null);
  assert.deepEqual(interiorAppearanceOf({ inline: "box-shadow: 0 0 4px #000" }).shadow, null);
  assert.deepEqual(interiorAppearanceOf({ inline: "border-radius: 6px 6px 6px 6px" }).radius, {
    uniform: true,
    topLeft: 6,
    topRight: 6,
    bottomRight: 6,
    bottomLeft: 6,
  });
});

test("the frame body carries the whitelist, the patterns and the limits of the domain", () => {
  for (const property of propertiesOf()) assert.ok(body.includes(`"${property}"`), `${property} travels to the frame`);
  for (const pattern of Object.values(INTERIOR_APPEARANCE_PATTERNS)) {
    assert.ok(body.includes(JSON.stringify(pattern).slice(1, -1)), "every pattern travels verbatim");
  }
  for (const limit of Object.values(INTERIOR_APPEARANCE_LIMITS)) {
    assert.ok(body.includes(String(limit)), `the limit ${limit} travels`);
  }
  assert.match(body, /artboard:patch/);
  assert.match(body, /removeProperty/);
  assert.match(body, /setProperty/);
  assert.doesNotMatch(body, /innerHTML|outerHTML|document\.write|insertAdjacentHTML|eval\(/);
  assert.doesNotMatch(body, /setTimeout|setInterval|requestAnimationFrame/);
});

test("a patch reply is accepted only for a real node path and a bounded inline attribute", () => {
  assert.equal(
    interiorAppearanceReplyIsValid({
      type: "artboard:patch:result",
      requestId: "appearance:patch:1",
      id: "0/1/2",
      inline: "",
    }),
    true,
  );
  assert.equal(
    interiorAppearanceReplyIsValid({ type: "artboard:patch:result", requestId: "a", id: "1/2", inline: "" }),
    false,
  );
  assert.equal(
    interiorAppearanceReplyIsValid({
      type: "artboard:patch:result",
      requestId: "a",
      id: "0/1",
      inline: "x".repeat(4096),
    }),
    false,
  );
  assert.equal(interiorAppearanceReplyIsValid({ type: "artboard:ready", requestId: "a", id: "0", inline: "" }), false);
  assert.equal(interiorAppearanceReplyIsValid(null), false);
});

test("the appearance script is a second body on the same channel and never re-renders markup", () => {
  const script = interiorAppearanceBridgeScript({ nonce });
  assert.match(script, /^<script data-artiflow-appearance="artiflow-comments" data-nonce="nonce-appearance">/);
  assert.match(script, /<\/script>$/);
  assert.equal(script.includes("</script><img"), false);
  const hostile = interiorAppearanceBridgeScript({ nonce: "</script><img src=x onerror=alert(1)>" });
  assert.equal(hostile.includes("</script><img"), false);
  assert.match(hostile, /data-nonce="&lt;\/script&gt;/);
});

test("an inline colour the browser rewrote as rgb() reads back as the hex the editor set", () => {
  assert.equal(interiorAppearanceOf({ inline: "background-color: rgb(255, 255, 255);", styles: {} }).fill, "#ffffff");
  assert.equal(interiorAppearanceOf({ inline: "background-color: rgba(15, 23, 42, 0);", styles: {} }).fill, null);
  assert.equal(
    interiorAppearanceOf({
      inline: "border-width: 2px; border-style: solid; border-color: rgb(255, 0, 0);",
      styles: {},
    }).border.color,
    "#ff0000",
  );
  assert.equal(
    interiorAppearanceOf({ inline: "", styles: { "background-color": "rgb(15, 23, 42)" } }).fill,
    null,
    "a computed colour is still not guessed",
  );
});
