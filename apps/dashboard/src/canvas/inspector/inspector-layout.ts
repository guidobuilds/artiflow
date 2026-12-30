import {
  INTERIOR_TEXT_LIMIT,
  interiorPathOf,
  type InteriorFailure,
  type InteriorNode,
  type InteriorSnapshot,
} from "@artiflow/domain/interior-protocol";
import { frameHtmlOf, type SceneAnyFrame, type SceneCanvasNode, type SceneNode } from "@artiflow/domain/scene";

import type { CanvasAccess } from "../canvas-access.ts";

export const INSPECTOR_LAYOUT_CODES = [
  "A1",
  "N1",
  "N2",
  "N3",
  "N3a",
  "N4",
  "N5",
  "N6",
  "N7",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "H7",
  "H8",
] as const;

export type InspectorLayoutCode = (typeof INSPECTOR_LAYOUT_CODES)[number];

export const INSPECTOR_STATES = [
  "old-version",
  "read-only",
  "locked",
  "unavailable",
  "nothing",
  "loading",
  "ready",
] as const;

export type InspectorState = (typeof INSPECTOR_STATES)[number];

export const INSPECTOR_SECTIONS = [
  "content",
  "image",
  "typography",
  "size",
  "position",
  "layout",
  "padding",
  "appearance",
  "stroke",
  "arrange",
  "export",
  "annotation",
  "summary",
  "explanation",
  "actions",
  "technical",
] as const;

export type InspectorSectionId = (typeof INSPECTOR_SECTIONS)[number];

export const INSPECTOR_ACTIONS = ["copy-link", "play", "order", "delete"] as const;

export type InspectorActionId = (typeof INSPECTOR_ACTIONS)[number];

export type InspectorUnavailableReason = InteriorFailure | "timeout" | "limit" | "deleted";

export const INSPECTOR_UNAVAILABLE_MESSAGES: Record<InspectorUnavailableReason, string> = {
  timeout: "Reading this element timed out.",
  limit: "This element is over the size limit.",
  "too-large": "This element is over the size limit.",
  deleted: "This element no longer exists",
  unsupported: "This element does not support reading its properties.",
  "out-of-frame": "This element is outside the artboard frame.",
  stale: "This artboard changed while the element was being read.",
  "missing-node": "This element could not be found in the artboard.",
  "invalid-edit": "This element could not be read safely.",
};

export const inspectorUnavailableMessageOf = (reason: InspectorUnavailableReason): string =>
  INSPECTOR_UNAVAILABLE_MESSAGES[reason];

export const inspectorUnavailableReasonOf = (
  failure: InteriorFailure | "timeout" | null,
): InspectorUnavailableReason => (failure === null ? "deleted" : failure);

export type InspectorLoadStatus =
  | { readonly status: "ready" }
  | { readonly status: "loading" }
  | { readonly status: "unavailable"; readonly reason: InspectorUnavailableReason };

export type InspectorSelection =
  | { readonly kind: "none" }
  | { readonly kind: "artboard"; readonly frame: SceneAnyFrame }
  | { readonly kind: "nodes"; readonly nodes: readonly SceneCanvasNode[] }
  | { readonly kind: "element"; readonly snapshot: InteriorSnapshot | null; readonly nodeId: string | null };

export type InspectorLayoutInput = {
  readonly selection: InspectorSelection;
  readonly access: CanvasAccess;
  readonly oldVersion: boolean;
  readonly locked: boolean;
  readonly load: InspectorLoadStatus;
};

export type InspectorLayout = {
  readonly layout: InspectorLayoutCode | null;
  readonly state: InspectorState;
  readonly sections: readonly InspectorSectionId[];
};

const INLINE_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "del",
  "dfn",
  "em",
  "i",
  "ins",
  "kbd",
  "label",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "wbr",
]);

const GRAPHIC_TAGS = new Set(["img", "picture", "svg", "canvas", "video", "iframe", "object", "embed"]);

const FORM_TAGS = new Set(["input", "select", "textarea", "progress", "meter"]);

const ARTBOARD_TAGS = new Set(["html", "head", "body"]);

export const hasOwnTextOf = (node: Pick<InteriorNode, "text" | "children">): boolean => {
  const own = node.text.replace(/\s+/g, "");
  if (own === "" || node.children.length === 0) return false;
  if (!node.children.every((child) => INLINE_TAGS.has(child.tag.toLowerCase()))) return false;
  if (node.text.length >= INTERIOR_TEXT_LIMIT) return true;
  const childrenText = node.children
    .map((child) => child.text)
    .join(" ")
    .replace(/\s+/g, "");
  return own.length > childrenText.length;
};

const isFlexDisplay = (display: string): boolean => display === "flex" || display === "inline-flex";

const isGridDisplay = (display: string): boolean => display === "grid" || display === "inline-grid";

const displayOf = (node: InteriorNode): string => (node.styles.display ?? "").trim().toLowerCase();

export type LocatedHtmlNode = {
  readonly node: InteriorNode;
  readonly ancestors: readonly InteriorNode[];
};

const locateInterior = (snapshot: InteriorSnapshot | null, nodeId: string | null): LocatedHtmlNode | null => {
  if (snapshot === null || nodeId === null) return null;
  const path = interiorPathOf(nodeId);
  if (path !== null) {
    let current: InteriorNode | null = snapshot.root;
    const ancestors: InteriorNode[] = [];
    for (const index of path) {
      if (current === null) return null;
      ancestors.push(current);
      current = current.children[index] ?? null;
    }
    if (current !== null && current.id === nodeId) return { node: current, ancestors };
  }
  const walk = (node: InteriorNode, ancestors: readonly InteriorNode[]): LocatedHtmlNode | null => {
    if (node.id === nodeId) return { node, ancestors };
    for (const child of node.children) {
      const found = walk(child, [...ancestors, node]);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(snapshot.root, []);
};

export const htmlNodeAt = (snapshot: InteriorSnapshot | null, nodeId: string | null): LocatedHtmlNode | null =>
  locateInterior(snapshot, nodeId);

export const htmlLayoutAt = (located: LocatedHtmlNode | null): InspectorLayoutCode | null => {
  if (located === null) return null;
  const { node, ancestors } = located;
  const tag = node.tag.toLowerCase();
  const ancestorTags = ancestors.map((entry) => entry.tag.toLowerCase());
  if (ARTBOARD_TAGS.has(tag) || ancestorTags.includes("head")) return "A1";
  if (ancestorTags.includes("svg")) return "H7";
  if (GRAPHIC_TAGS.has(tag)) return "H6";
  if (FORM_TAGS.has(tag)) return "H8";
  if (hasOwnTextOf(node)) return "H5";
  if (node.children.length === 0 && node.text.trim() !== "") return "H4";
  const display = displayOf(node);
  if (isFlexDisplay(display)) return "H2";
  if (isGridDisplay(display)) return "H3";
  return "H1";
};

export const htmlLayoutOf = (snapshot: InteriorSnapshot | null, nodeId: string | null): InspectorLayoutCode | null =>
  htmlLayoutAt(htmlNodeAt(snapshot, nodeId));

const ACTIONS_BY_LAYOUT: Partial<Record<InspectorLayoutCode, readonly InspectorActionId[]>> = {
  A1: ["copy-link", "play"],
  N2: ["order", "delete"],
  N3: ["delete"],
  N3a: ["delete"],
  N4: ["order", "delete"],
  N5: ["delete"],
  N6: ["order", "delete"],
  N7: ["order", "delete"],
};

export const inspectorActionsOf = (
  layout: InspectorLayoutCode,
  state: InspectorState = "ready",
): readonly InspectorActionId[] => {
  const actions = ACTIONS_BY_LAYOUT[layout] ?? [];
  if (state !== "read-only" && state !== "old-version") return actions;
  return actions.filter((action) => action !== "order" && action !== "delete");
};

const nodeSectionsOf = (type: SceneNode["type"]): readonly InspectorSectionId[] => {
  if (type === "rect") return ["appearance"];
  if (type === "text") return ["typography"];
  if (type === "image") return ["image"];
  return ["stroke"];
};

const baseSectionsOf = (
  layout: InspectorLayoutCode,
  facts: { readonly nodeType?: SceneNode["type"]; readonly flex?: boolean },
): InspectorSectionId[] => {
  switch (layout) {
    case "A1":
      return ["size", "arrange", "export"];
    case "N1":
      return ["size", "arrange"];
    case "N2":
      return ["position", "appearance"];
    case "N3":
      return ["content", "typography", "position"];
    case "N3a":
      return ["content", "typography", "annotation", "position"];
    case "N4":
      return ["image", "position"];
    case "N5":
      return ["stroke", "position"];
    case "N6":
      return [...nodeSectionsOf(facts.nodeType ?? "rect")];
    case "N7":
      return ["summary"];
    case "H1":
    case "H8":
      return ["size", "padding", "appearance", "export", "technical"];
    case "H2":
    case "H3":
      return ["size", "layout", "padding", "appearance", "export", "technical"];
    case "H4":
    case "H5":
      return [
        "content",
        "typography",
        "size",
        ...(facts.flex === true ? (["layout"] as const) : []),
        "padding",
        "appearance",
        "export",
        "technical",
      ];
    case "H6":
      return ["size", "appearance", "export", "technical"];
    case "H7":
      return ["size", "explanation", "technical"];
  }
};

const withActions = (
  sections: InspectorSectionId[],
  layout: InspectorLayoutCode,
  state: InspectorState,
): InspectorSectionId[] => {
  if (inspectorActionsOf(layout, state).length === 0) return sections;
  const technical = sections.indexOf("technical");
  if (technical === -1) return [...sections, "actions"];
  return [...sections.slice(0, technical), "actions", ...sections.slice(technical)];
};

const layoutFactsOf = (
  selection: InspectorSelection,
): { readonly layout: InspectorLayoutCode | null; readonly nodeType?: SceneNode["type"]; readonly flex?: boolean } => {
  if (selection.kind === "none") return { layout: null };
  if (selection.kind === "artboard") {
    return { layout: frameHtmlOf(selection.frame) !== null ? "A1" : "N1" };
  }
  if (selection.kind === "element") {
    const located = htmlNodeAt(selection.snapshot, selection.nodeId);
    const layout = htmlLayoutAt(located);
    const flex =
      layout === "H4" || layout === "H5" ? located !== null && isFlexDisplay(displayOf(located.node)) : false;
    return { layout, flex };
  }
  const nodes = selection.nodes;
  if (nodes.length === 1) {
    const node = nodes[0] as SceneCanvasNode;
    if (node.type === "text") {
      const annotation = (node as { readonly annotation?: { readonly kind?: string } }).annotation;
      const layout = annotation?.kind === "note" || annotation?.kind === "title" ? "N3a" : "N3";
      return { layout, nodeType: node.type };
    }
    if (node.type === "rect") return { layout: "N2", nodeType: node.type };
    if (node.type === "image") return { layout: "N4", nodeType: node.type };
    return { layout: "N5", nodeType: node.type };
  }
  const first = nodes[0] as SceneCanvasNode;
  const same = nodes.every((node) => node.type === first.type);
  return { layout: same ? "N6" : "N7", nodeType: first.type };
};

const PADDING_PROPERTIES = new Set(["padding-top", "padding-right", "padding-bottom", "padding-left"]);

export const htmlRefusalRowOf = (
  layout: InspectorLayoutCode,
  sections: readonly InspectorSectionId[],
  property: string,
  textLength: number,
): boolean => {
  const has = (section: InspectorSectionId): boolean => sections.includes(section);
  if (property === "width" || property === "height") return layout !== "H7" && has("size");
  if (property === "text") return layout === "H4" && textLength < INTERIOR_TEXT_LIMIT && has("content");
  if (property === "font-size" || property === "font-weight" || property === "color" || property === "text-align")
    return has("typography");
  if (property === "direction" || property === "align" || property === "justify")
    return has("layout") && layout !== "H3";
  if (property === "gap") return has("layout");
  if (PADDING_PROPERTIES.has(property)) return has("padding");
  if (
    property === "fill" ||
    property === "opacity" ||
    property === "border" ||
    property === "radius" ||
    property === "shadow"
  )
    return has("appearance");
  return false;
};

export const inspectorLayoutOf = (input: InspectorLayoutInput): InspectorLayout => {
  const selection = input.selection;
  const load = input.load;
  const readOnly = input.access !== "edit";
  const state: InspectorState = input.oldVersion
    ? "old-version"
    : readOnly
      ? "read-only"
      : input.locked
        ? "locked"
        : load.status === "unavailable"
          ? "unavailable"
          : selection.kind === "none" || (selection.kind === "nodes" && selection.nodes.length === 0)
            ? "nothing"
            : load.status === "loading"
              ? "loading"
              : "ready";
  if (state === "nothing") return { layout: null, state, sections: [] };
  if (selection.kind === "element" && (load.status === "loading" || load.status === "unavailable")) {
    return { layout: null, state, sections: [] };
  }
  const facts = layoutFactsOf(selection);
  if (facts.layout === null) return { layout: null, state, sections: [] };
  const sections = baseSectionsOf(facts.layout, facts);
  const kept = state === "read-only" ? sections.filter((section) => section !== "arrange") : sections;
  return {
    layout: facts.layout,
    state,
    sections: withActions(kept, facts.layout, state),
  };
};
