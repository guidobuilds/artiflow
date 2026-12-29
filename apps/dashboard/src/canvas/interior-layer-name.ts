import { interiorLayerNamesOf, type InteriorLayerName, type InteriorLayerType } from "@artiflow/domain/interior-names";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";

export const INTERIOR_TYPE_WORD: Readonly<Record<InteriorLayerType, string>> = {
  artboard: "Artboard",
  button: "Button",
  link: "Link",
  tab: "Tab",
  "menu-item": "Menu item",
  switch: "Switch",
  checkbox: "Checkbox",
  radio: "Radio button",
  navigation: "Navigation",
  dialog: "Dialog",
  list: "List",
  "list-item": "List item",
  table: "Table",
  heading: "Heading",
  image: "Image",
  icon: "Icon",
  video: "Video",
  drawing: "Drawing",
  "embedded-page": "Embedded page",
  "text-field": "Text field",
  "password-field": "Password field",
  "text-area": "Text area",
  select: "Select",
  header: "Header",
  footer: "Footer",
  main: "Main",
  form: "Form",
  grid: "Grid",
  row: "Row",
  column: "Column",
  text: "Text",
  shape: "Shape",
  group: "Group",
};

export type InteriorLayerLabel = InteriorLayerName & {
  readonly word: string;
  readonly text: string;
};

const namesCache = new WeakMap<InteriorSnapshot, ReadonlyMap<string, InteriorLayerName>>();

const namesOf = (snapshot: InteriorSnapshot): ReadonlyMap<string, InteriorLayerName> => {
  const known = namesCache.get(snapshot);
  if (known !== undefined) return known;
  const computed = interiorLayerNamesOf(snapshot.root);
  namesCache.set(snapshot, computed);
  return computed;
};

const wordOf = (entry: InteriorLayerName): string => {
  const base = INTERIOR_TYPE_WORD[entry.type];
  return entry.hidden ? `Hidden ${base.toLowerCase()}` : base;
};

export function interiorLayerLabelOf(
  snapshot: InteriorSnapshot | null,
  nodeId: string | null,
  artboardName?: string,
): InteriorLayerLabel | null {
  if (snapshot === null || nodeId === null) return null;
  const entry = namesOf(snapshot).get(nodeId);
  if (entry === undefined) return null;
  if (entry.type === "artboard") {
    const trimmed = artboardName === undefined ? "" : artboardName.trim();
    const name = trimmed === "" ? null : trimmed;
    return {
      ...entry,
      name,
      word: INTERIOR_TYPE_WORD.artboard,
      text: name ?? "Artboard",
    };
  }
  const word = wordOf(entry);
  return {
    ...entry,
    word,
    text: entry.name === null ? word : `${word} “${entry.name}”`,
  };
}
