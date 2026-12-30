import assert from "node:assert/strict";
import { test } from "node:test";

import {
  interiorBorderChange,
  interiorBorderOf,
  interiorColorOf,
  interiorColorText,
  interiorFillChange,
  interiorFillOf,
  interiorLayoutChange,
  interiorLayoutOf,
  interiorOpacityChange,
  interiorOpacityOf,
  interiorPaddingChange,
  interiorPaddingOf,
  interiorRadiusChange,
  interiorRadiusOf,
  interiorResetChange,
  interiorShadowChange,
  interiorShadowOf,
  interiorSizeChange,
  interiorSizeOriginOf,
  interiorTextStyleChange,
  interiorTextStyleOf,
  type InteriorColor,
  type InteriorValueSource,
} from "../packages/domain/src/html/interior-values.ts";
import {
  interiorInlineStyleOf,
  interiorPatchFailureOf,
  type InteriorPatchOp,
} from "../packages/domain/src/html/interior-edit.ts";

const source = (styles: Record<string, string> = {}, inline = "", devicePixelRatio?: number): InteriorValueSource => ({
  styles,
  inline,
  ...(devicePixelRatio === undefined ? {} : { devicePixelRatio }),
});

const red: InteriorColor = { hex: "#ff0000", alpha: 100 };
const black: InteriorColor = { hex: "#000000", alpha: 100 };
const halfBlack: InteriorColor = { hex: "#000000", alpha: 50 };

const patchIsValid = (ops: readonly InteriorPatchOp[]): boolean =>
  interiorPatchFailureOf({
    nodeId: "0/1",
    digest: "0123456789abcdef",
    ops,
  }) === null;

test("a color is parsed from hex, rgb and rgba with comma and space syntax", () => {
  assert.deepEqual(interiorColorOf("#abc"), { hex: "#aabbcc", alpha: 100 });
  assert.deepEqual(interiorColorOf("#abcd"), { hex: "#aabbcc", alpha: 87 });
  assert.deepEqual(interiorColorOf("#FF8800"), { hex: "#ff8800", alpha: 100 });
  assert.deepEqual(interiorColorOf("#11223380"), { hex: "#112233", alpha: 50 });
  assert.deepEqual(interiorColorOf("transparent"), { hex: "#000000", alpha: 0 });
  assert.deepEqual(interiorColorOf("rgb(255, 128, 0)"), { hex: "#ff8000", alpha: 100 });
  assert.deepEqual(interiorColorOf("rgba(10, 20, 30, 0.5)"), { hex: "#0a141e", alpha: 50 });
  assert.deepEqual(interiorColorOf("rgb(1 2 3)"), { hex: "#010203", alpha: 100 });
  assert.deepEqual(interiorColorOf("rgb(255 0 0 / 25%)"), { hex: "#ff0000", alpha: 25 });
  assert.deepEqual(interiorColorOf("rgb(0 0 255 / .5)"), { hex: "#0000ff", alpha: 50 });
  assert.deepEqual(interiorColorOf("rgba(10, 20, 30, 0)"), { hex: "#0a141e", alpha: 0 });
  for (const raw of [
    "red",
    "hsl(0, 0%, 0%)",
    "#12",
    "#12345",
    "rgb(256, 0, 0)",
    "rgb(-1, 0, 0)",
    "rgba(0, 0, 0, 1.5)",
    "rgba(0, 0, 0, 120%)",
    "rgb(1, 2)",
    "rgb(1, 2, 3 / 50%)",
    "rgb(1 2 3 4)",
    "color(srgb 1 0 0)",
    "",
  ])
    assert.equal(interiorColorOf(raw), null, raw);
});

test("a color becomes hex text with alpha only when it is not fully opaque", () => {
  assert.equal(interiorColorText(red), "#ff0000");
  assert.equal(interiorColorText({ hex: "#aabbcc", alpha: 100 }), "#aabbcc");
  assert.equal(interiorColorText({ hex: "#aabbcc", alpha: 50 }), "#aabbcc80");
  assert.equal(interiorColorText({ hex: "#aabbcc", alpha: 0 }), "#aabbcc00");
  assert.equal(interiorColorText({ hex: "#aabbcc", alpha: 1 }), "#aabbcc03");
});

test("fill reads a color, a gradient, a background image or none with its origin", () => {
  const solid = interiorFillOf(
    source({ "background-color": "#ff0000", "background-image": "none" }, "background-color: #ff0000"),
  );
  assert.deepEqual(solid, { state: "value", value: red, origin: "override" });
  const authored = interiorFillOf(
    source({ "background-color": "#ff0000", "background-image": "none" }, "background: #ff0000"),
  );
  assert.deepEqual(authored, { state: "value", value: red, origin: "authored" });
  assert.deepEqual(interiorFillOf(source({ "background-color": "#ff0000" })), {
    state: "value",
    value: red,
    origin: "artboard",
  });
  assert.deepEqual(interiorFillOf(source({ "background-image": "linear-gradient(red, blue)" })), {
    state: "unsupported",
    label: "Gradient",
    origin: "artboard",
  });
  assert.deepEqual(interiorFillOf(source({ "background-image": 'url("a.png")' })), {
    state: "unsupported",
    label: "Background image",
    origin: "artboard",
  });
  assert.deepEqual(interiorFillOf(source({ "background-color": "rgba(0, 0, 0, 0)" })), {
    state: "none",
    origin: "artboard",
  });
  assert.deepEqual(interiorFillOf(source({ "background-color": "transparent" })), {
    state: "none",
    origin: "artboard",
  });
  const bad = "color(srgb 1 0 0) and more words that push this past forty characters";
  assert.deepEqual(interiorFillOf(source({ "background-color": bad })), {
    state: "unsupported",
    label: bad.slice(0, 40),
    origin: "artboard",
  });
});

test("border reads computed tokens, splits parentheses and reports painted sides", () => {
  const uniform = interiorBorderOf(
    source(
      {
        "border-width": "2px",
        "border-style": "solid",
        "border-color": "rgb(255, 0, 0)",
      },
      "border-width: 2px; border-style: solid; border-color: rgb(255, 0, 0)",
    ),
  );
  assert.deepEqual(uniform, {
    state: "value",
    value: { width: 2, style: "solid", color: red, sides: ["top", "right", "bottom", "left"] },
    origin: "override",
  });
  const twoSides = interiorBorderOf(
    source({
      "border-width": "2px 0px 2px 0px",
      "border-style": "solid none solid none",
      "border-color": "rgba(10, 20, 30, 0.5)",
    }),
  );
  assert.deepEqual(twoSides, {
    state: "value",
    value: { width: 2, style: "solid", color: { hex: "#0a141e", alpha: 50 }, sides: ["top", "bottom"] },
    origin: "artboard",
  });
  assert.deepEqual(
    interiorBorderOf(
      source(
        {
          "border-width": "2px",
          "border-style": "solid",
          "border-color": "rgb(255, 0, 0)",
        },
        "border: 2px solid red",
      ),
    ),
    {
      state: "value",
      value: { width: 2, style: "solid", color: red, sides: ["top", "right", "bottom", "left"] },
      origin: "authored",
    },
  );
  assert.deepEqual(
    interiorBorderOf(
      source({ "border-width": "2px 3px 2px 3px", "border-style": "solid", "border-color": "rgb(0, 0, 0)" }),
    ),
    { state: "unsupported", label: "Differs by side", origin: "artboard" },
  );
  assert.deepEqual(
    interiorBorderOf(
      source({
        "border-width": "2px",
        "border-style": "solid",
        "border-color": "rgb(0, 0, 0) rgb(255, 0, 0) rgb(0, 0, 0) rgb(255, 0, 0)",
      }),
    ),
    { state: "unsupported", label: "Differs by side", origin: "artboard" },
  );
  assert.deepEqual(
    interiorBorderOf(source({ "border-width": "0px", "border-style": "solid", "border-color": "rgb(0, 0, 0)" })),
    { state: "none", origin: "artboard" },
  );
  assert.deepEqual(
    interiorBorderOf(source({ "border-width": "2px", "border-style": "solid", "border-color": "rgba(0, 0, 0, 0)" })),
    { state: "none", origin: "artboard" },
  );
  assert.deepEqual(
    interiorBorderOf(source({ "border-width": "2px", "border-style": "groove", "border-color": "rgb(0, 0, 0)" })),
    { state: "unsupported", label: "groove", origin: "artboard" },
  );
  assert.deepEqual(
    interiorBorderOf(
      source({
        "border-width": "2px 0px 2px 0px",
        "border-style": "solid groove solid groove",
        "border-color": "rgb(255, 0, 0)",
      }),
    ),
    {
      state: "value",
      value: { width: 2, style: "solid", color: red, sides: ["top", "bottom"] },
      origin: "artboard",
    },
  );
  assert.deepEqual(
    interiorBorderOf(
      source({
        "border-width": "2px 0px 2px 0px",
        "border-style": "solid inset solid inset",
        "border-color": "rgb(255, 0, 0)",
      }),
    ),
    {
      state: "value",
      value: { width: 2, style: "solid", color: red, sides: ["top", "bottom"] },
      origin: "artboard",
    },
  );
  assert.deepEqual(
    interiorBorderOf(source({ "border-width": "2px", "border-style": "hidden", "border-color": "rgb(0, 0, 0)" })),
    { state: "none", origin: "artboard" },
  );
});

test("border width resolves device-pixel rounding and reads inline overrides as written", () => {
  const blackStyle = { "border-style": "solid", "border-color": "rgb(0, 0, 0)" };
  const rounded = interiorBorderOf(source({ "border-width": "2.77778px", ...blackStyle }, "", 1.8));
  assert.equal(rounded.state, "value");
  assert.equal(rounded.state === "value" ? rounded.value.width : null, 3);
  assert.deepEqual(
    interiorBorderChange(source({}, "", 1.8), {
      width: rounded.state === "value" ? rounded.value.width : 0,
      style: "dashed",
      color: { hex: "#000000", alpha: 100 },
      sides: ["top", "right", "bottom", "left"],
    }),
    [
      { kind: "inline-style", name: "border-width", value: "3px" },
      { kind: "inline-style", name: "border-style", value: "dashed" },
      { kind: "inline-style", name: "border-color", value: "#000000" },
    ],
  );
  const half = interiorBorderOf(source({ "border-width": "1.33333px", ...blackStyle }, "", 1.5));
  assert.equal(half.state === "value" ? half.value.width : null, 1.5);
  const plain = interiorBorderOf(source({ "border-width": "2.34567px", ...blackStyle }, "", 1.8));
  assert.equal(plain.state === "value" ? plain.value.width : null, 2.35);
  const written = interiorBorderOf(
    source({ "border-width": "2.77778px", ...blackStyle }, "border-width: 2.77778px", 1.8),
  );
  assert.equal(written.state === "value" ? written.value.width : null, 2.77778);
  const authored = interiorBorderOf(source({ "border-width": "2.77778px", ...blackStyle }, "border-width: 3px", 1.8));
  assert.equal(authored.state === "value" ? authored.value.width : null, 3);
});

test("radius reads one to four corners and refuses percent or elliptical values", () => {
  assert.deepEqual(interiorRadiusOf(source({ "border-radius": "8px" }, "border-radius: 8px")), {
    state: "value",
    value: { topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 },
    origin: "override",
  });
  assert.deepEqual(interiorRadiusOf(source({ "border-radius": "4px 8px 12px 16px" })), {
    state: "value",
    value: { topLeft: 4, topRight: 8, bottomRight: 12, bottomLeft: 16 },
    origin: "artboard",
  });
  assert.deepEqual(interiorRadiusOf(source({ "border-radius": "4px 8px" })), {
    state: "value",
    value: { topLeft: 4, topRight: 8, bottomRight: 4, bottomLeft: 8 },
    origin: "artboard",
  });
  assert.deepEqual(interiorRadiusOf(source({})), {
    state: "value",
    value: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 },
    origin: "artboard",
  });
  assert.deepEqual(interiorRadiusOf(source({ "border-radius": "50%" })), {
    state: "unsupported",
    label: "50%",
    origin: "artboard",
  });
  assert.deepEqual(interiorRadiusOf(source({ "border-radius": "8px / 16px" })), {
    state: "unsupported",
    label: "8px / 16px",
    origin: "artboard",
  });
  assert.equal(interiorRadiusOf(source({ "border-radius": "8px" }, "border-top-left-radius: 2px")).origin, "override");
});

test("shadow reads computed and authored order and refuses what it cannot edit", () => {
  assert.deepEqual(
    interiorShadowOf(source({ "box-shadow": "rgb(0, 0, 0) 0px 4px 12px 0px" }, "box-shadow: 0px 4px 12px #000000")),
    { state: "value", value: { color: black, x: 0, y: 4, blur: 12 }, origin: "override" },
  );
  assert.deepEqual(interiorShadowOf(source({ "box-shadow": "0px 4px 12px #000000" })), {
    state: "value",
    value: { color: black, x: 0, y: 4, blur: 12 },
    origin: "artboard",
  });
  assert.deepEqual(interiorShadowOf(source({ "box-shadow": "rgba(0, 0, 0, 0.5) -2px 4px 0px 0px" })), {
    state: "value",
    value: { color: halfBlack, x: -2, y: 4, blur: 0 },
    origin: "artboard",
  });
  assert.deepEqual(interiorShadowOf(source({ "box-shadow": "none" })), { state: "none", origin: "artboard" });
  assert.deepEqual(interiorShadowOf(source({})), {
    state: "unsupported",
    label: "Not available",
    origin: "artboard",
  });
  assert.deepEqual(interiorShadowOf(source({}, "box-shadow: none")), { state: "none", origin: "override" });
  assert.deepEqual(
    interiorShadowOf(source({ "box-shadow": "rgb(0, 0, 0) 0px 1px 2px 0px, rgb(0, 0, 0) 0px 3px 4px 0px" })),
    { state: "unsupported", label: "2 shadows", origin: "artboard" },
  );
  assert.deepEqual(interiorShadowOf(source({ "box-shadow": "inset 0px 1px 2px #000000" })), {
    state: "unsupported",
    label: "Inset shadow",
    origin: "artboard",
  });
  assert.deepEqual(interiorShadowOf(source({ "box-shadow": "0px 4px 12px 2px #000000" })), {
    state: "unsupported",
    label: "Shadow with spread",
    origin: "artboard",
  });
});

test("opacity reads an integer percent with a default of one hundred", () => {
  assert.deepEqual(interiorOpacityOf(source({ opacity: "0.5" }, "opacity: 0.5")), {
    state: "value",
    value: 50,
    origin: "override",
  });
  assert.deepEqual(interiorOpacityOf(source({ opacity: "1" })), {
    state: "value",
    value: 100,
    origin: "artboard",
  });
  assert.deepEqual(interiorOpacityOf(source({ opacity: "0" })), {
    state: "value",
    value: 0,
    origin: "artboard",
  });
  assert.deepEqual(interiorOpacityOf(source({})), { state: "value", value: 100, origin: "artboard" });
  assert.equal(interiorOpacityOf(source({ opacity: "0.5" }, "all: initial")).origin, "authored");
});

test("text style reads size, weight, color and align with normalized keywords", () => {
  const style = interiorTextStyleOf(
    source(
      { "font-size": "16px", "font-weight": "700", color: "rgb(17, 34, 51)", "text-align": "start" },
      "font-size: 16px; font-weight: 700; color: #112233; text-align: left",
    ),
  );
  assert.deepEqual(style.size, { state: "value", value: 16, origin: "override" });
  assert.deepEqual(style.weight, { state: "value", value: "700", origin: "override" });
  assert.deepEqual(style.color, {
    state: "value",
    value: { hex: "#112233", alpha: 100 },
    origin: "override",
  });
  assert.deepEqual(style.align, { state: "value", value: "left", origin: "override" });
  assert.deepEqual(interiorTextStyleOf(source({ "font-weight": "normal" })).weight, {
    state: "value",
    value: "400",
    origin: "artboard",
  });
  assert.deepEqual(interiorTextStyleOf(source({ "font-weight": "bold" })).weight, {
    state: "value",
    value: "700",
    origin: "artboard",
  });
  assert.deepEqual(interiorTextStyleOf(source({ "text-align": "end" })).align, {
    state: "value",
    value: "right",
    origin: "artboard",
  });
  assert.deepEqual(interiorTextStyleOf(source({ "text-align": "match-parent" })).align, {
    state: "unsupported",
    label: "match-parent",
    origin: "artboard",
  });
  const fromFont = interiorTextStyleOf(
    source(
      { "font-size": "16px", "font-weight": "700", color: "rgb(0, 0, 0)", "text-align": "center" },
      "font: 16px sans-serif",
    ),
  );
  assert.equal(fromFont.size.origin, "authored");
  assert.equal(fromFont.weight.origin, "authored");
  assert.equal(fromFont.color.origin, "artboard");
  assert.equal(fromFont.align.origin, "artboard");
});

test("layout reads display, direction, gap, alignment, justification and grid tracks", () => {
  const flex = interiorLayoutOf(
    source(
      {
        display: "flex",
        "flex-direction": "column",
        "row-gap": "8px",
        "column-gap": "8px",
        "align-items": "center",
        "justify-content": "space-between",
      },
      "display: flex; flex-direction: column; gap: 8px; align-items: center; justify-content: space-between",
    ),
  );
  assert.equal(flex.display, "flex");
  assert.deepEqual(flex.direction, { state: "value", value: "column", origin: "override" });
  assert.deepEqual(flex.gap, { state: "value", value: 8, origin: "override" });
  assert.deepEqual(flex.align, { state: "value", value: "center", origin: "override" });
  assert.deepEqual(flex.justify, { state: "value", value: "space-between", origin: "override" });
  assert.equal(flex.columns, null);
  assert.equal(flex.rows, null);
  const grid = interiorLayoutOf(
    source({
      display: "grid",
      "flex-direction": "row",
      "row-gap": "normal",
      "column-gap": "normal",
      "align-items": "stretch",
      "justify-content": "start",
      "grid-template-columns": "100px minmax(0, 1fr) 100px",
      "grid-template-rows": "[row] 50px [end]",
    }),
  );
  assert.equal(grid.display, "grid");
  assert.deepEqual(grid.gap, { state: "value", value: 0, origin: "artboard" });
  assert.equal(grid.columns, 3);
  assert.equal(grid.rows, 1);
  assert.deepEqual(interiorLayoutOf(source({ "row-gap": "8px", "column-gap": "12px" })).gap, {
    state: "unsupported",
    label: "Differs by axis",
    origin: "artboard",
  });
  assert.deepEqual(interiorLayoutOf(source({ display: "block" })).display, "other");
  const fromFlexFlow = interiorLayoutOf(source({ display: "flex", "flex-direction": "row" }, "flex-flow: row wrap"));
  assert.equal(fromFlexFlow.direction.origin, "authored");
});

test("padding reads four integer pixel values with origins", () => {
  const padding = interiorPaddingOf(
    source(
      { "padding-top": "4px", "padding-right": "8px", "padding-bottom": "12px", "padding-left": "16px" },
      "padding: 4px 8px 12px 16px",
    ),
  );
  assert.deepEqual(padding.top, { state: "value", value: 4, origin: "authored" });
  assert.deepEqual(padding.right, { state: "value", value: 8, origin: "authored" });
  assert.deepEqual(padding.bottom, { state: "value", value: 12, origin: "authored" });
  assert.deepEqual(padding.left, { state: "value", value: 16, origin: "authored" });
  assert.deepEqual(interiorPaddingOf(source({ "padding-top": "4px" }, "padding-top: 4px")).top, {
    state: "value",
    value: 4,
    origin: "override",
  });
  assert.deepEqual(interiorPaddingOf(source({})).top, { state: "value", value: 0, origin: "artboard" });
  assert.deepEqual(interiorPaddingOf(source({ "padding-top": "10%" })).top, {
    state: "unsupported",
    label: "10%",
    origin: "artboard",
  });
});

test("size origin names the inline override, authored shorthand or artboard", () => {
  assert.equal(interiorSizeOriginOf(source({}, "width: 200px"), "width"), "override");
  assert.equal(interiorSizeOriginOf(source({}, "height: 40px"), "height"), "override");
  assert.equal(interiorSizeOriginOf(source({}, "all: initial"), "width"), "authored");
  assert.equal(interiorSizeOriginOf(source({}, "height: 40px"), "width"), "artboard");
  assert.equal(interiorSizeOriginOf(source({ width: "200px" }), "width"), "artboard");
});

test("every change writes only its property declarations and passes the patch validator", () => {
  assert.deepEqual(interiorFillChange(red), [{ kind: "inline-style", name: "background-color", value: "#ff0000" }]);
  assert.deepEqual(interiorFillChange({ hex: "#ff0000", alpha: 50 }), [
    { kind: "inline-style", name: "background-color", value: "#ff000080" },
  ]);
  assert.deepEqual(interiorOpacityChange(50), [{ kind: "inline-style", name: "opacity", value: "0.5" }]);
  assert.deepEqual(interiorOpacityChange(100), [{ kind: "inline-style", name: "opacity", value: "1" }]);
  assert.deepEqual(interiorOpacityChange(0), [{ kind: "inline-style", name: "opacity", value: "0" }]);
  assert.deepEqual(interiorShadowChange({ color: black, x: 0, y: 4, blur: 12 }), [
    { kind: "inline-style", name: "box-shadow", value: "0px 4px 12px #000000" },
  ]);
  assert.deepEqual(interiorShadowChange({ color: halfBlack, x: -2, y: 4, blur: 0 }), [
    { kind: "inline-style", name: "box-shadow", value: "-2px 4px 0px #00000080" },
  ]);
  assert.deepEqual(interiorTextStyleChange("size", 20), [{ kind: "inline-style", name: "font-size", value: "20px" }]);
  assert.deepEqual(interiorTextStyleChange("weight", "700"), [
    { kind: "inline-style", name: "font-weight", value: "700" },
  ]);
  assert.deepEqual(interiorTextStyleChange("color", { hex: "#112233", alpha: 100 }), [
    { kind: "inline-style", name: "color", value: "#112233" },
  ]);
  assert.deepEqual(interiorTextStyleChange("align", "center"), [
    { kind: "inline-style", name: "text-align", value: "center" },
  ]);
  assert.deepEqual(interiorLayoutChange("direction", "column"), [
    { kind: "inline-style", name: "flex-direction", value: "column" },
  ]);
  assert.deepEqual(interiorLayoutChange("gap", 12), [{ kind: "inline-style", name: "gap", value: "12px" }]);
  assert.deepEqual(interiorLayoutChange("align", "center"), [
    { kind: "inline-style", name: "align-items", value: "center" },
  ]);
  assert.deepEqual(interiorLayoutChange("justify", "space-between"), [
    { kind: "inline-style", name: "justify-content", value: "space-between" },
  ]);
  assert.deepEqual(interiorPaddingChange("top", 8), [{ kind: "inline-style", name: "padding-top", value: "8px" }]);
  assert.deepEqual(interiorPaddingChange("left", 0), [{ kind: "inline-style", name: "padding-left", value: "0px" }]);
  assert.deepEqual(interiorSizeChange("width", 320), [{ kind: "inline-style", name: "width", value: "320px" }]);
  assert.deepEqual(interiorSizeChange("height", 100), [{ kind: "inline-style", name: "height", value: "100px" }]);
  for (const ops of [
    interiorFillChange(red),
    interiorOpacityChange(50),
    interiorShadowChange({ color: black, x: 0, y: 4, blur: 12 }),
    interiorTextStyleChange("size", 20),
    interiorTextStyleChange("weight", "700"),
    interiorTextStyleChange("color", { hex: "#112233", alpha: 100 }),
    interiorTextStyleChange("align", "center"),
    interiorLayoutChange("direction", "column"),
    interiorLayoutChange("gap", 12),
    interiorLayoutChange("align", "center"),
    interiorLayoutChange("justify", "space-between"),
    interiorPaddingChange("top", 8),
    interiorSizeChange("width", 320),
  ])
    assert.equal(patchIsValid(ops), true);
});

test("radius and border changes write shorthands and clear conflicting inline longhands", () => {
  const uniformSource = source({}, "border-top-left-radius: 2px; border-bottom-right-radius: 4px");
  const uniform = interiorRadiusChange(uniformSource, {
    topLeft: 8,
    topRight: 8,
    bottomRight: 8,
    bottomLeft: 8,
  });
  assert.deepEqual(uniform, [
    { kind: "inline-style", name: "border-radius", value: "8px" },
    { kind: "inline-style", name: "border-top-left-radius", value: null },
    { kind: "inline-style", name: "border-bottom-right-radius", value: null },
  ]);
  assert.equal(patchIsValid(uniform), true);
  const corners = interiorRadiusChange(source(), {
    topLeft: 4,
    topRight: 8,
    bottomRight: 12,
    bottomLeft: 16,
  });
  assert.deepEqual(corners, [{ kind: "inline-style", name: "border-radius", value: "4px 8px 12px 16px" }]);
  assert.equal(patchIsValid(corners), true);
  const borderSource = source({}, "border-top-width: 1px; border-left-color: #000000");
  const uniformBorder = interiorBorderChange(borderSource, {
    width: 2,
    style: "solid",
    color: { hex: "#112233", alpha: 100 },
    sides: ["top", "right", "bottom", "left"],
  });
  assert.deepEqual(uniformBorder, [
    { kind: "inline-style", name: "border-width", value: "2px" },
    { kind: "inline-style", name: "border-style", value: "solid" },
    { kind: "inline-style", name: "border-color", value: "#112233" },
    { kind: "inline-style", name: "border-top-width", value: null },
    { kind: "inline-style", name: "border-left-color", value: null },
  ]);
  assert.equal(patchIsValid(uniformBorder), true);
  const sideBorder = interiorBorderChange(source({}, "border-top-style: dotted; border-right-width: 3px"), {
    width: 2,
    style: "solid",
    color: red,
    sides: ["top", "bottom"],
  });
  assert.deepEqual(sideBorder, [
    { kind: "inline-style", name: "border-width", value: "2px 0px 2px 0px" },
    { kind: "inline-style", name: "border-style", value: "solid none solid none" },
    { kind: "inline-style", name: "border-color", value: "#ff0000" },
    { kind: "inline-style", name: "border-top-style", value: null },
    { kind: "inline-style", name: "border-right-width", value: null },
  ]);
  assert.equal(patchIsValid(sideBorder), true);
});

test("reset removes only override declarations and does nothing for authored or artboard values", () => {
  const reset = (inline: string, property: string): readonly InteriorPatchOp[] =>
    interiorResetChange(source({}, inline), property as never);
  const names = (ops: readonly InteriorPatchOp[]): (string | null)[] =>
    ops.map((op) => (op.kind === "inline-style" ? `${op.name}:${op.value}` : `text:${op.value}`));
  assert.deepEqual(names(reset("background-color: #ff0000", "fill")), ["background-color:null"]);
  assert.deepEqual(names(reset("background: #ff0000", "fill")), []);
  assert.deepEqual(names(reset("opacity: 0.5", "opacity")), ["opacity:null"]);
  assert.deepEqual(names(reset("border-radius: 8px; border-top-left-radius: 2px", "radius")), [
    "border-radius:null",
    "border-top-left-radius:null",
  ]);
  assert.deepEqual(names(reset("border: 1px solid red", "border")), []);
  assert.deepEqual(names(reset("border-width: 2px; border-top-style: solid", "border")), [
    "border-width:null",
    "border-top-style:null",
  ]);
  assert.deepEqual(names(reset("box-shadow: 0 1px 2px #000000", "shadow")), ["box-shadow:null"]);
  assert.deepEqual(names(reset("font-size: 12px", "font-size")), ["font-size:null"]);
  assert.deepEqual(names(reset("font: 12px sans-serif", "font-size")), []);
  assert.deepEqual(names(reset("font-weight: 700", "font-weight")), ["font-weight:null"]);
  assert.deepEqual(names(reset("color: #112233", "color")), ["color:null"]);
  assert.deepEqual(names(reset("text-align: center", "text-align")), ["text-align:null"]);
  assert.deepEqual(names(reset("flex-direction: row", "flex-direction")), ["flex-direction:null"]);
  assert.deepEqual(names(reset("flex-flow: row wrap", "flex-direction")), []);
  assert.deepEqual(names(reset("gap: 8px", "gap")), ["gap:null"]);
  assert.deepEqual(names(reset("align-items: center", "align-items")), ["align-items:null"]);
  assert.deepEqual(names(reset("justify-content: center", "justify-content")), ["justify-content:null"]);
  assert.deepEqual(names(reset("padding: 8px", "padding-top")), []);
  assert.deepEqual(names(reset("padding-top: 4px", "padding-top")), ["padding-top:null"]);
  assert.deepEqual(names(reset("width: 200px", "width")), ["width:null"]);
  assert.deepEqual(names(reset("height: 40px", "height")), ["height:null"]);
  assert.deepEqual(names(reset("all: initial", "width")), []);
  const both = "text-align: center; align-items: center";
  assert.deepEqual(names(reset(both, "text-align")), ["text-align:null"]);
  assert.deepEqual(names(reset(both, "align-items")), ["align-items:null"]);
  for (const synonym of [
    "align",
    "layout-align",
    "size",
    "weight",
    "direction",
    "justify",
    "background-color",
    "border-radius",
    "box-shadow",
  ])
    assert.deepEqual(names(reset(both, synonym)), [], synonym);
  for (const ops of [
    reset("background-color: #ff0000; opacity: 0.5", "fill"),
    reset("border-radius: 8px; border-top-left-radius: 2px", "radius"),
    reset("border-width: 2px; border-top-style: solid", "border"),
    reset("box-shadow: 0 1px 2px #000000", "shadow"),
    reset("font-size: 12px; font-weight: 700; color: #112233; text-align: center", "font-size"),
    reset("padding-top: 4px", "padding-top"),
    reset("width: 200px", "width"),
  ])
    assert.equal(patchIsValid(ops), true);
});

test("change and reset names have no aliases or case folding", () => {
  assert.deepEqual(interiorTextStyleChange("font-size" as never, 20), []);
  assert.deepEqual(interiorLayoutChange("flex-direction" as never, "row"), []);
  assert.deepEqual(interiorPaddingChange("padding-top" as never, 4), []);
  assert.deepEqual(interiorSizeChange("WIDTH" as never, 10), []);
  assert.deepEqual(interiorResetChange(source({}, "font-size: 12px"), "size" as never), []);
});

test("a moved longhand lands after its shorthand when the inline style is rebuilt", () => {
  const moved = interiorInlineStyleOf("border-top-width: 1px; border: 2px solid red", [
    { kind: "inline-style", name: "border-top-width", value: "2px" },
  ]);
  assert.equal(moved.trim(), "border: 2px solid red; border-top-width: 2px");
  const earlier = interiorInlineStyleOf("background: red", [
    { kind: "inline-style", name: "background-color", value: "#00ff00" },
  ]);
  assert.equal(earlier.trim(), "background: red; background-color: #00ff00");
  const kept = interiorInlineStyleOf("border: 2px solid red; border-top-width: 1px", [
    { kind: "inline-style", name: "border-top-width", value: "2px" },
  ]);
  assert.equal(kept, "border: 2px solid red; border-top-width: 2px");
});
