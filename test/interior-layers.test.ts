import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { InteriorLayers, interiorLayersMarkup } from "../apps/dashboard/src/canvas/interior-layers.ts";
import {
  INTERIOR_TREE_ROOT,
  interiorTreeDropPlacementOf,
  interiorTreeRowAcceptsChildrenOf,
  interiorTreeViewOf,
  type InteriorTreeView,
} from "../apps/dashboard/src/canvas/interior-tree.ts";
import {
  interiorPathIdOf,
  type InteriorNode,
  type InteriorSnapshot,
} from "../packages/domain/src/html/interior-protocol.ts";

type Element = { type: unknown; props: Record<string, unknown> };

const isElement = (value: unknown): value is Element =>
  typeof value === "object" && value !== null && "type" in value && "props" in value;

const childrenOf = (element: Element): unknown[] => {
  const children = element.props.children;
  if (children === null || children === undefined) return [];
  return Array.isArray(children) ? children.flat(Infinity) : [children];
};

const collect = (root: unknown, match: (element: Element) => boolean): Element[] => {
  const found: Element[] = [];
  const visit = (entry: unknown) => {
    if (!isElement(entry)) return;
    if (match(entry)) found.push(entry);
    for (const child of childrenOf(entry)) visit(child);
  };
  visit(root);
  return found;
};

const textOf = (element: Element): string =>
  childrenOf(element)
    .map((child) => (typeof child === "string" ? child : isElement(child) ? textOf(child) : ""))
    .join("");

const node = (path: readonly number[], overrides: Partial<InteriorNode> = {}): InteriorNode => ({
  id: interiorPathIdOf(path),
  tag: "div",
  role: "column",
  box: { x: 0, y: 0, width: 10, height: 10 },
  text: "",
  styles: {},
  inline: "",
  children: [],
  ...overrides,
});

const snapshot: InteriorSnapshot = {
  root: node([], {
    tag: "body",
    children: [
      node([0], {
        tag: "section",
        role: "row",
        children: [node([0, 0], { tag: "h1", role: "text", text: "Title" })],
      }),
      node([1], { tag: "a", role: "row", text: "Read more" }),
      node([2], { tag: "button", role: "button", text: "Save" }),
    ],
  }),
  digest: "0000000000000000",
  nodes: 5,
  depth: 2,
  bytes: 256,
  truncated: false,
  truncation: [],
};

const markup = (
  view: InteriorTreeView,
  handlers: {
    toggled?: string[];
    selected?: string[];
    more?: number;
  } = {},
) => {
  const toggled = handlers.toggled ?? [];
  const selected = handlers.selected ?? [];
  let showMore = 0;
  const element = interiorLayersMarkup({
    view,
    onToggle: (id) => toggled.push(id),
    onSelect: (id) => selected.push(id),
    onShowMore: () => {
      showMore += 1;
    },
  });
  return { element, toggled, selected, showMore: () => showMore };
};

const clickable = (element: Element): ((...args: unknown[]) => void) =>
  element.props.onClick as (...args: unknown[]) => void;

test("the section is a smoke render of the panel placeholder when there is no snapshot", () => {
  const { element } = markup(interiorTreeViewOf({ snapshot: null }));
  const sections = collect(element, (entry) => entry.type === "section");
  assert.equal(sections.length, 1);
  assert.equal(sections[0]?.props["aria-label"], "Element layers");
  assert.equal(sections[0]?.props["data-interior-available"], "false");
  const placeholders = collect(element, (entry) => entry.type === "p" && entry.props["role"] === "status");
  assert.equal(placeholders.length, 1);
  assert.equal(textOf(placeholders[0] as Element), "Element layers unavailable");
  assert.equal(collect(element, (entry) => entry.type === "ul").length, 0);
});

test("the layers section owns a class the selection overlay does not position", () => {
  const { element } = markup(interiorTreeViewOf({ snapshot: null }));
  const section = collect(element, (entry) => entry.type === "section")[0];
  assert.equal(section?.props["className"], "canvas-element-layers");
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  const rules = css.match(/^\.canvas-interior \{/gm) ?? [];
  assert.equal(rules.length, 1, "only the selection overlay defines .canvas-interior");
  assert.match(css, /^\.canvas-element-layers \{\s*display: grid;/m);
});

test("rows carry the role, the link marker and the tooltip of their node", () => {
  const view = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT] });
  const { element } = markup(view);
  const items = collect(element, (entry) => entry.props["role"] === "treeitem");
  assert.deepEqual(
    items.map((item) => item.props["data-node-id"]),
    ["0", "0/0", "0/1", "0/2"],
  );
  assert.deepEqual(
    items.map((item) => item.props["data-role"]),
    ["column", "row", "row", "button"],
  );
  assert.deepEqual(
    items.map((item) => item.props["data-link"]),
    ["false", "false", "true", "false"],
  );
  const linkRow = items[2] as Element;
  assert.equal(collect(linkRow, (entry) => entry.type === "svg").length, 2);
  const plainRow = items[3] as Element;
  assert.equal(collect(plainRow, (entry) => entry.type === "svg").length, 1);
  const select = collect(items[3] as Element, (entry) => entry.props["className"] === "canvas-interior-select")[0];
  assert.equal(select?.props["title"], "button: Save");
  assert.equal(select?.props["aria-label"], "button Save");
});

test("branches expose aria-expanded while leaves do not", () => {
  const collapsed = markup(interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT] })).element;
  const collapsedItems = collect(collapsed, (entry) => entry.props["role"] === "treeitem");
  assert.equal(collapsedItems[1]?.props["aria-expanded"], false);
  assert.equal(collapsedItems[2]?.props["aria-expanded"], undefined);
  const expanded = markup(interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT, "0/0"] })).element;
  const expandedItems = collect(expanded, (entry) => entry.props["role"] === "treeitem");
  assert.equal(expandedItems[1]?.props["aria-expanded"], true);
  assert.equal(expandedItems[2]?.props["aria-level"], 3);
});

test("the selected row is the only one marked as selected", () => {
  const view = interiorTreeViewOf({ snapshot, selected: "0/2" });
  const { element } = markup(view);
  const items = collect(element, (entry) => entry.props["role"] === "treeitem");
  assert.deepEqual(
    items.map((item) => item.props["aria-selected"]),
    [false, false, false, true],
  );
  assert.deepEqual(
    items.map((item) => item.props["data-selected"]),
    ["false", "false", "false", "true"],
  );
  const selectedItem = items[3] as Element;
  assert.match(String(selectedItem.props["className"]), /canvas-interior-item-selected/);
});

test("clicking a row selects its node and clicking a chevron toggles the branch", () => {
  const view = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT] });
  const { element, toggled, selected } = markup(view);
  const items = collect(element, (entry) => entry.props["role"] === "treeitem");
  const rowSelect = collect(items[2] as Element, (entry) => entry.props["className"] === "canvas-interior-select")[0];
  clickable(rowSelect as Element)();
  assert.deepEqual(selected, ["0/1"]);
  assert.deepEqual(toggled, []);
  const toggle = collect(items[1] as Element, (entry) => entry.props["className"] === "canvas-interior-toggle")[0];
  assert.equal(toggle?.props["aria-expanded"], false);
  clickable(toggle as Element)();
  assert.deepEqual(toggled, ["0/0"]);
  const leafToggle = collect(items[2] as Element, (entry) =>
    String(entry.props["className"]).includes("canvas-interior-toggle-empty"),
  );
  assert.equal(leafToggle[0]?.props["aria-hidden"], "true");
  assert.equal(leafToggle[0]?.props["aria-expanded"], undefined);
});

test("the footer and the show-more button report the nodes left out", () => {
  const children = Array.from({ length: 9 }, (_entry, index) => node([index], { tag: "p", role: "text" }));
  const big: InteriorSnapshot = {
    root: node([], { tag: "body", children }),
    digest: "0000000000000000",
    nodes: 10,
    depth: 1,
    bytes: 64,
    truncated: true,
    truncation: ["nodes"],
  };
  const view = interiorTreeViewOf({ snapshot: big, limit: 4 });
  const { element } = markup(view);
  const sections = collect(element, (entry) => entry.type === "section");
  assert.equal(sections[0]?.props["data-interior-truncation"], "nodes");
  const footer = collect(
    element,
    (entry) => entry.type === "p" && entry.props["className"] === "canvas-interior-footer",
  );
  assert.equal(textOf(footer[0] as Element), "… 6 more not shown");
  const more = collect(element, (entry) => entry.props["className"] === "canvas-interior-more")[0];
  assert.equal(textOf(more as Element), "Show more (6)");
});

test("the component is exported for the canvas panel", () => {
  assert.equal(typeof InteriorLayers, "function");
});

const dragMarkup = (
  view: InteriorTreeView,
  dragging: string | null,
  drop: { id: string; placement: "before" | "after" | "inside" } | null,
) => {
  const starts: string[] = [];
  const overs: string[] = [];
  const drops: string[] = [];
  let ends = 0;
  const element = interiorLayersMarkup({
    view,
    dragging,
    drop,
    onToggle: () => undefined,
    onSelect: () => undefined,
    onShowMore: () => undefined,
    onRowDragStart: (id) => starts.push(id),
    onRowDragOver: (id, placement) => overs.push(`${id}:${placement}`),
    onRowDrop: (id) => drops.push(id),
    onRowDragEnd: () => {
      ends += 1;
    },
  });
  return { element, starts, overs, drops, ends: () => ends };
};

test("dragging a row marks the source and the row the drop lands on", () => {
  const view = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT] });
  const { element } = dragMarkup(view, "0/1", { id: "0/0", placement: "inside" });
  const items = collect(element, (entry) => entry.props["role"] === "treeitem");
  const at = (id: string) => items.find((item) => item.props["data-node-id"] === id);
  assert.equal(at("0/0")?.props["data-drop"], "inside");
  assert.equal(at("0/1")?.props["data-dragging"], "true");
  assert.equal(at("0/2")?.props["data-drop"], undefined);
  assert.equal(at("0/2")?.props["data-dragging"], undefined);
  assert.equal(at("0/0")?.props.draggable, true);
  assert.equal(typeof at("0/0")?.props.onDragOver, "function");
  assert.equal(typeof at("0/0")?.props.onDrop, "function");
  assert.equal(typeof at("0/0")?.props.onDragEnd, "function");
});

test("the tree without a move handler never offers a drag", () => {
  const view = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT] });
  const { element } = markup(view);
  const items = collect(element, (entry) => entry.props["role"] === "treeitem");
  for (const item of items) {
    assert.equal(item.props.draggable, undefined);
    assert.equal(item.props.onDragStart, undefined);
    assert.equal(item.props["data-drop"], undefined);
  }
});

test("a drag over a row reports the placement the pointer asks for", () => {
  const view = interiorTreeViewOf({ snapshot, expanded: [INTERIOR_TREE_ROOT] });
  const { element, starts, overs, drops, ends } = dragMarkup(view, "0/2", { id: "0/0", placement: "before" });
  const items = collect(element, (entry) => entry.props["role"] === "treeitem");
  const section = items.find((item) => item.props["data-node-id"] === "0/0");
  assert.ok(section !== undefined);
  const start = section.props.onDragStart as (event: unknown) => void;
  start({ dataTransfer: { setData: () => undefined, effectAllowed: "" } });
  const over = section.props.onDragOver as (event: unknown) => void;
  over({
    preventDefault: () => undefined,
    clientY: 4,
    currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 40 }) },
  });
  const drop = section.props.onDrop as (event: unknown) => void;
  drop({ preventDefault: () => undefined });
  const end = section.props.onDragEnd as () => void;
  end();
  assert.deepEqual(starts, ["0/0"]);
  assert.deepEqual(overs, ["0/0:before"]);
  assert.deepEqual(drops, ["0/0"]);
  assert.equal(ends(), 1);
});

test("a row only claims a drop inside it when its element takes children", () => {
  assert.equal(interiorTreeRowAcceptsChildrenOf({ role: "text", children: 0 }), false);
  assert.equal(interiorTreeRowAcceptsChildrenOf({ role: "graphic", children: 0 }), false);
  assert.equal(interiorTreeRowAcceptsChildrenOf({ role: "column", children: 0 }), true);
  assert.equal(interiorTreeRowAcceptsChildrenOf({ role: "row", children: 0 }), true);
  assert.equal(interiorTreeRowAcceptsChildrenOf({ role: "text", children: 2 }), true);
});

test("the row placement is the shared drop math in row coordinates", () => {
  assert.equal(interiorTreeDropPlacementOf({ pointerY: 1, top: 0, height: 40, container: true }), "before");
  assert.equal(interiorTreeDropPlacementOf({ pointerY: 20, top: 0, height: 40, container: true }), "inside");
  assert.equal(interiorTreeDropPlacementOf({ pointerY: 39, top: 0, height: 40, container: true }), "after");
  assert.equal(interiorTreeDropPlacementOf({ pointerY: 19, top: 0, height: 40, container: false }), "before");
  assert.equal(interiorTreeDropPlacementOf({ pointerY: 21, top: 0, height: 40, container: false }), "after");
});
