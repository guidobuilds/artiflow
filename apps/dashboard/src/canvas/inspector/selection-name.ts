import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import { frameHtmlOf, type Scene, type SceneCanvasNode, type SceneFrame, type SceneNode } from "@artiflow/domain/scene";

import { interiorLayerLabelOf } from "../interior-layer-name.ts";
import type { InteriorSelection } from "../interior-selection.ts";
import { locateNode } from "../scene-api.ts";
import { htmlLayoutOf, htmlNodeAt, type LocatedHtmlNode } from "./inspector-layout.ts";

export const SELECTION_EXCERPT_LENGTH = 40;

const ELEMENT_WORD = "Element";
const VECTOR_PART_WORD = "Vector part";

const WORDS = {
  artboard: "Artboard",
  rectangle: "Rectangle",
  note: "Note",
  title: "Title",
  stroke: "Stroke",
  frame: "Frame",
  image: "Image",
  text: "Text",
} as const;

export type SelectionName = {
  readonly title: string;
  readonly type: string;
  readonly container: string;
  readonly label: string;
};

export type SelectionNameInput = {
  readonly scene: Scene;
  readonly frames: readonly SceneFrame[];
  readonly notes: readonly SceneCanvasNode[];
  readonly selected: readonly string[];
  readonly element: InteriorSelection | null;
  readonly artboardSelected: string | null;
  readonly snapshot: InteriorSnapshot | null;
  readonly artboardName: string | null;
  readonly pageName: string;
};

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

const labelOf = (word: string, name: string | null): string => (name === null ? word : `${word} “${name}”`);

export const selectionExcerptOf = (text: string): string => {
  const collapsed = collapse(text);
  if (collapsed.length <= SELECTION_EXCERPT_LENGTH) return collapsed;
  return `${collapsed.slice(0, SELECTION_EXCERPT_LENGTH - 1)}…`;
};

const artboardPlaceOf = (artboardName: string | null | undefined): string => {
  const trimmed = typeof artboardName === "string" ? artboardName.trim() : "";
  return trimmed === "" ? "Canvas" : trimmed;
};

const targetPlaceOf = (artboardName: string | null | undefined): string => {
  const trimmed = typeof artboardName === "string" ? artboardName.trim() : "";
  return trimmed === "" ? "artboard" : trimmed;
};

const svgAncestorOf = (located: LocatedHtmlNode | null): InteriorNode | null => {
  if (located === null) return null;
  for (let index = located.ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = located.ancestors[index] as InteriorNode;
    if (ancestor.tag.toLowerCase() === "svg") return ancestor;
  }
  return null;
};

const elementContainerOf = (snapshot: InteriorSnapshot | null, nodeId: string, artboardName: string | null): string => {
  const svg = svgAncestorOf(htmlNodeAt(snapshot, nodeId));
  if (svg !== null) {
    const svgLabel = interiorLayerLabelOf(snapshot, svg.id, artboardName ?? undefined);
    return `Part of ${svgLabel === null ? ELEMENT_WORD : svgLabel.text}`;
  }
  return artboardPlaceOf(artboardName);
};

const fallbackWordOf = (snapshot: InteriorSnapshot | null, nodeId: string): string =>
  htmlLayoutOf(snapshot, nodeId) === "H7" ? VECTOR_PART_WORD : ELEMENT_WORD;

const elementNameOf = (
  snapshot: InteriorSnapshot | null,
  element: InteriorSelection,
  artboardName: string | null,
): SelectionName => {
  const label = interiorLayerLabelOf(snapshot, element.hit.id, artboardName ?? undefined);
  const container = elementContainerOf(snapshot, element.hit.id, artboardName);
  if (label === null) {
    const word = fallbackWordOf(snapshot, element.hit.id);
    return { title: word, type: word, container, label: word };
  }
  return {
    title: label.name ?? label.word,
    type: label.word,
    container,
    label: label.text,
  };
};

export const elementTargetNameOf = (
  snapshot: InteriorSnapshot | null,
  nodeId: string,
  artboardName?: string | null,
): string => {
  const label = interiorLayerLabelOf(snapshot, nodeId, artboardName ?? undefined);
  const name = label === null ? fallbackWordOf(snapshot, nodeId) : label.text;
  return `${name} in ${targetPlaceOf(artboardName)}`;
};

type NativeCategory = {
  readonly id: string;
  readonly singular: string;
  readonly plural: string;
  readonly word: string;
};

const nativeCategoryOf = (node: SceneNode): NativeCategory => {
  if (node.type === "rect") return { id: "rect", singular: "rectangle", plural: "rectangles", word: WORDS.rectangle };
  if (node.type === "image") return { id: "image", singular: "image", plural: "images", word: WORDS.image };
  if (node.type === "path") return { id: "path", singular: "stroke", plural: "strokes", word: WORDS.stroke };
  const annotation = (node as { readonly annotation?: { readonly kind?: string } }).annotation;
  if (annotation?.kind === "note") return { id: "note", singular: "note", plural: "notes", word: WORDS.note };
  if (annotation?.kind === "title") return { id: "title", singular: "title", plural: "titles", word: WORDS.title };
  return { id: "text", singular: "text", plural: "text objects", word: WORDS.text };
};

const sceneNameOf = (node: SceneNode): string | null => {
  const named = (node as { readonly name?: unknown }).name;
  return typeof named === "string" && named.trim() !== "" ? named.trim() : null;
};

const singleNodeNameOf = (node: SceneNode): string | null => {
  if (node.type === "text") return selectionExcerptOf(node.text) || null;
  return sceneNameOf(node);
};

const singleNodeTitleOf = (node: SceneNode, category: NativeCategory): string =>
  singleNodeNameOf(node) ?? category.word;

const containerOfNode = (frame: SceneFrame | null): string => (frame === null ? "Canvas" : frame.name);

const containerOfNodes = (entries: readonly { readonly frame: SceneFrame | null }[]): string => {
  if (entries.length === 0) return "Canvas";
  const names = [...new Set(entries.map((entry) => containerOfNode(entry.frame)))];
  return names.length === 1 ? (names[0] as string) : "Several places";
};

export const selectionNameOf = (input: SelectionNameInput): SelectionName => {
  const { scene, frames, notes, selected } = input;

  if (selected.length > 0) {
    const shown = selected.flatMap((id) => {
      const located = locateNode(scene, id);
      if (located === null) return [];
      const owner = located.frame;
      const here =
        owner === null ? notes.some((entry) => entry.id === id) : frames.some((entry) => entry.id === owner.id);
      return here ? [{ node: located.node, frame: owner }] : [];
    });
    if (shown.length === 1) {
      const only = shown[0] as { readonly node: SceneNode; readonly frame: SceneFrame | null };
      const category = nativeCategoryOf(only.node);
      return {
        title: singleNodeTitleOf(only.node, category),
        type: category.word,
        container: containerOfNode(only.frame),
        label: labelOf(category.word, singleNodeNameOf(only.node)),
      };
    }
    if (shown.length > 1) {
      const categories = shown.map((entry) => nativeCategoryOf(entry.node));
      const ids = new Set(categories.map((category) => category.id));
      const container = containerOfNodes(shown);
      if (ids.size === 1) {
        const category = categories[0] as NativeCategory;
        const title = `${shown.length} ${category.plural}`;
        return {
          title,
          type: category.word,
          container,
          label: title,
        };
      }
      const counts = new Map<string, { readonly category: NativeCategory; count: number }>();
      for (const category of categories) {
        const current = counts.get(category.id);
        if (current === undefined) counts.set(category.id, { category, count: 1 });
        else counts.set(category.id, { category: current.category, count: current.count + 1 });
      }
      const type = [...counts.values()]
        .map(({ category, count }) => `${count} ${count === 1 ? category.singular : category.plural}`)
        .join(" · ");
      const title = `${shown.length} objects`;
      return {
        title,
        type,
        container,
        label: title,
      };
    }
  }

  const element = input.element;
  if (element !== null) {
    const frame = frames.find((entry) => entry.id === element.frameId) ?? null;
    const artboardName = input.artboardName ?? frame?.name ?? null;
    return elementNameOf(input.snapshot, element, artboardName);
  }

  const artboard = frames.find((entry) => entry.id === input.artboardSelected);
  if (artboard !== undefined) {
    return {
      title: artboard.name,
      type: frameHtmlOf(artboard) !== null ? WORDS.artboard : WORDS.frame,
      container: input.pageName,
      label: artboard.name,
    };
  }

  return { title: "Properties", type: "Properties", container: input.pageName, label: "Properties" };
};
