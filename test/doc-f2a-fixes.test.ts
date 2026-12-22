import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { getSchema } from "@tiptap/core";
import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { docEditorExtensions } from "../apps/dashboard/src/doc/doc-extensions.ts";
import { insertIndexAfter, stateNodeIds } from "../apps/dashboard/src/doc/doc-actions.ts";
import { docEditorSource } from "./helpers/doc-source.ts";
import { dashboardCss } from "./helpers/dashboard-css.ts";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const stateOf = (): DocState => {
  const validated = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: nodeIdOf(1), level: 1 },
          content: [{ type: "text", text: "Title" }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: nodeIdOf(2) },
          content: [{ type: "text", text: "Body" }],
        },
      ],
    },
  });
  assert.equal(validated.ok, true);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

test("table render spec keeps colgroup as a nested child instead of visible text", () => {
  const schema = getSchema(docEditorExtensions({ undo: () => {}, redo: () => {}, link: () => {} }));
  const table = schema.nodes.table?.create(
    {
      nodeId: nodeIdOf(1),
      columns: [
        { key: "a", label: "A", type: "text", formula: null, width: 120 },
        { key: "b", label: "B", type: "text", formula: null, width: null },
      ],
    },
    [
      schema.nodes.tableRow!.create({ nodeId: nodeIdOf(2) }, [
        schema.nodes.tableHeader!.create({ nodeId: nodeIdOf(3) }, [
          schema.nodes.paragraph!.create({ nodeId: nodeIdOf(4) }, [schema.text("A1")]),
        ]),
        schema.nodes.tableHeader!.create({ nodeId: nodeIdOf(5) }, [
          schema.nodes.paragraph!.create({ nodeId: nodeIdOf(6) }, [schema.text("B1")]),
        ]),
      ]),
    ],
  );
  assert.ok(table);
  const dom = schema.nodes.table?.spec.toDOM?.(table);
  assert.ok(Array.isArray(dom));
  assert.equal(dom[0], "table");
  assert.equal(dom.includes("colgroup"), false, "the tag name is not a text child");
  const colgroup = dom.find((child) => Array.isArray(child) && child[0] === "colgroup");
  assert.ok(Array.isArray(colgroup));
  assert.equal(colgroup.length, 3);
  assert.equal(colgroup[1]?.[0], "col");
  assert.deepEqual(colgroup[1]?.[1], { style: "width:120px" });
  assert.equal(colgroup[2]?.[0], "col");
});

test("inserting an index adds an editable paragraph below and focuses it", () => {
  const state = stateOf();
  const result = insertIndexAfter(state, nodeIdOf(2), { levels: [1, 2], scope: "tab" }, { tabId: "main" });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const content = result.value.doc.content;
  assert.equal(content.length, 4);
  assert.equal(content[2]?.type, "bulletList");
  assert.equal(content[3]?.type, "paragraph");
  assert.equal(result.focusNodeId, content[3]?.attrs.nodeId);
  assert.equal(result.focusNodeId === nodeIdOf(2), false);
  assert.equal(stateNodeIds(result.value).has(result.focusNodeId ?? ""), true);
  assert.equal(content[2]?.type === "bulletList" && content[2].attrs.index?.scope, "tab");
});

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("editor locks index blocks, keeps the mobile panel closed and warns when leaving unsaved preparation errors", () => {
  const extensions = read("../apps/dashboard/src/doc/doc-extensions.ts");
  const page = docEditorSource();
  const viewport = read("../apps/dashboard/src/doc/doc-viewport-hooks.ts");
  const header = read("../apps/dashboard/src/doc/doc-header.tsx");
  const css = dashboardCss();
  assert.match(extensions, /filterTransaction/);
  assert.match(extensions, /selectionTouchesIndex/);
  assert.match(page, /preparationError !== null/);
  assert.match(page, /onBeforeUnload/);
  assert.match(page, /event\.preventDefault\(\)/);
  assert.match(page, /outlineOpenByDefault\(typeof window === "undefined" \? 1440 : window\.innerWidth\)/);
  assert.match(read("../apps/dashboard/src/doc/doc-side-panel.tsx"), /viewportWidth >= 1280/);
  assert.match(viewport, /max-width: 900px/);
  assert.match(header, /label={`Menu: \$\{title\}`}/);
  assert.match(header, /narrow && compactMenu !== undefined/);
  assert.match(css, /@media \(max-width: 900px\) \{[\s\S]*\.doc-editor-content table \{[\s\S]*overflow-x: auto;/);
});
