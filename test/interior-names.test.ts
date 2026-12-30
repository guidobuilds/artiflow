import assert from "node:assert/strict";
import { test } from "node:test";

import {
  interiorDisplayedTreeOf,
  interiorLayerNamesOf,
  type InteriorDisplayedRow,
  type InteriorLayerType,
} from "../packages/domain/src/html/interior-names.ts";
import type { InteriorNode, InteriorNaming, InteriorStyles } from "../packages/domain/src/html/interior-protocol.ts";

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

const bodyWith = (...children: InteriorNode[]): InteriorNode => node("0", { tag: "body", role: "column" }, children);

const layerOf = (target: InteriorNode): ReturnType<typeof interiorLayerNamesOf> =>
  interiorLayerNamesOf(bodyWith({ ...target, id: "0/0" }));

const nameOf = (
  target: InteriorNode,
): { readonly type: InteriorLayerType; readonly name: string | null; readonly hidden: boolean } | undefined =>
  layerOf({ ...target, id: "0/0" }).get("0/0");

const flattenRows = (
  row: InteriorDisplayedRow,
  depth = 0,
  into: { readonly id: string; readonly depth: number; readonly row: InteriorDisplayedRow }[] = [],
): { readonly id: string; readonly depth: number; readonly row: InteriorDisplayedRow }[] => {
  into.push({ id: row.id, depth, row });
  for (const child of row.children) flattenRows(child, depth + 1, into);
  return into;
};

test("supported roles map to the type words and ignore an unknown role", () => {
  const cases: readonly [string, InteriorLayerType][] = [
    ["button", "button"],
    ["link", "link"],
    ["tab", "tab"],
    ["menuitem", "menu-item"],
    ["switch", "switch"],
    ["checkbox", "checkbox"],
    ["navigation", "navigation"],
    ["dialog", "dialog"],
    ["list", "list"],
    ["listitem", "list-item"],
    ["table", "table"],
    ["heading", "heading"],
    ["img", "image"],
  ];
  for (const [role, type] of cases) {
    assert.equal(nameOf(namingNode("x", { role: role as InteriorNaming["role"] }))?.type, type, role);
  }
  assert.equal(nameOf(namingNode("x", { role: "region" as InteriorNaming["role"] }))?.type, "group");
  assert.equal(
    nameOf(
      namingNode(
        "x",
        { role: "group" as InteriorNaming["role"], text: "Hello", hasText: true },
        { tag: "div", role: "text" },
      ),
    )?.type,
    "text",
  );
});

test("an unsupported group role does not stop a wrapper from collapsing", () => {
  const wrapper = node("0/0", { tag: "div", role: "column", naming: { role: "group" as InteriorNaming["role"] } }, [
    namingNode("0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
  ]);
  const rows = flattenRows(interiorDisplayedTreeOf({ root: bodyWith(wrapper) }).root);
  assert.deepEqual(
    rows.map((entry) => [entry.id, entry.depth]),
    [
      ["0", 0],
      ["0/0/0", 1],
    ],
  );
});

test("native elements own their type before layout and text rules", () => {
  assert.equal(nameOf(node("x", { tag: "button", role: "button" }))?.type, "button");
  assert.equal(nameOf(node("x", { tag: "a", role: "button" }))?.type, "link");
  assert.equal(nameOf(node("x", { tag: "h1", role: "text" }))?.type, "heading");
  assert.equal(nameOf(node("x", { tag: "h6", role: "text" }))?.type, "heading");
  assert.equal(nameOf(node("x", { tag: "img", role: "graphic" }))?.type, "image");
  assert.equal(nameOf(node("x", { tag: "picture", role: "graphic" }))?.type, "image");
  assert.equal(nameOf(node("x", { tag: "svg", role: "graphic" }))?.type, "icon");
  assert.equal(nameOf(node("x", { tag: "video", role: "graphic" }))?.type, "video");
  assert.equal(nameOf(node("x", { tag: "canvas", role: "graphic" }))?.type, "drawing");
  assert.equal(nameOf(node("x", { tag: "iframe", role: "graphic" }))?.type, "embedded-page");
  assert.equal(nameOf(namingNode("x", { inputType: "text" }, { tag: "input", role: "text" }))?.type, "text-field");
  assert.equal(
    nameOf(namingNode("x", { inputType: "password" }, { tag: "input", role: "text" }))?.type,
    "password-field",
  );
  assert.equal(nameOf(namingNode("x", { inputType: "checkbox" }, { tag: "input", role: "text" }))?.type, "checkbox");
  assert.equal(nameOf(namingNode("x", { inputType: "radio" }, { tag: "input", role: "text" }))?.type, "radio");
  assert.equal(nameOf(node("x", { tag: "textarea", role: "text" }))?.type, "text-area");
  assert.equal(nameOf(node("x", { tag: "select", role: "text" }))?.type, "select");
  for (const [tag, type] of [
    ["nav", "navigation"],
    ["header", "header"],
    ["footer", "footer"],
    ["main", "main"],
    ["form", "form"],
    ["ul", "list"],
    ["ol", "list"],
    ["li", "list-item"],
    ["table", "table"],
  ] as const) {
    assert.equal(nameOf(node("x", { tag, role: "text" }))?.type, type, tag);
  }
});

test("elements with children use the layout words and empty elements use text, shape or group", () => {
  const child = node("0/0/0", { tag: "p", role: "text" });
  assert.equal(nameOf(node("x", { tag: "div", role: "row" }, [child]))?.type, "row");
  assert.equal(nameOf(node("x", { tag: "div", role: "column" }, [child]))?.type, "column");
  assert.equal(nameOf(node("x", { tag: "div", role: "row", styles: { display: "grid" } }, [child]))?.type, "grid");
  assert.equal(nameOf(node("x", { tag: "section", role: "column" }, [child]))?.type, "column");
  assert.equal(nameOf(namingNode("x", { text: "Hello", hasText: true }, { tag: "p", role: "text" }))?.type, "text");
  assert.equal(
    nameOf(node("x", { tag: "div", role: "text", styles: { "background-color": "#ff0000" } }))?.type,
    "shape",
  );
  assert.equal(
    nameOf(
      node("x", {
        tag: "div",
        role: "text",
        styles: { "border-width": "1px", "border-style": "solid", "border-color": "#000000" },
      }),
    )?.type,
    "shape",
  );
  assert.equal(nameOf(node("x", { tag: "div", role: "text" }))?.type, "group");
  assert.equal(
    nameOf(node("x", { tag: "div", role: "text", styles: { "background-color": "rgba(0, 0, 0, 0)" } }))?.type,
    "group",
  );
});

test("name sources follow explicit name, accessible label, visible text, then the type", () => {
  const explicit = namingNode(
    "x",
    { name: "Cart button", label: "Label", text: "Visible", hasText: true },
    { tag: "button", role: "button" },
  );
  assert.equal(nameOf(explicit)?.name, "Cart button");
  const labelled = namingNode(
    "x",
    { label: "Close", text: "Visible", hasText: true },
    { tag: "button", role: "button" },
  );
  assert.equal(nameOf(labelled)?.name, "Close");
  const visible = namingNode("x", { text: "  View   order  ", hasText: true }, { tag: "button", role: "button" });
  assert.equal(nameOf(visible)?.name, "View order");
  const icon = namingNode("x", { label: "Close" }, { tag: "button", role: "button" });
  assert.equal(nameOf(icon)?.name, "Close");
  const unnamed = node("x", { tag: "button", role: "button" });
  assert.equal(nameOf(unnamed)?.name, null);
});

test("a decorative image reads Image without a name", () => {
  assert.deepEqual(nameOf(node("x", { tag: "img", role: "graphic" })), {
    type: "image",
    name: null,
    hidden: false,
  });
  assert.equal(nameOf(namingNode("x", { label: "Walnut tray" }, { tag: "img", role: "graphic" }))?.name, "Walnut tray");
});

test("a semantic type with no label and no text has no name", () => {
  assert.equal(nameOf(namingNode("x", { role: "navigation" }))?.name, null);
  assert.equal(nameOf(node("x", { tag: "form", role: "column" }))?.name, null);
  assert.equal(nameOf(node("x", { tag: "div", role: "column" }))?.name, null);
});

test("sensitive text in the captured node text does not name a container", () => {
  const section = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
    node("0/0/0", { tag: "input", role: "text", text: "password-secret" }),
    node("0/0/1", { tag: "textarea", role: "text", text: "textarea-secret" }),
    node("0/0/2", { tag: "select", role: "text", text: "option-secret" }),
  ]);
  const names = interiorLayerNamesOf(bodyWith(section));
  assert.equal(names.get("0/0")?.name, null);
  assert.equal(names.get("0/0/0")?.name, null);
  assert.equal(names.get("0/0/1")?.name, null);
  assert.equal(names.get("0/0/2")?.name, null);
});

test("a symbol-only name counts as content only for text, buttons and links", () => {
  assert.equal(nameOf(namingNode("x", { text: "×", hasText: true }, { tag: "button", role: "button" }))?.name, "×");
  assert.equal(nameOf(namingNode("x", { text: "€", hasText: true }, { tag: "span", role: "text" }))?.name, "€");
  assert.equal(nameOf(namingNode("x", { text: "→", hasText: true }, { tag: "a", role: "button" }))?.name, "→");
  assert.equal(nameOf(namingNode("x", { label: "---" }, { tag: "h2", role: "text" }))?.name, null);
  assert.equal(nameOf(namingNode("x", { label: "!!!" }, { tag: "img", role: "graphic" }))?.name, null);
});

test("whitespace collapses and Arabic and Hebrew text stays as written", () => {
  assert.equal(
    nameOf(namingNode("x", { text: "  مرحبا   بالعالم  ", hasText: true }, { tag: "button", role: "button" }))?.name,
    "مرحبا بالعالم",
  );
  assert.equal(nameOf(namingNode("x", { label: "שלום עולם" }, { tag: "a", role: "button" }))?.name, "שלום עולם");
  assert.equal(
    nameOf(namingNode("x", { text: "iPhone 15 — 100%", hasText: true }, { tag: "a", role: "button" }))?.name,
    "iPhone 15 — 100%",
  );
});

test("a container takes its first visible heading before its first visible text", () => {
  const section = node("x", { tag: "section", role: "column" }, [
    namingNode("0/0/0", { text: "First paragraph", hasText: true }, { tag: "p", role: "text" }),
    namingNode("0/0/1", { text: "Recent purchases", hasText: true }, { tag: "h2", role: "text" }),
  ]);
  assert.equal(nameOf(section)?.name, "Recent purchases");
  const textFirst = node("x", { tag: "section", role: "column" }, [
    namingNode("0/0/0", { text: "First paragraph", hasText: true }, { tag: "p", role: "text" }),
    namingNode("0/0/1", { text: "Second paragraph", hasText: true }, { tag: "p", role: "text" }),
  ]);
  assert.equal(nameOf(textFirst)?.name, "First paragraph");
});

test("a container never joins the text of everything inside it", () => {
  const section = node("x", { tag: "section", role: "column" }, [
    namingNode("0/0/0", { text: "Juniper desk lamp", hasText: true }, { tag: "p", role: "text" }),
    namingNode("0/0/1", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
  ]);
  assert.equal(nameOf(section)?.name, "Juniper desk lamp");
  const own = node("x", { tag: "div", role: "column", naming: { text: "Prefix", hasText: true } }, [
    namingNode("0/0/0", { text: "Other", hasText: true }, { tag: "p", role: "text" }),
  ]);
  assert.equal(nameOf(own)?.name, "Prefix");
});

test("a borrowed heading is used once through three nested containers", () => {
  const heading = namingNode("0/0/0/0/0", { text: "Recent purchases", hasText: true }, { tag: "h2", role: "text" });
  const inner = node("0/0/0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
    heading,
  ]);
  const middle = node("0/0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [inner]);
  const outer = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [middle]);
  const names = interiorLayerNamesOf(bodyWith(outer));
  assert.equal(names.get("0/0")?.name, "Recent purchases");
  assert.equal(names.get("0/0/0")?.name, null);
  assert.equal(names.get("0/0/0/0")?.name, null);
  assert.equal(names.get("0/0/0/0/0")?.name, "Recent purchases");
});

test("borrowing is tracked by source id, not by comparing text", () => {
  const first = namingNode("0/0/0", { text: "Same", hasText: true }, { tag: "h2", role: "text" });
  const second = namingNode("0/0/1/0", { text: "Same", hasText: true }, { tag: "h2", role: "text" });
  const inner = node("0/0/1", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [second]);
  const outer = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
    first,
    inner,
  ]);
  const names = interiorLayerNamesOf(bodyWith(outer));
  assert.equal(names.get("0/0")?.name, "Same");
  assert.equal(names.get("0/0/1")?.name, "Same");
  assert.equal(names.get("0/0/0")?.name, "Same");
  assert.equal(names.get("0/0/1/0")?.name, "Same");
});

test("similar named and unnamed siblings are numbered in document order", () => {
  const section = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
    namingNode("0/0/0", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
    namingNode("0/0/1", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
    node(
      "0/0/2",
      {
        tag: "div",
        role: "row",
        styles: { display: "flex", "flex-direction": "row", "background-color": "#ffffff" },
      },
      [namingNode("0/0/2/0", { label: "Close" }, { tag: "button", role: "button" })],
    ),
    node(
      "0/0/3",
      {
        tag: "div",
        role: "row",
        styles: { display: "flex", "flex-direction": "row", "background-color": "#ffffff" },
      },
      [namingNode("0/0/3/0", { label: "Close" }, { tag: "button", role: "button" })],
    ),
  ]);
  const tree = interiorDisplayedTreeOf({ root: bodyWith(section) });
  const rows = flattenRows(tree.root);
  const buttons = rows.filter((entry) => entry.row.type === "button");
  assert.deepEqual(
    buttons.map((entry) => [entry.row.name, entry.row.number, entry.row.total]),
    [
      ["View order", 1, 2],
      ["View order", 2, 2],
      ["Close", null, 1],
      ["Close", null, 1],
    ],
  );
  const unnamed = rows.filter((entry) => entry.row.type === "row" && entry.row.name === null);
  assert.deepEqual(
    unnamed.map((entry) => [entry.row.name, entry.row.number, entry.row.total]),
    [
      [null, 1, 2],
      [null, 2, 2],
    ],
  );
});

test("equal labels under different parents carry no number", () => {
  const section = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
    node(
      "0/0/0",
      {
        tag: "div",
        role: "row",
        styles: { display: "flex", "flex-direction": "row", "background-color": "#ffffff" },
      },
      [namingNode("0/0/0/0", { text: "Open", hasText: true }, { tag: "button", role: "button" })],
    ),
    node(
      "0/0/1",
      {
        tag: "div",
        role: "row",
        styles: { display: "flex", "flex-direction": "row", "background-color": "#ffffff" },
      },
      [namingNode("0/0/1/0", { text: "Open", hasText: true }, { tag: "button", role: "button" })],
    ),
  ]);
  const rows = flattenRows(interiorDisplayedTreeOf({ root: bodyWith(section) }).root);
  const buttons = rows.filter((entry) => entry.row.type === "button");
  assert.deepEqual(
    buttons.map((entry) => [entry.row.name, entry.row.number, entry.row.total]),
    [
      ["Open", null, 1],
      ["Open", null, 1],
    ],
  );
});

test("sibling totals cover every displayed sibling even far past the row limit", () => {
  const buttons = Array.from({ length: 305 }, (_entry, index) =>
    namingNode(`0/${index}`, { text: "Save", hasText: true }, { tag: "button", role: "button" }),
  );
  const tree = interiorDisplayedTreeOf({ root: bodyWith(...buttons) });
  const rows = flattenRows(tree.root);
  assert.equal(tree.count, 306);
  const last = rows.at(-1)?.row;
  assert.equal(last?.number, 305);
  assert.equal(last?.total, 305);
});

test("wrappers collapse, while painted, labelled, textual and purposeful elements stay", () => {
  const nested = bodyWith(
    node("0/0", { tag: "div", role: "column" }, [
      node("0/0/0", { tag: "div", role: "column" }, [
        namingNode("0/0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
      ]),
    ]),
  );
  const nestedTree = interiorDisplayedTreeOf({ root: nested });
  assert.equal("depth" in nestedTree.root, false);
  assert.equal(nestedTree.root.children[0] !== undefined && "depth" in nestedTree.root.children[0], false);
  assert.deepEqual(
    flattenRows(nestedTree.root).map((entry) => [entry.id, entry.depth, entry.row.type, entry.row.name]),
    [
      ["0", 0, "artboard", null],
      ["0/0/0/0", 1, "button", "Save"],
    ],
  );

  const painted = bodyWith(
    node("0/0", { tag: "div", role: "column", styles: { "background-color": "#ffffff" } }, [
      namingNode("0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
    ]),
  );
  assert.deepEqual(
    flattenRows(interiorDisplayedTreeOf({ root: painted }).root).map((entry) => [entry.id, entry.depth]),
    [
      ["0", 0],
      ["0/0", 1],
      ["0/0/0", 2],
    ],
  );

  const labelled = bodyWith(
    node("0/0", { tag: "div", role: "column", naming: { label: "Card" } }, [
      namingNode("0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
    ]),
  );
  const labelledRows = flattenRows(interiorDisplayedTreeOf({ root: labelled }).root);
  assert.equal(labelledRows[1]?.row.name, "Card");

  const withText = bodyWith(
    node("0/0", { tag: "div", role: "column", naming: { text: "Prefix", hasText: true } }, [
      namingNode("0/0/0", { text: "Other", hasText: true }, { tag: "p", role: "text" }),
    ]),
  );
  assert.equal(flattenRows(interiorDisplayedTreeOf({ root: withText }).root)[1]?.row.type, "column");

  const purposeful = bodyWith(
    node("0/0", { tag: "div", role: "column", naming: { role: "navigation" } }, [
      namingNode("0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
    ]),
  );
  assert.equal(flattenRows(interiorDisplayedTreeOf({ root: purposeful }).root)[1]?.row.type, "navigation");
});

test("a selected wrapper appears with its type only and changes numbers without changing names or the count", () => {
  const wrapperButton = namingNode("0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" });
  const directButton = namingNode("0/1", { text: "Save", hasText: true }, { tag: "button", role: "button" });
  const root = bodyWith(node("0/0", { tag: "div", role: "column" }, [wrapperButton]), directButton);
  const unselected = flattenRows(interiorDisplayedTreeOf({ root }).root);
  assert.deepEqual(
    unselected.map((entry) => [entry.id, entry.row.name, entry.row.number, entry.row.total]),
    [
      ["0", null, null, 1],
      ["0/0/0", "Save", 1, 2],
      ["0/1", "Save", 2, 2],
    ],
  );
  const selected = interiorDisplayedTreeOf({ root, selected: "0/0" });
  assert.equal(selected.count, 3);
  assert.deepEqual(
    flattenRows(selected.root).map((entry) => [
      entry.id,
      entry.depth,
      entry.row.type,
      entry.row.name,
      entry.row.number,
      entry.row.total,
    ]),
    [
      ["0", 0, "artboard", null, null, 1],
      ["0/0", 1, "column", null, null, 1],
      ["0/0/0", 2, "button", "Save", null, 1],
      ["0/1", 1, "button", "Save", null, 1],
    ],
  );
  assert.equal(selected.root.children[0]?.branch, true);
});

test("a forced wrapper row is part of sibling numbering", () => {
  const wrapper = node("0/0", { tag: "div", role: "column" }, [
    namingNode("0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
  ]);
  const painted = node("0/1", { tag: "div", role: "column", styles: { "background-color": "#ffffff" } }, [
    namingNode("0/1/0", { label: "Cancel" }, { tag: "button", role: "button" }),
  ]);
  const tree = interiorDisplayedTreeOf({ root: bodyWith(wrapper, painted), selected: "0/0" });
  const rows = flattenRows(tree.root);
  const columns = rows.filter((entry) => entry.row.type === "column");
  assert.deepEqual(
    columns.map((entry) => [entry.id, entry.row.number, entry.row.total]),
    [
      ["0/0", 1, 2],
      ["0/1", 2, 2],
    ],
  );
  assert.equal(tree.count, 4);
});

test("hidden elements keep their row with only an explicit name and never name a container", () => {
  const hiddenHeading = namingNode(
    "0/0/0",
    { hidden: true, hasText: true, text: "Secret heading" },
    { tag: "h2", role: "text" },
  );
  const visible = namingNode("0/0/1", { text: "Visible text", hasText: true }, { tag: "p", role: "text" });
  const section = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
    hiddenHeading,
    visible,
  ]);
  const names = interiorLayerNamesOf(bodyWith(section));
  assert.deepEqual(names.get("0/0/0"), { type: "heading", name: null, hidden: true });
  assert.equal(names.get("0/0/1")?.name, "Visible text");
  assert.equal(names.get("0/0")?.name, "Visible text");

  const explicit = namingNode(
    "0/0/0",
    { hidden: true, name: "Chosen heading", hasText: true },
    { tag: "h2", role: "text" },
  );
  const namesWithExplicit = interiorLayerNamesOf(
    bodyWith(node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [explicit])),
  );
  assert.equal(namesWithExplicit.get("0/0/0")?.name, "Chosen heading");
  assert.equal(namesWithExplicit.get("0/0")?.name, null);
});

test("technical elements are not rows and html and body share the artboard row", () => {
  const root = node("0", { tag: "html", role: "column" }, [
    node("0/0", { tag: "head", role: "column" }, [
      node("0/0/0", { tag: "meta", role: "text" }),
      namingNode("0/0/1", { text: "Page title", hasText: true }, { tag: "title", role: "text" }),
    ]),
    node("0/1", { tag: "body", role: "column" }, [
      node("0/1/0", { tag: "script", role: "text" }),
      node("0/1/1", { tag: "style", role: "text" }),
      node("0/1/2", { tag: "template", role: "text" }),
      node("0/1/3", { tag: "noscript", role: "text" }),
      node("0/1/4", { tag: "link", role: "text" }),
      namingNode("0/1/5", { inputType: "hidden" }, { tag: "input", role: "text" }),
      node("0/1/6", { tag: "svg", role: "graphic" }, [node("0/1/6/0", { tag: "path", role: "graphic" })]),
      namingNode("0/1/7", { text: "Visible", hasText: true }, { tag: "p", role: "text" }),
    ]),
  ]);
  const names = interiorLayerNamesOf(root);
  assert.deepEqual(names.get("0"), { type: "artboard", name: null, hidden: false });
  assert.deepEqual(names.get("0/1"), { type: "artboard", name: null, hidden: false });
  assert.equal(names.has("0/0"), false);
  assert.equal(names.has("0/0/1"), false);
  assert.equal(names.has("0/1/0"), false);
  assert.equal(names.has("0/1/5"), false);
  assert.equal(names.has("0/1/6/0"), false);
  const tree = interiorDisplayedTreeOf({ root, artboardName: "Orders" });
  assert.equal(tree.artboardId, "0");
  assert.equal(tree.bodyId, "0/1");
  assert.deepEqual(
    flattenRows(tree.root).map((entry) => [entry.id, entry.depth, entry.row.type, entry.row.name]),
    [
      ["0", 0, "artboard", "Orders"],
      ["0/1/6", 1, "icon", null],
      ["0/1/7", 1, "text", "Visible"],
    ],
  );
  assert.equal(tree.count, 3);
});

test("an assistive-only element keeps a Hidden text row without using its text as a name", () => {
  const close = namingNode("0/0/0", { label: "Close" }, { tag: "button", role: "button" }, [
    namingNode("0/0/0/0", { assistive: true, hasText: true }, { tag: "span", role: "text" }),
  ]);
  const section = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [close]);
  const names = interiorLayerNamesOf(bodyWith(section));
  assert.deepEqual(names.get("0/0/0/0"), { type: "text", name: null, hidden: true });
  assert.equal(names.get("0/0/0")?.name, "Close");
  assert.equal(names.get("0/0")?.name, null);
  const rows = flattenRows(interiorDisplayedTreeOf({ root: bodyWith(section) }).root);
  assert.deepEqual(rows.find((entry) => entry.id === "0/0/0/0")?.row.hidden, true);
  assert.equal(rows.find((entry) => entry.id === "0/0/0/0")?.row.name, null);
});

test("a hidden container with one displayed child keeps its own row and does not collapse", () => {
  const hiddenNote = namingNode("0/0/0", { hidden: true, hasText: true }, { tag: "p", role: "text" });
  const visible = namingNode("0/1", { text: "Visible", hasText: true }, { tag: "p", role: "text" });
  const hiddenRoot = bodyWith(
    node("0/0", { tag: "div", role: "column", naming: { hidden: true } }, [hiddenNote]),
    visible,
  );
  const hiddenTree = interiorDisplayedTreeOf({ root: hiddenRoot });
  assert.equal(hiddenTree.count, 4);
  assert.deepEqual(
    flattenRows(hiddenTree.root).map((entry) => [
      entry.id,
      entry.depth,
      entry.row.type,
      entry.row.name,
      entry.row.hidden,
    ]),
    [
      ["0", 0, "artboard", null, false],
      ["0/0", 1, "column", null, true],
      ["0/0/0", 2, "text", null, true],
      ["0/1", 1, "text", "Visible", false],
    ],
  );

  const shown = namingNode("0/0/0", { text: "Shown", hasText: true }, { tag: "p", role: "text" });
  const visibilityRoot = bodyWith(node("0/0", { tag: "div", role: "column", naming: { hidden: true } }, [shown]));
  const visibilityTree = interiorDisplayedTreeOf({ root: visibilityRoot });
  assert.equal(visibilityTree.count, 3);
  assert.deepEqual(
    flattenRows(visibilityTree.root).map((entry) => [
      entry.id,
      entry.depth,
      entry.row.type,
      entry.row.name,
      entry.row.hidden,
    ]),
    [
      ["0", 0, "artboard", null, false],
      ["0/0", 1, "column", null, true],
      ["0/0/0", 2, "text", "Shown", false],
    ],
  );

  const assistiveRoot = bodyWith(node("0/0", { tag: "div", role: "column", naming: { assistive: true } }, [shown]));
  const assistiveTree = interiorDisplayedTreeOf({ root: assistiveRoot });
  assert.equal(assistiveTree.count, 3);
  assert.deepEqual(
    flattenRows(assistiveTree.root).map((entry) => [
      entry.id,
      entry.depth,
      entry.row.type,
      entry.row.name,
      entry.row.hidden,
    ]),
    [
      ["0", 0, "artboard", null, false],
      ["0/0", 1, "column", null, true],
      ["0/0/0", 2, "text", "Shown", false],
    ],
  );
});

test("every kind of container borrows its first heading then its first text", () => {
  const heading = namingNode("0/0/0", { text: "Orders", hasText: true }, { tag: "h1", role: "text" });
  assert.deepEqual(nameOf(node("0/0", { tag: "header", role: "column" }, [heading])), {
    type: "header",
    name: "Orders",
    hidden: false,
  });
  assert.equal(
    nameOf(
      node("0/0", { tag: "footer", role: "column" }, [
        namingNode("0/0/0", { text: "3 orders shown", hasText: true }, { tag: "p", role: "text" }),
      ]),
    )?.name,
    "3 orders shown",
  );
  assert.equal(
    nameOf(namingNode("0/0", { text: "3 orders shown", hasText: true }, { tag: "footer", role: "column" }))?.name,
    "3 orders shown",
  );
  for (const [tag, role] of [
    ["main", undefined],
    ["form", undefined],
    ["ul", undefined],
    ["li", undefined],
    ["table", undefined],
    ["div", "dialog"],
    ["div", "list"],
    ["div", "listitem"],
  ] as const) {
    const target = node("0/0", { tag, role: "column", ...(role === undefined ? {} : { naming: { role } }) }, [
      namingNode("0/0/0", { text: "Featured", hasText: true }, { tag: "p", role: "text" }),
    ]);
    assert.equal(nameOf(target)?.name, "Featured", `${tag} ${role ?? ""}`);
  }
  assert.equal(
    nameOf(
      node("0/0", { tag: "nav", role: "column" }, [
        namingNode("0/0/0", { label: "Home" }, { tag: "button", role: "button" }),
        namingNode("0/0/1", { label: "Cart" }, { tag: "button", role: "button" }),
      ]),
    )?.name,
    null,
  );
});

test("tabs and menu items use their own complete visible text", () => {
  assert.equal(
    nameOf(namingNode("0/0", { role: "tab", text: "Overview" }, { tag: "div", role: "column" }))?.name,
    "Overview",
  );
  assert.equal(
    nameOf(namingNode("0/0", { role: "menuitem", text: "Save draft" }, { tag: "div", role: "column" }))?.name,
    "Save draft",
  );
});

test("an element with visible text and only inline children is Text and keeps the same borrowed text", () => {
  const strong = namingNode("0/0/0/0", { text: "world", hasText: true }, { tag: "strong", role: "text" });
  const paragraph = namingNode(
    "0/0/0",
    { text: "Hello world", hasText: true },
    { tag: "p", role: "column", styles: { display: "block" } },
    [strong],
  );
  assert.deepEqual(nameOf(paragraph), { type: "text", name: "Hello world", hidden: false });
  const section = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
    paragraph,
  ]);
  const names = interiorLayerNamesOf(bodyWith(section));
  assert.equal(names.get("0/0/0")?.type, "text");
  assert.equal(names.get("0/0/0")?.name, "Hello world");
  assert.equal(names.get("0/0/0/0")?.name, "world");
  assert.equal(names.get("0/0")?.name, "Hello world");
  const link = namingNode("0/0/0", { text: "read", hasText: true }, { tag: "a", role: "button" });
  const linked = namingNode(
    "0/0",
    { text: "read", hasText: true },
    { tag: "p", role: "column", styles: { display: "block" } },
    [link],
  );
  assert.equal(nameOf(linked)?.type, "text");
  assert.equal(nameOf(linked)?.name, "read");
});

test("input kinds button, submit, reset and image are Buttons", () => {
  for (const inputType of ["button", "submit", "reset", "image"]) {
    assert.equal(nameOf(namingNode("0/0", { inputType }, { tag: "input", role: "text" }))?.type, "button", inputType);
  }
  assert.equal(
    nameOf(namingNode("0/0", { inputType: "image", label: "Send" }, { tag: "input", role: "text" }))?.name,
    "Send",
  );
});

test("hasPaint treats every zero-alpha color as transparent and reads several border widths", () => {
  const shape = (styles: InteriorStyles): string | undefined =>
    nameOf(node("0/0", { tag: "div", role: "text", styles }))?.type;
  assert.equal(shape({ "background-color": "rgba(255, 0, 0, 0)" }), "group");
  assert.equal(shape({ "background-color": "rgb(0 0 0 / 0)" }), "group");
  assert.equal(shape({ "background-color": "rgba(10, 20, 30, 0.5)" }), "shape");
  assert.equal(shape({ "border-width": "0px 0px 1px", "border-style": "solid", "border-color": "#000000" }), "shape");
  assert.equal(shape({ "border-width": "0px 0px 1px", "border-style": "none" }), "group");
  assert.equal(shape({ "border-width": "0px 0px 0px", "border-style": "solid" }), "group");
});

test("a visible author contenteditable element is Text with no name and is never a wrapper", () => {
  const editable = namingNode("0/0", { hasText: true }, { tag: "div", role: "column", styles: { display: "block" } }, [
    namingNode("0/0/0", { text: "More", hasText: true }, { tag: "span", role: "text" }),
  ]);
  assert.deepEqual(nameOf(editable), { type: "text", name: null, hidden: false });
  const rows = flattenRows(interiorDisplayedTreeOf({ root: bodyWith(editable) }).root);
  assert.equal(
    rows.some((entry) => entry.id === "0/0"),
    true,
  );
});

test("br, wbr, source, track, param, option, optgroup and datalist have no rows and are not counted", () => {
  const details = node("0/0", { tag: "details", role: "column" }, [
    node("0/0/0", { tag: "br", role: "text" }),
    node("0/0/1", { tag: "wbr", role: "text" }),
    node("0/0/2", { tag: "source", role: "text" }),
    node("0/0/3", { tag: "track", role: "text" }),
    node("0/0/4", { tag: "param", role: "text" }),
    node("0/0/5", { tag: "datalist", role: "text" }, [node("0/0/5/0", { tag: "option", role: "text" })]),
  ]);
  const root = bodyWith(details, namingNode("0/1", { text: "Visible", hasText: true }, { tag: "p", role: "text" }));
  const tree = interiorDisplayedTreeOf({ root });
  assert.equal(tree.count, 3);
  assert.deepEqual(
    flattenRows(tree.root).map((entry) => [entry.id, entry.row.type, entry.row.name]),
    [
      ["0", "artboard", null],
      ["0/0", "group", null],
      ["0/1", "text", "Visible"],
    ],
  );
});

test("a container prefers its explicit name over its label, heading and text", () => {
  const named = namingNode(
    "0/0",
    { name: "Recent block", label: "Label", text: "Own text", hasText: true },
    { tag: "section", role: "column", styles: { "background-color": "#ffffff" } },
    [namingNode("0/0/0", { text: "Heading", hasText: true }, { tag: "h2", role: "text" })],
  );
  assert.equal(nameOf(named)?.name, "Recent block");
  const symbolOnly = namingNode(
    "0/0",
    { name: "!!!", hasText: true },
    { tag: "section", role: "column", styles: { "background-color": "#ffffff" } },
    [namingNode("0/0/0", { text: "Heading", hasText: true }, { tag: "h2", role: "text" })],
  );
  assert.equal(nameOf(symbolOnly)?.name, "Heading");
});

test("sibling wrappers stay collapsed and their promoted children are numbered", () => {
  const left = node("0/0", { tag: "div", role: "column" }, [
    namingNode("0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
  ]);
  const right = node("0/1", { tag: "div", role: "column" }, [
    namingNode("0/1/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
  ]);
  const tree = interiorDisplayedTreeOf({ root: bodyWith(left, right) });
  assert.equal(tree.count, 3);
  assert.deepEqual(
    flattenRows(tree.root).map((entry) => [entry.id, entry.depth, entry.row.type, entry.row.name, entry.row.number]),
    [
      ["0", 0, "artboard", null, null],
      ["0/0/0", 1, "button", "Save", 1],
      ["0/1/0", 1, "button", "Save", 2],
    ],
  );
});

test("an unpainted wrapper collapses around a painted wrapper that stays", () => {
  const inner = node("0/0/0", { tag: "div", role: "column", styles: { "background-color": "#ffffff" } }, [
    namingNode("0/0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
  ]);
  const outer = node("0/0", { tag: "div", role: "column" }, [inner]);
  const tree = interiorDisplayedTreeOf({ root: bodyWith(outer) });
  assert.deepEqual(
    flattenRows(tree.root).map((entry) => [entry.id, entry.depth, entry.row.type]),
    [
      ["0", 0, "artboard"],
      ["0/0/0", 1, "column"],
      ["0/0/0/0", 2, "button"],
    ],
  );
});

test("a table inside a table, a figure and a fieldset keep their captured labels", () => {
  const outerTable = namingNode("0/0", { label: "Outer caption" }, { tag: "table", role: "column" }, [
    namingNode("0/0/0", { text: "Outer caption", hasText: true }, { tag: "caption", role: "text" }),
    namingNode("0/0/1", { label: "Inner caption" }, { tag: "table", role: "column" }, [
      namingNode("0/0/1/0", { text: "Inner caption", hasText: true }, { tag: "caption", role: "text" }),
      node("0/0/1/1", { tag: "tr", role: "row" }, [
        namingNode("0/0/1/1/0", { text: "Cell", hasText: true }, { tag: "td", role: "text" }),
      ]),
    ]),
  ]);
  const figure = namingNode("0/1", { label: "Chart" }, { tag: "figure", role: "column" }, [
    namingNode("0/1/0", { text: "Chart", hasText: true }, { tag: "figcaption", role: "text" }),
  ]);
  const fieldset = namingNode("0/2", { label: "Choices" }, { tag: "fieldset", role: "column" }, [
    namingNode("0/2/0", { text: "Choices", hasText: true }, { tag: "legend", role: "text" }),
  ]);
  const root = bodyWith(outerTable, figure, fieldset);
  const names = interiorLayerNamesOf(root);
  assert.deepEqual(names.get("0/0"), { type: "table", name: "Outer caption", hidden: false });
  assert.deepEqual(names.get("0/0/1"), { type: "table", name: "Inner caption", hidden: false });
  assert.deepEqual(names.get("0/1"), { type: "column", name: "Chart", hidden: false });
  assert.deepEqual(names.get("0/2"), { type: "column", name: "Choices", hidden: false });
  const tree = interiorDisplayedTreeOf({ root });
  assert.deepEqual(
    flattenRows(tree.root)
      .filter((entry) => ["0/0", "0/0/1", "0/1", "0/2"].includes(entry.id))
      .map((entry) => [entry.id, entry.row.type, entry.row.name]),
    [
      ["0/0", "table", "Outer caption"],
      ["0/0/1", "table", "Inner caption"],
      ["0/1", "column", "Chart"],
      ["0/2", "column", "Choices"],
    ],
  );
});

test("an svg shows only its icon row until a part is selected", () => {
  const root = bodyWith(
    node("0/0", { tag: "svg", role: "graphic" }, [
      node("0/0/0", { tag: "g", role: "graphic" }, [node("0/0/0/0", { tag: "path", role: "graphic" })]),
    ]),
  );
  const plain = interiorDisplayedTreeOf({ root });
  assert.equal(plain.count, 2);
  assert.deepEqual(
    flattenRows(plain.root).map((entry) => [entry.id, entry.row.type, entry.row.children.length]),
    [
      ["0", "artboard", 1],
      ["0/0", "icon", 0],
    ],
  );
  const selected = interiorDisplayedTreeOf({ root, selected: "0/0/0/0" });
  assert.equal(selected.count, 2);
  assert.deepEqual(
    flattenRows(selected.root).map((entry) => [entry.id, entry.depth, entry.row.type, entry.row.forcedOpen]),
    [
      ["0", 0, "artboard", false],
      ["0/0", 1, "icon", true],
      ["0/0/0", 2, "column", true],
      ["0/0/0/0", 3, "group", true],
    ],
  );
});

test("display contents, aria-hidden and opacity zero text still names its container", () => {
  const section = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
    namingNode(
      "0/0/0",
      { text: "Contents", hasText: true },
      { tag: "p", role: "text", styles: { display: "contents", opacity: "0" } },
    ),
    namingNode("0/0/1", { text: "Decorative", hasText: true }, { tag: "p", role: "text" }),
  ]);
  const names = interiorLayerNamesOf(bodyWith(section));
  assert.equal(names.get("0/0/0")?.name, "Contents");
  assert.equal(names.get("0/0/1")?.name, "Decorative");
  assert.equal(names.get("0/0")?.name, "Contents");
});

test("emoji, combining marks, Arabic and Hebrew names stay whole", () => {
  const family = "👨‍👩‍👧‍👦";
  const combined = "e\u0301".repeat(80);
  const arabic = "مرحبا بالعالم";
  const hebrew = "שלום עולם";
  const section = node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
    namingNode("0/0/0", { text: arabic, hasText: true }, { tag: "h2", role: "text" }),
  ]);
  const names = interiorLayerNamesOf(
    bodyWith(
      section,
      namingNode("0/1", { label: hebrew }, { tag: "button", role: "button" }),
      namingNode("0/2", { label: combined }, { tag: "img", role: "graphic" }),
      namingNode("0/3", { text: family, hasText: true }, { tag: "button", role: "button" }),
    ),
  );
  assert.equal(names.get("0/0/0")?.name, arabic);
  assert.equal(names.get("0/0")?.name, arabic);
  assert.equal(names.get("0/1")?.name, hebrew);
  assert.equal(names.get("0/2")?.name, combined);
  assert.equal(names.get("0/3")?.name, family);
});

test("the Orders example produces the complete displayed labels and depths", () => {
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
  const root = node("0", { tag: "html", role: "column" }, [
    node("0/0", { tag: "head", role: "column" }, [node("0/0/0", { tag: "meta", role: "text" })]),
    node("0/1", { tag: "body", role: "column" }, [
      node("0/1/0", { tag: "div", role: "column" }, [node("0/1/0/0", { tag: "div", role: "column" }, [section])]),
      node("0/1/1", { tag: "script", role: "text" }),
    ]),
  ]);
  const tree = interiorDisplayedTreeOf({ root, artboardName: "Orders" });
  assert.equal(tree.count, 12);
  const rows = flattenRows(tree.root).map((entry) => [entry.depth, entry.row.type, entry.row.name]);
  assert.deepEqual(rows, [
    [0, "artboard", "Orders"],
    [1, "column", "Recent purchases this week"],
    [2, "heading", "Recent purchases this week"],
    [2, "row", "Juniper desk lamp"],
    [3, "text", "Juniper desk lamp"],
    [3, "button", "View order"],
    [2, "row", "Oak side table"],
    [3, "text", "Oak side table"],
    [3, "button", "View order"],
    [2, "row", null],
    [3, "button", "Close"],
    [3, "image", "Walnut tray"],
  ]);
  assert.equal(
    flattenRows(tree.root).every((entry) => entry.row.number === null),
    true,
  );
});

const TECHNICAL_LAYER_TAGS = new Set([
  "head",
  "script",
  "style",
  "template",
  "noscript",
  "meta",
  "link",
  "title",
  "base",
  "br",
  "wbr",
  "source",
  "track",
  "param",
  "option",
  "optgroup",
  "datalist",
]);

const selectableIdsOf = (root: InteriorNode): string[] => {
  const ids: string[] = [];
  const walk = (node: InteriorNode): void => {
    const tag = node.tag.toLowerCase();
    if (TECHNICAL_LAYER_TAGS.has(tag)) return;
    if (tag === "input" && (node.naming?.inputType ?? "").toLowerCase() === "hidden") return;
    ids.push(node.id);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return ids;
};

const generatedLayerRoots = (): readonly InteriorNode[] => [
  bodyWith(
    node("0/0", { tag: "div", role: "column" }, [
      namingNode("0/0/0", { text: "A", hasText: true }, { tag: "p", role: "text" }),
    ]),
    namingNode("0/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  bodyWith(
    node("0/0", { tag: "div", role: "column" }, [
      node("0/0/0", { tag: "div", role: "column" }, [
        namingNode("0/0/0/0", { text: "A", hasText: true }, { tag: "p", role: "text" }),
      ]),
    ]),
    namingNode("0/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  bodyWith(
    node("0/0", { tag: "svg", role: "graphic" }, [
      node("0/0/0", { tag: "g", role: "graphic" }, [node("0/0/0/0", { tag: "path", role: "graphic" })]),
    ]),
    namingNode("0/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  bodyWith(
    node("0/0", { tag: "svg", role: "graphic" }, [
      node("0/0/0", { tag: "g", role: "graphic" }, [
        node("0/0/0/0", { tag: "g", role: "graphic" }, [node("0/0/0/0/0", { tag: "path", role: "graphic" })]),
      ]),
    ]),
    namingNode("0/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  bodyWith(
    node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
      node("0/0/0", { tag: "div", role: "column" }, [
        namingNode("0/0/0/0", { text: "A", hasText: true }, { tag: "p", role: "text" }),
      ]),
      node("0/0/1", { tag: "svg", role: "graphic" }, [
        node("0/0/1/0", { tag: "g", role: "graphic" }, [node("0/0/1/0/0", { tag: "path", role: "graphic" })]),
      ]),
    ]),
    namingNode("0/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  bodyWith(
    node("0/0", { tag: "div", role: "column" }, [
      node("0/0/0", { tag: "svg", role: "graphic" }, [
        node("0/0/0/0", { tag: "g", role: "graphic" }, [node("0/0/0/0/0", { tag: "path", role: "graphic" })]),
      ]),
    ]),
    namingNode("0/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
];

test("for generated wrapper and svg trees removing selectionOnly rows leaves the unselected tree", () => {
  for (const root of generatedLayerRoots()) {
    const unselected = interiorDisplayedTreeOf({ root });
    const unselectedRows = flattenRows(unselected.root);
    assert.equal(
      unselectedRows.every((entry) => entry.row.selectionOnly === false),
      true,
      root.id,
    );
    const unselectedIds = unselectedRows.map((entry) => entry.id);
    for (const selected of selectableIdsOf(root)) {
      const tree = interiorDisplayedTreeOf({ root, selected });
      assert.equal(tree.count, unselected.count, `count with ${selected}`);
      const rows = flattenRows(tree.root);
      const kept = rows.filter((entry) => !entry.row.selectionOnly);
      const extra = rows.filter((entry) => entry.row.selectionOnly);
      assert.deepEqual(
        kept.map((entry) => entry.id),
        unselectedIds,
        `kept rows with ${selected}`,
      );
      assert.equal(
        extra.every((entry) => !unselectedIds.includes(entry.id)),
        true,
        `extra ids with ${selected}`,
      );
      for (const entry of rows) {
        if (entry.row.type === "icon") assert.equal(entry.row.selectionOnly, false, `svg row with ${selected}`);
      }
    }
  }
});
