import type { InteriorPatchOp } from "@artiflow/domain/interior-edit";
import type { InteriorNode } from "@artiflow/domain/interior-protocol";
import {
  interiorBorderChange,
  interiorColorText,
  interiorFillChange,
  interiorLayoutChange,
  interiorOpacityChange,
  interiorPaddingChange,
  interiorRadiusChange,
  interiorResetChange,
  interiorShadowChange,
  interiorSizeChange,
  interiorTextStyleChange,
  type InteriorBorderValue,
  type InteriorColor,
  type InteriorLayoutName,
  type InteriorPaddingSide,
  type InteriorRadiusValue,
  type InteriorResetProperty,
  type InteriorShadowValue,
  type InteriorSizeName,
  type InteriorTextStyleName,
  type InteriorValueSource,
} from "@artiflow/domain/interior-values";

export type HtmlColorChange = InteriorColor | string | null;

export const HTML_DEFAULT_FILL: InteriorColor = { hex: "#ffffff", alpha: 100 };
export const HTML_DEFAULT_BORDER: InteriorBorderValue = {
  width: 1,
  style: "solid",
  color: { hex: "#111111", alpha: 100 },
  sides: ["top", "right", "bottom", "left"],
};
export const HTML_DEFAULT_SHADOW: InteriorShadowValue = {
  color: { hex: "#000000", alpha: 100 },
  x: 0,
  y: 4,
  blur: 12,
};
export const HTML_DEFAULT_RADIUS: InteriorRadiusValue = { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 };
export const HTML_DEFAULT_TEXT_SIZE = 16;
export const HTML_DEFAULT_TEXT_WEIGHT = "400";
export const HTML_DEFAULT_TEXT_COLOR: InteriorColor = { hex: "#000000", alpha: 100 };
export const HTML_DEFAULT_TEXT_ALIGN = "left";
export const HTML_DEFAULT_DIRECTION = "row";
export const HTML_DEFAULT_GAP = 0;
export const HTML_DEFAULT_LAYOUT_ALIGN = "flex-start";
export const HTML_DEFAULT_JUSTIFY = "flex-start";

export const htmlValueSourceOf = (node: InteriorNode, devicePixelRatio?: number): InteriorValueSource => ({
  styles: node.styles,
  inline: node.inline,
  ...(devicePixelRatio === undefined ? {} : { devicePixelRatio }),
});

export const htmlColorTextOf = (color: InteriorColor | null): string =>
  color === null ? "None" : interiorColorText(color);

export const htmlPxTextOf = (value: number): string => `${value}px`;

export const htmlOpacityTextOf = (value: number): string => `${value}%`;

export const htmlBorderTextOf = (border: InteriorBorderValue): string =>
  `${border.width}px ${border.style} ${interiorColorText(border.color)}`;

export const htmlRadiusTextOf = (radius: InteriorRadiusValue): string => {
  const values = [radius.topLeft, radius.topRight, radius.bottomRight, radius.bottomLeft];
  return values.every((value) => value === values[0]) ? `${radius.topLeft}px` : "Mixed";
};

export const htmlShadowTextOf = (shadow: InteriorShadowValue): string =>
  `${shadow.x}px ${shadow.y}px ${shadow.blur}px ${interiorColorText(shadow.color)}`;

export const htmlSizeOps = (name: InteriorSizeName, value: number | null): readonly InteriorPatchOp[] =>
  interiorSizeChange(name, value);

export const htmlLayoutOps = (name: InteriorLayoutName, value: string | number | null): readonly InteriorPatchOp[] =>
  interiorLayoutChange(name, value);

export const htmlPaddingOps = (side: InteriorPaddingSide, value: number | null): readonly InteriorPatchOp[] =>
  interiorPaddingChange(side, value);

export const htmlTextStyleOps = (
  name: InteriorTextStyleName,
  value: number | string | InteriorColor | null,
): readonly InteriorPatchOp[] => interiorTextStyleChange(name, value);

export const htmlFillOps = (color: HtmlColorChange): readonly InteriorPatchOp[] =>
  interiorFillChange(color as InteriorColor | null);

export const htmlBorderOps = (node: InteriorNode, border: InteriorBorderValue): readonly InteriorPatchOp[] =>
  interiorBorderChange(htmlValueSourceOf(node), border);

export const htmlRadiusOps = (node: InteriorNode, radius: InteriorRadiusValue): readonly InteriorPatchOp[] =>
  interiorRadiusChange(htmlValueSourceOf(node), radius);

export const htmlOpacityOps = (value: number): readonly InteriorPatchOp[] => interiorOpacityChange(value);

export const htmlShadowOps = (shadow: InteriorShadowValue | null): readonly InteriorPatchOp[] =>
  interiorShadowChange(shadow);

export const htmlResetOps = (node: InteriorNode, property: InteriorResetProperty): readonly InteriorPatchOp[] =>
  interiorResetChange(htmlValueSourceOf(node), property);

export type HtmlInspectorPatchCase = {
  readonly name: string;
  readonly ops: readonly InteriorPatchOp[];
};

export const htmlInspectorPatchesOf = (node: InteriorNode): readonly HtmlInspectorPatchCase[] => {
  const source = htmlValueSourceOf(node);
  const cases: HtmlInspectorPatchCase[] = [
    { name: "width", ops: htmlSizeOps("width", 320) },
    { name: "height", ops: htmlSizeOps("height", 120) },
    { name: "direction", ops: htmlLayoutOps("direction", "column") },
    { name: "gap", ops: htmlLayoutOps("gap", 12) },
    { name: "align", ops: htmlLayoutOps("align", "center") },
    { name: "justify", ops: htmlLayoutOps("justify", "space-between") },
    { name: "padding top", ops: htmlPaddingOps("top", 8) },
    { name: "padding right", ops: htmlPaddingOps("right", 16) },
    { name: "padding bottom", ops: htmlPaddingOps("bottom", 24) },
    { name: "padding left", ops: htmlPaddingOps("left", 4) },
    { name: "font size", ops: htmlTextStyleOps("size", 20) },
    { name: "font weight", ops: htmlTextStyleOps("weight", "700") },
    { name: "text color", ops: htmlTextStyleOps("color", { hex: "#112233", alpha: 100 }) },
    { name: "text align", ops: htmlTextStyleOps("align", "center") },
    { name: "fill", ops: htmlFillOps({ hex: "#ff0000", alpha: 100 }) },
    {
      name: "border",
      ops: htmlBorderOps(node, {
        width: 2,
        style: "solid",
        color: { hex: "#112233", alpha: 100 },
        sides: ["top", "right", "bottom", "left"],
      }),
    },
    { name: "radius", ops: htmlRadiusOps(node, { topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 }) },
    { name: "radius corners", ops: htmlRadiusOps(node, { topLeft: 4, topRight: 8, bottomRight: 12, bottomLeft: 16 }) },
    { name: "opacity", ops: htmlOpacityOps(50) },
    {
      name: "shadow",
      ops: htmlShadowOps({
        color: { hex: "#000000", alpha: 100 },
        x: 0,
        y: 4,
        blur: 12,
      }),
    },
    { name: "content", ops: [{ kind: "text", value: "Edited text" }] },
  ];
  const resets: readonly InteriorResetProperty[] = [
    "fill",
    "opacity",
    "radius",
    "border",
    "shadow",
    "font-size",
    "font-weight",
    "color",
    "text-align",
    "flex-direction",
    "gap",
    "align-items",
    "justify-content",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "width",
    "height",
  ];
  for (const property of resets) {
    const ops = interiorResetChange(source, property);
    if (ops.length > 0) cases.push({ name: `reset ${property}`, ops });
  }
  return cases;
};
