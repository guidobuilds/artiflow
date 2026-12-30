import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  INTERIOR_LAYERS_NARROW_WIDTH,
  InteriorLayers,
  interiorLayersMarkup,
  interiorLayersNarrowOf,
  interiorLayersRevealOf,
  interiorTreeIndentOf,
  interiorTreeKeyActionOf,
} from "../apps/dashboard/src/canvas/interior-layers.ts";
import {
  INTERIOR_TREE_LIMIT,
  INTERIOR_TREE_ROOT,
  interiorTreeLimitNext,
  interiorTreeViewOf,
  type InteriorTreeRow,
  type InteriorTreeView,
} from "../apps/dashboard/src/canvas/interior-tree.ts";
import {
  interiorPathIdOf,
  type InteriorNode,
  type InteriorSnapshot,
} from "../packages/domain/src/html/interior-protocol.ts";
import { artboardPreviewKeyOf } from "../apps/dashboard/src/canvas/artboard-preview.ts";
import { dashboardCss } from "./helpers/dashboard-css.ts";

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
        role: "column",
        styles: { display: "flex", "flex-direction": "column" },
        children: [
          node([0, 0], {
            tag: "h2",
            role: "text",
            naming: { text: "Title", hasText: true },
          }),
          node([0, 1], {
            tag: "button",
            role: "button",
            naming: { text: "Save", hasText: true },
          }),
          node([0, 2], {
            tag: "button",
            role: "button",
            naming: { text: "Save", hasText: true },
          }),
        ],
      }),
      node([1], { tag: "a", role: "button", naming: { text: "Read more", hasText: true } }),
      node([2], { tag: "img", role: "graphic", naming: { label: "Walnut tray" } }),
      node([3], { tag: "p", role: "text", naming: { hidden: true, hasText: true } }),
    ],
  }),
  digest: "0000000000000000",
  nodes: 8,
  depth: 3,
  bytes: 256,
  truncated: false,
  truncation: [],
};

const viewOf = (patch: Partial<Parameters<typeof interiorTreeViewOf>[0]> = {}): InteriorTreeView =>
  interiorTreeViewOf({
    snapshot,
    expanded: [INTERIOR_TREE_ROOT, "0/0"],
    artboardName: "Orders",
    ...patch,
  });

type Handlers = {
  toggled?: string[];
  selected?: string[];
  selectedArtboard?: number;
  focused?: string[];
  keyed?: { key: string; id: string }[];
  blurred?: number;
};

const markup = (view: InteriorTreeView, handlers: Handlers = {}, extras: Record<string, unknown> = {}) => {
  const toggled = handlers.toggled ?? [];
  const selected = handlers.selected ?? [];
  const focused = handlers.focused ?? [];
  const keyed = handlers.keyed ?? [];
  let selectedArtboard = handlers.selectedArtboard ?? 0;
  let blurred = handlers.blurred ?? 0;
  let showMore = 0;
  const element = interiorLayersMarkup({
    view,
    onToggle: (id) => toggled.push(id),
    onSelect: (id) => selected.push(id),
    onSelectArtboard: () => {
      selectedArtboard += 1;
    },
    onShowMore: () => {
      showMore += 1;
    },
    onFocusRow: (id) => focused.push(id),
    onKeyDownRow: (event, row) => keyed.push({ key: String(event.key), id: row.id }),
    onBlurTree: () => {
      blurred += 1;
    },
    ...extras,
  });
  return {
    element,
    toggled,
    selected,
    focused,
    keyed,
    selectedArtboard: () => selectedArtboard,
    blurred: () => blurred,
    showMore: () => showMore,
  };
};

const clickable = (element: Element): ((event?: unknown) => void) => element.props.onClick as (event?: unknown) => void;

const treeitems = (element: unknown): Element[] => collect(element, (entry) => entry.props["role"] === "treeitem");

const rowOf = (element: unknown, id: string): Element => {
  const row = treeitems(element).find((entry) => entry.props["data-node-id"] === id);
  assert.notEqual(row, undefined, `row ${id}`);
  return row as Element;
};

test("the section is a smoke render of the panel placeholder when there is no snapshot", () => {
  const { element } = markup(viewOf({ snapshot: null }));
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
  const { element } = markup(viewOf({ snapshot: null }));
  const section = collect(element, (entry) => entry.type === "section")[0];
  assert.equal(section?.props["className"], "canvas-element-layers");
  const css = dashboardCss();
  const rules = css.match(/^\.canvas-interior \{/gm) ?? [];
  assert.equal(rules.length, 1, "only the selection overlay defines .canvas-interior");
  assert.match(css, /^\.canvas-element-layers \{\s*display: grid;/m);
});

test("narrow layer layout follows the stage width limit of 681", () => {
  assert.equal(INTERIOR_LAYERS_NARROW_WIDTH, 681);
  assert.equal(interiorLayersNarrowOf(0), false);
  assert.equal(interiorLayersNarrowOf(1), true);
  assert.equal(interiorLayersNarrowOf(680), true);
  assert.equal(interiorLayersNarrowOf(681), true);
  assert.equal(interiorLayersNarrowOf(682), false);
});

test("the selected row is revealed on a layout flip and on mount with a selection", () => {
  assert.equal(interiorLayersRevealOf(undefined, "node:0/0", undefined, false), "selection");
  assert.equal(interiorLayersRevealOf(undefined, "node:0/0", undefined, true), "selection");
  assert.equal(interiorLayersRevealOf(undefined, null, undefined, false), null);
  assert.equal(interiorLayersRevealOf(undefined, null, undefined, true), null);
  assert.equal(interiorLayersRevealOf("node:0/0", "node:0/0", true, false), "flip");
  assert.equal(interiorLayersRevealOf("node:0/0", "node:0/0", false, true), "flip");
  assert.equal(interiorLayersRevealOf(null, "node:0/0", true, true), "selection");
  assert.equal(interiorLayersRevealOf(null, null, true, false), null);
});

test("the layer section marks data-narrow only when narrow", () => {
  const narrow = collect(markup(viewOf(), {}, { narrow: true }).element, (entry) => entry.type === "section")[0];
  assert.equal(narrow?.props["data-narrow"], "true");
  const wide = collect(markup(viewOf(), {}, { narrow: false }).element, (entry) => entry.type === "section")[0];
  assert.equal("data-narrow" in (wide?.props ?? {}), false);
  const omitted = collect(markup(viewOf()).element, (entry) => entry.type === "section")[0];
  assert.equal("data-narrow" in (omitted?.props ?? {}), false);
});

test("rows carry the new data fields and the accessible name of the complete label", () => {
  const view = viewOf();
  const { element } = markup(view);
  const items = treeitems(element);
  assert.deepEqual(
    items.map((item) => item.props["data-node-id"]),
    ["0", "0/0", "0/0/0", "0/0/1", "0/0/2", "0/1", "0/2", "0/3"],
  );
  const artboard = rowOf(element, "0");
  assert.equal(artboard.props["aria-label"], "Orders");
  assert.equal(artboard.props["aria-level"], 1);
  assert.equal(artboard.props["aria-selected"], false);
  assert.equal(artboard.props["data-type"], "artboard");
  assert.equal(artboard.props["data-role"], "column");
  assert.equal(artboard.props["data-link"], "false");
  assert.equal(artboard.props["aria-expanded"], true);
  const button = rowOf(element, "0/0/1");
  assert.equal(button.props["aria-label"], "Button Save, 1 of 2");
  assert.equal(button.props["aria-level"], 3);
  assert.equal(button.props["aria-expanded"], undefined);
  assert.equal(button.props["data-type"], "button");
  assert.equal(button.props["data-link"], "false");
  const link = rowOf(element, "0/1");
  assert.equal(link.props["aria-label"], "Link Read more");
  assert.equal(link.props["data-link"], "true");
  const hidden = rowOf(element, "0/3");
  assert.equal(hidden.props["aria-label"], "Hidden text");
  assert.equal(hidden.props["data-hidden"], "true");
  assert.equal(hidden.props["data-type"], "text");
  assert.match(String(hidden.props["className"]), /canvas-interior-item-hidden/);
  assert.equal(button.props["tabIndex"], -1);
  assert.equal(artboard.props["tabIndex"], 0);
});

test("the tree is one tab stop through a roving tabindex on the rows", () => {
  const view = viewOf();
  const selected = markup(view, {}, { focusedId: "0/1" });
  const tabStops = treeitems(selected.element).filter((item) => item.props["tabIndex"] === 0);
  assert.deepEqual(
    tabStops.map((item) => item.props["data-node-id"]),
    ["0/1"],
  );
  assert.equal(treeitems(selected.element).filter((item) => item.props["tabIndex"] === -1).length, 7);
  const noFocus = markup(viewOf({ selected: "0/2" }));
  const defaultStops = treeitems(noFocus.element).filter((item) => item.props["tabIndex"] === 0);
  assert.deepEqual(
    defaultStops.map((item) => item.props["data-node-id"]),
    ["0/2"],
  );
});

test("row anatomy shows muted type, quoted bdi name, number, glyph and no tag", () => {
  const { element } = markup(viewOf());
  const button = rowOf(element, "0/0/1");
  const text = textOf(button);
  assert.equal(text, "Button “Save” 1");
  assert.match(text, /Button/);
  assert.match(text, /“Save”/);
  assert.match(text, /1/);
  assert.equal(text.includes("<button>"), false);
  assert.equal(text.includes("button<"), false);
  const types = collect(button, (entry) => entry.props["className"] === "canvas-interior-type");
  assert.equal("Button", textOf(types[0] as Element));
  const bdi = collect(button, (entry) => entry.type === "bdi");
  assert.equal(bdi.length, 1);
  assert.equal(textOf(bdi[0] as Element), "Save");
  assert.equal(bdi[0]?.props["className"], "canvas-interior-name");
  const quotes = collect(button, (entry) => entry.props["className"] === "canvas-interior-quote");
  assert.deepEqual(
    quotes.map((quote) => textOf(quote)),
    ["“", "”"],
  );
  const number = collect(button, (entry) => entry.props["className"] === "canvas-interior-number");
  assert.equal(textOf(number[0] as Element), "1");
  const artboardGlyph = collect(rowOf(element, "0"), (entry) => entry.props["name"] === "artboard");
  assert.equal(artboardGlyph.length, 1);
  assert.equal(collect(button, (entry) => entry.props["name"] === "artboard").length, 0);
  const artboard = rowOf(element, "0");
  assert.equal(textOf(artboard), "Orders");
  assert.equal(collect(artboard, (entry) => entry.props["className"] === "canvas-interior-type").length, 0);
  assert.equal(collect(artboard, (entry) => entry.props["className"] === "canvas-interior-quote").length, 0);
  const all = collect(element, (entry) => entry.props.title !== undefined);
  assert.deepEqual(all, []);
});

test("indentation is 12px per level for five levels and 4px after that", () => {
  assert.equal(interiorTreeIndentOf(0), 4);
  assert.equal(interiorTreeIndentOf(1), 16);
  assert.equal(interiorTreeIndentOf(5), 64);
  assert.equal(interiorTreeIndentOf(6), 68);
  assert.equal(interiorTreeIndentOf(7), 72);
  const { element } = markup(viewOf());
  const buttonRow = collect(rowOf(element, "0/0/1"), (entry) => entry.props["className"] === "canvas-interior-row")[0];
  assert.deepEqual(buttonRow?.props.style, { "--canvas-interior-indent": "28px" });
});

test("hidden rows read Hidden as text, not only through color", () => {
  const { element } = markup(viewOf());
  const hidden = rowOf(element, "0/3");
  const types = collect(hidden, (entry) => entry.props["className"] === "canvas-interior-type");
  assert.equal(textOf(types[0] as Element), "Hidden text");
  assert.equal(collect(hidden, (entry) => entry.type === "bdi").length, 0);
});

test("chevron is a span mouse target, hidden from assistive technology and toggles the branch", () => {
  const view = viewOf();
  const { element, toggled, selected, selectedArtboard } = markup(view);
  const section = rowOf(element, "0/0");
  assert.equal(section.props["aria-expanded"], true);
  const toggle = collect(section, (entry) => entry.props["className"] === "canvas-interior-toggle")[0];
  assert.equal(toggle?.type, "span");
  assert.equal(toggle?.props["tabIndex"], undefined);
  assert.equal(toggle?.props["aria-hidden"], "true");
  assert.equal(toggle?.props["aria-expanded"], undefined);
  assert.equal(collect(section, (entry) => entry.type === "button").length, 0);
  let stopped = false;
  clickable(toggle as Element)({
    stopPropagation: () => {
      stopped = true;
    },
  });
  assert.deepEqual(toggled, ["0/0"]);
  assert.equal(stopped, true);
  const leaf = rowOf(element, "0/1");
  const leafToggle = collect(leaf, (entry) =>
    String(entry.props["className"]).includes("canvas-interior-toggle-empty"),
  )[0];
  assert.equal(leafToggle?.type, "span");
  assert.equal(leafToggle?.props["aria-hidden"], "true");
  assert.equal(leafToggle?.props["aria-expanded"], undefined);
  clickable(rowOf(element, "0/1"))();
  assert.deepEqual(selected, ["0/1"]);
  clickable(rowOf(element, "0"))();
  assert.equal(selectedArtboard(), 1);
  assert.deepEqual(selected, ["0/1"]);
});

test("every row has a shared tooltip with the complete name or type word and the tag in a div between angle brackets", () => {
  const view = viewOf();
  const { element } = markup(view);
  const tooltips = collect(element, (entry) => entry.props["disableHoverableContent"] === true);
  assert.equal(tooltips.length, 8);
  const triggers = collect(element, (entry) => entry.props["asChild"] === true);
  assert.equal(triggers.length, 8);
  const contents = collect(element, (entry) => entry.props["className"] === "canvas-interior-tooltip");
  assert.equal(contents.length, 8);
  const lines = (content: Element): [string, string, string | undefined] => {
    const children = childrenOf(content);
    const tag = isElement(children[1]) ? children[1] : undefined;
    return [
      typeof children[0] === "string" ? children[0] : "",
      tag === undefined ? "" : textOf(tag),
      tag === undefined ? undefined : String(tag.type),
    ];
  };
  assert.equal(
    contents.some((content) => {
      const [name, tag, kind] = lines(content);
      return name === "Save" && tag === "<button>" && kind === "div";
    }),
    true,
  );
  assert.equal(
    contents.some((content) => textOf(content).includes(", 1 of 2") || textOf(content).includes(", 2 of 2")),
    false,
  );
  assert.equal(
    contents.some((content) => {
      const [name, tag, kind] = lines(content);
      return name === "Walnut tray" && tag === "<img>" && kind === "div";
    }),
    true,
  );
  const image = contents.find((content) => lines(content)[0] === "Walnut tray");
  const tagLine = image === undefined ? undefined : childrenOf(image)[1];
  assert.equal(isElement(tagLine) && tagLine.props["className"], "canvas-interior-tooltip-tag");
  const artboard = contents.find((content) => lines(content)[0] === "Orders");
  assert.notEqual(artboard, undefined);
  assert.deepEqual(lines(artboard as Element).slice(0, 3), ["Orders", "<body>", "div"]);
  assert.equal(collect(element, (entry) => entry.type === "h3").length, 0);
  assert.equal(
    contents.some((content) => lines(content)[1] === "h3" || lines(content)[1] === "<h3>"),
    false,
  );
  assert.equal(collect(element, (entry) => entry.type === "button").length, 0);
  assert.equal(collect(element, (entry) => entry.type === "img").length, 0);
  const buttonText = textOf(rowOf(element, "0/0/1"));
  assert.equal(buttonText.includes("button"), false);
});

test("the tooltip tag is an angle-bracketed div for an h3 and an article, never a created element", () => {
  const tagged: InteriorSnapshot = {
    ...snapshot,
    root: node([], {
      tag: "body",
      children: [
        node([0], { tag: "h3", role: "text", naming: { text: "Heading", hasText: true } }),
        node([1], {
          tag: "article",
          role: "column",
          styles: { "background-color": "#ffffff" },
          children: [node([1, 0], { tag: "p", role: "text", naming: { text: "Body", hasText: true } })],
        }),
      ],
    }),
  };
  const view = interiorTreeViewOf({ snapshot: tagged, expanded: [INTERIOR_TREE_ROOT, "0/1"] });
  const { element } = markup(view, {}, { artboardName: "Orders" });
  const contents = collect(element, (entry) => entry.props["className"] === "canvas-interior-tooltip");
  const tagOfContent = (name: string): string | undefined => {
    const content = contents.find((entry) => childrenOf(entry)[0] === name);
    if (content === undefined) return undefined;
    const tag = childrenOf(content)[1];
    return isElement(tag) ? `${String(tag.type)}:${textOf(tag)}` : undefined;
  };
  assert.equal(tagOfContent("Heading"), "div:<h3>");
  assert.equal(tagOfContent("Body"), "div:<article>");
  assert.equal(collect(element, (entry) => entry.type === "h3" || entry.type === "article").length, 0);
});

test("a row without a name shows its type word and the tag in the tooltip", () => {
  const snapshotWithUnnamed = {
    ...snapshot,
    root: {
      ...snapshot.root,
      children: [
        node([0], {
          tag: "div",
          role: "row",
          styles: { display: "flex", "flex-direction": "row", "background-color": "#ffffff" },
          children: [node([0, 0], { tag: "button", role: "button", naming: { label: "Close" } })],
        }),
      ],
    },
  } satisfies InteriorSnapshot;
  const view = interiorTreeViewOf({ snapshot: snapshotWithUnnamed, expanded: [INTERIOR_TREE_ROOT, "0/0"] });
  const { element } = markup(view);
  const contents = collect(element, (entry) => entry.props["className"] === "canvas-interior-tooltip");
  const row = contents.find((content) => childrenOf(content)[0] === "Row");
  assert.notEqual(row, undefined);
  const tag = childrenOf(row as Element)[1];
  assert.equal(isElement(tag) && tag.type, "div");
  assert.equal(isElement(tag) && textOf(tag), "<div>");
});

test("the footer and Show more use the tree count", () => {
  const children = Array.from({ length: 9 }, (_entry, index) =>
    node([index], { tag: "p", role: "text", naming: { text: `Item ${index}`, hasText: true } }),
  );
  const big: InteriorSnapshot = {
    ...snapshot,
    root: node([], { tag: "body", children }),
  };
  const view = interiorTreeViewOf({ snapshot: big, expanded: [INTERIOR_TREE_ROOT], limit: 4 });
  const { element } = markup(view);
  const sections = collect(element, (entry) => entry.type === "section");
  assert.equal(sections[0]?.props["data-interior-truncation"], "");
  const footer = collect(
    element,
    (entry) => entry.type === "p" && entry.props["className"] === "canvas-interior-footer",
  );
  assert.equal(textOf(footer[0] as Element), "… 6 more not shown");
  const more = collect(element, (entry) => entry.props["className"] === "canvas-interior-more")[0];
  assert.equal(textOf(more as Element), "Show more (6)");
});

test("the panel header and footer count only rendered layers, not selection-only rows", () => {
  const rendered = (view: InteriorTreeView) => {
    const { element } = markup(view);
    const count = collect(element, (entry) => entry.props["className"] === "canvas-interior-count")[0];
    const footer = collect(
      element,
      (entry) => entry.type === "p" && entry.props["className"] === "canvas-interior-footer",
    )[0];
    const more = collect(element, (entry) => entry.props["className"] === "canvas-interior-more")[0];
    return {
      header: textOf(count as Element),
      footer: footer === undefined ? null : textOf(footer),
      more: more === undefined ? null : textOf(more),
    };
  };
  const snapshotWithRoot = (root: InteriorNode): InteriorSnapshot => ({ ...snapshot, root });
  const wrapperRoot = node([], {
    tag: "body",
    children: [
      node([0], {
        tag: "div",
        role: "column",
        children: [node([0, 0], { tag: "p", role: "text", naming: { text: "A", hasText: true } })],
      }),
      node([1], { tag: "p", role: "text", naming: { text: "B", hasText: true } }),
    ],
  });
  const wrapper = snapshotWithRoot(wrapperRoot);
  const selectedWrapper = (limit?: number) =>
    interiorTreeViewOf({
      snapshot: wrapper,
      expanded: [INTERIOR_TREE_ROOT],
      selected: "0/0",
      ...(limit === undefined ? {} : { limit }),
    });
  assert.deepEqual(rendered(selectedWrapper()), { header: "3/3", footer: null, more: null });
  assert.deepEqual(rendered(selectedWrapper(1)), {
    header: "1/3",
    footer: "… 2 more not shown",
    more: "Show more (3)",
  });
  assert.deepEqual(rendered(selectedWrapper(2)), {
    header: "1/3",
    footer: "… 2 more not shown",
    more: "Show more (2)",
  });
  assert.deepEqual(rendered(selectedWrapper(3)), {
    header: "2/3",
    footer: "… 1 more not shown",
    more: "Show more (1)",
  });

  const nestedRoot = node([], {
    tag: "body",
    children: [
      node([0], {
        tag: "div",
        role: "column",
        children: [
          node([0, 0], {
            tag: "div",
            role: "column",
            children: [node([0, 0, 0], { tag: "p", role: "text", naming: { text: "A", hasText: true } })],
          }),
        ],
      }),
      node([1], { tag: "p", role: "text", naming: { text: "B", hasText: true } }),
    ],
  });
  assert.deepEqual(
    rendered(
      interiorTreeViewOf({
        snapshot: snapshotWithRoot(nestedRoot),
        expanded: [INTERIOR_TREE_ROOT],
        selected: "0/0/0",
      }),
    ),
    { header: "3/3", footer: null, more: null },
  );

  const svgRoot = node([], {
    tag: "body",
    children: [
      node([0], {
        tag: "svg",
        role: "graphic",
        children: [
          node([0, 0], {
            tag: "g",
            role: "graphic",
            children: [node([0, 0, 0], { tag: "path", role: "graphic" })],
          }),
        ],
      }),
      node([1], { tag: "p", role: "text", naming: { text: "B", hasText: true } }),
    ],
  });
  const svg = snapshotWithRoot(svgRoot);
  const selectedSvg = (limit?: number) =>
    interiorTreeViewOf({
      snapshot: svg,
      expanded: [INTERIOR_TREE_ROOT],
      selected: "0/0/0/0",
      ...(limit === undefined ? {} : { limit }),
    });
  assert.deepEqual(rendered(selectedSvg()), { header: "3/3", footer: null, more: null });
  assert.deepEqual(rendered(selectedSvg(2)), {
    header: "2/3",
    footer: "… 1 more not shown",
    more: "Show more (3)",
  });
  assert.deepEqual(rendered(selectedSvg(3)), {
    header: "2/3",
    footer: "… 1 more not shown",
    more: "Show more (2)",
  });
  assert.deepEqual(rendered(selectedSvg(4)), {
    header: "2/3",
    footer: "… 1 more not shown",
    more: "Show more (1)",
  });

  const others = Array.from({ length: 305 }, (_entry, index) =>
    node([index + 1], { tag: "p", role: "text", naming: { text: `Item ${index}`, hasText: true } }),
  );
  const large = snapshotWithRoot(
    node([], {
      tag: "body",
      children: [
        node([0], {
          tag: "div",
          role: "column",
          children: [node([0, 0], { tag: "p", role: "text", naming: { text: "A", hasText: true } })],
        }),
        ...others,
      ],
    }),
  );
  assert.deepEqual(
    rendered(
      interiorTreeViewOf({
        snapshot: large,
        expanded: [INTERIOR_TREE_ROOT],
        selected: "0/0",
      }),
    ),
    { header: "299/307", footer: "… 8 more not shown", more: "Show more (8)" },
  );
});

test("a document with no visible elements renders only the artboard row without a chevron", () => {
  const empty: InteriorSnapshot = {
    ...snapshot,
    root: node([], {
      tag: "body",
      children: [node([0], { tag: "script" }), node([1], { tag: "style" })],
    }),
  };
  const view = interiorTreeViewOf({ snapshot: empty, expanded: [INTERIOR_TREE_ROOT], artboardName: "Orders" });
  const { element } = markup(view);
  const items = treeitems(element);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.props["aria-label"], "Orders");
  assert.equal(items[0]?.props["aria-expanded"], undefined);
  assert.equal(collect(items[0] as Element, (entry) => entry.props["className"] === "canvas-interior-chev").length, 0);
  const emptyToggle = collect(items[0] as Element, (entry) =>
    String(entry.props["className"]).includes("canvas-interior-toggle-empty"),
  );
  assert.equal(emptyToggle.length, 1);
});

test("305 equal siblings keep their accessible names after Show more", () => {
  const children = Array.from({ length: 305 }, (_entry, index) =>
    node([index], { tag: "button", role: "button", naming: { text: "Save", hasText: true } }),
  );
  const big: InteriorSnapshot = {
    ...snapshot,
    root: node([], { tag: "body", children }),
  };
  const view = interiorTreeViewOf({ snapshot: big, expanded: [INTERIOR_TREE_ROOT] });
  const { element } = markup(view);
  const before = treeitems(element);
  assert.equal(before.length, INTERIOR_TREE_LIMIT);
  assert.equal(before[1]?.props["aria-label"], "Button Save, 1 of 305");
  assert.equal(before[2]?.props["aria-label"], "Button Save, 2 of 305");
  const more = collect(element, (entry) => entry.props["className"] === "canvas-interior-more")[0];
  assert.equal(textOf(more as Element), "Show more (6)");
  const raised = interiorTreeViewOf({
    snapshot: big,
    expanded: [INTERIOR_TREE_ROOT],
    limit: interiorTreeLimitNext(INTERIOR_TREE_LIMIT),
  });
  const after = treeitems(markup(raised).element);
  assert.equal(after.length, 306);
  assert.equal(after[1]?.props["aria-label"], "Button Save, 1 of 305");
  assert.equal(after[2]?.props["aria-label"], "Button Save, 2 of 305");
  assert.equal(after[after.length - 1]?.props["aria-label"], "Button Save, 305 of 305");
});

test("a selected row keeps its anatomy and never shows its tag", () => {
  const { element } = markup(viewOf({ selected: "0/0/1" }));
  const row = rowOf(element, "0/0/1");
  assert.equal(row.props["aria-selected"], true);
  const text = textOf(row);
  assert.match(text, /Button/);
  assert.match(text, /“Save”/);
  assert.match(text, /1/);
  assert.equal(text.includes("button"), false);
  assert.equal(text.includes("Save button"), false);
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
  const view = viewOf();
  const { element } = dragMarkup(view, "0/1", { id: "0/0", placement: "inside" });
  const at = (id: string) => rowOf(element, id);
  assert.equal(at("0/0")?.props["data-drop"], "inside");
  assert.equal(at("0/1")?.props["data-dragging"], "true");
  assert.equal(at("0/2")?.props["data-drop"], undefined);
  assert.equal(at("0/2")?.props["data-dragging"], undefined);
  assert.equal(at("0/0")?.props.draggable, true);
  assert.equal(typeof at("0/0")?.props.onDragOver, "function");
  assert.equal(typeof at("0/0")?.props.onDrop, "function");
  assert.equal(typeof at("0/0")?.props.onDragEnd, "function");
});

test("the artboard row is never draggable and a drop on it is always inside the real body", () => {
  const view = viewOf();
  const { element, starts, overs, drops } = dragMarkup(view, "0/1", { id: "0", placement: "inside" });
  const artboard = rowOf(element, "0");
  assert.equal(artboard.props.draggable, undefined);
  assert.equal(artboard.props.onDragStart, undefined);
  assert.equal(typeof artboard.props.onDragOver, "function");
  const over = artboard.props.onDragOver as (event: unknown) => void;
  over({
    preventDefault: () => undefined,
    clientY: 1,
    currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 40 }) },
  });
  over({
    preventDefault: () => undefined,
    clientY: 39,
    currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 40 }) },
  });
  const drop = artboard.props.onDrop as (event: unknown) => void;
  drop({ preventDefault: () => undefined });
  assert.deepEqual(starts, []);
  assert.deepEqual(overs, ["0:inside", "0:inside"]);
  assert.deepEqual(drops, ["0"]);
  assert.equal(view.bodyId, "0");
});

test("the tree without a move handler never offers a drag", () => {
  const view = viewOf();
  const { element } = markup(view);
  for (const item of treeitems(element)) {
    assert.equal(item.props.draggable, undefined);
    assert.equal(item.props.onDragStart, undefined);
    assert.equal(item.props["data-drop"], undefined);
  }
});

test("a drag over a row reports the placement the pointer asks for", () => {
  const view = viewOf();
  const { element, starts, overs, drops, ends } = dragMarkup(view, "0/2", { id: "0/0", placement: "before" });
  const section = rowOf(element, "0/0");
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

const keyEvent = (key: string, patch: Record<string, unknown> = {}) => {
  let prevented = 0;
  let stopped = 0;
  return {
    event: {
      key,
      preventDefault: () => {
        prevented += 1;
      },
      stopPropagation: () => {
        stopped += 1;
      },
      ...patch,
    },
    prevented: () => prevented,
    stopped: () => stopped,
  };
};

const emptySearch = { query: "", at: 0 };

test("arrow, Home, End and Enter keys handle focus and selection with preventDefault and stopPropagation", () => {
  const rows = viewOf().rows;
  const down = keyEvent("ArrowDown");
  const result = interiorTreeKeyActionOf({
    event: down.event,
    rows,
    focusedId: "0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(result.handled, true);
  assert.equal(result.focusId, "0/0");
  assert.equal(down.prevented(), 1);
  assert.equal(down.stopped(), 1);
  assert.equal(result.selectId, null);
  assert.equal(result.selectArtboard, false);
  assert.equal(
    interiorTreeKeyActionOf({
      event: keyEvent("ArrowUp").event,
      rows,
      focusedId: "0/0",
      search: emptySearch,
      now: 1000,
    }).focusId,
    "0",
  );
  assert.equal(
    interiorTreeKeyActionOf({ event: keyEvent("Home").event, rows, focusedId: "0/2", search: emptySearch, now: 1000 })
      .focusId,
    "0",
  );
  assert.equal(
    interiorTreeKeyActionOf({ event: keyEvent("End").event, rows, focusedId: "0", search: emptySearch, now: 1000 })
      .focusId,
    "0/3",
  );
  const enter = keyEvent("Enter");
  const selected = interiorTreeKeyActionOf({
    event: enter.event,
    rows,
    focusedId: "0/1",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(selected.selectId, "0/1");
  assert.equal(enter.prevented(), 1);
  assert.equal(enter.stopped(), 1);
  const space = keyEvent(" ");
  const artboardSpace = interiorTreeKeyActionOf({
    event: space.event,
    rows,
    focusedId: "0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(artboardSpace.selectArtboard, true);
  assert.equal(artboardSpace.selectId, null);
  assert.equal(space.prevented(), 1);
  assert.equal(space.stopped(), 1);
});

test("Right opens a branch or enters its first child and Left closes it or goes to the parent", () => {
  const rows = viewOf().rows;
  const closedRows = viewOf({ expanded: [INTERIOR_TREE_ROOT] }).rows;
  const rightClosed = interiorTreeKeyActionOf({
    event: keyEvent("ArrowRight").event,
    rows: closedRows,
    focusedId: "0/0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(rightClosed.openId, "0/0");
  assert.equal(rightClosed.focusId, null);
  const rightOpen = interiorTreeKeyActionOf({
    event: keyEvent("ArrowRight").event,
    rows,
    focusedId: "0/0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(rightOpen.focusId, "0/0/0");
  const leftOpen = interiorTreeKeyActionOf({
    event: keyEvent("ArrowLeft").event,
    rows,
    focusedId: "0/0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(leftOpen.closeId, "0/0");
  assert.equal(leftOpen.focusId, null);
  const leftLeaf = interiorTreeKeyActionOf({
    event: keyEvent("ArrowLeft").event,
    rows,
    focusedId: "0/0/0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(leftLeaf.focusId, "0/0");
  assert.equal(leftLeaf.closeId, null);
  const forcedRow: InteriorTreeRow = { ...rows[1]!, forcedOpen: true, expanded: true, branch: true };
  const forcedRows = [rows[0]!, forcedRow, ...rows.slice(2)];
  const leftForced = interiorTreeKeyActionOf({
    event: keyEvent("ArrowLeft").event,
    rows: forcedRows,
    focusedId: "0/0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(leftForced.closeId, null);
  assert.equal(leftForced.focusId, "0");
});

test("typing letters keeps the focused row while extending the same search", () => {
  const juniperSnapshot: InteriorSnapshot = {
    ...snapshot,
    root: node([], {
      tag: "body",
      children: [
        node([0], { tag: "p", role: "text", naming: { text: "Juniper", hasText: true } }),
        node([1], { tag: "p", role: "text", naming: { text: "Jute", hasText: true } }),
      ],
    }),
  };
  const rows = interiorTreeViewOf({
    snapshot: juniperSnapshot,
    expanded: [INTERIOR_TREE_ROOT],
    artboardName: "Orders",
  }).rows;
  const first = interiorTreeKeyActionOf({
    event: keyEvent("j").event,
    rows,
    focusedId: "0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(first.search.query, "j");
  assert.equal(first.focusId, "0/0");
  const second = interiorTreeKeyActionOf({
    event: keyEvent("u").event,
    rows,
    focusedId: "0/0",
    search: first.search,
    now: 1100,
  });
  assert.equal(second.search.query, "ju");
  assert.equal(second.focusId, "0/0");
});

test("typing letters starts after the focused row, wraps and combines consecutive letters", () => {
  const rows = viewOf().rows;
  const first = keyEvent("h");
  const firstResult = interiorTreeKeyActionOf({
    event: first.event,
    rows,
    focusedId: "0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(firstResult.handled, true);
  assert.equal(firstResult.focusId, "0/0/0");
  assert.equal(firstResult.search.query, "h");
  assert.equal(first.prevented(), 1);
  assert.equal(first.stopped(), 1);
  const second = interiorTreeKeyActionOf({
    event: keyEvent("e").event,
    rows,
    focusedId: "0/0/0",
    search: firstResult.search,
    now: 1100,
  });
  assert.equal(second.search.query, "he");
  assert.equal(second.focusId, "0/0/0");
  const reset = interiorTreeKeyActionOf({
    event: keyEvent("l").event,
    rows,
    focusedId: "0",
    search: second.search,
    now: 2000,
  });
  assert.equal(reset.search.query, "l");
  assert.equal(reset.focusId, "0/1");
  const wrap = interiorTreeKeyActionOf({
    event: keyEvent("o").event,
    rows,
    focusedId: "0/3",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(wrap.search.query, "o");
  assert.equal(wrap.focusId, "0");
  const noMatch = keyEvent("z");
  const none = interiorTreeKeyActionOf({
    event: noMatch.event,
    rows,
    focusedId: "0",
    search: emptySearch,
    now: 1000,
  });
  assert.equal(none.handled, true);
  assert.equal(none.focusId, null);
  assert.equal(noMatch.prevented(), 1);
});

test("Escape, Delete, Backspace and modified chords are left alone", () => {
  const rows = viewOf().rows;
  for (const key of ["Escape", "Delete", "Backspace"]) {
    const event = keyEvent(key);
    const action = interiorTreeKeyActionOf({
      event: event.event,
      rows,
      focusedId: "0/0",
      search: emptySearch,
      now: 1000,
    });
    assert.equal(action.handled, false, key);
    assert.equal(event.prevented(), 0, key);
    assert.equal(event.stopped(), 0, key);
    assert.equal(action.focusId, null, key);
  }
  for (const patch of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
    for (const key of ["ArrowUp", "i", " "]) {
      const event = keyEvent(key, patch);
      const action = interiorTreeKeyActionOf({
        event: event.event,
        rows,
        focusedId: "0/0",
        search: emptySearch,
        now: 1000,
      });
      assert.equal(action.handled, false, `${key} ${JSON.stringify(patch)}`);
      assert.equal(event.prevented(), 0);
      assert.equal(event.stopped(), 0);
    }
  }
});

test("the css keeps type muted, name cut, focus inside, hidden subtle and selected the same height", () => {
  const css = dashboardCss();
  assert.match(css, /\.canvas-interior-type \{[^}]*color: var\(--fg-muted\);[^}]*flex: none;/s);
  assert.match(
    css,
    /\.canvas-interior-name \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/s,
  );
  assert.match(css, /\.canvas-interior-quote \{[^}]*flex: none;/s);
  assert.match(css, /\.canvas-interior-item\[data-hidden="true"\][^{]*\{[^}]*color: var\(--fg-subtle\);/s);
  assert.match(
    css,
    /\.canvas-interior-item:focus-visible \.canvas-interior-row \{[^}]*outline: 2px solid var\(--accent\);[^}]*outline-offset: -2px;/s,
  );
  assert.match(
    css,
    /\.canvas-interior-item-selected \.canvas-interior-row \{[^}]*border-color: var\(--accent\);[^}]*background: var\(--accent-wash\);/s,
  );
  assert.match(css, /\.canvas-interior-row \{[^}]*min-height: 26px;/s);
  assert.doesNotMatch(css, /\.canvas-interior-item-selected \.canvas-interior-row \{[^}]*min-height/s);
  assert.match(css, /\.canvas-interior-tooltip-tag \{[^}]*color: inherit;[^}]*opacity: 0\.[0-9]+;/s);
  assert.doesNotMatch(css, /\.canvas-interior-tooltip-tag \{[^}]*--fg-subtle/s);
  assert.equal(css.includes(".canvas-interior-select"), false);
});

test("the css uses the data-narrow layout, coarse wrapping, reduced motion and no touch tooltip", () => {
  const css = dashboardCss();
  const containers: string[] = [];
  let cursor = 0;
  for (;;) {
    const start = css.indexOf("@container", cursor);
    if (start < 0) break;
    const open = css.indexOf("{", start);
    let depth = 0;
    let end = open;
    for (; end < css.length; end += 1) {
      if (css[end] === "{") depth += 1;
      else if (css[end] === "}") {
        depth -= 1;
        if (depth === 0) {
          end += 1;
          break;
        }
      }
    }
    containers.push(css.slice(start, end));
    cursor = end;
  }
  assert.ok(containers.some((block) => block.includes("[data-artifact-floating-panel]")));
  for (const block of containers) assert.equal(block.includes(".canvas-interior-"), false);
  assert.match(
    css,
    /:where\(\.canvas-element-layers\[data-narrow="true"\]\) \.canvas-interior-row \{[^}]*min-height: 44px;/,
  );
  assert.match(
    css,
    /:where\(\.canvas-element-layers\[data-narrow="true"\]\) \.canvas-interior-toggle \{[^}]*width: 44px;[^}]*height: 44px;/,
  );
  assert.match(
    css,
    /@media \(hover: none\), \(pointer: coarse\) \{[\s\S]*canvas-interior-item-selected[\s\S]*canvas-interior-name[\s\S]*\}/,
  );
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.canvas-interior-chev \{[^}]*transition: none;/s,
  );
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.canvas-interior-row,\s*\.canvas-interior-toggle,\s*\.canvas-interior-chev \{[^}]*transition: none;/s,
  );
  assert.match(
    css,
    /@media \(hover: none\), \(pointer: coarse\) \{[^}]*\.canvas-interior-tooltip \{[^}]*display: none;/s,
  );
  assert.doesNotMatch(css, /canvas-interior-item-selected \.canvas-interior-row \{[^}]*align-items: flex-start/s);
});

test("the css keeps the chevron 14px, rows 26px inside the border, a 5px icon gap and narrow indentation", () => {
  const css = dashboardCss();
  assert.match(css, /\.canvas-interior-row \{[^}]*box-sizing: border-box;[^}]*min-height: 26px;/s);
  assert.match(css, /\.canvas-interior-row \{[^}]*gap: 2px;/s);
  assert.match(css, /\.canvas-interior-row \{[^}]*padding-left: var\(--canvas-interior-indent, 4px\);/s);
  assert.match(css, /\.canvas-interior-label \{[^}]*margin-left: 3px;/s);
  assert.match(css, /\.canvas-interior-chev \{[^}]*width: 14px;[^}]*height: 14px;/s);
  assert.match(
    css,
    /:where\(\.canvas-element-layers\[data-narrow="true"\]\) \.canvas-interior-row \{[^}]*min-height: 44px;[^}]*padding-left: calc\(var\(--canvas-interior-indent, 4px\) - 4px\);/,
  );
  assert.match(
    css,
    /:where\(\.canvas-element-layers\[data-narrow="true"\]\) \.canvas-interior-toggle \{[^}]*width: 44px;[^}]*height: 44px;[^}]*margin-right: -14px;/,
  );
});

test("selected labels flow inline in narrow and coarse layouts and break words only when needed", () => {
  const css = dashboardCss();
  const inline = [
    /:where\(\.canvas-element-layers\[data-narrow="true"\]\) \.canvas-interior-item-selected \.canvas-interior-label \{[^}]*display: block;/,
    /@media \(hover: none\), \(pointer: coarse\) \{[\s\S]*?\.canvas-interior-item-selected \.canvas-interior-label \{[^}]*display: block;/,
    /:where\(\.canvas-element-layers\[data-narrow="true"\]\) \.canvas-interior-item-selected \.canvas-interior-type,[\s\S]*?\.canvas-interior-named,[\s\S]*?\.canvas-interior-name,[\s\S]*?\.canvas-interior-quote,[\s\S]*?\.canvas-interior-number \{[^}]*display: inline;/,
    /@media \(hover: none\), \(pointer: coarse\) \{[\s\S]*?\.canvas-interior-item-selected \.canvas-interior-type,[\s\S]*?\.canvas-interior-named,[\s\S]*?\.canvas-interior-name,[\s\S]*?\.canvas-interior-quote,[\s\S]*?\.canvas-interior-number \{[^}]*display: inline;/,
    /:where\(\.canvas-element-layers\[data-narrow="true"\]\) \.canvas-interior-item-selected \.canvas-interior-name \{[^}]*overflow: visible;[^}]*text-overflow: clip;[^}]*white-space: normal;[^}]*overflow-wrap: break-word;/,
    /@media \(hover: none\), \(pointer: coarse\) \{[\s\S]*?\.canvas-interior-item-selected \.canvas-interior-name \{[^}]*overflow: visible;[^}]*text-overflow: clip;[^}]*white-space: normal;[^}]*overflow-wrap: break-word;/,
  ];
  for (const pattern of inline) assert.match(css, pattern);
  assert.doesNotMatch(css, /canvas-interior-item-selected \.canvas-interior-name \{[^}]*overflow-wrap: anywhere/s);
});

test("the tree is keyed by the artboard content so a local snapshot survives and a newer draft resets it", () => {
  const layersPanel = readFileSync(
    new URL("../apps/dashboard/src/canvas/chrome/LayersPanel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(layersPanel, /<InteriorLayers\s+key=\{interiorKey\}/);
  const workspace = readFileSync(new URL("../apps/dashboard/src/canvas/canvas-workspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /const interiorKey =[\s\S]*artboardPreviewKeyOf\(/);
  const frame = {
    id: "frame-1",
    name: "Orders",
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    html: "<html><body><h1>Old</h1></body></html>",
  } as unknown as Parameters<typeof artboardPreviewKeyOf>[1];
  const first = artboardPreviewKeyOf("artifact-1", frame, "", null);
  assert.equal(artboardPreviewKeyOf("artifact-1", frame, "", null), first);
  const adopted = {
    ...frame,
    html: "<html><body><h1>New</h1></body></html>",
  } as unknown as Parameters<typeof artboardPreviewKeyOf>[1];
  assert.notEqual(artboardPreviewKeyOf("artifact-1", adopted, "", null), first);
});

test("the workspace passes the measured stage width to the layer panel as one narrow flag", () => {
  const workspace = readFileSync(new URL("../apps/dashboard/src/canvas/canvas-workspace.tsx", import.meta.url), "utf8");
  const layersPanel = readFileSync(
    new URL("../apps/dashboard/src/canvas/chrome/LayersPanel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(workspace, /viewport: viewportBox,/);
  assert.match(workspace, /<LayersPanel[\s\S]*?narrow=\{interiorLayersNarrowOf\(viewportBox\.w\)\}/);
  assert.match(layersPanel, /readonly narrow\?: boolean;/);
  assert.match(layersPanel, /<InteriorLayers[\s\S]*?narrow=\{narrow\}/);
  assert.match(layersPanel, /<InteriorLayers\s+key=\{interiorKey\}/);
  assert.doesNotMatch(layersPanel, /key=\{[^}]*narrow/);
});

test("the panel receives the artboard name and selection, and the workspace keeps the snapshot when the artboard row is selected", () => {
  const layersPanel = readFileSync(
    new URL("../apps/dashboard/src/canvas/chrome/LayersPanel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(layersPanel, /artboardName/);
  assert.match(layersPanel, /artboardSelected/);
  assert.match(layersPanel, /onSelectArtboard/);
  assert.doesNotMatch(layersPanel, /panel\.open/);
  assert.doesNotMatch(layersPanel, /flushPropertyEdits/);
  assert.doesNotMatch(layersPanel, /propertyEdits/);
  const workspace = readFileSync(new URL("../apps/dashboard/src/canvas/canvas-workspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /artboardName=\{/);
  assert.match(workspace, /onSelectArtboard=\{/);
  assert.doesNotMatch(workspace, /flushPropertyEdits/);
  const selectArtboardBlock = workspace.match(/const selectInteriorArtboard = useCallback\([\s\S]*?\}, \[[^\]]*\]\);/);
  assert.notEqual(selectArtboardBlock, null);
  assert.equal((selectArtboardBlock?.[0].match(/propertyEdits\.flush\(\)/g) ?? []).length, 1);
  assert.match(workspace, /selectArtboard\(/);
  const reading = readFileSync(new URL("../apps/dashboard/src/canvas/canvas-reading.tsx", import.meta.url), "utf8");
  const providerAt = reading.indexOf("<TooltipProvider>");
  const workspaceAt = reading.indexOf("<CanvasWorkspace");
  assert.ok(
    providerAt >= 0 && workspaceAt > providerAt,
    "the reading canvas mounts a TooltipProvider above the workspace",
  );
  const editor = readFileSync(new URL("../apps/dashboard/src/canvas/CanvasEditorPage.tsx", import.meta.url), "utf8");
  assert.ok(
    editor.indexOf("<TooltipProvider>") >= 0,
    "the editing canvas mounts a TooltipProvider above the workspace",
  );
});
