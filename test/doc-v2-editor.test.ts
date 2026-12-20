import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { applyDocV2Operations, type DocV2TabOperation } from "@artiflow/domain/doc-v2-operations";
import {
  buildKeepBothDocV2State,
  createInitialDocV2State,
  diffDocV2States,
  docV2StateToEditorJson,
  docV2StatesSemanticallyEqual,
  editorJsonToDocV2State,
  type DocV2EditorJson,
} from "@artiflow/domain/doc-v2-editor";
import {
  deleteBlocks,
  duplicateBlocks,
  formatBlocks,
  insertBlockAfter,
  moveBlocks,
  moveBlocksToIndex,
  setBlocksType,
  stateNodeIds,
} from "../apps/dashboard/src/doc-v2/doc-v2-actions.ts";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const loose = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;

const mintSequence = (start = 100): (() => string) => {
  let next = start;
  return () => id(next++);
};

const stateOfEditor = (json: DocV2EditorJson, start = 100): DocV2State => {
  const converted = editorJsonToDocV2State(json, { mintNodeId: mintSequence(start) });
  assert.equal(converted.ok, true, converted.ok ? "" : `${converted.error.reason} ${converted.error.pointer}`);
  if (!converted.ok) throw new Error("unreachable");
  return converted.value;
};

const paragraph = (nodeId: string, text: string): DocV2EditorJson["content"][number] => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

const diffAndApply = (
  previous: DocV2State,
  next: DocV2State,
): { operations: DocV2TabOperation[]; state: DocV2State } => {
  const diff = diffDocV2States(previous, next, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) throw new Error("unreachable");
  assert.equal(docV2StatesSemanticallyEqual(diff.state, next), true, "diff result matches the target");
  if (diff.operations.length > 0) {
    const replayed = applyDocV2Operations(previous, diff.operations, { tabId: "main" });
    assert.equal(replayed.ok, true, replayed.ok ? "" : `${replayed.error.reason} ${replayed.error.pointer}`);
    if (replayed.ok) assert.equal(docV2StatesSemanticallyEqual(replayed.value.state, next), true);
  }
  return { operations: diff.operations, state: diff.state };
};

test("initial doc v2 state carries stable ids and round-trips through the editor json", () => {
  const state = createInitialDocV2State({ title: "Propuesta", mintNodeId: mintSequence(1) });
  assert.equal(validateDocV2State(state).ok, true);
  const editing = docV2StateToEditorJson(state);
  const back = editorJsonToDocV2State(editing, { mintNodeId: mintSequence(50) });
  assert.equal(back.ok, true);
  if (!back.ok) return;
  assert.equal(docV2StatesSemanticallyEqual(back.value, state), true);
  assert.equal(back.value.doc.content[0]?.attrs.nodeId, state.doc.content[0]?.attrs.nodeId);
});

test("editor conversion preserves every v2 node type, marks and metadata without markdown”, ", () => {
  const state = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "heading",
        attrs: { nodeId: id(1), level: 2 },
        content: [
          { type: "text", text: "Título" },
          { type: "text", text: " fuerte", marks: [{ type: "bold" }] },
          {
            type: "text",
            text: " enlazado",
            marks: [{ type: "link", attrs: { href: "https://example.test", title: "Fuente" } }],
          },
        ],
      },
      paragraph(id(2), "Texto con "),
      {
        type: "paragraph",
        attrs: { nodeId: id(3) },
        content: [
          { type: "text", text: "antes " },
          { type: "mathInline", attrs: { nodeId: id(4), source: "x^2" } },
          { type: "internalRef", attrs: { nodeId: id(5), targetNodeId: id(1), label: "arriba" } },
          { type: "hardBreak" },
          { type: "text", text: "después", marks: [{ type: "code" }, { type: "italic" }, { type: "strike" }] },
        ],
      },
      {
        type: "blockquote",
        attrs: { nodeId: id(6) },
        content: [paragraph(id(7), "cita")],
      },
      {
        type: "bulletList",
        attrs: { nodeId: id(8) },
        content: [
          {
            type: "listItem",
            attrs: { nodeId: id(9) },
            content: [paragraph(id(10), "uno")],
          },
        ],
      },
      {
        type: "orderedList",
        attrs: { nodeId: id(11), start: 3 },
        content: [
          {
            type: "listItem",
            attrs: { nodeId: id(12) },
            content: [paragraph(id(13), "tres")],
          },
        ],
      },
      {
        type: "taskList",
        attrs: { nodeId: id(14) },
        content: [
          {
            type: "taskItem",
            attrs: { nodeId: id(15), checked: true },
            content: [paragraph(id(16), "hecho")],
          },
        ],
      },
      {
        type: "codeBlock",
        attrs: { nodeId: id(17), language: "ts" },
        content: [{ type: "text", text: "const x = 1;\n" }],
      },
      { type: "mermaidBlock", attrs: { nodeId: id(18), source: "graph TD; A-->B;" } },
      { type: "mathBlock", attrs: { nodeId: id(19), source: "\\sum_{i=1}^n i" } },
      {
        type: "table",
        attrs: {
          nodeId: id(20),
          columns: [
            { key: "concepto", label: "Concepto", type: "text", formula: null },
            { key: "precio", label: "Precio", type: "number", formula: null, alignment: "right" },
          ],
        },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: id(21) },
            content: [
              { type: "tableHeader", attrs: { nodeId: id(22) }, content: [paragraph(id(23), "Concepto")] },
              { type: "tableHeader", attrs: { nodeId: id(24) }, content: [paragraph(id(25), "Precio")] },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: id(26) },
            content: [
              { type: "tableCell", attrs: { nodeId: id(27) }, content: [paragraph(id(28), "Licencias")] },
              { type: "tableCell", attrs: { nodeId: id(29) }, content: [paragraph(id(30), "500")] },
            ],
          },
        ],
      },
      {
        type: "image",
        attrs: {
          nodeId: id(31),
          kind: "asset",
          sha256: "a".repeat(64),
          alt: "Logo",
          caption: "Pie",
          width: 320,
          alignment: "center",
        },
      },
      { type: "horizontalRule", attrs: { nodeId: id(32) } },
    ],
  });
  const editing = docV2StateToEditorJson(state);
  assert.equal(JSON.stringify(editing).includes("markdown"), false);
  const back = editorJsonToDocV2State(editing, { mintNodeId: mintSequence(200) });
  assert.equal(back.ok, true, back.ok ? "" : `${back.error.reason} ${back.error.pointer}`);
  if (!back.ok) return;
  assert.equal(docV2StatesSemanticallyEqual(back.value, state), true);
  assert.equal(JSON.stringify(back.value).includes('"type":"mermaidBlock"'), true);
});

test("editor conversion rejects unknown nodes and regenerates duplicate ids without losing content", () => {
  const unknown = editorJsonToDocV2State({
    type: "doc",
    content: [{ type: "quantumBlock", attrs: { nodeId: id(1) } }],
  });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.error.reason, "invalid_node_type");

  const duplicate = editorJsonToDocV2State(
    {
      type: "doc",
      content: [paragraph(id(1), "uno"), paragraph(id(1), "dos")],
    },
    { mintNodeId: mintSequence(50) },
  );
  assert.equal(duplicate.ok, true);
  if (!duplicate.ok) return;
  assert.notEqual(duplicate.value.doc.content[0]?.attrs.nodeId, duplicate.value.doc.content[1]?.attrs.nodeId);
  assert.equal(JSON.stringify(duplicate.value).includes("dos"), true);
});

test("diff edits text with grapheme boundaries for composed and emoji text", () => {
  const previous = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Entregamos el 🎯 15 de marzo")],
  });
  for (const replacement of ["Entregamos el 🎯 16 de marzo", "Entregamos el 👩‍👩‍👧‍👦 16 de marzo", "Entregamos el ń 16"]) {
    const next = stateOfEditor({
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [paragraph(id(1), replacement)],
    });
    const { operations } = diffAndApply(previous, next);
    assert.equal(
      operations.every((op) =>
        op.op === "replace_range" ? Number.isInteger(op.start) && Number.isInteger(op.end) : true,
      ),
      true,
    );
  }
  const combining = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Cafe\u0301 y nin\u0303o")],
  });
  const combiningNext = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Cafe\u0301 y nin\u0303a")],
  });
  const { operations } = diffAndApply(combining, combiningNext);
  const replace = operations.find((op) => op.op === "replace_range");
  assert.ok(replace && replace.op === "replace_range");
  if (replace && replace.op === "replace_range") {
    assert.equal(replace.start, 12);
    assert.equal(replace.end, 13);
  }
});

test("diff toggles marks, splits, merges, inserts, deletes and reorders blocks preserving node ids", () => {
  const base = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Uno"), paragraph(id(2), "Dos"), paragraph(id(3), "Tres")],
  });
  const formatted = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: id(1) },
        content: [{ type: "text", text: "Uno", marks: [{ type: "bold" }] }],
      },
      paragraph(id(2), "Dos"),
      paragraph(id(3), "Tres"),
    ],
  });
  diffAndApply(base, formatted);

  const split = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Uno"), paragraph(id(2), "Do"), paragraph(id(20), "s"), paragraph(id(3), "Tres")],
  });
  const splitDiff = diffAndApply(base, split);
  assert.equal(splitDiff.state.doc.content[0]?.attrs.nodeId, id(1));
  assert.equal(splitDiff.state.doc.content[2]?.attrs.nodeId, id(20));
  assert.deepEqual(
    splitDiff.operations.filter((op) => op.op === "split_node"),
    [
      {
        op: "split_node",
        target: { nodeId: id(2) },
        at: { childIndex: 0, offset: 2 },
        newNodeId: id(20),
      },
    ],
    "a paragraph split is sent as the semantic split operation, never as a client label",
  );

  const merged = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Unoxyz"), paragraph(id(3), "Tres")],
  });
  diffAndApply(base, merged);
  const exactMerge = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "UnoDos"), paragraph(id(3), "Tres")],
  });
  const mergeDiff = diffAndApply(base, exactMerge);
  assert.deepEqual(
    mergeDiff.operations.filter((op) => op.op === "merge_nodes"),
    [{ op: "merge_nodes", target: { nodeId: id(1) }, direction: "next" }],
    "joining two blocks is sent as the semantic merge operation",
  );

  const reordered = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(3), "Tres"), paragraph(id(1), "Uno"), paragraph(id(20), "Cuatro")],
  });
  diffAndApply(base, reordered);
  const fromBase = diffAndApply(base, reordered);
  assert.deepEqual(
    fromBase.state.doc.content.map((node) => node.attrs.nodeId),
    [id(3), id(1), id(20)],
  );
});

test("diff wraps and unwraps lists and blockquotes without losing child ids", () => {
  const base = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Elemento"), paragraph(id(2), "Otro")],
  });
  const wrapped = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "bulletList",
        attrs: { nodeId: id(10) },
        content: [
          {
            type: "listItem",
            attrs: { nodeId: id(11) },
            content: [paragraph(id(1), "Elemento")],
          },
        ],
      },
      paragraph(id(2), "Otro"),
    ],
  });
  const wrappedDiff = diffAndApply(base, wrapped);
  assert.equal(wrappedDiff.state.doc.content[0]?.type, "bulletList");
  assert.equal(wrappedDiff.state.doc.content[0]?.content?.[0]?.content?.[0]?.attrs.nodeId, id(1));

  const quoted = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "blockquote",
        attrs: { nodeId: id(12) },
        content: [
          {
            type: "bulletList",
            attrs: { nodeId: id(10) },
            content: [
              {
                type: "listItem",
                attrs: { nodeId: id(11) },
                content: [paragraph(id(1), "Elemento")],
              },
            ],
          },
          paragraph(id(2), "Otro"),
        ],
      },
    ],
  });
  diffAndApply(base, quoted);

  const unwrapped = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Elemento"), paragraph(id(2), "Otro")],
  });
  diffAndApply(quoted, unwrapped);
  const back = diffAndApply(wrapped, base);
  assert.deepEqual(
    back.state.doc.content.map((node) => node.attrs.nodeId),
    [id(1), id(2)],
  );
});

test("diff edits table cell text, list attrs and source blocks without replacing identities", () => {
  const base = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "table",
        attrs: {
          nodeId: id(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: id(2) },
            content: [
              { type: "tableHeader", attrs: { nodeId: id(3) }, content: [paragraph(id(4), "A")] },
              { type: "tableHeader", attrs: { nodeId: id(5) }, content: [paragraph(id(6), "B")] },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: id(7) },
            content: [
              { type: "tableCell", attrs: { nodeId: id(8) }, content: [paragraph(id(9), "1")] },
              { type: "tableCell", attrs: { nodeId: id(10) }, content: [paragraph(id(11), "2")] },
            ],
          },
        ],
      },
      {
        type: "orderedList",
        attrs: { nodeId: id(20), start: 1 },
        content: [{ type: "listItem", attrs: { nodeId: id(21) }, content: [paragraph(id(22), "item")] }],
      },
      {
        type: "taskList",
        attrs: { nodeId: id(30) },
        content: [
          { type: "taskItem", attrs: { nodeId: id(31), checked: false }, content: [paragraph(id(32), "tarea")] },
        ],
      },
      { type: "mermaidBlock", attrs: { nodeId: id(40), source: "graph TD; A-->B;" } },
      {
        type: "image",
        attrs: {
          nodeId: id(41),
          kind: "asset",
          sha256: "b".repeat(64),
          alt: "Foto",
          caption: null,
          width: null,
          alignment: "left",
        },
      },
    ],
  });
  const next = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "table",
        attrs: {
          nodeId: id(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: id(2) },
            content: [
              { type: "tableHeader", attrs: { nodeId: id(3) }, content: [paragraph(id(4), "A")] },
              { type: "tableHeader", attrs: { nodeId: id(5) }, content: [paragraph(id(6), "B")] },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: id(7) },
            content: [
              { type: "tableCell", attrs: { nodeId: id(8) }, content: [paragraph(id(9), "10")] },
              { type: "tableCell", attrs: { nodeId: id(10) }, content: [paragraph(id(11), "2")] },
            ],
          },
        ],
      },
      {
        type: "orderedList",
        attrs: { nodeId: id(20), start: 4 },
        content: [{ type: "listItem", attrs: { nodeId: id(21) }, content: [paragraph(id(22), "item")] }],
      },
      {
        type: "taskList",
        attrs: { nodeId: id(30) },
        content: [
          { type: "taskItem", attrs: { nodeId: id(31), checked: true }, content: [paragraph(id(32), "tarea")] },
        ],
      },
      { type: "mermaidBlock", attrs: { nodeId: id(40), source: "graph TD; A-->C;" } },
      {
        type: "image",
        attrs: {
          nodeId: id(41),
          kind: "asset",
          sha256: "c".repeat(64),
          alt: "Foto nueva",
          caption: "Pie",
          width: 120,
          alignment: "right",
        },
      },
    ],
  });
  const { state } = diffAndApply(base, next);
  assert.equal(state.doc.content.length, 5);
  const table = loose(state.doc.content[0]);
  const tableRows = table.content as unknown[];
  const secondRow = loose(tableRows[1]);
  const firstCell = loose((secondRow.content as unknown[])[0]);
  const cellParagraph = loose((firstCell.content as unknown[])[0]);
  const cellText = (Array.isArray(cellParagraph.content) ? (cellParagraph.content as unknown[]) : [])
    .map((child) => String(loose(child).text ?? ""))
    .join("");
  assert.equal(cellText, "10");
  assert.equal(loose(table.attrs).nodeId, id(1));
  assert.equal(loose(cellParagraph.attrs).nodeId, id(9));
  assert.equal(loose(loose(state.doc.content[4]).attrs).alt, "Foto nueva");
});

test("keep-both conflict resolution appends changed local blocks with fresh ids and preserves remote work", () => {
  const base = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Base")],
  });
  const local = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Base"), paragraph(id(2), "Local")],
  });
  const remote = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Base"), paragraph(id(3), "Remoto")],
  });
  const merged = buildKeepBothDocV2State(local, remote, { base, mintNodeId: mintSequence(300) });
  assert.equal(validateDocV2State(merged).ok, true);
  const texts = merged.doc.content.map((node) => {
    const content = Array.isArray(loose(node).content) ? (loose(node).content as unknown[]) : [];
    return content.map((child) => (loose(child).type === "text" ? String(loose(child).text) : "")).join("");
  });
  assert.deepEqual(texts, ["Base", "Remoto", "Local"]);
  const appended = merged.doc.content[2];
  assert.equal(loose(appended).attrs && loose(loose(appended).attrs).nodeId, id(300));
});

test("block actions keep ids, create fresh copies and keep structured trees valid", () => {
  const base = stateOfEditor({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      { type: "heading", attrs: { nodeId: id(1), level: 2 }, content: [{ type: "text", text: "Titulo" }] },
      paragraph(id(2), "Uno"),
      paragraph(id(3), "Dos"),
    ],
  });
  const list = setBlocksType(base, [id(2), id(3)], "bulletList");
  assert.equal(list.ok, true);
  if (!list.ok) return;
  const listNode = loose(list.value.doc.content[1]);
  assert.equal(listNode.type, "bulletList");
  const items = listNode.content as unknown[];
  assert.equal(items.length, 2);
  const firstItem = loose(items[0]);
  const firstItemBlock = loose((firstItem.content as unknown[])[0]);
  assert.equal(loose(firstItemBlock.attrs).nodeId, id(2));
  const unwrapped = setBlocksType(list.value, [loose(listNode.attrs).nodeId as string], "bulletList");
  assert.equal(unwrapped.ok, true);
  if (!unwrapped.ok) return;
  assert.deepEqual(
    unwrapped.value.doc.content.map((node) => node.attrs.nodeId),
    [id(1), id(2), id(3)],
  );

  const bold = formatBlocks(base, [id(2)], { type: "bold" });
  assert.equal(bold.ok, true);
  if (!bold.ok) return;
  assert.equal(JSON.stringify(bold.value).includes('"bold"'), true);
  const cleared = formatBlocks(bold.value, [id(2)], "clear");
  assert.equal(cleared.ok, true);
  if (!cleared.ok) return;
  assert.equal(JSON.stringify(cleared.value).includes('"bold"'), false);

  const duplicated = duplicateBlocks(base, [id(2)]);
  assert.equal(duplicated.ok, true);
  if (!duplicated.ok) return;
  const ids = stateNodeIds(duplicated.value);
  assert.equal(duplicated.value.doc.content.length, 4);
  assert.equal(ids.has(id(1)), true);
  const contentIds = duplicated.value.doc.content.map((node) => node.attrs.nodeId);
  assert.equal(new Set(contentIds).size, 4);

  const moved = moveBlocks(base, [id(3)], -1);
  assert.equal(moved.ok, true);
  if (!moved.ok) return;
  assert.deepEqual(
    moved.value.doc.content.map((node) => node.attrs.nodeId),
    [id(1), id(3), id(2)],
  );
  const dropped = moveBlocksToIndex(base, [id(3)], 0);
  assert.equal(dropped.ok, true);
  if (!dropped.ok) return;
  assert.deepEqual(
    dropped.value.doc.content.map((node) => node.attrs.nodeId),
    [id(3), id(1), id(2)],
  );

  const inserted = insertBlockAfter(base, id(1), "table");
  assert.equal(inserted.ok, true);
  if (!inserted.ok) return;
  const table = loose(inserted.value.doc.content[1]);
  assert.equal(table.type, "table");
  assert.equal((loose(table.attrs).columns as unknown[]).length, 2);

  const deleted = deleteBlocks(base, [id(1), id(2), id(3)]);
  assert.equal(deleted.ok, true);
  if (!deleted.ok) return;
  assert.equal(deleted.value.doc.content.length, 1);
  assert.equal(deleted.value.doc.content[0]?.type, "paragraph");
});
