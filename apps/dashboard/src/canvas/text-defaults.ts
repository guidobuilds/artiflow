import type { SceneAnnotation, SceneNode, TextAlign } from "@artiflow/domain/scene";

export type TextNodeDefaults = {
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly color: string;
  readonly align: TextAlign;
};

export const TEXT_NODE_FONT_SIZE = 16;
export const TEXT_NODE_FONT_WEIGHT = 400;
export const TEXT_NODE_COLOR = "#111111";
export const TEXT_NODE_ALIGN: TextAlign = "left";
export const NOTE_FONT_SIZE = 14;
export const NOTE_COLOR = "#1f2937";

export const annotationKindOf = (node: Pick<SceneNode, "type">): SceneAnnotation["kind"] | null => {
  if (node.type !== "text") return null;
  const annotation = (node as { readonly annotation?: SceneAnnotation }).annotation;
  return annotation?.kind ?? null;
};

export const textNodeDefaultsOf = (node: Pick<SceneNode, "type">): TextNodeDefaults => {
  if (annotationKindOf(node) === "note") {
    return {
      fontSize: NOTE_FONT_SIZE,
      fontWeight: TEXT_NODE_FONT_WEIGHT,
      color: NOTE_COLOR,
      align: TEXT_NODE_ALIGN,
    };
  }
  return {
    fontSize: TEXT_NODE_FONT_SIZE,
    fontWeight: TEXT_NODE_FONT_WEIGHT,
    color: TEXT_NODE_COLOR,
    align: TEXT_NODE_ALIGN,
  };
};

export const textNodeStyleOf = (
  node: Extract<SceneNode, { type: "text" }>,
): TextNodeDefaults & { readonly style: NonNullable<typeof node.style> } => {
  const defaults = textNodeDefaultsOf(node);
  const style = node.style ?? {};
  return {
    ...defaults,
    style,
    fontSize: style.fontSize ?? defaults.fontSize,
    fontWeight: style.fontWeight ?? defaults.fontWeight,
    color: style.color ?? defaults.color,
    align: style.align ?? defaults.align,
  };
};

export const textNodeStyleUnsetOf = (node: Extract<SceneNode, { type: "text" }>): boolean => {
  const style = node.style;
  if (style === undefined) return true;
  return (
    style.fontSize === undefined &&
    style.fontWeight === undefined &&
    style.color === undefined &&
    style.align === undefined
  );
};
