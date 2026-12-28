import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INTERIOR_ROLE_GLYPH,
  INTERIOR_TREE_LIMIT,
  INTERIOR_TREE_ROOT,
  INTERIOR_TREE_STEP,
  interiorTreeCountOf,
  interiorTreeLabelOf,
  interiorTreeLimitNext,
  interiorTreeReveal,
  interiorTreeTitleOf,
  interiorTreeToggle,
  interiorTreeViewOf,
} from "../apps/dashboard/src/canvas/interior-tree.ts";
import {
  INTERIOR_ROLES,
  interiorPathIdOf,
  type InteriorNode,
  type InteriorSnapshot,
  type InteriorTruncation,
} from "../packages/domain/src/html/interior-protocol.ts";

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

const snapshotOf = (root: InteriorNode, truncation: readonly InteriorTruncation[] = []): InteriorSnapshot => ({
  root,
  digest: "0000000000000000",
  nodes: interiorTreeCountOf(root),
  depth: 4,
  bytes: 512,
  truncated: truncation.length > 0,
  truncation,
});

const fixture = (): InteriorSnapshot =>
  snapshotOf(
    node([], {
      tag: "body",
      role: "column",
      children: [
        node([0], {
          tag: "section",
          role: "column",
          children: [
            node([0, 0], { tag: "h1", role: "text", text: "  Intro   title " }),
            node([0, 1], {
              tag: "a",
              role: "row",
              text: "Read more",
              children: [node([0, 1, 0], { tag: "span", role: "text", text: "icon" })],
            }),
          ],
        }),
        node([1], { tag: "button", role: "button", text: "Save" }),
        node([2], { tag: "img", role: "graphic" }),
      ],
    }),
  );

const idsOf = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id);

test("the default view lists the root and the children of the open root", () => {
  const view = interiorTreeViewOf({ snapshot: fixture() });
  assert.equal(view.available, true);
  assert.deepEqual(idsOf(view.rows), ["0", "0/0", "0/1", "0/2"]);
  assert.deepEqual(
    view.rows.map((row) => row.depth),
    [0, 1, 1, 1],
  );
  assert.equal(view.total, 7);
  assert.equal(view.hidden, 3);
  assert.equal(view.footer, "… 3 more not shown");
  assert.equal(view.more, 0);
});

test("expanding a branch reveals its children with their depth", () => {
  const view = interiorTreeViewOf({ snapshot: fixture(), expanded: [INTERIOR_TREE_ROOT, "0/0"] });
  assert.deepEqual(idsOf(view.rows), ["0", "0/0", "0/0/0", "0/0/1", "0/1", "0/2"]);
  assert.equal(view.rows[1]?.expanded, true);
  assert.equal(view.rows[2]?.depth, 2);
  assert.equal(view.hidden, 1);
  assert.equal(view.footer, "… 1 more not shown");
});

test("a collapsed branch keeps its children out of the list and reports no expansion", () => {
  const view = interiorTreeViewOf({ snapshot: fixture(), expanded: [INTERIOR_TREE_ROOT] });
  const branch = view.rows.find((row) => row.id === "0/0");
  assert.equal(branch?.branch, true);
  assert.equal(branch?.expanded, false);
  assert.equal(branch?.children, 2);
  assert.equal(
    view.rows.some((row) => row.depth > 1),
    false,
  );
});

test("toggling keeps the expansion list free of duplicates and reversible", () => {
  assert.deepEqual(interiorTreeToggle([], "0/0"), ["0/0"]);
  assert.deepEqual(interiorTreeToggle(["0"], "0/0"), ["0", "0/0"]);
  assert.deepEqual(interiorTreeToggle(["0", "0/0"], "0/0"), ["0"]);
  assert.deepEqual(interiorTreeToggle(["0", "0/0"], "0/9"), ["0", "0/0", "0/9"]);
});

test("revealing a deep node opens every ancestor so the row becomes visible", () => {
  assert.deepEqual(interiorTreeReveal("0/0/1/0"), ["0", "0/0", "0/0/1"]);
  assert.deepEqual(interiorTreeReveal(INTERIOR_TREE_ROOT), []);
  assert.deepEqual(interiorTreeReveal("not-a-path"), []);
  const selectedId = "0/0/1/0";
  const expanded = [...new Set([...interiorTreeReveal(selectedId), selectedId])];
  const view = interiorTreeViewOf({ snapshot: fixture(), expanded, selected: selectedId });
  const row = view.rows.find((entry) => entry.id === selectedId);
  assert.equal(row?.depth, 3);
  assert.equal(row?.selected, true);
});

test("the selected node is the only marked row", () => {
  const view = interiorTreeViewOf({ snapshot: fixture(), selected: "0/1" });
  assert.deepEqual(
    view.rows.filter((row) => row.selected).map((row) => row.id),
    ["0/1"],
  );
  const unselected = interiorTreeViewOf({ snapshot: fixture() });
  assert.equal(
    unselected.rows.some((row) => row.selected),
    false,
  );
});

test("link rows are the anchor tags only", () => {
  const view = interiorTreeViewOf({ snapshot: fixture(), expanded: [INTERIOR_TREE_ROOT, "0/0"] });
  assert.deepEqual(
    view.rows.filter((row) => row.link).map((row) => row.id),
    ["0/0/1"],
  );
});

test("labels collapse whitespace, fall back to the tag and keep the full text in the title", () => {
  const view = interiorTreeViewOf({ snapshot: fixture(), expanded: [INTERIOR_TREE_ROOT, "0/0"] });
  const heading = view.rows.find((row) => row.id === "0/0/0");
  assert.equal(heading?.label, "Intro title");
  assert.equal(heading?.title, "h1: Intro title");
  const image = view.rows.find((row) => row.id === "0/2");
  assert.equal(image?.label, "<img>");
  assert.equal(image?.title, "img");
  assert.equal(interiorTreeLabelOf({ tag: "div", text: "a\n b" }), "a b");
  assert.equal(
    interiorTreeLabelOf({ tag: "section", text: "Title :root{color:red}", children: [{}] }),
    "<section>",
    "a container is named by its tag, never by the text of everything inside it",
  );
  assert.equal(interiorTreeTitleOf({ tag: "div", text: "  " }), "div");
});

test("every role has its own glyph", () => {
  const glyphs = INTERIOR_ROLES.map((role) => INTERIOR_ROLE_GLYPH[role]);
  assert.equal(glyphs.length, 5);
  assert.equal(new Set(glyphs).size, 5);
});

test("a large tree renders the first 300 rows and asks for more", () => {
  const children = Array.from({ length: 4999 }, (_entry, index) => node([index], { tag: "p", role: "text" }));
  const view = interiorTreeViewOf({
    snapshot: snapshotOf(node([], { tag: "body", children })),
  });
  assert.equal(view.rows.length, INTERIOR_TREE_LIMIT);
  assert.equal(view.total, 5000);
  assert.equal(view.more, 4700);
  assert.equal(view.hidden, 4700);
  assert.equal(view.footer, "… 4700 more not shown");
  const raised = interiorTreeViewOf({
    snapshot: snapshotOf(node([], { tag: "body", children })),
    limit: interiorTreeLimitNext(INTERIOR_TREE_LIMIT),
  });
  assert.equal(raised.rows.length, INTERIOR_TREE_LIMIT + INTERIOR_TREE_STEP);
  assert.equal(raised.more, 5000 - (INTERIOR_TREE_LIMIT + INTERIOR_TREE_STEP));
});

test("a missing snapshot reports an unavailable tree instead of an error", () => {
  const view = interiorTreeViewOf({ snapshot: null });
  assert.equal(view.available, false);
  assert.deepEqual(view.rows, []);
  assert.equal(view.total, 0);
  assert.equal(view.footer, null);
  assert.equal(view.more, 0);
});

test("truncation reasons travel with the view", () => {
  const view = interiorTreeViewOf({ snapshot: fixture() });
  assert.deepEqual(view.truncation, []);
  const truncated = interiorTreeViewOf({ snapshot: snapshotOf(fixture().root, ["depth", "nodes"]) });
  assert.deepEqual(truncated.truncation, ["depth", "nodes"]);
});
