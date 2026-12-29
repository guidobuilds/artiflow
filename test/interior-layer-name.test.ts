import assert from "node:assert/strict";
import { test } from "node:test";

import { INTERIOR_TYPE_WORD, interiorLayerLabelOf } from "../apps/dashboard/src/canvas/interior-layer-name.ts";
import {
  interiorDisplayedTreeOf,
  type InteriorDisplayedRow,
  type InteriorLayerType,
} from "../packages/domain/src/html/interior-names.ts";
import type { InteriorNode, InteriorNaming, InteriorSnapshot } from "../packages/domain/src/html/interior-protocol.ts";

const node = (
  id: string,
  overrides: Partial<Omit<InteriorNode, "children">> = {},
  children: readonly InteriorNode[] = [],
): InteriorNode => ({
  id,
  tag: "div",
  role: "column",
  box: { x: 0, y: 0, width: 100, height: 20 },
  text: "",
  styles: {},
  inline: "",
  children,
  ...overrides,
});

const namingNode = (
  id: string,
  naming: InteriorNaming,
  overrides: Partial<Omit<InteriorNode, "children">> = {},
  children: readonly InteriorNode[] = [],
): InteriorNode => node(id, { ...overrides, naming }, children);

const snapshotOf = (root: InteriorNode): InteriorSnapshot => ({
  root,
  digest: "0123456789abcdef",
  nodes: 1,
  depth: 1,
  bytes: 1,
  truncated: false,
  truncation: [],
});

const bodyWith = (...children: InteriorNode[]): InteriorSnapshot => snapshotOf(node("0", { tag: "body" }, children));

test("every layer type has an English type word", () => {
  const expected: Readonly<Record<InteriorLayerType, string>> = {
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
  assert.deepEqual(INTERIOR_TYPE_WORD, expected);
});

test("a label joins the type word and the quoted name, and omits the quotes without a name", () => {
  const snapshot = bodyWith(
    namingNode("0/0", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
    node("0/1", { tag: "button", role: "button" }),
    namingNode("0/2", { label: "Close" }, { tag: "button", role: "button" }),
  );
  const named = interiorLayerLabelOf(snapshot, "0/0");
  assert.equal(named?.word, "Button");
  assert.equal(named?.text, "Button “View order”");
  assert.equal(named?.name, "View order");
  assert.equal(named?.type, "button");
  assert.equal(named?.hidden, false);
  assert.deepEqual(
    [interiorLayerLabelOf(snapshot, "0/1")?.word, interiorLayerLabelOf(snapshot, "0/1")?.text],
    ["Button", "Button"],
  );
  assert.equal(interiorLayerLabelOf(snapshot, "0/2")?.text, "Button “Close”");
});

test("a hidden element uses the Hidden word in place of the type word", () => {
  const snapshot = bodyWith(
    namingNode("0/0", { hidden: true, hasText: true }, { tag: "p", role: "text" }),
    namingNode("0/1", { hidden: true, name: "Notes", hasText: true }, { tag: "h2", role: "text" }),
    namingNode("0/2", { hidden: true, role: "navigation" }, { tag: "div", role: "column" }),
  );
  assert.equal(interiorLayerLabelOf(snapshot, "0/0")?.word, "Hidden text");
  assert.equal(interiorLayerLabelOf(snapshot, "0/0")?.text, "Hidden text");
  assert.equal(interiorLayerLabelOf(snapshot, "0/1")?.word, "Hidden heading");
  assert.equal(interiorLayerLabelOf(snapshot, "0/1")?.text, "Hidden heading “Notes”");
  assert.equal(interiorLayerLabelOf(snapshot, "0/2")?.word, "Hidden navigation");
});

test("html and body read as the artboard row with the artboard name or a fallback", () => {
  const root = node("0", { tag: "html" }, [node("0/0", { tag: "body" })]);
  const snapshot = snapshotOf(root);
  for (const id of ["0", "0/0"]) {
    const named = interiorLayerLabelOf(snapshot, id, "Orders");
    assert.equal(named?.type, "artboard");
    assert.equal(named?.word, "Artboard");
    assert.equal(named?.name, "Orders");
    assert.equal(named?.text, "Orders");
    const fallback = interiorLayerLabelOf(snapshot, id);
    assert.equal(fallback?.name, null);
    assert.equal(fallback?.text, "Artboard");
  }
});

test("hidden field types lower-case the whole type word and keep an explicit name", () => {
  const snapshot = bodyWith(
    namingNode(
      "0/0",
      { hidden: true, inputType: "password", name: "Account password" },
      { tag: "input", role: "text" },
    ),
    namingNode("0/1", { hidden: true, inputType: "text" }, { tag: "input", role: "text" }),
    namingNode("0/2", { hidden: true }, { tag: "iframe", role: "graphic" }),
  );
  assert.equal(interiorLayerLabelOf(snapshot, "0/0")?.word, "Hidden password field");
  assert.equal(interiorLayerLabelOf(snapshot, "0/0")?.text, "Hidden password field “Account password”");
  assert.equal(interiorLayerLabelOf(snapshot, "0/1")?.word, "Hidden text field");
  assert.equal(interiorLayerLabelOf(snapshot, "0/2")?.word, "Hidden embedded page");
});

test("the artboard label trims the surrounding whitespace of its name", () => {
  const snapshot = snapshotOf(node("0", { tag: "html" }, [node("0/0", { tag: "body" })]));
  assert.equal(interiorLayerLabelOf(snapshot, "0", "  Orders  ")?.text, "Orders");
  assert.equal(interiorLayerLabelOf(snapshot, "0", "   ")?.text, "Artboard");
});

test("the label has no sibling number even when siblings look the same", () => {
  const snapshot = bodyWith(
    namingNode("0/0", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
    namingNode("0/1", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
  );
  assert.equal(interiorLayerLabelOf(snapshot, "0/0")?.text, "Button “View order”");
  assert.equal(interiorLayerLabelOf(snapshot, "0/1")?.text, "Button “View order”");
});

test("names are computed once per snapshot", () => {
  const snapshot = bodyWith(namingNode("0/0", { text: "First", hasText: true }, { tag: "button", role: "button" }));
  assert.equal(interiorLayerLabelOf(snapshot, "0/0")?.text, "Button “First”");
  const replaced = bodyWith(namingNode("0/0", { text: "Second", hasText: true }, { tag: "button", role: "button" }));
  (snapshot as { root: InteriorNode }).root = replaced.root;
  assert.equal(interiorLayerLabelOf(snapshot, "0/0")?.text, "Button “First”");
});

test("a null snapshot has no label", () => {
  assert.equal(interiorLayerLabelOf(null, "0/0"), null);
});

test("a null node id has no label", () => {
  const snapshot = bodyWith(namingNode("0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }));
  assert.equal(interiorLayerLabelOf(snapshot, null), null);
});

test("an unknown node id has no label", () => {
  const snapshot = bodyWith(namingNode("0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }));
  assert.equal(interiorLayerLabelOf(snapshot, "missing"), null);
});

test("a technical element has no label", () => {
  const snapshot = bodyWith(node("0/0", { tag: "script" }));
  assert.equal(interiorLayerLabelOf(snapshot, "0/0"), null);
});

test("an element without naming reads its type alone with a null name", () => {
  const snapshot = bodyWith(node("0/0", { tag: "button", role: "button" }));
  const label = interiorLayerLabelOf(snapshot, "0/0");
  assert.equal(label?.name, null);
  assert.equal(label?.word, "Button");
  assert.equal(label?.text, "Button");
});

test("html and body without an artboard name read Artboard", () => {
  const snapshot = snapshotOf(node("0", { tag: "html" }, [node("0/0", { tag: "body" })]));
  for (const id of ["0", "0/0"]) {
    assert.equal(interiorLayerLabelOf(snapshot, id)?.name, null);
    assert.equal(interiorLayerLabelOf(snapshot, id)?.text, "Artboard");
  }
});

test("the Orders example reads as the proposed layer labels", () => {
  const section = node(
    "0/1/0/0/0",
    { tag: "section", role: "column", styles: { display: "flex", "flex-direction": "column" } },
    [
      namingNode("0/1/0/0/0/0", { text: "Recent purchases this week", hasText: true }, { tag: "h2", role: "text" }),
      node("0/1/0/0/0/1", { tag: "article", role: "row", styles: { display: "flex", "flex-direction": "row" } }, [
        namingNode("0/1/0/0/0/1/0", { text: "Juniper desk lamp", hasText: true }, { tag: "p", role: "text" }),
        namingNode("0/1/0/0/0/1/1", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
      ]),
      node("0/1/0/0/0/2", { tag: "article", role: "row", styles: { display: "flex", "flex-direction": "row" } }, [
        namingNode("0/1/0/0/0/2/0", { text: "Oak side table", hasText: true }, { tag: "p", role: "text" }),
        namingNode("0/1/0/0/0/2/1", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
      ]),
      node("0/1/0/0/0/3", { tag: "div", role: "row", styles: { display: "flex", "flex-direction": "row" } }, [
        namingNode("0/1/0/0/0/3/0", { label: "Close" }, { tag: "button", role: "button" }),
        namingNode("0/1/0/0/0/3/1", { label: "Walnut tray" }, { tag: "img", role: "graphic" }),
      ]),
    ],
  );
  const root = node("0", { tag: "html" }, [
    node("0/0", { tag: "head" }),
    node("0/1", { tag: "body" }, [
      node("0/1/0", { tag: "div" }, [node("0/1/0/0", { tag: "div" }, [section])]),
      node("0/1/1", { tag: "script" }),
    ]),
  ]);
  const snapshot = snapshotOf(root);
  const flatten = (
    row: InteriorDisplayedRow,
    depth = 0,
    into: { readonly depth: number; readonly id: string }[] = [],
  ): { readonly depth: number; readonly id: string }[] => {
    into.push({ depth, id: row.id });
    for (const child of row.children) flatten(child, depth + 1, into);
    return into;
  };
  const tree = interiorDisplayedTreeOf({ root, artboardName: "Orders" });
  assert.deepEqual(
    flatten(tree.root).map((entry) => [entry.depth, interiorLayerLabelOf(snapshot, entry.id, "Orders")?.text]),
    [
      [0, "Orders"],
      [1, "Column “Recent purchases this week”"],
      [2, "Heading “Recent purchases this week”"],
      [2, "Row “Juniper desk lamp”"],
      [3, "Text “Juniper desk lamp”"],
      [3, "Button “View order”"],
      [2, "Row “Oak side table”"],
      [3, "Text “Oak side table”"],
      [3, "Button “View order”"],
      [2, "Row"],
      [3, "Button “Close”"],
      [3, "Image “Walnut tray”"],
    ],
  );
});
