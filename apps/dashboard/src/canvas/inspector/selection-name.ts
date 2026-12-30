import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import { frameHtmlOf, type Scene, type SceneCanvasNode, type SceneFrame, type SceneNode } from "@artiflow/domain/scene";

import type { InteriorSelection } from "../interior-selection.ts";
import { locateNode } from "../scene-api.ts";
import { htmlLayoutAt, htmlNodeAt, type InspectorLayoutCode, type LocatedHtmlNode } from "./inspector-layout.ts";

export const SELECTION_EXCERPT_LENGTH = 40;

const WORDS = {
  artboard: "Artboard",
  vectorPart: "Vector part",
  image: "Image",
  vectorGraphic: "Vector graphic",
  canvas: "Canvas",
  video: "Video",
  embed: "Embed",
  textField: "Text field",
  checkbox: "Checkbox",
  radioButton: "Radio button",
  emailField: "Email field",
  passwordField: "Password field",
  numberField: "Number field",
  searchField: "Search field",
  phoneField: "Phone field",
  urlField: "URL field",
  dateField: "Date field",
  timeField: "Time field",
  fileField: "File field",
  colorField: "Color field",
  slider: "Slider",
  hiddenField: "Hidden field",
  select: "Select",
  progress: "Progress",
  meter: "Meter",
  paragraph: "Paragraph",
  heading: "Heading",
  button: "Button",
  link: "Link",
  listItem: "List item",
  tableCell: "Table cell",
  text: "Text",
  flexContainer: "Flex container",
  gridContainer: "Grid container",
  table: "Table",
  list: "List",
  container: "Container",
  rectangle: "Rectangle",
  note: "Note",
  title: "Title",
  stroke: "Stroke",
  frame: "Frame",
} as const;

type WordKind = keyof typeof WORDS;

const INPUT_TYPE_KINDS: Readonly<Record<string, WordKind>> = {
  checkbox: "checkbox",
  radio: "radioButton",
  button: "button",
  submit: "button",
  reset: "button",
  image: "button",
  email: "emailField",
  password: "passwordField",
  number: "numberField",
  search: "searchField",
  tel: "phoneField",
  url: "urlField",
  date: "dateField",
  "datetime-local": "dateField",
  month: "dateField",
  week: "dateField",
  time: "timeField",
  file: "fileField",
  color: "colorField",
  range: "slider",
  hidden: "hiddenField",
};

const HIDDEN_TAGS = new Set(["head", "meta", "title", "link", "style", "script", "base"]);

const ARTBOARD_TAGS = new Set(["html", "head", "body"]);

const INLINE_TEXT_TAGS = new Set([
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

type InteriorNodeWithInputType = InteriorNode & { readonly inputType?: string };

export type SelectionName = {
  readonly title: string;
  readonly type: string;
  readonly container: string;
  readonly label: string;
};

export type HtmlSelectionName = {
  readonly type: WordKind;
  readonly name: string | null;
  readonly hidden: boolean;
  readonly word: string;
  readonly text: string;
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

const inputTypeOf = (node: InteriorNode): string | null => {
  const value = (node as InteriorNodeWithInputType).inputType;
  return typeof value === "string" && value.trim() !== "" ? value.trim().toLowerCase() : null;
};

const inputKindOf = (inputType: string | null): WordKind => {
  if (inputType === null) return "textField";
  return INPUT_TYPE_KINDS[inputType] ?? "textField";
};

const htmlKindOfElement = ({
  tag,
  ancestorTags,
  layout,
  inputType,
}: {
  readonly tag: string;
  readonly ancestorTags: readonly string[];
  readonly layout: InspectorLayoutCode | null;
  readonly inputType: string | null;
}): WordKind => {
  if (layout === "A1" || ARTBOARD_TAGS.has(tag)) return "artboard";
  if (ancestorTags.includes("svg")) return "vectorPart";
  if (tag === "img" || tag === "picture") return "image";
  if (tag === "svg") return "vectorGraphic";
  if (tag === "canvas") return "canvas";
  if (tag === "video") return "video";
  if (tag === "iframe" || tag === "object" || tag === "embed") return "embed";
  if (tag === "input") return inputKindOf(inputType);
  if (tag === "select") return "select";
  if (tag === "textarea") return "textField";
  if (tag === "progress") return "progress";
  if (tag === "meter") return "meter";
  if (tag === "button") return "button";
  if (tag === "a") return "link";
  if (layout === "H4" || layout === "H5") {
    if (tag === "p") return "paragraph";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "li") return "listItem";
    if (tag === "td" || tag === "th") return "tableCell";
    return "text";
  }
  if (layout === "H2") return "flexContainer";
  if (layout === "H3") return "gridContainer";
  if (layout === "H1" || layout === null) {
    if (tag === "table") return "table";
    if (tag === "ul" || tag === "ol") return "list";
    if (layout === "H1") return "container";
    if (tag === "p") return "paragraph";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "li") return "listItem";
    if (tag === "td" || tag === "th") return "tableCell";
    if (INLINE_TEXT_TAGS.has(tag)) return "text";
    return "container";
  }
  return "container";
};

const htmlNameOfLocated = (located: LocatedHtmlNode, artboardName: string | null): HtmlSelectionName => {
  const node = located.node;
  const tag = node.tag.toLowerCase();
  const ancestorTags = located.ancestors.map((entry) => entry.tag.toLowerCase());
  const layout = htmlLayoutAt(located);
  const inputType = tag === "input" ? inputTypeOf(node) : null;
  const kind = htmlKindOfElement({ tag, ancestorTags, layout, inputType });
  const word = WORDS[kind];
  const specialName = tag === "html" || tag === "body" ? artboardName : null;
  const excerpt = selectionExcerptOf(node.text);
  const name =
    specialName !== null && specialName.trim() !== ""
      ? specialName
      : tag === "html" || tag === "body"
        ? null
        : excerpt === ""
          ? null
          : excerpt;
  const display = (node.styles.display ?? "").trim().toLowerCase();
  const visibility = (node.styles.visibility ?? "").trim().toLowerCase();
  const hidden =
    kind === "hiddenField" ||
    HIDDEN_TAGS.has(tag) ||
    ancestorTags.some((entry) => HIDDEN_TAGS.has(entry)) ||
    display === "none" ||
    visibility === "hidden" ||
    visibility === "collapse";
  return {
    type: kind,
    name,
    hidden,
    word,
    text: kind === "artboard" ? (name ?? word) : labelOf(word, name),
  };
};

export const htmlSelectionNameOf = (
  snapshot: InteriorSnapshot | null,
  nodeId: string | null,
  artboardName?: string,
): HtmlSelectionName | null => {
  const located = htmlNodeAt(snapshot, nodeId);
  if (located === null) return null;
  return htmlNameOfLocated(located, artboardName ?? null);
};

export const elementTargetNameOf = (
  snapshot: InteriorSnapshot | null,
  nodeId: string,
  artboardName?: string | null,
  tag?: string | null,
): string => {
  const helper = htmlSelectionNameOf(snapshot, nodeId, artboardName ?? undefined);
  const fallback =
    tag !== null && tag !== undefined && tag.trim() !== ""
      ? WORDS[
          htmlKindOfElement({
            tag: tag.trim().toLowerCase(),
            ancestorTags: [],
            layout: null,
            inputType: null,
          })
        ]
      : "Element";
  const name = helper !== null ? helper.text : fallback;
  const place =
    artboardName !== null && artboardName !== undefined && artboardName.trim() !== "" ? artboardName : "artboard";
  return `${name} in ${place}`;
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

const ownTextOfNode = (node: InteriorNode): string => {
  let own = collapse(node.text);
  if (own === "") return "";
  for (const child of node.children) {
    const childText = collapse(child.text);
    if (childText === "") continue;
    const index = own.indexOf(childText);
    if (index !== -1) own = collapse(`${own.slice(0, index)} ${own.slice(index + childText.length)}`);
  }
  return own;
};

const elementContainerOf = (located: LocatedHtmlNode, artboardName: string | null): string => {
  const layout = htmlLayoutAt(located);
  const tag = located.node.tag.toLowerCase();
  const ancestorTags = located.ancestors.map((entry) => entry.tag.toLowerCase());
  const kind = htmlKindOfElement({
    tag,
    ancestorTags,
    layout,
    inputType: tag === "input" ? inputTypeOf(located.node) : null,
  });
  if (kind === "vectorPart") {
    for (let index = located.ancestors.length - 1; index >= 0; index -= 1) {
      const ancestor = located.ancestors[index] as InteriorNode;
      if (ancestor.tag.toLowerCase() !== "svg") continue;
      const svg = htmlNameOfLocated({ node: ancestor, ancestors: located.ancestors.slice(0, index) }, artboardName);
      return `Part of ${svg.name ?? svg.word}`;
    }
    return "Part of Vector graphic";
  }
  for (let index = located.ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = located.ancestors[index] as InteriorNode;
    const ancestorTag = ancestor.tag.toLowerCase();
    if (ARTBOARD_TAGS.has(ancestorTag)) continue;
    const own = ownTextOfNode(ancestor);
    if (own === "") continue;
    return selectionExcerptOf(own);
  }
  return artboardName ?? "Canvas";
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
    const located = htmlNodeAt(input.snapshot, element.hit.id);
    if (located !== null) {
      const helper = htmlNameOfLocated(located, artboardName);
      return {
        title: helper.name ?? helper.word,
        type: helper.word,
        container: elementContainerOf(located, artboardName),
        label: helper.text,
      };
    }
    const kind = htmlKindOfElement({
      tag: element.hit.tag.toLowerCase(),
      ancestorTags: [],
      layout: null,
      inputType: null,
    });
    const word = WORDS[kind];
    return {
      title: word,
      type: word,
      container: artboardName ?? "Canvas",
      label: word,
    };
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
