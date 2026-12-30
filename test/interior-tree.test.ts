import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTERIOR_ROLE_GLYPH,
  INTERIOR_TREE_LIMIT,
  INTERIOR_TREE_ROOT,
  INTERIOR_TREE_STEP,
  interiorDisplayedTreeForOf,
  interiorTreeAccessibleNameOf,
  interiorTreeCountOf,
  interiorTreeDropPlacementOf,
  interiorTreeFocusAfterOf,
  interiorTreeFocusStepOf,
  interiorTreeLimitNext,
  interiorTreeReveal,
  interiorTreeRowAcceptsChildrenOf,
  interiorTreeToggle,
  interiorTreeTypeSearchOf,
  interiorTreeViewOf,
  type InteriorTreeRow,
} from "../apps/dashboard/src/canvas/interior-tree.ts";
import { interiorLayerLabelOf } from "../apps/dashboard/src/canvas/interior-layer-name.ts";
import {
  INTERIOR_ROLES,
  type InteriorNode,
  type InteriorNaming,
  type InteriorSnapshot,
  type InteriorTruncation,
} from "../packages/domain/src/html/interior-protocol.ts";

const node = (
  id: string,
  overrides: Partial<Omit<InteriorNode, "children">> = {},
  children: readonly InteriorNode[] = [],
): InteriorNode => ({
  id,
  tag: "div",
  role: "column",
  box: { x: 0, y: 0, width: 10, height: 10 },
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

const snapshotOf = (root: InteriorNode, truncation: readonly InteriorTruncation[] = []): InteriorSnapshot => ({
  root,
  digest: "0000000000000000",
  nodes: interiorTreeCountOf(root),
  depth: 4,
  bytes: 512,
  truncated: truncation.length > 0,
  truncation,
});

const htmlWith = (...bodyChildren: InteriorNode[]): InteriorSnapshot =>
  snapshotOf(
    node("0", { tag: "html", role: "column" }, [
      node("0/0", { tag: "head", role: "column" }),
      node("0/1", { tag: "body", role: "column" }, bodyChildren),
    ]),
  );

const fixture = (): InteriorSnapshot =>
  htmlWith(
    node(
      "0/1/0",
      {
        tag: "section",
        role: "column",
        styles: { display: "flex", "flex-direction": "column" },
      },
      [
        namingNode("0/1/0/0", { text: "Recent purchases", hasText: true }, { tag: "h2", role: "text" }),
        namingNode("0/1/0/1", { text: "Juniper desk lamp", hasText: true }, { tag: "p", role: "text" }),
        namingNode("0/1/0/2", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
        namingNode("0/1/0/3", { label: "Walnut tray" }, { tag: "img", role: "graphic" }),
      ],
    ),
    namingNode("0/1/1", { text: "Docs", hasText: true }, { tag: "a", role: "button" }),
    namingNode("0/1/2", { hidden: true, hasText: true }, { tag: "p", role: "text" }),
  );

const idsOf = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id);

test("the default view lists the artboard row and its body children with the new row fields", () => {
  const view = interiorTreeViewOf({
    snapshot: fixture(),
    expanded: [INTERIOR_TREE_ROOT, "0/1/0"],
    artboardName: "Orders",
  });
  assert.equal(view.available, true);
  assert.equal(view.bodyId, "0/1");
  assert.equal(view.total, 8);
  assert.deepEqual(idsOf(view.rows), ["0", "0/1/0", "0/1/0/0", "0/1/0/1", "0/1/0/2", "0/1/0/3", "0/1/1", "0/1/2"]);
  const artboard = view.rows[0];
  assert.equal(artboard?.artboard, true);
  assert.equal(artboard?.depth, 0);
  assert.equal(artboard?.parentId, null);
  assert.equal(artboard?.tag, "html");
  assert.equal(artboard?.type, "artboard");
  assert.equal(artboard?.word, "Artboard");
  assert.equal(artboard?.name, "Orders");
  assert.equal(artboard?.accessibleName, "Orders");
  assert.equal(artboard?.branch, true);
  assert.equal(artboard?.expanded, true);
  assert.equal(artboard?.selected, false);
  assert.equal(artboard?.link, false);
  const section = view.rows[1];
  assert.equal(section?.artboard, false);
  assert.equal(section?.depth, 1);
  assert.equal(section?.parentId, "0");
  assert.equal(section?.tag, "section");
  assert.equal(section?.role, "column");
  assert.equal(section?.type, "column");
  assert.equal(section?.word, "Column");
  assert.equal(section?.name, "Recent purchases");
  assert.equal(section?.accessibleName, "Column Recent purchases");
  assert.equal(section?.branch, true);
  assert.equal(section?.expanded, true);
  assert.equal(section?.children, 4);
  assert.equal(section?.link, false);
  const heading = view.rows[2];
  assert.equal(heading?.parentId, "0/1/0");
  assert.equal(heading?.depth, 2);
  assert.equal(heading?.type, "heading");
  assert.equal(heading?.word, "Heading");
  assert.equal(heading?.accessibleName, "Heading Recent purchases");
  assert.equal(heading?.branch, false);
  assert.equal(heading?.expanded, false);
  const image = view.rows[5];
  assert.equal(image?.type, "image");
  assert.equal(image?.word, "Image");
  assert.equal(image?.name, "Walnut tray");
  assert.equal(image?.accessibleName, "Image Walnut tray");
  const link = view.rows[6];
  assert.equal(link?.type, "link");
  assert.equal(link?.link, true);
  assert.equal(link?.word, "Link");
  assert.equal(link?.accessibleName, "Link Docs");
  const hidden = view.rows[7];
  assert.equal(hidden?.hidden, true);
  assert.equal(hidden?.type, "text");
  assert.equal(hidden?.word, "Hidden text");
  assert.equal(hidden?.name, null);
  assert.equal(hidden?.accessibleName, "Hidden text");
});

test("the artboard row without a name reads Artboard and html and body highlight it", () => {
  const snapshot = fixture();
  const unnamed = interiorTreeViewOf({ snapshot });
  assert.equal(unnamed.rows[0]?.name, null);
  assert.equal(unnamed.rows[0]?.accessibleName, "Artboard");
  for (const selected of ["0", "0/1"]) {
    const view = interiorTreeViewOf({ snapshot, selected });
    assert.equal(view.rows[0]?.selected, true, selected);
    assert.equal(view.rows.filter((row) => row.selected).map((row) => row.id).length, 1);
  }
  const artboardOnly = interiorTreeViewOf({ snapshot, artboardSelected: true });
  assert.equal(artboardOnly.rows[0]?.selected, true);
  const withElement = interiorTreeViewOf({ snapshot, selected: "0/1/0", artboardSelected: true });
  assert.equal(withElement.rows[0]?.selected, false);
  assert.deepEqual(
    withElement.rows.filter((row) => row.selected).map((row) => row.id),
    ["0/1/0"],
  );
});

test("a selected wrapper appears open and a selected svg part keeps its chain open", () => {
  const wrapperSnapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "div", role: "column" }, [
        namingNode("0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
      ]),
    ]),
  );
  const wrapperView = interiorTreeViewOf({
    snapshot: wrapperSnapshot,
    expanded: [INTERIOR_TREE_ROOT],
    selected: "0/0",
  });
  assert.deepEqual(idsOf(wrapperView.rows), ["0", "0/0", "0/0/0"]);
  const wrapper = wrapperView.rows[1];
  assert.equal(wrapper?.type, "column");
  assert.equal(wrapper?.name, null);
  assert.equal(wrapper?.accessibleName, "Column");
  assert.equal(wrapper?.forcedOpen, true);
  assert.equal(wrapper?.expanded, true);
  assert.equal(wrapperView.rows[2]?.parentId, "0/0");

  const svgSnapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "svg", role: "graphic" }, [
        node("0/0/0", { tag: "g", role: "graphic" }, [node("0/0/0/0", { tag: "path", role: "graphic" })]),
      ]),
    ]),
  );
  const svgView = interiorTreeViewOf({
    snapshot: svgSnapshot,
    expanded: [INTERIOR_TREE_ROOT],
    selected: "0/0/0/0",
  });
  assert.deepEqual(idsOf(svgView.rows), ["0", "0/0", "0/0/0", "0/0/0/0"]);
  assert.equal(svgView.rows[1]?.type, "icon");
  assert.equal(svgView.rows[1]?.expanded, true);
  assert.equal(svgView.rows[1]?.forcedOpen, true);
  assert.equal(svgView.rows[2]?.expanded, true);
  assert.equal(svgView.rows[3]?.parentId, "0/0/0");
});

test("a selected collapsed wrapper is shown but not counted, and limits count only rendered layers", () => {
  const snapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "div", role: "column" }, [
        namingNode("0/0/0", { text: "A", hasText: true }, { tag: "p", role: "text" }),
      ]),
      namingNode("0/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
    ]),
  );
  const plain = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT] });
  assert.equal(plain.total, 3);
  assert.equal(plain.shown, 3);
  const selected = interiorTreeViewOf({
    snapshot,
    expanded: [INTERIOR_TREE_ROOT],
    selected: "0/0",
  });
  assert.deepEqual(idsOf(selected.rows), ["0", "0/0", "0/0/0", "0/1"]);
  assert.equal(selected.rows[1]?.selected, true);
  assert.equal(selected.total, 3);
  assert.equal(selected.shown, 3);
  assert.equal(selected.hidden, 0);
  assert.equal(selected.footer, null);
  assert.equal(selected.more, 0);
  for (const [limit, expected] of [
    [1, { ids: ["0"], shown: 1, hidden: 2, more: 3, footer: "… 2 more not shown" }],
    [2, { ids: ["0", "0/0"], shown: 1, hidden: 2, more: 2, footer: "… 2 more not shown" }],
    [3, { ids: ["0", "0/0", "0/0/0"], shown: 2, hidden: 1, more: 1, footer: "… 1 more not shown" }],
  ] as const) {
    const view = interiorTreeViewOf({
      snapshot,
      expanded: [INTERIOR_TREE_ROOT],
      selected: "0/0",
      limit,
    });
    assert.deepEqual(idsOf(view.rows), expected.ids);
    assert.equal(view.total, 3, `limit ${limit}`);
    assert.equal(view.shown, expected.shown, `limit ${limit}`);
    assert.equal(view.hidden, expected.hidden, `limit ${limit}`);
    assert.equal(view.more, expected.more, `limit ${limit}`);
    assert.equal(view.footer, expected.footer, `limit ${limit}`);
  }

  const nested = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "div", role: "column" }, [
        node("0/0/0", { tag: "div", role: "column" }, [
          namingNode("0/0/0/0", { text: "A", hasText: true }, { tag: "p", role: "text" }),
        ]),
      ]),
      namingNode("0/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
    ]),
  );
  const nestedView = interiorTreeViewOf({
    snapshot: nested,
    expanded: [INTERIOR_TREE_ROOT],
    selected: "0/0/0",
  });
  assert.deepEqual(idsOf(nestedView.rows), ["0", "0/0/0", "0/0/0/0", "0/1"]);
  assert.equal(nestedView.rows[1]?.selected, true);
  assert.equal(nestedView.total, 3);
  assert.equal(nestedView.shown, 3);
  assert.equal(nestedView.footer, null);
});

test("selected SVG parts below the svg row are shown but not counted at every limit", () => {
  const snapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "svg", role: "graphic" }, [
        node("0/0/0", { tag: "g", role: "graphic" }, [node("0/0/0/0", { tag: "path", role: "graphic" })]),
      ]),
      namingNode("0/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
    ]),
  );
  const selected = interiorTreeViewOf({
    snapshot,
    expanded: [INTERIOR_TREE_ROOT],
    selected: "0/0/0/0",
  });
  assert.deepEqual(idsOf(selected.rows), ["0", "0/0", "0/0/0", "0/0/0/0", "0/1"]);
  assert.equal(selected.total, 3);
  assert.equal(selected.shown, 3);
  assert.equal(selected.hidden, 0);
  assert.equal(selected.footer, null);
  assert.equal(selected.more, 0);
  for (const [limit, expected] of [
    [1, { shown: 1, hidden: 2, more: 4, footer: "… 2 more not shown" }],
    [2, { shown: 2, hidden: 1, more: 3, footer: "… 1 more not shown" }],
    [3, { shown: 2, hidden: 1, more: 2, footer: "… 1 more not shown" }],
    [4, { shown: 2, hidden: 1, more: 1, footer: "… 1 more not shown" }],
    [5, { shown: 3, hidden: 0, more: 0, footer: null }],
  ] as const) {
    const view = interiorTreeViewOf({
      snapshot,
      expanded: [INTERIOR_TREE_ROOT],
      selected: "0/0/0/0",
      limit,
    });
    assert.equal(view.total, 3, `limit ${limit}`);
    assert.equal(view.shown, expected.shown, `limit ${limit}`);
    assert.equal(view.hidden, expected.hidden, `limit ${limit}`);
    assert.equal(view.more, expected.more, `limit ${limit}`);
    assert.equal(view.footer, expected.footer, `limit ${limit}`);
  }
});

test("the default 300 row slice keeps a selected wrapper uncounted and reports the missing counted layers", () => {
  const others = Array.from({ length: 305 }, (_entry, index) =>
    namingNode(`0/${index + 1}`, { text: `Item ${index}`, hasText: true }, { tag: "p", role: "text" }),
  );
  const snapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "div", role: "column" }, [
        namingNode("0/0/0", { text: "A", hasText: true }, { tag: "p", role: "text" }),
      ]),
      ...others,
    ]),
  );
  const view = interiorTreeViewOf({
    snapshot,
    expanded: [INTERIOR_TREE_ROOT],
    selected: "0/0",
  });
  assert.equal(view.rows.length, INTERIOR_TREE_LIMIT);
  assert.equal(view.rows[1]?.selected, true);
  assert.equal(view.total, 307);
  assert.equal(view.shown, 299);
  assert.equal(view.hidden, 8);
  assert.equal(view.more, 8);
  assert.equal(view.footer, "… 8 more not shown");
});

test("technical elements and collapsed wrappers have no rows and are not counted", () => {
  const snapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "div", role: "column" }, [
        namingNode("0/0/0", { text: "Save", hasText: true }, { tag: "button", role: "button" }),
        node("0/0/1", { tag: "script", role: "text" }),
      ]),
      node("0/1", { tag: "style", role: "text" }),
      namingNode("0/2", { inputType: "hidden" }, { tag: "input", role: "text" }),
    ]),
  );
  const view = interiorTreeViewOf({ snapshot });
  assert.deepEqual(idsOf(view.rows), ["0", "0/0/0"]);
  assert.equal(view.total, 2);
  assert.equal(view.hidden, 0);
  assert.equal(view.footer, null);
  assert.equal(view.rows[1]?.parentId, "0");
});

test("siblings are numbered on the whole tree before the row limit and keep their labels", () => {
  const snapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
        namingNode("0/0/0", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
        namingNode("0/0/1", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
        namingNode("0/0/2", { text: "View order", hasText: true }, { tag: "button", role: "button" }),
      ]),
    ]),
  );
  const view = interiorTreeViewOf({ snapshot, expanded: ["0", "0/0"] });
  const buttons = view.rows.filter((row) => row.type === "button");
  assert.deepEqual(
    buttons.map((row) => [row.name, row.number, row.total, row.accessibleName]),
    [
      ["View order", 1, 3, "Button View order, 1 of 3"],
      ["View order", 2, 3, "Button View order, 2 of 3"],
      ["View order", 3, 3, "Button View order, 3 of 3"],
    ],
  );
  const limited = interiorTreeViewOf({ snapshot, expanded: ["0", "0/0"], limit: 4 });
  assert.deepEqual(
    limited.rows.filter((row) => row.type === "button").map((row) => [row.number, row.total]),
    [
      [1, 3],
      [2, 3],
    ],
  );
});

test("a large tree shows the limit, reports the tree count and Show more reveals the rest", () => {
  const children = Array.from({ length: 9 }, (_entry, index) =>
    namingNode(`0/${index}`, { text: `Item ${index}`, hasText: true }, { tag: "p", role: "text" }),
  );
  const snapshot = snapshotOf(node("0", { tag: "body" }, children));
  const view = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT], limit: 4 });
  assert.equal(view.rows.length, 4);
  assert.equal(view.total, 10);
  assert.equal(view.hidden, 6);
  assert.equal(view.more, 6);
  assert.equal(view.footer, "… 6 more not shown");
  const raised = interiorTreeViewOf({
    snapshot,
    expanded: [INTERIOR_TREE_ROOT],
    limit: interiorTreeLimitNext(4),
  });
  assert.equal(raised.rows.length, 10);
  assert.equal(raised.total, 10);
  assert.equal(raised.hidden, 0);
  assert.equal(raised.more, 0);
  assert.equal(raised.footer, null);
});

test("closed branches count toward the total but not toward Show more", () => {
  const snapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
        namingNode("0/0/0", { text: "One", hasText: true }, { tag: "p", role: "text" }),
        namingNode("0/0/1", { text: "Two", hasText: true }, { tag: "p", role: "text" }),
      ]),
    ]),
  );
  const view = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT] });
  assert.deepEqual(idsOf(view.rows), ["0", "0/0"]);
  assert.equal(view.total, 4);
  assert.equal(view.hidden, 2);
  assert.equal(view.more, 0);
  assert.equal(view.footer, "… 2 more not shown");
});

test("a large tree caps at the default row limit", () => {
  const children = Array.from({ length: 4999 }, (_entry, index) => node(`0/${index}`, { tag: "p", role: "text" }));
  const view = interiorTreeViewOf({ snapshot: snapshotOf(node("0", { tag: "body" }, children)) });
  assert.equal(view.rows.length, INTERIOR_TREE_LIMIT);
  assert.equal(view.total, 5000);
  assert.equal(view.more, 4700);
  assert.equal(view.hidden, 4700);
  assert.equal(interiorTreeLimitNext(INTERIOR_TREE_LIMIT), INTERIOR_TREE_LIMIT + INTERIOR_TREE_STEP);
});

test("a missing snapshot reports an unavailable tree and truncation reasons travel with the view", () => {
  const view = interiorTreeViewOf({ snapshot: null });
  assert.equal(view.available, false);
  assert.deepEqual(view.rows, []);
  assert.equal(view.total, 0);
  assert.equal(view.footer, null);
  assert.equal(view.more, 0);
  assert.equal(view.bodyId, "");
  assert.deepEqual(view.truncation, []);
  const truncated = interiorTreeViewOf({ snapshot: snapshotOf(fixture().root, ["depth", "nodes"]) });
  assert.deepEqual(truncated.truncation, ["depth", "nodes"]);
});

test("rows use the real node children for drop decisions", () => {
  const snapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "div", role: "text" }, [node("0/0/0", { tag: "script", role: "text" })]),
    ]),
  );
  const view = interiorTreeViewOf({ snapshot });
  const row = view.rows[1];
  assert.equal(row?.branch, false);
  assert.equal(row?.children, 1);
  assert.equal(row !== undefined && interiorTreeRowAcceptsChildrenOf(row), true);
  assert.equal(interiorTreeRowAcceptsChildrenOf({ role: "text", children: 0 }), false);
  assert.equal(interiorTreeRowAcceptsChildrenOf({ role: "graphic", children: 0 }), false);
  assert.equal(interiorTreeRowAcceptsChildrenOf({ role: "column", children: 0 }), true);
  assert.equal(interiorTreeRowAcceptsChildrenOf({ role: "text", children: 2 }), true);
  assert.equal(interiorTreeDropPlacementOf({ pointerY: 1, top: 0, height: 40, container: true }), "before");
  assert.equal(interiorTreeDropPlacementOf({ pointerY: 20, top: 0, height: 40, container: true }), "inside");
  assert.equal(interiorTreeDropPlacementOf({ pointerY: 39, top: 0, height: 40, container: true }), "after");
});

test("the displayed tree cache keeps only the last selection for a snapshot", () => {
  const snapshot = fixture();
  const first = interiorDisplayedTreeForOf(snapshot, "0/1/0");
  const second = interiorDisplayedTreeForOf(snapshot, "0/1/0");
  assert.equal(first, second);
  const other = interiorDisplayedTreeForOf(snapshot, null);
  assert.notEqual(first, other);
  assert.equal(interiorDisplayedTreeForOf(snapshot, null), other);
  const again = interiorDisplayedTreeForOf(snapshot, "0/1/0");
  assert.notEqual(again, first);
  assert.equal(interiorDisplayedTreeForOf(snapshot, "0/1/0"), again);
  interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT], selected: "0/1/0" });
  interiorTreeViewOf({
    snapshot,
    expanded: [INTERIOR_TREE_ROOT, "0/1/0"],
    selected: "0/1/0",
    limit: 2,
  });
  assert.equal(interiorDisplayedTreeForOf(snapshot, "0/1/0"), again);
  const otherAgain = interiorDisplayedTreeForOf(snapshot, null);
  assert.notEqual(otherAgain, other);
});

test("expand, collapse and reveal helpers keep their behaviour", () => {
  assert.deepEqual(interiorTreeToggle([], "0/0"), ["0/0"]);
  assert.deepEqual(interiorTreeToggle(["0"], "0/0"), ["0", "0/0"]);
  assert.deepEqual(interiorTreeToggle(["0", "0/0"], "0/0"), ["0"]);
  assert.deepEqual(interiorTreeToggle(["0", "0/0"], "0/9"), ["0", "0/0", "0/9"]);
  assert.deepEqual(interiorTreeReveal("0/0/1/0"), ["0", "0/0", "0/0/1"]);
  assert.deepEqual(interiorTreeReveal(INTERIOR_TREE_ROOT), []);
  assert.deepEqual(interiorTreeReveal("not-a-path"), []);
  const selectedId = "0/1/0/2";
  const expanded = [...new Set([...interiorTreeReveal(selectedId), selectedId])];
  const view = interiorTreeViewOf({ snapshot: fixture(), expanded, selected: selectedId });
  assert.equal(view.rows.find((entry) => entry.id === selectedId)?.depth, 2);
  assert.equal(view.rows.find((entry) => entry.id === selectedId)?.selected, true);
});

test("focus step and type search helpers move through displayed rows", () => {
  const view = interiorTreeViewOf({
    snapshot: fixture(),
    expanded: [INTERIOR_TREE_ROOT, "0/1/0"],
    artboardName: "Orders",
  });
  const rows = view.rows;
  assert.equal(interiorTreeFocusStepOf(rows, "0", "next"), "0/1/0");
  assert.equal(interiorTreeFocusStepOf(rows, "0/1/0", "previous"), "0");
  assert.equal(interiorTreeFocusStepOf(rows, "0", "first"), "0");
  assert.equal(interiorTreeFocusStepOf(rows, "0", "last"), "0/1/2");
  assert.equal(interiorTreeFocusStepOf(rows, "0", "previous"), "0");
  assert.equal(interiorTreeFocusStepOf(rows, "0/1/2", "next"), "0/1/2");
  assert.equal(interiorTreeTypeSearchOf(rows, "0", "hea"), "0/1/0/0");
  assert.equal(interiorTreeTypeSearchOf(rows, "0/1/2", "b"), "0/1/0/2");
  assert.equal(interiorTreeTypeSearchOf(rows, "0", "row"), null);
  assert.equal(interiorTreeTypeSearchOf(rows, "0", "link"), "0/1/1");
  assert.equal(interiorTreeTypeSearchOf(rows, "0", "orders"), "0");
});

test("typing search keeps the focused row while extending and matches only names or type words", () => {
  const rows = [
    { id: "0", name: "Orders", word: "Artboard", type: "artboard" },
    { id: "1", name: "Juniper", word: "Column", type: "column" },
    { id: "2", name: "Jute", word: "Column", type: "column" },
  ];
  assert.equal(interiorTreeTypeSearchOf(rows, "0", "j"), "1");
  assert.equal(interiorTreeTypeSearchOf(rows, "0", "j", false), "1");
  assert.equal(interiorTreeTypeSearchOf(rows, "1", "ju", true), "1");
  assert.equal(interiorTreeTypeSearchOf(rows, "1", "ju", false), "2");
  assert.equal(interiorTreeTypeSearchOf(rows, "0", "column"), "1");
  const fieldRows = [{ id: "0", name: "Settings", word: "Text field", type: "text-field" }];
  assert.equal(interiorTreeTypeSearchOf(fieldRows, "0", "text-field", true), null);
  const menuRows = [{ id: "0", name: "Settings", word: "Menu item", type: "menu-item" }];
  assert.equal(interiorTreeTypeSearchOf(menuRows, "0", "menu", true), "0");
  assert.equal(interiorTreeTypeSearchOf(menuRows, "0", "menu-item", true), null);
});

test("focus goes to the first displayed child when a wrapper disappears and to the closed row when a branch closes", () => {
  const previous = [
    { id: "0", parentId: null },
    { id: "0/0", parentId: "0" },
    { id: "0/0/0", parentId: "0/0" },
    { id: "0/1", parentId: "0" },
    { id: "0/1/0", parentId: "0/1" },
  ];
  const wrapperNext = [
    { id: "0", parentId: null },
    { id: "0/0/0", parentId: "0" },
    { id: "0/1", parentId: "0" },
  ];
  assert.equal(interiorTreeFocusAfterOf({ previousRows: previous, nextRows: wrapperNext, focusedId: "0/0" }), "0/0/0");
  const branchNext = [
    { id: "0", parentId: null },
    { id: "0/0", parentId: "0" },
    { id: "0/1", parentId: "0" },
  ];
  assert.equal(interiorTreeFocusAfterOf({ previousRows: previous, nextRows: branchNext, focusedId: "0/1/0" }), "0/1");
  assert.equal(interiorTreeFocusAfterOf({ previousRows: previous, nextRows: previous, focusedId: "0/1" }), "0/1");
  assert.equal(interiorTreeFocusAfterOf({ previousRows: previous, nextRows: branchNext, focusedId: null }), null);
});

test("a heading text change keeps the open branch, selection and focused id with the new name", () => {
  const before = htmlWith(
    node("0/1/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
      namingNode("0/1/0/0", { text: "Old heading", hasText: true }, { tag: "h2", role: "text" }),
    ]),
  );
  const after = htmlWith(
    node("0/1/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
      namingNode("0/1/0/0", { text: "New heading", hasText: true }, { tag: "h2", role: "text" }),
    ]),
  );
  const expanded = [INTERIOR_TREE_ROOT, "0/1/0"];
  const previous = interiorTreeViewOf({ snapshot: before, expanded, selected: "0/1/0/0", artboardName: "Orders" });
  const next = interiorTreeViewOf({ snapshot: after, expanded, selected: "0/1/0/0", artboardName: "Orders" });
  assert.deepEqual(idsOf(next.rows), idsOf(previous.rows));
  assert.equal(previous.rows.find((row) => row.id === "0/1/0/0")?.accessibleName, "Heading Old heading");
  assert.equal(next.rows.find((row) => row.id === "0/1/0/0")?.accessibleName, "Heading New heading");
  assert.equal(next.rows.find((row) => row.id === "0/1/0/0")?.selected, true);
  assert.equal(next.rows.find((row) => row.id === "0/1/0")?.expanded, true);
  assert.equal(
    interiorTreeFocusAfterOf({
      previousRows: previous.rows,
      nextRows: next.rows,
      focusedId: "0/1/0/0",
    }),
    "0/1/0/0",
  );
});

test("a document with no visible elements shows only the artboard row without a branch", () => {
  const snapshot = snapshotOf(
    node("0", { tag: "html", role: "column" }, [
      node("0/0", { tag: "head", role: "column" }, [node("0/0/0", { tag: "title", role: "text" })]),
      node("0/1", { tag: "body", role: "column" }, [
        node("0/1/0", { tag: "script", role: "text" }),
        node("0/1/1", { tag: "style", role: "text" }),
      ]),
    ]),
  );
  const view = interiorTreeViewOf({ snapshot, artboardName: "Orders" });
  assert.deepEqual(idsOf(view.rows), ["0"]);
  assert.equal(view.rows[0]?.artboard, true);
  assert.equal(view.rows[0]?.branch, false);
  assert.equal(view.rows[0]?.expanded, false);
  assert.equal(view.total, 1);
});

test("305 equal siblings keep their numbers when Show more reveals the rest", () => {
  const buttons = Array.from({ length: 305 }, (_entry, index) =>
    namingNode(`0/${index}`, { text: "Save", hasText: true }, { tag: "button", role: "button" }),
  );
  const snapshot = snapshotOf(node("0", { tag: "body" }, buttons));
  const limited = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT] });
  assert.equal(limited.rows.length, INTERIOR_TREE_LIMIT);
  assert.equal(limited.total, 306);
  assert.equal(limited.more, 6);
  assert.equal(limited.footer, "… 6 more not shown");
  const visible = limited.rows.filter((row) => row.type === "button");
  assert.equal(visible[0]?.accessibleName, "Button Save, 1 of 305");
  assert.equal(visible[1]?.accessibleName, "Button Save, 2 of 305");
  assert.equal(visible[visible.length - 1]?.accessibleName, "Button Save, 299 of 305");
  const raised = interiorTreeViewOf({
    snapshot,
    expanded: [INTERIOR_TREE_ROOT],
    limit: interiorTreeLimitNext(INTERIOR_TREE_LIMIT),
  });
  assert.equal(raised.rows.length, 306);
  assert.equal(raised.total, 306);
  assert.equal(raised.more, 0);
  assert.equal(raised.footer, null);
  const all = raised.rows.filter((row) => row.type === "button");
  assert.equal(all[0]?.accessibleName, "Button Save, 1 of 305");
  assert.equal(all[1]?.accessibleName, "Button Save, 2 of 305");
  assert.equal(all[all.length - 1]?.accessibleName, "Button Save, 305 of 305");
});

test("a truncated capture keeps captured names and falls back to the type word", () => {
  const snapshot = snapshotOf(
    node("0", { tag: "body" }, [
      node("0/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
        namingNode("0/0/0", { text: "Captured", hasText: true }, { tag: "h2", role: "text" }),
        node("0/0/1", { tag: "button", role: "button" }),
      ]),
    ]),
    ["depth", "bytes"],
  );
  const view = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT, "0/0"] });
  assert.deepEqual(view.truncation, ["depth", "bytes"]);
  assert.equal(view.rows.find((row) => row.id === "0/0")?.accessibleName, "Column Captured");
  assert.equal(view.rows.find((row) => row.id === "0/0/0")?.accessibleName, "Heading Captured");
  assert.equal(view.rows.find((row) => row.id === "0/0/1")?.accessibleName, "Button");
});

test("accessible names compose type, name and sibling number without quotation marks", () => {
  assert.equal(
    interiorTreeAccessibleNameOf({
      artboard: false,
      word: "Button",
      name: "View order",
      number: 2,
      total: 3,
    }),
    "Button View order, 2 of 3",
  );
  assert.equal(
    interiorTreeAccessibleNameOf({ artboard: false, word: "Row", name: null, number: 1, total: 2 }),
    "Row, 1 of 2",
  );
  assert.equal(
    interiorTreeAccessibleNameOf({ artboard: true, word: "Artboard", name: "Orders", number: null, total: 1 }),
    "Orders",
  );
  assert.equal(
    interiorTreeAccessibleNameOf({ artboard: true, word: "Artboard", name: null, number: null, total: 1 }),
    "Artboard",
  );
});

test("every role has its own glyph", () => {
  const glyphs = INTERIOR_ROLES.map((role) => INTERIOR_ROLE_GLYPH[role]);
  assert.equal(glyphs.length, 5);
  assert.equal(new Set(glyphs).size, 5);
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

const generatedLayerSnapshots = (): readonly InteriorSnapshot[] => [
  htmlWith(
    node("0/1/0", { tag: "div", role: "column" }, [
      namingNode("0/1/0/0", { text: "A", hasText: true }, { tag: "p", role: "text" }),
    ]),
    namingNode("0/1/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  htmlWith(
    node("0/1/0", { tag: "div", role: "column" }, [
      node("0/1/0/0", { tag: "div", role: "column" }, [
        namingNode("0/1/0/0/0", { text: "A", hasText: true }, { tag: "p", role: "text" }),
      ]),
    ]),
    namingNode("0/1/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  htmlWith(
    node("0/1/0", { tag: "svg", role: "graphic" }, [
      node("0/1/0/0", { tag: "g", role: "graphic" }, [node("0/1/0/0/0", { tag: "path", role: "graphic" })]),
    ]),
    namingNode("0/1/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  htmlWith(
    node("0/1/0", { tag: "svg", role: "graphic" }, [
      node("0/1/0/0", { tag: "g", role: "graphic" }, [
        node("0/1/0/0/0", { tag: "g", role: "graphic" }, [node("0/1/0/0/0/0", { tag: "path", role: "graphic" })]),
      ]),
    ]),
    namingNode("0/1/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  htmlWith(
    node("0/1/0", { tag: "section", role: "column", styles: { "background-color": "#ffffff" } }, [
      node("0/1/0/0", { tag: "div", role: "column" }, [
        namingNode("0/1/0/0/0", { text: "A", hasText: true }, { tag: "p", role: "text" }),
      ]),
      node("0/1/0/1", { tag: "svg", role: "graphic" }, [
        node("0/1/0/1/0", { tag: "g", role: "graphic" }, [node("0/1/0/1/0/0", { tag: "path", role: "graphic" })]),
      ]),
    ]),
    namingNode("0/1/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
  htmlWith(
    node("0/1/0", { tag: "div", role: "column" }, [
      node("0/1/0/0", { tag: "svg", role: "graphic" }, [
        node("0/1/0/0/0", { tag: "g", role: "graphic" }, [node("0/1/0/0/0/0", { tag: "path", role: "graphic" })]),
      ]),
    ]),
    namingNode("0/1/1", { text: "B", hasText: true }, { tag: "p", role: "text" }),
  ),
];

const comparableRowOf = (row: InteriorTreeRow) => ({
  id: row.id,
  tag: row.tag,
  role: row.role,
  type: row.type,
  word: row.word,
  name: row.name,
  number: row.number,
  total: row.total,
  hidden: row.hidden,
  link: row.link,
  artboard: row.artboard,
  accessibleName: row.accessibleName,
  children: row.children,
});

test("for generated wrapper and svg trees every selection and limit keeps shown within total and rows unchanged", () => {
  for (const snapshot of generatedLayerSnapshots()) {
    const ids = selectableIdsOf(snapshot.root);
    assert.ok(ids.length > 0);
    const unselected = interiorTreeViewOf({
      snapshot,
      expanded: ids,
      artboardName: "Orders",
      limit: ids.length + 32,
    });
    const unselectedIds = new Set(idsOf(unselected.rows));
    const unselectedRows = new Map(idsOf(unselected.rows).map((id, index) => [id, unselected.rows[index]]));
    const limits = [...new Set([1, 2, 3, 4, 5, unselected.total - 1, unselected.total, unselected.total + 1])].filter(
      (limit) => limit >= 1,
    );
    for (const selected of [null, ...ids]) {
      const full = interiorTreeViewOf({
        snapshot,
        expanded: ids,
        selected,
        artboardName: "Orders",
        limit: ids.length + 32,
      });
      assert.equal(full.total, unselected.total, `total with ${selected}`);
      assert.equal(full.shown, full.total, `all branches open with ${selected}`);
      assert.ok(full.shown <= full.total, `shown within total with ${selected}`);
      const extra = full.rows.filter((row) => !unselectedIds.has(row.id));
      const kept = full.rows.filter((row) => unselectedIds.has(row.id));
      assert.deepEqual(
        kept.map(comparableRowOf),
        idsOf(unselected.rows).map((id) => {
          const row = unselectedRows.get(id);
          assert.notEqual(row, undefined);
          return comparableRowOf(row as InteriorTreeRow);
        }),
        `rows without extras with ${selected}`,
      );
      assert.equal(
        extra.every((row) => row.selected || row.type === "column" || row.type === "group"),
        true,
        `extra rows remain selection or svg rows with ${selected}`,
      );
      for (const limit of limits) {
        const view = interiorTreeViewOf({
          snapshot,
          expanded: ids,
          selected,
          artboardName: "Orders",
          limit,
        });
        assert.equal(view.total, unselected.total, `limit ${limit} total with ${selected}`);
        assert.ok(view.shown >= 0 && view.shown <= view.total, `limit ${limit} shown with ${selected}`);
        assert.equal(view.hidden, view.total - view.shown, `limit ${limit} hidden with ${selected}`);
        assert.equal(
          view.footer,
          view.hidden > 0 ? `… ${view.hidden} more not shown` : null,
          `limit ${limit} footer with ${selected}`,
        );
      }
    }
  }
});

test("interiorLayerLabelOf returns the same label with and without a selection", () => {
  for (const snapshot of generatedLayerSnapshots()) {
    const ids = selectableIdsOf(snapshot.root);
    const expected = ids.map((id) => interiorLayerLabelOf(snapshot, id, "Orders"));
    for (const selected of [null, ...ids]) {
      interiorDisplayedTreeForOf(snapshot, selected);
      interiorTreeViewOf({ snapshot, expanded: ids, selected, artboardName: "Orders" });
      assert.deepEqual(
        ids.map((id) => interiorLayerLabelOf(snapshot, id, "Orders")),
        expected,
        `selected ${selected ?? "none"}`,
      );
    }
  }
});
