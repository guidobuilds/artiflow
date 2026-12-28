import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import {
  applyDocOperations,
  validateAnchors,
  type DocAnchor,
  type DocTabOperation,
} from "@artiflow/domain/doc-operations";
import {
  buildKeepBothDocState,
  createInitialDocState,
  diffDocStates,
  docStateToEditorJson,
  docStatesSemanticallyEqual,
  editorJsonToDocState,
  type DocEditorJson,
} from "@artiflow/domain/doc-editor";
import {
  deleteBlocks,
  duplicateBlocks,
  formatBlocks,
  insertBlockAfter,
  moveBlocks,
  moveBlocksToIndex,
  setBlocksType,
  stateNodeIds,
} from "../apps/dashboard/src/doc/doc-actions.ts";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const loose = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;

const mintSequence = (start = 100): (() => string) => {
  let next = start;
  return () => id(next++);
};

const stateOfEditor = (json: DocEditorJson, start = 100): DocState => {
  const converted = editorJsonToDocState(json, { mintNodeId: mintSequence(start) });
  assert.equal(converted.ok, true, converted.ok ? "" : `${converted.error.reason} ${converted.error.pointer}`);
  if (!converted.ok) throw new Error("unreachable");
  return converted.value;
};

const paragraph = (nodeId: string, text: string): DocEditorJson["content"][number] => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

const rawDocState = (content: unknown[]): DocState => {
  const result = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const rawParagraph = (nodeId: string, content: unknown[]) => ({
  type: "paragraph",
  attrs: { nodeId },
  content,
});

const mentionNode = (nodeId: string, attrs: Record<string, unknown> = {}) => ({
  type: "mention",
  attrs: { nodeId, label: "María", userId: "user-maria", ...attrs },
});

const dateNode = (nodeId: string, attrs: Record<string, unknown> = {}) => ({
  type: "date",
  attrs: { nodeId, start: "2026-03-15", end: "2026-03-20", ...attrs },
});

const localSelectNode = (nodeId: string, attrs: Record<string, unknown> = {}) => ({
  type: "localSelect",
  attrs: {
    nodeId,
    options: ["Pendiente", "Completado"],
    values: ["Pendiente"],
    multiple: false,
    ...attrs,
  },
});

const mathInlineNode = (nodeId: string, attrs: Record<string, unknown> = {}) => ({
  type: "mathInline",
  attrs: { nodeId, source: "x^2", ...attrs },
});

const internalRefNode = (nodeId: string, attrs: Record<string, unknown> = {}) => ({
  type: "internalRef",
  attrs: { nodeId, targetNodeId: id(99), label: "Sección", ...attrs },
});

const hardBreakNode = () => ({ type: "hardBreak" });

const diffAndApply = (previous: DocState, next: DocState): { operations: DocTabOperation[]; state: DocState } => {
  const diff = diffDocStates(previous, next, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) throw new Error("unreachable");
  assert.equal(docStatesSemanticallyEqual(diff.state, next), true, "diff result matches the target");
  if (diff.operations.length > 0) {
    const replayed = applyDocOperations(previous, diff.operations, { tabId: "main" });
    assert.equal(replayed.ok, true, replayed.ok ? "" : `${replayed.error.reason} ${replayed.error.pointer}`);
    if (replayed.ok) assert.equal(docStatesSemanticallyEqual(replayed.value.state, next), true);
  }
  return { operations: diff.operations, state: diff.state };
};

test("initial Doc state carries stable ids and round-trips through the editor json", () => {
  const state = createInitialDocState({ title: "Propuesta", mintNodeId: mintSequence(1) });
  assert.equal(validateDocState(state).ok, true);
  const editing = docStateToEditorJson(state);
  const back = editorJsonToDocState(editing, { mintNodeId: mintSequence(50) });
  assert.equal(back.ok, true);
  if (!back.ok) return;
  assert.equal(docStatesSemanticallyEqual(back.value, state), true);
  assert.equal(back.value.doc.content[0]?.attrs.nodeId, state.doc.content[0]?.attrs.nodeId);
});

test("editor conversion preserves every Doc node type, marks and metadata without markdown”, ", () => {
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
  const editing = docStateToEditorJson(state);
  assert.equal(JSON.stringify(editing).includes("markdown"), false);
  const back = editorJsonToDocState(editing, { mintNodeId: mintSequence(200) });
  assert.equal(back.ok, true, back.ok ? "" : `${back.error.reason} ${back.error.pointer}`);
  if (!back.ok) return;
  assert.equal(docStatesSemanticallyEqual(back.value, state), true);
  assert.equal(JSON.stringify(back.value).includes('"type":"mermaidBlock"'), true);
});

test("editor conversion rejects unknown nodes and regenerates duplicate ids without losing content", () => {
  const unknown = editorJsonToDocState({
    type: "doc",
    content: [{ type: "quantumBlock", attrs: { nodeId: id(1) } }],
  });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.error.reason, "invalid_node_type");

  const duplicate = editorJsonToDocState(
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

test("diff deletes inline objects with delete_node instead of range replacement", () => {
  const objects = [
    { name: "mention", node: mentionNode(id(2)), nodeId: id(2) },
    { name: "date", node: dateNode(id(3)), nodeId: id(3) },
    { name: "localSelect", node: localSelectNode(id(4)), nodeId: id(4) },
    { name: "mathInline", node: mathInlineNode(id(5)), nodeId: id(5) },
    { name: "internalRef", node: internalRefNode(id(6)), nodeId: id(6) },
    { name: "hardBreak", node: hardBreakNode(), nodeId: undefined },
  ] as const;
  for (const entry of objects) {
    const before = rawDocState([
      rawParagraph(id(1), [{ type: "text", text: "antes " }, entry.node, { type: "text", text: " después" }]),
    ]);
    const after = rawDocState([rawParagraph(id(1), [{ type: "text", text: "antes  después" }])]);
    const { operations } = diffAndApply(before, after);
    const deletes = operations.filter((op) => op.op === "delete_node");
    assert.equal(deletes.length, 1, `${entry.name} is removed with one delete_node`);
    assert.equal(
      operations.some((op) => op.op === "replace_node"),
      false,
      `${entry.name} needs no block rewrite`,
    );
    const deletion = deletes[0];
    assert.ok(deletion !== undefined && deletion.op === "delete_node");
    if (entry.nodeId === undefined) {
      assert.deepEqual(deletion.node, { path: [0, 1] }, "anonymous object is deleted by its current path");
    } else {
      assert.deepEqual(deletion.node, { nodeId: entry.nodeId });
    }

    const aloneBefore = rawDocState([rawParagraph(id(1), [entry.node])]);
    const aloneAfter = rawDocState([rawParagraph(id(1), [])]);
    const alone = diffAndApply(aloneBefore, aloneAfter);
    assert.equal(alone.operations.length, 1, `${entry.name} alone is one operation`);
    assert.equal(alone.operations[0]?.op, "delete_node");
  }

  const nestedBefore = rawDocState([
    {
      type: "blockquote",
      attrs: { nodeId: id(20) },
      content: [rawParagraph(id(21), [{ type: "text", text: "a" }, hardBreakNode(), { type: "text", text: "b" }])],
    },
  ]);
  const nestedAfter = rawDocState([
    {
      type: "blockquote",
      attrs: { nodeId: id(20) },
      content: [rawParagraph(id(21), [{ type: "text", text: "ab" }])],
    },
  ]);
  const nested = diffAndApply(nestedBefore, nestedAfter);
  assert.deepEqual(nested.operations, [{ op: "delete_node", node: { path: [0, 0, 1] } }]);
});

test("diff splits inline text edits around surviving objects and keeps attrs and marks", () => {
  const before = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "Antes " }, mentionNode(id(2)), { type: "text", text: " después" }]),
  ]);
  const after = rawDocState([
    rawParagraph(id(1), [
      { type: "text", text: "ANTES ", marks: [{ type: "bold" }] },
      mentionNode(id(2), { label: "María López" }),
      { type: "text", text: " DESPUÉS", marks: [{ type: "bold" }, { type: "italic" }] },
    ]),
  ]);
  const { operations, state } = diffAndApply(before, after);
  assert.deepEqual(
    operations.filter((op) => op.op === "replace_node"),
    [],
  );
  assert.deepEqual(
    operations.filter((op) => op.op === "set_attrs").map((op) => op.op === "set_attrs" && op.node),
    [{ nodeId: id(2) }],
  );
  const replacements = operations.filter((op) => op.op === "replace_range");
  assert.equal(replacements.length, 2, "text on each side of the mention is its own precise edit");
  const mentionStart = "Antes ".length;
  for (const op of replacements) {
    if (op.op !== "replace_range") continue;
    assert.equal(
      op.end <= mentionStart || op.start >= mentionStart + 1,
      true,
      `replace_range ${op.start}:${op.end} must not cover the surviving mention`,
    );
  }
  const paragraph = loose(state.doc.content[0]);
  const content = paragraph.content as unknown[];
  assert.equal(loose(loose(content[1]).attrs).nodeId, id(2));
  assert.equal(loose(loose(content[1]).attrs).label, "María López");
  assert.deepEqual(loose(content[2]).marks, [{ type: "bold" }, { type: "italic" }]);
});

test("diff handles mixed text, multiple object deletions, insertion and undo replay", () => {
  const before = rawDocState([
    rawParagraph(id(1), [
      { type: "text", text: "a " },
      mentionNode(id(2)),
      { type: "text", text: " b " },
      dateNode(id(3)),
      mathInlineNode(id(4)),
      { type: "text", text: " c" },
    ]),
  ]);
  const after = rawDocState([
    rawParagraph(id(1), [
      { type: "text", text: "A " },
      mentionNode(id(2), { label: "Ana", userId: null }),
      { type: "text", text: " C" },
      localSelectNode(id(5)),
    ]),
  ]);
  const { operations } = diffAndApply(before, after);
  assert.equal(
    operations.some((op) => op.op === "replace_node"),
    false,
  );
  assert.deepEqual(
    operations
      .filter((op) => op.op === "delete_node")
      .map((op) => (op.op === "delete_node" ? op.node : null))
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    [{ nodeId: id(3) }, { nodeId: id(4) }].sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right)),
    ),
  );
  const undo = diffAndApply(after, before);
  assert.equal(
    undo.operations.some((op) => op.op === "replace_node"),
    false,
  );
  const redo = diffAndApply(undo.state, after);
  assert.equal(docStatesSemanticallyEqual(redo.state, after), true);
});

test("diff inserts inline objects as precise range insertions", () => {
  const before = rawDocState([rawParagraph(id(1), [{ type: "text", text: "hola mundo" }])]);
  const after = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "hola " }, mentionNode(id(2)), { type: "text", text: "mundo" }]),
  ]);
  const { operations } = diffAndApply(before, after);
  assert.equal(operations.length, 1);
  const insertion = operations[0];
  assert.ok(insertion !== undefined && insertion.op === "replace_range");
  assert.equal(insertion.start, 5);
  assert.equal(insertion.end, 5);
  assert.equal(insertion.content.length, 1);
  assert.equal(insertion.content[0]?.type, "mention");

  const adjacentBefore = rawDocState([rawParagraph(id(1), [mentionNode(id(2))])]);
  const adjacentAfter = rawDocState([rawParagraph(id(1), [mentionNode(id(2)), localSelectNode(id(3))])]);
  const adjacent = diffAndApply(adjacentBefore, adjacentAfter);
  assert.equal(adjacent.operations.length, 1);
  assert.equal(adjacent.operations[0]?.op, "replace_range");
  assert.equal(
    adjacent.operations.some((op) => op.op === "replace_node"),
    false,
  );
});

test("diff preserves anchors across inline edits and drops anchors of deleted objects", () => {
  const before = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "A " }, mentionNode(id(2)), { type: "text", text: " fin" }]),
  ]);
  const after = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "AA " }, mentionNode(id(2)), { type: "text", text: " fin" }]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : diff.reason);
  if (!diff.ok) return;
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: id(2) },
  };
  const paragraphAnchor = {
    id: "paragraph",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: id(1) },
  };
  const textAnchor = {
    id: "tail",
    type: "suggestion" as const,
    tabId: "main",
    target: { kind: "text" as const, nodeId: id(1), start: 3, end: 7 },
  };
  const applied = applyDocOperations(before, diff.operations, {
    tabId: "main",
    anchors: [mentionAnchor, paragraphAnchor, textAnchor],
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.error.reason);
  if (!applied.ok) return;
  assert.deepEqual(applied.value.anchors[0], mentionAnchor);
  assert.deepEqual(applied.value.anchors[1], paragraphAnchor);
  assert.deepEqual(applied.value.anchors[2]?.target, { kind: "text", nodeId: id(1), start: 4, end: 8 });

  const removed = rawDocState([rawParagraph(id(1), [{ type: "text", text: "A  fin" }])]);
  const removal = diffDocStates(before, removed, { tabId: "main" });
  assert.equal(removal.ok, true, removal.ok ? "" : removal.reason);
  if (!removal.ok) return;
  const keptTextAnchor = {
    id: "head",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "text" as const, nodeId: id(1), start: 0, end: 2 },
  };
  const shiftedTextAnchor = {
    id: "tail",
    type: "suggestion" as const,
    tabId: "main",
    target: { kind: "text" as const, nodeId: id(1), start: 3, end: 7 },
  };
  const appliedRemoval = applyDocOperations(before, removal.operations, {
    tabId: "main",
    anchors: [mentionAnchor, paragraphAnchor, keptTextAnchor, shiftedTextAnchor],
  });
  assert.equal(appliedRemoval.ok, true, appliedRemoval.ok ? "" : appliedRemoval.error.reason);
  if (!appliedRemoval.ok) return;
  assert.deepEqual(
    appliedRemoval.value.anchors.map((anchor) => anchor.id),
    ["paragraph", "head", "tail"],
  );
  assert.deepEqual(appliedRemoval.value.anchors[1], keptTextAnchor);
  assert.deepEqual(appliedRemoval.value.anchors[2]?.target, {
    kind: "text",
    nodeId: id(1),
    start: 2,
    end: 6,
  });
  assert.equal(
    appliedRemoval.value.anchorChanges.removed.some((anchor) => anchor.id === "mention"),
    true,
  );

  const breakBefore = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "a" }, hardBreakNode(), { type: "text", text: "fin" }]),
  ]);
  const breakAfter = rawDocState([rawParagraph(id(1), [{ type: "text", text: "afin" }])]);
  const breakDiff = diffDocStates(breakBefore, breakAfter, { tabId: "main" });
  assert.equal(breakDiff.ok, true, breakDiff.ok ? "" : breakDiff.reason);
  if (!breakDiff.ok) return;
  const breakTextAnchor = {
    id: "break-tail",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "text" as const, nodeId: id(1), start: 2, end: 5 },
  };
  const appliedBreak = applyDocOperations(breakBefore, breakDiff.operations, {
    tabId: "main",
    anchors: [breakTextAnchor],
  });
  assert.equal(appliedBreak.ok, true, appliedBreak.ok ? "" : appliedBreak.error.reason);
  if (!appliedBreak.ok) return;
  assert.deepEqual(appliedBreak.value.anchors[0]?.target, {
    kind: "text",
    nodeId: id(1),
    start: 1,
    end: 4,
  });
});

test("diff matches repeated hard breaks by context and preserves later text anchors", () => {
  const before = rawDocState([
    rawParagraph(id(1), [
      { type: "text", text: "ab" },
      hardBreakNode(),
      { type: "text", text: "dos" },
      hardBreakNode(),
      { type: "text", text: "tres" },
    ]),
  ]);
  const after = rawDocState([
    rawParagraph(id(1), [
      { type: "text", text: "a" },
      hardBreakNode(),
      { type: "text", text: "b" },
      hardBreakNode(),
      { type: "text", text: "dos" },
      hardBreakNode(),
      { type: "text", text: "tres" },
    ]),
  ]);
  const forward = diffDocStates(before, after, { tabId: "main" });
  assert.equal(forward.ok, true, forward.ok ? "" : `${forward.reason} ${forward.detail ?? ""}`);
  if (!forward.ok) return;
  assert.equal(forward.operations.length, 1, "only the missing hard break is inserted");
  const insertion = forward.operations[0];
  assert.ok(insertion !== undefined && insertion.op === "replace_range");
  assert.equal(insertion.start, 1);
  assert.equal(insertion.end, 1);
  assert.deepEqual(insertion.content, [hardBreakNode()]);
  const forwardAnchors = [
    {
      id: "dos",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: id(1), start: 3, end: 6 },
    },
    {
      id: "tres",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: id(1), start: 7, end: 11 },
    },
  ];
  const appliedForward = applyDocOperations(before, forward.operations, {
    tabId: "main",
    anchors: forwardAnchors,
  });
  assert.equal(appliedForward.ok, true, appliedForward.ok ? "" : appliedForward.error.reason);
  if (!appliedForward.ok) return;
  assert.deepEqual(
    appliedForward.value.anchors.map((anchor) => anchor.target),
    [
      { kind: "text", nodeId: id(1), start: 4, end: 7 },
      { kind: "text", nodeId: id(1), start: 8, end: 12 },
    ],
  );

  const reverse = diffDocStates(after, before, { tabId: "main" });
  assert.equal(reverse.ok, true, reverse.ok ? "" : `${reverse.reason} ${reverse.detail ?? ""}`);
  if (!reverse.ok) return;
  assert.deepEqual(reverse.operations, [{ op: "delete_node", node: { path: [0, 1] } }]);
  const reverseAnchors = [
    {
      id: "dos",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: id(1), start: 4, end: 7 },
    },
    {
      id: "tres",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: id(1), start: 8, end: 12 },
    },
  ];
  const appliedReverse = applyDocOperations(after, reverse.operations, {
    tabId: "main",
    anchors: reverseAnchors,
  });
  assert.equal(appliedReverse.ok, true, appliedReverse.ok ? "" : appliedReverse.error.reason);
  if (!appliedReverse.ok) return;
  assert.deepEqual(
    appliedReverse.value.anchors.map((anchor) => anchor.target),
    [
      { kind: "text", nodeId: id(1), start: 3, end: 6 },
      { kind: "text", nodeId: id(1), start: 7, end: 11 },
    ],
  );
});

test("diff moves a surviving atom into the merged paragraph before deleting its old block", () => {
  const mentionId = id(3);
  const before = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "abc" }]),
    rawParagraph(id(2), [{ type: "text", text: "de " }, mentionNode(mentionId), { type: "text", text: " f" }]),
  ]);
  const after = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "abe " }, mentionNode(mentionId), { type: "text", text: " f" }]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const moveIndex = diff.operations.findIndex(
    (op) => op.op === "move_node" && "nodeId" in op.node && op.node.nodeId === mentionId,
  );
  assert.ok(moveIndex >= 0, "the surviving mention is moved rather than reinserted");
  const deleteOldBlockIndex = diff.operations.findIndex(
    (op) => op.op === "delete_node" && "nodeId" in op.node && op.node.nodeId === id(2),
  );
  assert.ok(deleteOldBlockIndex < 0 || moveIndex < deleteOldBlockIndex);
  assert.equal(
    diff.operations.some(
      (op) =>
        op.op === "replace_range" &&
        op.content.some(
          (child) => child.type !== "text" && (child as { attrs?: { nodeId?: string } }).attrs?.nodeId === mentionId,
        ),
    ),
    false,
    "no range insertion duplicates the surviving mention",
  );
  assert.equal(docStatesSemanticallyEqual(diff.state, after), true);
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [mentionAnchor] });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, [mentionAnchor]);
});

test("diff matches hard-break deletion with a later text edit using surrounding text context", () => {
  const before = rawDocState([
    rawParagraph(id(1), [
      { type: "text", text: "a" },
      hardBreakNode(),
      { type: "text", text: "b" },
      hardBreakNode(),
      { type: "text", text: "dos" },
      hardBreakNode(),
      { type: "text", text: "tres" },
    ]),
  ]);
  const after = rawDocState([
    rawParagraph(id(1), [
      { type: "text", text: "ab" },
      hardBreakNode(),
      { type: "text", text: "dos" },
      hardBreakNode(),
      { type: "text", text: "tresX" },
    ]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.deepEqual(
    diff.operations.filter((op) => op.op === "delete_node"),
    [{ op: "delete_node", node: { path: [0, 1] } }],
    "only the first hard break is deleted",
  );
  assert.equal(
    diff.operations.some((op) => op.op === "replace_range" && op.start <= 3 && op.end >= 6),
    false,
    "the edit never rewrites the unchanged dos line",
  );
  const dosAnchor = {
    id: "dos",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "text" as const, nodeId: id(1), start: 4, end: 7 },
  };
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [dosAnchor] });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors[0]?.target, {
    kind: "text",
    nodeId: id(1),
    start: 3,
    end: 6,
  });
});

test("diff keeps a surviving mention when it moves to a later paragraph", () => {
  const mentionId = id(3);
  const before = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "inicio " }, mentionNode(mentionId), { type: "text", text: " fin" }]),
    rawParagraph(id(2), [{ type: "text", text: "destino" }]),
  ]);
  const after = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "inicio  fin" }]),
    rawParagraph(id(2), [{ type: "text", text: "destino " }, mentionNode(mentionId)]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(
    diff.operations.some((op) => op.op === "delete_node" && "nodeId" in op.node && op.node.nodeId === mentionId),
    false,
    "the surviving mention is never deleted",
  );
  assert.equal(
    diff.operations.some(
      (op) =>
        op.op === "replace_range" &&
        op.content.some(
          (child) => child.type !== "text" && (child as { attrs?: { nodeId?: string } }).attrs?.nodeId === mentionId,
        ),
    ),
    false,
    "the surviving mention is never reinserted by a range",
  );
  assert.equal(
    diff.operations.some((op) => op.op === "move_node" && "nodeId" in op.node && op.node.nodeId === mentionId),
    true,
  );
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [mentionAnchor] });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, [mentionAnchor]);
});

test("diff swaps two mentions with move_node and preserves both node comments", () => {
  const first = id(3);
  const second = id(4);
  const before = rawDocState([
    rawParagraph(id(1), [mentionNode(first), { type: "text", text: " entre " }, mentionNode(second)]),
  ]);
  const after = rawDocState([
    rawParagraph(id(1), [mentionNode(second), { type: "text", text: " entre " }, mentionNode(first)]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(
    diff.operations.some(
      (op) => op.op === "delete_node" && "nodeId" in op.node && (op.node.nodeId === first || op.node.nodeId === second),
    ),
    false,
    "neither surviving mention is deleted",
  );
  assert.equal(
    diff.operations.some(
      (op) =>
        op.op === "replace_range" &&
        op.content.some(
          (child) =>
            child.type !== "text" &&
            [first, second].includes((child as { attrs?: { nodeId?: string } }).attrs?.nodeId ?? ""),
        ),
    ),
    false,
    "neither surviving mention is reinserted",
  );
  const anchors = [first, second].map((nodeId, index) => ({
    id: `mention-${index + 1}`,
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId },
  }));
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, anchors);
});

test("diff undoes a paragraph join by moving the surviving mention into the new paragraph", () => {
  const mentionId = id(3);
  const joined = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "abe " }, mentionNode(mentionId), { type: "text", text: " f" }]),
  ]);
  const split = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "abc" }]),
    rawParagraph(id(2), [{ type: "text", text: "de " }, mentionNode(mentionId), { type: "text", text: " f" }]),
  ]);
  const undo = diffDocStates(joined, split, { tabId: "main" });
  assert.equal(undo.ok, true, undo.ok ? "" : `${undo.reason} ${undo.detail ?? ""}`);
  if (!undo.ok) return;
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const appliedUndo = applyDocOperations(joined, undo.operations, {
    tabId: "main",
    anchors: [mentionAnchor],
  });
  assert.equal(appliedUndo.ok, true, appliedUndo.ok ? "" : `${appliedUndo.error.reason} ${appliedUndo.error.pointer}`);
  if (!appliedUndo.ok) return;
  assert.equal(docStatesSemanticallyEqual(appliedUndo.value.state, split), true);
  assert.deepEqual(appliedUndo.value.anchors, [mentionAnchor]);
  assert.equal(
    undo.operations.some((op) => op.op === "delete_node" && "nodeId" in op.node && op.node.nodeId === mentionId),
    false,
  );

  const redo = diffDocStates(split, joined, { tabId: "main" });
  assert.equal(redo.ok, true, redo.ok ? "" : `${redo.reason} ${redo.detail ?? ""}`);
  if (!redo.ok) return;
  const appliedRedo = applyDocOperations(split, redo.operations, {
    tabId: "main",
    anchors: [mentionAnchor],
  });
  assert.equal(appliedRedo.ok, true, appliedRedo.ok ? "" : `${appliedRedo.error.reason} ${appliedRedo.error.pointer}`);
  if (!appliedRedo.ok) return;
  assert.equal(docStatesSemanticallyEqual(appliedRedo.value.state, joined), true);
  assert.deepEqual(appliedRedo.value.anchors, [mentionAnchor]);
});

test("diff handles typing plus Enter before a mention in one batch", () => {
  const mentionId = id(3);
  const before = rawDocState([rawParagraph(id(1), [{ type: "text", text: "ab" }, mentionNode(mentionId)])]);
  const after = rawDocState([
    rawParagraph(id(1), [{ type: "text", text: "abX" }]),
    rawParagraph(id(2), [mentionNode(mentionId)]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [mentionAnchor] });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, [mentionAnchor]);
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
  const merged = buildKeepBothDocState(local, remote, { base, mintNodeId: mintSequence(300) });
  assert.equal(validateDocState(merged).ok, true);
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

const listItemNode = (nodeId: string, content: unknown[]) => ({
  type: "listItem",
  attrs: { nodeId },
  content,
});

const bulletListNode = (nodeId: string, content: unknown[]) => ({
  type: "bulletList",
  attrs: { nodeId },
  content,
});

const blockquoteNode = (nodeId: string, content: unknown[]) => ({
  type: "blockquote",
  attrs: { nodeId },
  content,
});

test("diff splits a list item before a mention by moving the surviving atom", () => {
  const mentionId = id(30);
  const before = rawDocState([
    bulletListNode(id(20), [
      listItemNode(id(21), [rawParagraph(id(22), [{ type: "text", text: "ab " }, mentionNode(mentionId)])]),
    ]),
  ]);
  const after = rawDocState([
    bulletListNode(id(20), [
      listItemNode(id(21), [rawParagraph(id(22), [{ type: "text", text: "ab " }])]),
      listItemNode(id(23), [rawParagraph(id(24), [mentionNode(mentionId)])]),
    ]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(
    diff.operations.some((op) => op.op === "delete_node" && "nodeId" in op.node && op.node.nodeId === mentionId),
    false,
    "the mention survives inside the list split",
  );
  const anchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [anchor] });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, [anchor]);
});

test("diff splits a list item before a mention after typing in the same batch", () => {
  const mentionId = id(31);
  const before = rawDocState([
    bulletListNode(id(20), [
      listItemNode(id(21), [rawParagraph(id(22), [{ type: "text", text: "ab" }, mentionNode(mentionId)])]),
    ]),
  ]);
  const after = rawDocState([
    bulletListNode(id(20), [
      listItemNode(id(21), [rawParagraph(id(22), [{ type: "text", text: "abX" }])]),
      listItemNode(id(23), [rawParagraph(id(24), [mentionNode(mentionId)])]),
    ]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const anchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [anchor] });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, [anchor]);
});

test("diff undoes and redoes a list item join by moving the mention inside the list", () => {
  const mentionId = id(32);
  const joined = rawDocState([
    bulletListNode(id(20), [
      listItemNode(id(21), [
        rawParagraph(id(22), [{ type: "text", text: "abe " }, mentionNode(mentionId), { type: "text", text: " f" }]),
      ]),
    ]),
  ]);
  const split = rawDocState([
    bulletListNode(id(20), [
      listItemNode(id(21), [rawParagraph(id(22), [{ type: "text", text: "abc" }])]),
      listItemNode(id(23), [
        rawParagraph(id(24), [{ type: "text", text: "de " }, mentionNode(mentionId), { type: "text", text: " f" }]),
      ]),
    ]),
  ]);
  const anchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const undo = diffDocStates(joined, split, { tabId: "main" });
  assert.equal(undo.ok, true, undo.ok ? "" : `${undo.reason} ${undo.detail ?? ""}`);
  if (!undo.ok) return;
  const appliedUndo = applyDocOperations(joined, undo.operations, { tabId: "main", anchors: [anchor] });
  assert.equal(appliedUndo.ok, true, appliedUndo.ok ? "" : `${appliedUndo.error.reason} ${appliedUndo.error.pointer}`);
  if (!appliedUndo.ok) return;
  assert.equal(docStatesSemanticallyEqual(appliedUndo.value.state, split), true);
  assert.deepEqual(appliedUndo.value.anchors, [anchor]);

  const redo = diffDocStates(split, joined, { tabId: "main" });
  assert.equal(redo.ok, true, redo.ok ? "" : `${redo.reason} ${redo.detail ?? ""}`);
  if (!redo.ok) return;
  const appliedRedo = applyDocOperations(split, redo.operations, { tabId: "main", anchors: [anchor] });
  assert.equal(appliedRedo.ok, true, appliedRedo.ok ? "" : `${appliedRedo.error.reason} ${appliedRedo.error.pointer}`);
  if (!appliedRedo.ok) return;
  assert.equal(docStatesSemanticallyEqual(appliedRedo.value.state, joined), true);
  assert.deepEqual(appliedRedo.value.anchors, [anchor]);
});

test("diff moves a mention to a later list item and a paragraph mention into a later quote", () => {
  const listMention = id(33);
  const listBefore = rawDocState([
    bulletListNode(id(20), [
      listItemNode(id(21), [
        rawParagraph(id(22), [
          { type: "text", text: "inicio " },
          mentionNode(listMention),
          { type: "text", text: " fin" },
        ]),
      ]),
      listItemNode(id(23), [rawParagraph(id(24), [{ type: "text", text: "destino" }])]),
    ]),
  ]);
  const listAfter = rawDocState([
    bulletListNode(id(20), [
      listItemNode(id(21), [rawParagraph(id(22), [{ type: "text", text: "inicio  fin" }])]),
      listItemNode(id(23), [rawParagraph(id(24), [{ type: "text", text: "destino " }, mentionNode(listMention)])]),
    ]),
  ]);
  const listDiff = diffDocStates(listBefore, listAfter, { tabId: "main" });
  assert.equal(listDiff.ok, true, listDiff.ok ? "" : `${listDiff.reason} ${listDiff.detail ?? ""}`);
  if (!listDiff.ok) return;
  assert.equal(
    listDiff.operations.some((op) => op.op === "delete_node" && "nodeId" in op.node && op.node.nodeId === listMention),
    false,
  );

  const quoteMention = id(34);
  const quoteBefore = rawDocState([
    rawParagraph(id(40), [
      { type: "text", text: "inicio " },
      mentionNode(quoteMention),
      { type: "text", text: " fin" },
    ]),
    blockquoteNode(id(41), [rawParagraph(id(42), [{ type: "text", text: "destino" }])]),
  ]);
  const quoteAfter = rawDocState([
    rawParagraph(id(40), [{ type: "text", text: "inicio  fin" }]),
    blockquoteNode(id(41), [rawParagraph(id(42), [{ type: "text", text: "destino " }, mentionNode(quoteMention)])]),
  ]);
  const quoteDiff = diffDocStates(quoteBefore, quoteAfter, { tabId: "main" });
  assert.equal(quoteDiff.ok, true, quoteDiff.ok ? "" : `${quoteDiff.reason} ${quoteDiff.detail ?? ""}`);
  if (!quoteDiff.ok) return;
  assert.equal(
    quoteDiff.operations.some(
      (op) => op.op === "delete_node" && "nodeId" in op.node && op.node.nodeId === quoteMention,
    ),
    false,
  );
  const anchors = [
    {
      id: "list-mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: listMention },
    },
    {
      id: "quote-mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: quoteMention },
    },
  ];
  const listApplied = applyDocOperations(listBefore, listDiff.operations, { tabId: "main", anchors: [anchors[0]!] });
  assert.equal(listApplied.ok, true, listApplied.ok ? "" : `${listApplied.error.reason} ${listApplied.error.pointer}`);
  if (!listApplied.ok) return;
  assert.equal(docStatesSemanticallyEqual(listApplied.value.state, listAfter), true);
  assert.deepEqual(listApplied.value.anchors, [anchors[0]]);
  const quoteApplied = applyDocOperations(quoteBefore, quoteDiff.operations, {
    tabId: "main",
    anchors: [anchors[1]!],
  });
  assert.equal(
    quoteApplied.ok,
    true,
    quoteApplied.ok ? "" : `${quoteApplied.error.reason} ${quoteApplied.error.pointer}`,
  );
  if (!quoteApplied.ok) return;
  assert.equal(docStatesSemanticallyEqual(quoteApplied.value.state, quoteAfter), true);
  assert.deepEqual(quoteApplied.value.anchors, [anchors[1]]);
});

test("diff moves a mention into the text offset and preserves text and node comments", () => {
  const mentionId = id(35);
  const before = rawDocState([
    rawParagraph(id(50), [{ type: "text", text: "abcd" }]),
    rawParagraph(id(51), [mentionNode(mentionId)]),
  ]);
  const after = rawDocState([
    rawParagraph(id(50), [{ type: "text", text: "ab " }, mentionNode(mentionId), { type: "text", text: " cd" }]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const anchors = [
    {
      id: "cd",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: id(50), start: 2, end: 4 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
  ];
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors[0]?.target, {
    kind: "text",
    nodeId: id(50),
    start: 5,
    end: 7,
  });
  assert.deepEqual(applied.value.anchors[1], anchors[1]);
});

test("diff swaps mentions around unchanged text without rewriting it or dropping anchors", () => {
  const first = id(36);
  const second = id(37);
  const before = rawDocState([
    rawParagraph(id(60), [mentionNode(first), { type: "text", text: " entre " }, mentionNode(second)]),
  ]);
  const after = rawDocState([
    rawParagraph(id(60), [mentionNode(second), { type: "text", text: " entre " }, mentionNode(first)]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(
    diff.operations.some((op) => op.op === "replace_range"),
    false,
    "unchanged text between mentions is moved around, never rewritten",
  );
  const anchors = [
    {
      id: "entre",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: id(60), start: 1, end: 8 },
    },
    {
      id: "first",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: first },
    },
    {
      id: "second",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: second },
    },
  ];
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, anchors);
});

test("diff moves a leading mention into text at the matching offset and preserves hello", () => {
  const mentionId = id(38);
  const before = rawDocState([rawParagraph(id(70), [mentionNode(mentionId), { type: "text", text: " hello world" }])]);
  const after = rawDocState([
    rawParagraph(id(70), [{ type: "text", text: "hello " }, mentionNode(mentionId), { type: "text", text: " world" }]),
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const anchors = [
    {
      id: "hello",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: id(70), start: 2, end: 7 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
  ];
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors[0]?.target, {
    kind: "text",
    nodeId: id(70),
    start: 0,
    end: 5,
  });
  assert.deepEqual(applied.value.anchors[1], anchors[1]);
});

test("diff moves a mention across short words and repeated text keeping comments in both directions", () => {
  const mentionId = id(39);
  const paragraphId = id(71);
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const textAnchor = (idValue: string, start: number, end: number) => ({
    id: idValue,
    type: "comment" as const,
    tabId: "main",
    target: { kind: "text" as const, nodeId: paragraphId, start, end },
  });
  const stateWithMention = (text: string) => {
    const at = text.indexOf("@");
    const before = text.slice(0, at);
    const after = text.slice(at + 1);
    const content: unknown[] = [];
    if (before.length > 0) content.push({ type: "text", text: before });
    content.push(mentionNode(mentionId));
    if (after.length > 0) content.push({ type: "text", text: after });
    return rawDocState([rawParagraph(paragraphId, content)]);
  };
  const run = (name: string, fromText: string, toText: string, anchors: DocAnchor[], expected: DocAnchor[]): void => {
    const from = stateWithMention(fromText);
    const to = stateWithMention(toText);
    const diff = diffDocStates(from, to, { tabId: "main" });
    assert.equal(diff.ok, true, `${name}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) return;
    assert.equal(
      diff.operations.some((operation) => operation.op === "move_node"),
      true,
      `${name}: ${JSON.stringify(diff.operations)}`,
    );
    const applied = applyDocOperations(from, diff.operations, { tabId: "main", anchors });
    assert.equal(applied.ok, true, `${name}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`);
    if (!applied.ok) return;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, to), true, name);
    assert.deepEqual(applied.value.anchors, expected, name);
  };

  for (const word of ["a", "in", "go", "the"]) {
    const beforeText = `Please review ${word} @ budget`;
    const afterText = `Please review @ ${word} budget`;
    const beforeStart = "Please review ".length;
    const afterStart = "Please review @ ".length;
    run(
      `${word} forward`,
      beforeText,
      afterText,
      [textAnchor("word", beforeStart, beforeStart + word.length), mentionAnchor],
      [textAnchor("word", afterStart, afterStart + word.length), mentionAnchor],
    );
    run(
      `${word} reverse`,
      afterText,
      beforeText,
      [textAnchor("word", afterStart, afterStart + word.length), mentionAnchor],
      [textAnchor("word", beforeStart, beforeStart + word.length), mentionAnchor],
    );
  }

  const repeatedBefore = "one the the @ end";
  const repeatedAfter = "one the @ the end";
  const firstThe = textAnchor("first", 4, 7);
  const secondTheBefore = textAnchor("second", 8, 11);
  const secondTheAfter = textAnchor("second", 10, 13);
  run(
    "repeated forward",
    repeatedBefore,
    repeatedAfter,
    [firstThe, secondTheBefore, mentionAnchor],
    [firstThe, secondTheAfter, mentionAnchor],
  );
  run(
    "repeated reverse",
    repeatedAfter,
    repeatedBefore,
    [firstThe, secondTheAfter, mentionAnchor],
    [firstThe, secondTheBefore, mentionAnchor],
  );
});

test("diff keeps one-letter comments for end, repeated and over-cap mention moves", () => {
  const mentionId = id(40);
  const paragraphId = id(72);
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const textAnchor = (idValue: string, start: number, end: number) => ({
    id: idValue,
    type: "comment" as const,
    tabId: "main",
    target: { kind: "text" as const, nodeId: paragraphId, start, end },
  });
  const stateWithMention = (text: string) => {
    const at = text.indexOf("@");
    const before = text.slice(0, at);
    const after = text.slice(at + 1);
    const content: unknown[] = [];
    if (before.length > 0) content.push({ type: "text", text: before });
    content.push(mentionNode(mentionId));
    if (after.length > 0) content.push({ type: "text", text: after });
    return rawDocState([rawParagraph(paragraphId, content)]);
  };
  const run = (
    name: string,
    fromText: string,
    toText: string,
    anchors: DocAnchor[],
    expected: DocAnchor[],
    checkCap = false,
  ): void => {
    const from = stateWithMention(fromText);
    const to = stateWithMention(toText);
    const work = { inlineUnits: 0, sequenceUnits: 0, alignmentCells: 0 };
    const diff = diffDocStates(from, to, { tabId: "main", work });
    assert.equal(diff.ok, true, `${name}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) return;
    assert.equal(
      diff.operations.some((operation) => operation.op === "move_node"),
      true,
      `${name}: ${JSON.stringify(diff.operations)}`,
    );
    if (checkCap) {
      assert.ok(
        (work.alignmentCells ?? 0) > 0 && (work.alignmentCells ?? 0) < 1_000_000,
        `${name}: expected capped alignment, measured ${work.alignmentCells}`,
      );
    }
    const applied = applyDocOperations(from, diff.operations, { tabId: "main", anchors });
    assert.equal(applied.ok, true, `${name}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`);
    if (!applied.ok) return;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, to), true, name);
    assert.deepEqual(applied.value.anchors, expected, name);
  };

  const endBefore = "This is option @ a";
  const endAfter = "This is option a @";
  const endBeforeStart = endBefore.lastIndexOf("a");
  const endAfterStart = endAfter.lastIndexOf("a");
  run(
    "end forward",
    endBefore,
    endAfter,
    [textAnchor("a", endBeforeStart, endBeforeStart + 1), mentionAnchor],
    [textAnchor("a", endAfterStart, endAfterStart + 1), mentionAnchor],
  );
  run(
    "end reverse",
    endAfter,
    endBefore,
    [textAnchor("a", endAfterStart, endAfterStart + 1), mentionAnchor],
    [textAnchor("a", endBeforeStart, endBeforeStart + 1), mentionAnchor],
  );

  const repeatedBefore = "pick @ a a";
  const repeatedAfter = "pick a a @";
  const repeatedBeforeStart = repeatedBefore.indexOf("a a", repeatedBefore.indexOf("@"));
  const repeatedAfterStart = repeatedAfter.indexOf("a a");
  run(
    "repeated forward",
    repeatedBefore,
    repeatedAfter,
    [textAnchor("a a", repeatedBeforeStart, repeatedBeforeStart + 3), mentionAnchor],
    [textAnchor("a a", repeatedAfterStart, repeatedAfterStart + 3), mentionAnchor],
  );
  run(
    "repeated reverse",
    repeatedAfter,
    repeatedBefore,
    [textAnchor("a a", repeatedAfterStart, repeatedAfterStart + 3), mentionAnchor],
    [textAnchor("a a", repeatedBeforeStart, repeatedBeforeStart + 3), mentionAnchor],
  );

  const prefix = "x".repeat(2100);
  const cappedBefore = `${prefix} This is option @ a`;
  const cappedAfter = `${prefix} This is option a @`;
  const cappedBeforeStart = cappedBefore.lastIndexOf("a");
  const cappedAfterStart = cappedAfter.indexOf("a", prefix.length);
  run(
    "over-cap forward",
    cappedBefore,
    cappedAfter,
    [textAnchor("a", cappedBeforeStart, cappedBeforeStart + 1), mentionAnchor],
    [textAnchor("a", cappedAfterStart, cappedAfterStart + 1), mentionAnchor],
    true,
  );
  run(
    "over-cap reverse",
    cappedAfter,
    cappedBefore,
    [textAnchor("a", cappedAfterStart, cappedAfterStart + 1), mentionAnchor],
    [textAnchor("a", cappedBeforeStart, cappedBeforeStart + 1), mentionAnchor],
    true,
  );
});

test("diff keeps punctuation comments when moving a mention in both directions", () => {
  const mentionId = id(41);
  const paragraphId = id(73);
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const stateWithMention = (text: string) => {
    const at = text.indexOf("@");
    const before = text.slice(0, at);
    const after = text.slice(at + 1);
    const content: unknown[] = [];
    if (before.length > 0) content.push({ type: "text", text: before });
    content.push(mentionNode(mentionId));
    if (after.length > 0) content.push({ type: "text", text: after });
    return rawDocState([rawParagraph(paragraphId, content)]);
  };
  for (const punctuation of [":", ";", ",", ".", "!", "?"]) {
    const beforeText = `Ask @ ${punctuation} now`;
    const afterText = `Ask ${punctuation} @ now`;
    const beforeStart = beforeText.indexOf(punctuation);
    const afterStart = afterText.indexOf(punctuation);
    const beforeAnchor: DocAnchor = {
      id: "punctuation",
      type: "comment",
      tabId: "main",
      target: { kind: "text", nodeId: paragraphId, start: beforeStart, end: beforeStart + punctuation.length },
    };
    const afterAnchor: DocAnchor = {
      ...beforeAnchor,
      target: { kind: "text", nodeId: paragraphId, start: afterStart, end: afterStart + punctuation.length },
    };
    for (const [fromText, toText, anchor, expected] of [
      [beforeText, afterText, beforeAnchor, afterAnchor],
      [afterText, beforeText, afterAnchor, beforeAnchor],
    ] as const) {
      const from = stateWithMention(fromText);
      const to = stateWithMention(toText);
      const diff = diffDocStates(from, to, { tabId: "main" });
      assert.equal(diff.ok, true, `${punctuation}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
      if (!diff.ok) continue;
      assert.equal(
        diff.operations.some((operation) => operation.op === "move_node"),
        true,
        `${punctuation}: ${JSON.stringify(diff.operations)}`,
      );
      const applied = applyDocOperations(from, diff.operations, {
        tabId: "main",
        anchors: [anchor, mentionAnchor],
      });
      assert.equal(
        applied.ok,
        true,
        `${punctuation}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
      );
      if (!applied.ok) continue;
      assert.equal(docStatesSemanticallyEqual(applied.value.state, to), true, punctuation);
      assert.deepEqual(applied.value.anchors, [expected, mentionAnchor], punctuation);
    }
  }
});

test("diff keeps short text rewrites beside an unmoved mention as one range", () => {
  const mentionId = id(42);
  const paragraphId = id(74);
  const stateWithMention = (text: string) => {
    const at = text.indexOf("@");
    const before = text.slice(0, at);
    const after = text.slice(at + 1);
    const content: unknown[] = [];
    if (before.length > 0) content.push({ type: "text", text: before });
    content.push(mentionNode(mentionId));
    if (after.length > 0) content.push({ type: "text", text: after });
    return rawDocState([rawParagraph(paragraphId, content)]);
  };
  for (const [left, right] of [
    ["Hi @ on", "Hi @ no"],
    ["Hi @ from", "Hi @ form"],
  ] as const) {
    for (const [fromText, toText] of [
      [left, right],
      [right, left],
    ] as const) {
      const from = stateWithMention(fromText);
      const to = stateWithMention(toText);
      const diff = diffDocStates(from, to, { tabId: "main" });
      assert.equal(diff.ok, true, `${fromText} -> ${toText}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
      if (!diff.ok) continue;
      assert.equal(diff.operations.length, 1, `${fromText} -> ${toText}: ${JSON.stringify(diff.operations)}`);
      assert.equal(diff.operations[0]?.op, "replace_range", fromText);
      assert.equal(
        diff.operations.some((operation) => operation.op === "move_node"),
        false,
        `${fromText} -> ${toText}`,
      );
      const applied = applyDocOperations(from, diff.operations, { tabId: "main" });
      assert.equal(
        applied.ok,
        true,
        `${fromText} -> ${toText}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
      );
      if (!applied.ok) continue;
      assert.equal(docStatesSemanticallyEqual(applied.value.state, to), true, `${fromText} -> ${toText}`);
    }
  }
});

test("diff keeps short-word comments beside a mention move and a distant rewrite in both directions", () => {
  const mentionId = id(43);
  const paragraphId = id(75);
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const textAnchor = (idValue: string, start: number, length: number) => ({
    id: idValue,
    type: "comment" as const,
    tabId: "main",
    target: { kind: "text" as const, nodeId: paragraphId, start, end: start + length },
  });
  const stateWithMention = (text: string) => {
    const at = text.indexOf("@");
    const before = text.slice(0, at);
    const after = text.slice(at + 1);
    const content: unknown[] = [];
    if (before.length > 0) content.push({ type: "text", text: before });
    content.push(mentionNode(mentionId));
    if (after.length > 0) content.push({ type: "text", text: after });
    return rawDocState([rawParagraph(paragraphId, content)]);
  };
  const wordStart = (text: string, word: string): number => {
    const match = new RegExp(`(^|[^A-Za-z])${word}($|[^A-Za-z])`).exec(text);
    assert.ok(match !== null, `missing standalone ${word} in ${text}`);
    return (match?.index ?? 0) + (match?.[1]?.length ?? 0);
  };
  const run = (
    name: string,
    fromText: string,
    toText: string,
    word: string,
    distantStart: number,
    distantReplacement: string,
  ): void => {
    const from = stateWithMention(fromText);
    const to = stateWithMention(toText);
    const work = { inlineUnits: 0, sequenceUnits: 0, alignmentCells: 0 };
    const diff = diffDocStates(from, to, { tabId: "main", work });
    assert.equal(diff.ok, true, `${name}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) return;
    assert.equal(
      diff.operations.some((operation) => operation.op === "move_node"),
      true,
      `${name}: ${JSON.stringify(diff.operations)}`,
    );
    assert.ok((work.alignmentCells ?? 0) > 0, `${name}: expected alignment work, got ${work.alignmentCells}`);
    const distantEnd = distantStart + 2;
    const distantOps = diff.operations.filter(
      (operation) => operation.op === "replace_range" && operation.start < distantEnd && operation.end > distantStart,
    );
    assert.equal(distantOps.length, 1, `${name}: distant rewrite must stay atomic: ${JSON.stringify(diff.operations)}`);
    const distantOp = distantOps[0];
    assert.ok(distantOp !== undefined && distantOp.op === "replace_range", name);
    if (distantOp === undefined || distantOp.op !== "replace_range") return;
    assert.equal(distantOp.start, distantStart, `${name}: ${JSON.stringify(diff.operations)}`);
    assert.equal(distantOp.end, distantEnd, `${name}: ${JSON.stringify(diff.operations)}`);
    assert.deepEqual(distantOp.content, [{ type: "text", text: distantReplacement }], name);
    const fromWordStart = wordStart(fromText, word);
    const toWordStart = wordStart(toText, word);
    const anchors = [textAnchor("word", fromWordStart, word.length), mentionAnchor];
    const expected = [textAnchor("word", toWordStart, word.length), mentionAnchor];
    const applied = applyDocOperations(from, diff.operations, { tabId: "main", anchors });
    assert.equal(applied.ok, true, `${name}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`);
    if (!applied.ok) return;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, to), true, name);
    assert.deepEqual(applied.value.anchors, expected, name);
  };

  for (const [lead, leftWord, rightWord] of [
    ["", "This", "That"],
    ["So ", "this", "that"],
  ] as const) {
    const leftDistantStart = lead.length + 2;
    for (const word of ["a", "go", "the", "word"]) {
      const leftBefore = `${lead}${leftWord} is option @ ${word}`;
      const leftAfter = `${lead}${leftWord} is option ${word} @`;
      const rightBefore = `${lead}${rightWord} is option @ ${word}`;
      const rightAfter = `${lead}${rightWord} is option ${word} @`;
      run(`${lead}${word} move right`, leftBefore, rightAfter, word, leftDistantStart, "at");
      run(`${lead}${word} move right reverse`, rightAfter, leftBefore, word, leftDistantStart, "is");
      run(`${lead}${word} move left`, leftAfter, rightBefore, word, leftDistantStart, "at");
      run(`${lead}${word} move left reverse`, rightBefore, leftAfter, word, leftDistantStart, "is");
    }
  }
});

test("diff converts a code block to a paragraph before moving an incoming mention", () => {
  const mentionId = id(39);
  const before = rawDocState([
    rawParagraph(id(80), [mentionNode(mentionId)]),
    { type: "codeBlock", attrs: { nodeId: id(81), language: null }, content: [{ type: "text", text: "code" }] },
  ]);
  const after = rawDocState([rawParagraph(id(81), [{ type: "text", text: "code" }, mentionNode(mentionId)])]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const anchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [anchor] });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, [anchor]);
});

test("diff converts a heading to a paragraph without dropping an outgoing mention anchor", () => {
  const mentionId = id(40);
  const headingId = id(90);
  const before = rawDocState([
    {
      type: "heading",
      attrs: { nodeId: headingId, level: 1 },
      content: [{ type: "text", text: "ab " }, mentionNode(mentionId)],
    },
  ]);
  const after = rawDocState([
    rawParagraph(headingId, [{ type: "text", text: "ab " }]),
    { type: "heading", attrs: { nodeId: id(91), level: 1 }, content: [mentionNode(mentionId)] },
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const anchors = [
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
    {
      id: "heading-text",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: headingId, start: 0, end: 2 },
    },
  ];
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, anchors);
});

test("diff preserves text comments after converting outgoing heading mentions to a paragraph", () => {
  const mentionId = id(41);
  const headingId = id(92);
  const before = rawDocState([
    {
      type: "heading",
      attrs: { nodeId: headingId, level: 1 },
      content: [mentionNode(mentionId), { type: "text", text: "hello" }],
    },
  ]);
  const after = rawDocState([
    rawParagraph(headingId, [{ type: "text", text: "hello" }]),
    { type: "heading", attrs: { nodeId: id(93), level: 1 }, content: [mentionNode(mentionId)] },
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const anchors = [
    {
      id: "hello",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: headingId, start: 1, end: 6 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
  ];
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors[0]?.target, {
    kind: "text",
    nodeId: headingId,
    start: 0,
    end: 5,
  });
  assert.deepEqual(applied.value.anchors[1], anchors[1]);
});

test("diff preserves text comments when an outgoing mention sits between heading text", () => {
  const mentionId = id(42);
  const headingId = id(94);
  const before = rawDocState([
    {
      type: "heading",
      attrs: { nodeId: headingId, level: 1 },
      content: [{ type: "text", text: "ab " }, mentionNode(mentionId), { type: "text", text: " hello" }],
    },
  ]);
  const after = rawDocState([
    rawParagraph(headingId, [
      { type: "text", text: "ab " },
      { type: "text", text: " hello" },
    ]),
    { type: "heading", attrs: { nodeId: id(95), level: 1 }, content: [mentionNode(mentionId)] },
  ]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const anchors = [
    {
      id: "hello",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: headingId, start: 5, end: 10 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
  ];
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors[0]?.target, {
    kind: "text",
    nodeId: headingId,
    start: 4,
    end: 9,
  });
  assert.deepEqual(applied.value.anchors[1], anchors[1]);
});

test("diff avoids quadratic alignment on plain text changes", () => {
  const measurePairBest = (
    left: DocState,
    right: DocState,
    baselineLeft: DocState,
    baselineRight: DocState,
    iterations: number,
  ): { targetBest: number; baselineBest: number } => {
    diffDocStates(left, right, { tabId: "main" });
    diffDocStates(baselineLeft, baselineRight, { tabId: "main" });
    let targetBest = Number.POSITIVE_INFINITY;
    let baselineBest = Number.POSITIVE_INFINITY;
    for (let index = 0; index < iterations; index += 1) {
      const targetStarted = performance.now();
      const target = diffDocStates(left, right, { tabId: "main" });
      targetBest = Math.min(targetBest, performance.now() - targetStarted);
      assert.equal(target.ok, true, target.ok ? "" : `${target.reason} ${target.detail ?? ""}`);
      const baselineStarted = performance.now();
      const baseline = diffDocStates(baselineLeft, baselineRight, { tabId: "main" });
      baselineBest = Math.min(baselineBest, performance.now() - baselineStarted);
      assert.equal(baseline.ok, true, baseline.ok ? "" : `${baseline.reason} ${baseline.detail ?? ""}`);
    }
    return { targetBest, baselineBest };
  };

  const singleBody = "a".repeat(949) + "A" + "b".repeat(950);
  const singleBefore = rawDocState([rawParagraph(id(1), [{ type: "text", text: singleBody }])]);
  const singleAfter = rawDocState([rawParagraph(id(1), [{ type: "text", text: `Z${singleBody.slice(1)}` }])]);
  const tinyBefore = rawDocState([rawParagraph(id(2), [{ type: "text", text: "a" }])]);
  const tinyAfter = rawDocState([rawParagraph(id(2), [{ type: "text", text: "b" }])]);
  const single = measurePairBest(singleBefore, singleAfter, tinyBefore, tinyAfter, 4);
  console.log(`doc plain diff benchmark: single 1900-char edit in ${single.targetBest.toFixed(2)}ms`);
  console.log(`doc plain diff benchmark: tiny plain baseline in ${single.baselineBest.toFixed(2)}ms`);
  assert.ok(
    single.targetBest <= Math.max(single.baselineBest * 50, 2),
    `single 1900-char plain edit ${single.targetBest.toFixed(2)}ms vs tiny baseline ${single.baselineBest.toFixed(2)}ms`,
  );

  const plainDoc = (length: number) => {
    const body = `${"a".repeat(length - 2)}A${"b".repeat(1)}`;
    const paragraphs: unknown[] = [];
    for (let index = 0; index < 100; index += 1) {
      paragraphs.push(rawParagraph(id(2000 + index), [{ type: "text", text: body }]));
    }
    const before = rawDocState(paragraphs);
    const changed = JSON.parse(JSON.stringify(paragraphs)) as Array<{ content: Array<{ text?: string }> }>;
    for (const paragraph of changed) paragraph.content[0]!.text = `Z${paragraph.content[0]!.text!.slice(1)}`;
    return { before, after: rawDocState(changed) };
  };
  const shortDoc = plainDoc(100);
  const longDoc = plainDoc(800);
  const bulk = measurePairBest(longDoc.before, longDoc.after, shortDoc.before, shortDoc.after, 3);
  console.log(`doc plain diff benchmark: 100 changed 100-char paragraphs in ${bulk.baselineBest.toFixed(1)}ms`);
  console.log(`doc plain diff benchmark: 100 changed 800-char paragraphs in ${bulk.targetBest.toFixed(1)}ms`);
  assert.ok(
    bulk.targetBest <= Math.max(bulk.baselineBest * 5, bulk.baselineBest + 40),
    `100 changed 800-char plain paragraphs ${bulk.targetBest.toFixed(1)}ms vs 100 changed 100-char ${bulk.baselineBest.toFixed(1)}ms`,
  );
});

test("diff keeps unrelated text rewrites atomic and drops short coincidental comments", () => {
  const sourceWords = [
    "amber",
    "birch",
    "cedar",
    "dune",
    "ember",
    "fern",
    "glade",
    "harbor",
    "iris",
    "jade",
    "kelp",
    "larch",
    "meadow",
    "nectar",
    "opal",
    "pine",
    "quartz",
    "reed",
    "sage",
    "thorn",
    "umber",
    "vine",
    "willow",
    "xenon",
    "yarrow",
    "zephyr",
  ];
  const targetWords = [
    "apricot",
    "basalt",
    "cobalt",
    "drift",
    "elm",
    "fable",
    "granite",
    "hazel",
    "inlet",
    "juniper",
    "knoll",
    "lantern",
    "moss",
    "nimbus",
    "orchard",
    "pebble",
    "quill",
    "ripple",
    "spruce",
    "thistle",
    "upland",
    "velvet",
    "whisper",
    "yonder",
    "zenith",
  ];
  const prose = (words: readonly string[], length: number, seed: number): string => {
    let state = seed >>> 0;
    let text = "";
    while (text.length < length) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const word = words[state % words.length] as string;
      text += text.length === 0 ? word : ` ${word}`;
    }
    return text.slice(0, length);
  };
  for (const length of [300, 900]) {
    const beforeText = prose(sourceWords, length, 7);
    const afterText = prose(targetWords, length, 19);
    const before = rawDocState([rawParagraph(id(1), [{ type: "text", text: beforeText }])]);
    const after = rawDocState([rawParagraph(id(1), [{ type: "text", text: afterText }])]);
    const work = { inlineUnits: 0, sequenceUnits: 0, alignmentCells: 0 };
    const diff = diffDocStates(before, after, { tabId: "main", work });
    assert.equal(diff.ok, true, `length ${length}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) continue;
    assert.equal(diff.operations.length, 1, `length ${length}: ${JSON.stringify(diff.operations.slice(0, 4))}`);
    const operation = diff.operations[0];
    assert.ok(operation !== undefined && operation.op === "replace_range", `length ${length}`);
    if (operation === undefined || operation.op !== "replace_range") continue;
    assert.equal(operation.start, 0, `length ${length}`);
    assert.equal(operation.end, length, `length ${length}`);
    assert.deepEqual(operation.content, [{ type: "text", text: afterText }], `length ${length}`);
    assert.equal(work.alignmentCells ?? 0, 0, `length ${length} must take the early fast path`);
  }

  const alphabet = "abcdfgijklmnopqrsuvwxyz";
  const textWithOneThe = (length: number, seed: number, offset: number): string => {
    let state = seed >>> 0;
    let text = "";
    while (text.length < length) {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      text += alphabet[state % alphabet.length] as string;
    }
    return `${text.slice(0, offset)}the${text.slice(offset)}`;
  };
  const before = rawDocState([rawParagraph(id(2), [{ type: "text", text: textWithOneThe(297, 11, 120) }])]);
  const after = rawDocState([rawParagraph(id(2), [{ type: "text", text: textWithOneThe(297, 37, 170) }])]);
  const shortComment = {
    id: "short",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "text" as const, nodeId: id(2), start: 120, end: 123 },
  };
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(diff.operations.length, 1, JSON.stringify(diff.operations.slice(0, 4)));
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [shortComment] });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, []);
  assert.equal(
    applied.value.anchorChanges.removed.some((anchor) => anchor.id === "short"),
    true,
  );
});

test("diff rewrites many unrelated paragraphs and benchmarks one range each", () => {
  const sourceWords = ["amber", "birch", "cedar", "dune", "ember", "fern", "glade", "harbor", "iris", "jade", "kelp"];
  const targetWords = ["apricot", "basalt", "cobalt", "drift", "elm", "fable", "granite", "hazel", "inlet", "juniper"];
  const prose = (words: readonly string[], length: number, seed: number): string => {
    let state = seed >>> 0;
    let text = "";
    while (text.length < length) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const word = words[state % words.length] as string;
      text += text.length === 0 ? word : ` ${word}`;
    }
    return text.slice(0, length);
  };
  const measure = (count: number): number => {
    const beforeContent: unknown[] = [];
    const afterContent: unknown[] = [];
    const afterByNode = new Map<string, string>();
    for (let index = 0; index < count; index += 1) {
      const nodeId = id(3000 + index);
      const beforeText = prose(sourceWords, 900, 1000 + index);
      let afterSeed = 5000 + index;
      let afterText = prose(targetWords, 900, afterSeed);
      while (afterText[0] === beforeText[0] || afterText[899] === beforeText[899]) {
        afterSeed += 1;
        afterText = prose(targetWords, 900, afterSeed);
      }
      beforeContent.push(rawParagraph(nodeId, [{ type: "text", text: beforeText }]));
      afterContent.push(rawParagraph(nodeId, [{ type: "text", text: afterText }]));
      afterByNode.set(nodeId, afterText);
    }
    const before = rawDocState(beforeContent);
    const after = rawDocState(afterContent);
    const work = { inlineUnits: 0, sequenceUnits: 0, alignmentCells: 0 };
    const started = performance.now();
    const diff = diffDocStates(before, after, { tabId: "main", maxOperations: count + 16, work });
    const elapsed = performance.now() - started;
    assert.equal(diff.ok, true, `count ${count}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) return elapsed;
    assert.equal(diff.operations.length, count, `count ${count}`);
    const seen = new Set<string>();
    for (const operation of diff.operations) {
      assert.equal(operation.op, "replace_range", `count ${count}`);
      if (operation.op !== "replace_range") continue;
      const nodeId = "nodeId" in operation.target ? operation.target.nodeId : null;
      assert.ok(nodeId !== null && afterByNode.has(nodeId), `count ${count}: unexpected target ${String(nodeId)}`);
      if (nodeId === null) continue;
      seen.add(nodeId);
      assert.equal(operation.start, 0, `count ${count}`);
      assert.equal(operation.end, 900, `count ${count}`);
      assert.deepEqual(operation.content, [{ type: "text", text: afterByNode.get(nodeId) }], `count ${count}`);
    }
    assert.equal(seen.size, count, `count ${count}`);
    assert.equal(work.alignmentCells ?? 0, 0, `count ${count} must take the early fast path`);
    return elapsed;
  };
  const ten = measure(10);
  const thirty = measure(30);
  const hundred = measure(100);
  console.log(
    `doc unrelated rewrite benchmark: 10 paragraphs ${ten.toFixed(1)}ms, 30 paragraphs ${thirty.toFixed(1)}ms, 100 paragraphs ${hundred.toFixed(1)}ms`,
  );
  assert.ok(
    hundred <= Math.max(ten * 30, 3_000),
    `100 unrelated 900-char paragraphs took ${hundred.toFixed(1)}ms vs 10 paragraphs ${ten.toFixed(1)}ms`,
  );
});

test("diff keeps placeholder text replacements atomic with a single text node", () => {
  const cases = [
    ["[!pending] Nota privada", "NOTA PRIVADA MISMO DOC"],
    ["[!pending] Reserva humana", "Notas humanas"],
    ["Notas humanas", "[!pending] Reserva humana"],
  ] as const;
  for (const [beforeText, afterText] of cases) {
    const before = rawDocState([rawParagraph(id(3), [{ type: "text", text: beforeText }])]);
    const after = rawDocState([rawParagraph(id(3), [{ type: "text", text: afterText }])]);
    const diff = diffDocStates(before, after, { tabId: "main" });
    assert.equal(diff.ok, true, `${beforeText}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) continue;
    assert.equal(diff.operations.length, 1, `${beforeText}: ${JSON.stringify(diff.operations)}`);
    const applied = applyDocOperations(before, diff.operations, { tabId: "main" });
    assert.equal(
      applied.ok,
      true,
      `${beforeText}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
    );
    if (!applied.ok) continue;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true, beforeText);
    const paragraph = loose(applied.value.state.doc.content[0]);
    const content = paragraph.content as unknown[];
    assert.equal(content.length, 1, beforeText);
    assert.equal(loose(content[0]).text, afterText, beforeText);
  }
});

test("diff skips unchanged inline matching across many paragraphs", () => {
  const paragraphs: unknown[] = [];
  const body = "a".repeat(397) + "A" + "b".repeat(402);
  let next = 1000;
  for (let index = 0; index < 100; index += 1) {
    const paragraphId = id(next++);
    const firstMention = id(next++);
    const secondMention = id(next++);
    paragraphs.push(
      rawParagraph(paragraphId, [
        { type: "text", text: body.slice(0, 400) },
        mentionNode(firstMention),
        { type: "text", text: body.slice(400) },
        mentionNode(secondMention),
      ]),
    );
  }
  const before = rawDocState(paragraphs);
  const edited = JSON.parse(JSON.stringify(paragraphs)) as Array<{
    attrs: { nodeId: string };
    content: Array<{ type: string; text?: string }>;
  }>;
  const editedParagraph = edited[50]!;
  editedParagraph.content[0]!.text = `Z${editedParagraph.content[0]!.text!.slice(1)}`;
  const after = rawDocState(edited);
  const work = { inlineUnits: 0, sequenceUnits: 0, alignmentCells: 0 };
  const started = performance.now();
  const diff = diffDocStates(before, after, { tabId: "main", work });
  const elapsed = performance.now() - started;
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(diff.state.doc.content.length, 100);
  assert.equal(diff.operations.length, 1);
  const operation = diff.operations[0];
  assert.ok(operation !== undefined && operation.op === "replace_range");
  assert.equal("nodeId" in operation.target ? operation.target.nodeId : null, editedParagraph.attrs.nodeId);
  console.log(`doc diff benchmark: edited 100 paragraphs x 800 chars in ${elapsed.toFixed(1)}ms`);
  const totalWork = work.inlineUnits + (work.sequenceUnits ?? 0) + (work.alignmentCells ?? 0);
  console.log(
    `doc diff work: inlineUnits=${work.inlineUnits} sequenceUnits=${work.sequenceUnits} alignmentCells=${work.alignmentCells}`,
  );
  assert.ok(totalWork > 0 && totalWork < 20_000, `unchanged paragraphs must be skipped: measured ${totalWork} work`);
});

test("diff keeps mention anchors for insertions and deletions before the mention", () => {
  const mentionId = id(49);
  const paragraphId = id(111);
  const before = rawDocState([rawParagraph(paragraphId, [{ type: "text", text: "def" }, mentionNode(mentionId)])]);
  const deleted = rawDocState([rawParagraph(paragraphId, [{ type: "text", text: "ef" }, mentionNode(mentionId)])]);
  const inserted = rawDocState([rawParagraph(paragraphId, [{ type: "text", text: "Xdef" }, mentionNode(mentionId)])]);
  const mentionAnchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const deleteDiff = diffDocStates(before, deleted, { tabId: "main" });
  assert.equal(deleteDiff.ok, true, deleteDiff.ok ? "" : `${deleteDiff.reason} ${deleteDiff.detail ?? ""}`);
  if (!deleteDiff.ok) return;
  assert.equal(deleteDiff.operations.length, 1);
  const deleteAnchors = [
    {
      id: "text",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: paragraphId, start: 1, end: 3 },
    },
    mentionAnchor,
  ];
  const appliedDelete = applyDocOperations(before, deleteDiff.operations, {
    tabId: "main",
    anchors: deleteAnchors,
  });
  assert.equal(
    appliedDelete.ok,
    true,
    appliedDelete.ok ? "" : `${appliedDelete.error.reason} ${appliedDelete.error.pointer}`,
  );
  if (!appliedDelete.ok) return;
  assert.equal(docStatesSemanticallyEqual(appliedDelete.value.state, deleted), true);
  assert.deepEqual(appliedDelete.value.anchors[0]?.target, {
    kind: "text",
    nodeId: paragraphId,
    start: 0,
    end: 2,
  });
  assert.deepEqual(appliedDelete.value.anchors[1], mentionAnchor);

  const insertDiff = diffDocStates(before, inserted, { tabId: "main" });
  assert.equal(insertDiff.ok, true, insertDiff.ok ? "" : `${insertDiff.reason} ${insertDiff.detail ?? ""}`);
  if (!insertDiff.ok) return;
  assert.equal(insertDiff.operations.length, 1);
  const insertAnchors = [
    {
      id: "text",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: paragraphId, start: 0, end: 3 },
    },
    mentionAnchor,
  ];
  const appliedInsert = applyDocOperations(before, insertDiff.operations, {
    tabId: "main",
    anchors: insertAnchors,
  });
  assert.equal(
    appliedInsert.ok,
    true,
    appliedInsert.ok ? "" : `${appliedInsert.error.reason} ${appliedInsert.error.pointer}`,
  );
  if (!appliedInsert.ok) return;
  assert.equal(docStatesSemanticallyEqual(appliedInsert.value.state, inserted), true);
  assert.deepEqual(appliedInsert.value.anchors[0]?.target, {
    kind: "text",
    nodeId: paragraphId,
    start: 1,
    end: 4,
  });
  assert.deepEqual(appliedInsert.value.anchors[1], mentionAnchor);
});

test("diff keeps a stationary mention when deleting or replacing the first character after it", () => {
  const mentionId = id(47);
  const paragraphId = id(110);
  const withBreakBefore = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abc" },
      hardBreakNode(),
      mentionNode(mentionId),
      { type: "text", text: "def" },
    ]),
  ]);
  const withBreakDeleted = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abc" },
      hardBreakNode(),
      mentionNode(mentionId),
      { type: "text", text: "ef" },
    ]),
  ]);
  const withBreakReplaced = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abc" },
      hardBreakNode(),
      mentionNode(mentionId),
      { type: "text", text: "Xef" },
    ]),
  ]);
  const withBreakAnchors = [
    {
      id: "span",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: paragraphId, start: 0, end: 5 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
  ];
  for (const next of [withBreakDeleted, withBreakReplaced]) {
    const diff = diffDocStates(withBreakBefore, next, { tabId: "main" });
    assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
    if (!diff.ok) return;
    assert.equal(diff.operations.length, 1, `one range edit with break: ${JSON.stringify(diff.operations)}`);
    assert.equal(diff.operations[0]?.op, "replace_range");
    const applied = applyDocOperations(withBreakBefore, diff.operations, {
      tabId: "main",
      anchors: withBreakAnchors,
    });
    assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
    if (!applied.ok) return;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, next), true);
    assert.deepEqual(applied.value.anchors, withBreakAnchors);
  }

  const noBreakBefore = rawDocState([
    rawParagraph(paragraphId, [mentionNode(mentionId), { type: "text", text: "def" }]),
  ]);
  const noBreakDeleted = rawDocState([
    rawParagraph(paragraphId, [mentionNode(mentionId), { type: "text", text: "ef" }]),
  ]);
  const noBreakReplaced = rawDocState([
    rawParagraph(paragraphId, [mentionNode(mentionId), { type: "text", text: "Xef" }]),
  ]);
  const noBreakAnchors = [
    {
      id: "span",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: paragraphId, start: 0, end: 1 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
  ];
  for (const next of [noBreakDeleted, noBreakReplaced]) {
    const diff = diffDocStates(noBreakBefore, next, { tabId: "main" });
    assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
    if (!diff.ok) return;
    assert.equal(diff.operations.length, 1, `one range edit without break: ${JSON.stringify(diff.operations)}`);
    assert.equal(diff.operations[0]?.op, "replace_range");
    const applied = applyDocOperations(noBreakBefore, diff.operations, {
      tabId: "main",
      anchors: noBreakAnchors,
    });
    assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
    if (!applied.ok) return;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, next), true);
    assert.deepEqual(applied.value.anchors, noBreakAnchors);
  }

  const adjacentMentionId = id(48);
  const adjacentBefore = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abc" },
      hardBreakNode(),
      mentionNode(mentionId),
      mentionNode(adjacentMentionId),
      { type: "text", text: "def" },
    ]),
  ]);
  const adjacentAfter = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abc" },
      hardBreakNode(),
      mentionNode(mentionId),
      mentionNode(adjacentMentionId),
      { type: "text", text: "ef" },
    ]),
  ]);
  const adjacentAnchors = [
    {
      id: "span",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: paragraphId, start: 0, end: 6 },
    },
    {
      id: "first",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
    {
      id: "second",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: adjacentMentionId },
    },
  ];
  const adjacentDiff = diffDocStates(adjacentBefore, adjacentAfter, { tabId: "main" });
  assert.equal(adjacentDiff.ok, true, adjacentDiff.ok ? "" : `${adjacentDiff.reason} ${adjacentDiff.detail ?? ""}`);
  if (!adjacentDiff.ok) return;
  assert.equal(adjacentDiff.operations.length, 1, JSON.stringify(adjacentDiff.operations));
  assert.equal(adjacentDiff.operations[0]?.op, "replace_range");
  const adjacentApplied = applyDocOperations(adjacentBefore, adjacentDiff.operations, {
    tabId: "main",
    anchors: adjacentAnchors,
  });
  assert.equal(
    adjacentApplied.ok,
    true,
    adjacentApplied.ok ? "" : `${adjacentApplied.error.reason} ${adjacentApplied.error.pointer}`,
  );
  if (!adjacentApplied.ok) return;
  assert.equal(docStatesSemanticallyEqual(adjacentApplied.value.state, adjacentAfter), true);
  assert.deepEqual(adjacentApplied.value.anchors, adjacentAnchors);
});

test("diff keeps a mention after a hard break when typing at the ends", () => {
  const mentionId = id(43);
  const paragraphId = id(100);
  const before = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abc" },
      hardBreakNode(),
      mentionNode(mentionId),
      { type: "text", text: "def" },
    ]),
  ]);
  const afterEnd = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abc" },
      hardBreakNode(),
      mentionNode(mentionId),
      { type: "text", text: "defX" },
    ]),
  ]);
  const endDiff = diffDocStates(before, afterEnd, { tabId: "main" });
  assert.equal(endDiff.ok, true, endDiff.ok ? "" : `${endDiff.reason} ${endDiff.detail ?? ""}`);
  if (!endDiff.ok) return;
  assert.equal(endDiff.operations.length, 1);
  assert.equal(endDiff.operations[0]?.op, "replace_range");
  const endAnchors = [
    {
      id: "span",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: paragraphId, start: 0, end: 6 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
  ];
  const appliedEnd = applyDocOperations(before, endDiff.operations, { tabId: "main", anchors: endAnchors });
  assert.equal(appliedEnd.ok, true, appliedEnd.ok ? "" : `${appliedEnd.error.reason} ${appliedEnd.error.pointer}`);
  if (!appliedEnd.ok) return;
  assert.equal(docStatesSemanticallyEqual(appliedEnd.value.state, afterEnd), true);
  assert.deepEqual(appliedEnd.value.anchors, endAnchors);

  const afterStart = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "Xabc" },
      hardBreakNode(),
      mentionNode(mentionId),
      { type: "text", text: "def" },
    ]),
  ]);
  const startDiff = diffDocStates(before, afterStart, { tabId: "main" });
  assert.equal(startDiff.ok, true, startDiff.ok ? "" : `${startDiff.reason} ${startDiff.detail ?? ""}`);
  if (!startDiff.ok) return;
  assert.equal(startDiff.operations.length, 1);
  assert.equal(startDiff.operations[0]?.op, "replace_range");
  const startAnchors = [
    {
      id: "span",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: paragraphId, start: 3, end: 8 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
  ];
  const appliedStart = applyDocOperations(before, startDiff.operations, { tabId: "main", anchors: startAnchors });
  assert.equal(
    appliedStart.ok,
    true,
    appliedStart.ok ? "" : `${appliedStart.error.reason} ${appliedStart.error.pointer}`,
  );
  if (!appliedStart.ok) return;
  assert.equal(docStatesSemanticallyEqual(appliedStart.value.state, afterStart), true);
  assert.deepEqual(appliedStart.value.anchors[0]?.target, {
    kind: "text",
    nodeId: paragraphId,
    start: 4,
    end: 9,
  });
  assert.deepEqual(appliedStart.value.anchors[1], startAnchors[1]);
});

test("diff keeps mentions positioned after leading and consecutive hard breaks", () => {
  const firstMention = id(44);
  const firstId = id(101);
  const firstBefore = rawDocState([
    rawParagraph(firstId, [hardBreakNode(), mentionNode(firstMention), { type: "text", text: "def" }]),
  ]);
  const firstAfter = rawDocState([
    rawParagraph(firstId, [hardBreakNode(), mentionNode(firstMention), { type: "text", text: "defX" }]),
  ]);
  const firstDiff = diffDocStates(firstBefore, firstAfter, { tabId: "main" });
  assert.equal(firstDiff.ok, true, firstDiff.ok ? "" : `${firstDiff.reason} ${firstDiff.detail ?? ""}`);
  if (!firstDiff.ok) return;
  assert.equal(firstDiff.operations.length, 1);
  assert.equal(firstDiff.operations[0]?.op, "replace_range");
  const firstAnchors = [
    {
      id: "span",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: firstId, start: 0, end: 5 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: firstMention },
    },
  ];
  const firstApplied = applyDocOperations(firstBefore, firstDiff.operations, {
    tabId: "main",
    anchors: firstAnchors,
  });
  assert.equal(
    firstApplied.ok,
    true,
    firstApplied.ok ? "" : `${firstApplied.error.reason} ${firstApplied.error.pointer}`,
  );
  if (!firstApplied.ok) return;
  assert.equal(docStatesSemanticallyEqual(firstApplied.value.state, firstAfter), true);
  assert.deepEqual(firstApplied.value.anchors, firstAnchors);

  const secondMention = id(45);
  const secondId = id(102);
  const secondBefore = rawDocState([
    rawParagraph(secondId, [
      { type: "text", text: "abc" },
      hardBreakNode(),
      hardBreakNode(),
      mentionNode(secondMention),
      { type: "text", text: "def" },
    ]),
  ]);
  const secondAfter = rawDocState([
    rawParagraph(secondId, [
      { type: "text", text: "abc" },
      hardBreakNode(),
      hardBreakNode(),
      mentionNode(secondMention),
      { type: "text", text: "defX" },
    ]),
  ]);
  const secondDiff = diffDocStates(secondBefore, secondAfter, { tabId: "main" });
  assert.equal(secondDiff.ok, true, secondDiff.ok ? "" : `${secondDiff.reason} ${secondDiff.detail ?? ""}`);
  if (!secondDiff.ok) return;
  assert.equal(secondDiff.operations.length, 1);
  assert.equal(secondDiff.operations[0]?.op, "replace_range");
  const secondAnchors = [
    {
      id: "span",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: secondId, start: 0, end: 7 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: secondMention },
    },
  ];
  const secondApplied = applyDocOperations(secondBefore, secondDiff.operations, {
    tabId: "main",
    anchors: secondAnchors,
  });
  assert.equal(
    secondApplied.ok,
    true,
    secondApplied.ok ? "" : `${secondApplied.error.reason} ${secondApplied.error.pointer}`,
  );
  if (!secondApplied.ok) return;
  assert.equal(docStatesSemanticallyEqual(secondApplied.value.state, secondAfter), true);
  assert.deepEqual(secondApplied.value.anchors, secondAnchors);
});

test("diff coalesces split text runs around breaks and mentions as unchanged", () => {
  const mentionId = id(46);
  const paragraphId = id(103);
  const splitState = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abc" },
      { type: "text", text: "def" },
      hardBreakNode(),
      mentionNode(mentionId),
      { type: "text", text: "ghi" },
      { type: "text", text: "jkl" },
    ]),
  ]);
  const mergedState = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abcdef" },
      hardBreakNode(),
      mentionNode(mentionId),
      { type: "text", text: "ghijkl" },
    ]),
  ]);
  const anchors = [
    {
      id: "span",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "text" as const, nodeId: paragraphId, start: 0, end: 8 },
    },
    {
      id: "mention",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: mentionId },
    },
  ];
  const diff = diffDocStates(splitState, mergedState, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(diff.operations.length, 0);
  assert.equal(docStatesSemanticallyEqual(diff.state, mergedState), true);
  assert.deepEqual(validateAnchors(anchors, splitState, { tabId: "main" }), anchors);
  assert.deepEqual(validateAnchors(anchors, mergedState, { tabId: "main" }), anchors);

  const editedState = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "abcdef" },
      hardBreakNode(),
      mentionNode(mentionId),
      { type: "text", text: "ghijklX" },
    ]),
  ]);
  const editedDiff = diffDocStates(splitState, editedState, { tabId: "main" });
  assert.equal(editedDiff.ok, true, editedDiff.ok ? "" : `${editedDiff.reason} ${editedDiff.detail ?? ""}`);
  if (!editedDiff.ok) return;
  assert.equal(
    editedDiff.operations.some((op) => op.op === "move_node" || op.op === "delete_node"),
    false,
  );
  const editedApplied = applyDocOperations(splitState, editedDiff.operations, { tabId: "main", anchors });
  assert.equal(
    editedApplied.ok,
    true,
    editedApplied.ok ? "" : `${editedApplied.error.reason} ${editedApplied.error.pointer}`,
  );
  if (!editedApplied.ok) return;
  assert.equal(docStatesSemanticallyEqual(editedApplied.value.state, editedState), true);
  assert.deepEqual(editedApplied.value.anchors, anchors);
});

test("diff skips expensive inline matching for untouched split-run paragraphs", () => {
  const body = "a".repeat(398) + "A" + "b".repeat(401);
  const splitParagraphs: unknown[] = [];
  const mergedParagraphs: unknown[] = [];
  const anchors: Array<{
    id: string;
    type: "comment";
    tabId: string;
    target: { kind: "text"; nodeId: string; start: number; end: number };
  }> = [];
  for (let index = 0; index < 20; index += 1) {
    const paragraphId = id(3000 + index * 3);
    const firstMention = id(3001 + index * 3);
    const secondMention = id(3002 + index * 3);
    splitParagraphs.push(
      rawParagraph(paragraphId, [
        { type: "text", text: body.slice(0, 200) },
        { type: "text", text: body.slice(200, 400) },
        mentionNode(firstMention),
        { type: "text", text: body.slice(400, 600) },
        { type: "text", text: body.slice(600) },
        mentionNode(secondMention),
      ]),
    );
    mergedParagraphs.push(
      rawParagraph(paragraphId, [
        { type: "text", text: body.slice(0, 400) },
        mentionNode(firstMention),
        { type: "text", text: body.slice(400) },
        mentionNode(secondMention),
      ]),
    );
    anchors.push({
      id: `span-${index}`,
      type: "comment",
      tabId: "main",
      target: { kind: "text", nodeId: paragraphId, start: 0, end: 400 },
    });
  }
  const splitState = rawDocState(splitParagraphs);
  const mergedState = rawDocState(mergedParagraphs);
  const diff = diffDocStates(splitState, mergedState, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(diff.operations.length, 0);
  assert.equal(docStatesSemanticallyEqual(diff.state, mergedState), true);
  assert.deepEqual(validateAnchors(anchors, splitState, { tabId: "main" }), anchors);
  assert.deepEqual(validateAnchors(anchors, mergedState, { tabId: "main" }), anchors);

  const measure = (left: DocState, right: DocState, iterations: number): number => {
    let best = Number.POSITIVE_INFINITY;
    for (let index = 0; index < iterations; index += 1) {
      const started = performance.now();
      const result = diffDocStates(left, right, { tabId: "main" });
      assert.equal(result.ok, true);
      best = Math.min(best, performance.now() - started);
    }
    return best;
  };
  diffDocStates(splitState, mergedState, { tabId: "main" });
  const splitBest = measure(splitState, mergedState, 3);
  const rawBest = measure(mergedState, mergedState, 3);
  console.log(`doc coalesced benchmark: split-run ${splitBest.toFixed(2)}ms, raw-identical ${rawBest.toFixed(2)}ms`);
  assert.ok(
    splitBest <= Math.max(rawBest * 20, 5),
    `split-run coalesced diff ${splitBest.toFixed(2)}ms vs raw-identical ${rawBest.toFixed(2)}ms`,
  );
});

test("diff deletes text immediately before a mention with one range edit and intact anchors", () => {
  const mentionId = id(50);
  const secondMentionId = id(51);
  const paragraphId = id(120);
  const assertCase = (
    name: string,
    beforeContent: unknown[],
    afterContent: unknown[],
    anchors: DocAnchor[],
    expectedAnchors: DocAnchor[],
    expectedStart: number,
    expectedEnd: number,
  ): void => {
    const before = rawDocState([rawParagraph(paragraphId, beforeContent)]);
    const after = rawDocState([rawParagraph(paragraphId, afterContent)]);
    const diff = diffDocStates(before, after, { tabId: "main" });
    assert.equal(diff.ok, true, `${name}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) return;
    assert.equal(diff.operations.length, 1, `${name}: ${JSON.stringify(diff.operations)}`);
    const operation = diff.operations[0];
    assert.ok(operation !== undefined && operation.op === "replace_range", name);
    assert.equal(operation.start, expectedStart, name);
    assert.equal(operation.end, expectedEnd, name);
    assert.deepEqual(operation.content, [], name);
    const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
    assert.equal(applied.ok, true, `${name}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`);
    if (!applied.ok) return;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true, name);
    assert.deepEqual(applied.value.anchors, expectedAnchors, name);
  };
  const span = (start: number, end: number, suffix = 0): DocAnchor => ({
    id: `span-${suffix}`,
    type: "comment",
    tabId: "main",
    target: { kind: "text", nodeId: paragraphId, start, end },
  });
  const mentionAnchor = (nodeId = mentionId): DocAnchor => ({
    id: "mention",
    type: "comment",
    tabId: "main",
    target: { kind: "node", nodeId },
  });

  assertCase(
    "before mention",
    [{ type: "text", text: "abc" }, mentionNode(mentionId), { type: "text", text: "def" }],
    [{ type: "text", text: "ab" }, mentionNode(mentionId), { type: "text", text: "def" }],
    [span(3, 7), mentionAnchor()],
    [span(2, 6), mentionAnchor()],
    2,
    3,
  );
  assertCase(
    "break after mention",
    [{ type: "text", text: "abc" }, mentionNode(mentionId), hardBreakNode(), { type: "text", text: "def" }],
    [{ type: "text", text: "ab" }, mentionNode(mentionId), hardBreakNode(), { type: "text", text: "def" }],
    [span(3, 8), mentionAnchor()],
    [span(2, 7), mentionAnchor()],
    2,
    3,
  );
  assertCase(
    "adjacent mentions with comment starting at second",
    [
      { type: "text", text: "abc" },
      mentionNode(mentionId),
      mentionNode(secondMentionId),
      { type: "text", text: "def" },
    ],
    [{ type: "text", text: "ab" }, mentionNode(mentionId), mentionNode(secondMentionId), { type: "text", text: "def" }],
    [span(4, 8), mentionAnchor(secondMentionId)],
    [span(3, 7), mentionAnchor(secondMentionId)],
    2,
    3,
  );
  assertCase(
    "text between mentions",
    [
      { type: "text", text: "abc" },
      mentionNode(mentionId),
      { type: "text", text: "xy" },
      mentionNode(secondMentionId),
      { type: "text", text: "def" },
    ],
    [
      { type: "text", text: "ab" },
      mentionNode(mentionId),
      { type: "text", text: "xy" },
      mentionNode(secondMentionId),
      { type: "text", text: "def" },
    ],
    [span(6, 10), mentionAnchor(secondMentionId)],
    [span(5, 9), mentionAnchor(secondMentionId)],
    2,
    3,
  );
  assertCase(
    "paragraph-end mention",
    [{ type: "text", text: "abc" }, mentionNode(mentionId)],
    [{ type: "text", text: "ab" }, mentionNode(mentionId)],
    [span(3, 4), mentionAnchor()],
    [span(2, 3), mentionAnchor()],
    2,
    3,
  );
  assertCase(
    "delete whole prefix",
    [{ type: "text", text: "abc" }, mentionNode(mentionId), { type: "text", text: "def" }],
    [mentionNode(mentionId), { type: "text", text: "def" }],
    [span(3, 7), mentionAnchor()],
    [span(0, 4), mentionAnchor()],
    0,
    3,
  );
  assertCase(
    "ambiguous space before mention",
    [{ type: "text", text: "abc " }, mentionNode(mentionId), { type: "text", text: " def" }],
    [{ type: "text", text: "abc" }, mentionNode(mentionId), { type: "text", text: " def" }],
    [span(4, 9), mentionAnchor()],
    [span(3, 8), mentionAnchor()],
    3,
    4,
  );
  assertCase(
    "repeated characters before mention",
    [{ type: "text", text: "abcc" }, mentionNode(mentionId), { type: "text", text: "def" }],
    [{ type: "text", text: "abc" }, mentionNode(mentionId), { type: "text", text: "def" }],
    [span(4, 8), mentionAnchor()],
    [span(3, 7), mentionAnchor()],
    3,
    4,
  );
  assertCase(
    "repeated characters after mention",
    [{ type: "text", text: "abc" }, mentionNode(mentionId), { type: "text", text: "degg" }],
    [{ type: "text", text: "abc" }, mentionNode(mentionId), { type: "text", text: "deg" }],
    [span(3, 7), mentionAnchor()],
    [span(3, 7), mentionAnchor()],
    7,
    8,
  );
});

test("diff keeps a mention stationary across two-sided edits in one save", () => {
  const mentionId = id(52);
  const secondMentionId = id(53);
  const paragraphId = id(130);
  const assertTwoSided = (
    name: string,
    beforeContent: unknown[],
    afterContent: unknown[],
    anchors: DocAnchor[],
    expectedAnchors: DocAnchor[],
  ): void => {
    const before = rawDocState([rawParagraph(paragraphId, beforeContent)]);
    const after = rawDocState([rawParagraph(paragraphId, afterContent)]);
    const diff = diffDocStates(before, after, { tabId: "main" });
    assert.equal(diff.ok, true, `${name}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) return;
    assert.equal(
      diff.operations.some((operation) => operation.op === "move_node"),
      false,
      `${name}: ${JSON.stringify(diff.operations)}`,
    );
    assert.equal(
      diff.operations.every((operation) => operation.op === "replace_range"),
      true,
      `${name}: ${JSON.stringify(diff.operations)}`,
    );
    const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
    assert.equal(applied.ok, true, `${name}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`);
    if (!applied.ok) return;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true, name);
    assert.deepEqual(applied.value.anchors, expectedAnchors, name);
  };
  const span = (start: number, end: number, suffix = 0): DocAnchor => ({
    id: `span-${suffix}`,
    type: "comment",
    tabId: "main",
    target: { kind: "text", nodeId: paragraphId, start, end },
  });
  const node = (nodeId: string, suffix = 0): DocAnchor => ({
    id: `node-${suffix}`,
    type: "comment",
    tabId: "main",
    target: { kind: "node", nodeId },
  });

  assertTwoSided(
    "edits both sides",
    [{ type: "text", text: "abc" }, mentionNode(mentionId), { type: "text", text: "defghi" }],
    [{ type: "text", text: "ab" }, mentionNode(mentionId), { type: "text", text: "defgh" }],
    [span(3, 6), node(mentionId)],
    [span(2, 5), node(mentionId)],
  );
  assertTwoSided(
    "delete before and insert after",
    [{ type: "text", text: "abc" }, mentionNode(mentionId)],
    [{ type: "text", text: "ab" }, mentionNode(mentionId), { type: "text", text: "x" }],
    [span(3, 4), node(mentionId)],
    [span(2, 3), node(mentionId)],
  );
  assertTwoSided(
    "repeated text both sides",
    [{ type: "text", text: "abcc" }, mentionNode(mentionId), { type: "text", text: "deffghi" }],
    [{ type: "text", text: "abc" }, mentionNode(mentionId), { type: "text", text: "deffgh" }],
    [span(4, 8), node(mentionId)],
    [span(3, 7), node(mentionId)],
  );
  assertTwoSided(
    "break after mention both sides",
    [{ type: "text", text: "abc" }, mentionNode(mentionId), hardBreakNode(), { type: "text", text: "defghi" }],
    [{ type: "text", text: "ab" }, mentionNode(mentionId), hardBreakNode(), { type: "text", text: "defgh" }],
    [span(3, 8), node(mentionId)],
    [span(2, 7), node(mentionId)],
  );
  assertTwoSided(
    "adjacent mentions both sides",
    [
      { type: "text", text: "abc" },
      mentionNode(mentionId),
      mentionNode(secondMentionId),
      { type: "text", text: "defghi" },
    ],
    [
      { type: "text", text: "ab" },
      mentionNode(mentionId),
      mentionNode(secondMentionId),
      { type: "text", text: "defgh" },
    ],
    [span(4, 8), node(secondMentionId)],
    [span(3, 7), node(secondMentionId)],
  );
});

test("diff still moves a mention when edits touch both sides of the paragraph", () => {
  const mentionId = id(54);
  const paragraphId = id(131);
  const before = rawDocState([
    rawParagraph(paragraphId, [{ type: "text", text: "abc" }, mentionNode(mentionId), { type: "text", text: "def" }]),
  ]);
  const after = rawDocState([rawParagraph(paragraphId, [{ type: "text", text: "abdef" }, mentionNode(mentionId)])]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(
    diff.operations.some((operation) => operation.op === "move_node"),
    true,
    JSON.stringify(diff.operations),
  );
  const anchor = {
    id: "mention",
    type: "comment" as const,
    tabId: "main",
    target: { kind: "node" as const, nodeId: mentionId },
  };
  const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: [anchor] });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) return;
  assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true);
  assert.deepEqual(applied.value.anchors, [anchor]);
});

test("diff reorders mentions without duplicate ids or range failures", () => {
  const first = id(55);
  const second = id(56);
  const third = id(57);
  const paragraphId = id(132);
  const cases: Array<{ name: string; before: unknown[]; after: unknown[] }> = [
    {
      name: "swap around text",
      before: [{ type: "text", text: "a" }, mentionNode(first), mentionNode(second), { type: "text", text: "b" }],
      after: [{ type: "text", text: "a" }, mentionNode(second), mentionNode(first), { type: "text", text: "b" }],
    },
    {
      name: "swap adjacent mentions",
      before: [mentionNode(first), mentionNode(second)],
      after: [mentionNode(second), mentionNode(first)],
    },
    {
      name: "swap with replaced intervening text",
      before: [mentionNode(first), { type: "text", text: "x" }, mentionNode(second)],
      after: [mentionNode(second), { type: "text", text: "y" }, mentionNode(first)],
    },
    {
      name: "reverse three mentions",
      before: [mentionNode(first), { type: "text", text: "x" }, mentionNode(second), mentionNode(third)],
      after: [mentionNode(third), mentionNode(second), { type: "text", text: "y" }, mentionNode(first)],
    },
  ];
  for (const entry of cases) {
    const before = rawDocState([rawParagraph(paragraphId, entry.before)]);
    const after = rawDocState([rawParagraph(paragraphId, entry.after)]);
    const anchors: DocAnchor[] = [first, second, third].map((nodeId, index) => ({
      id: `mention-${index}`,
      type: "comment",
      tabId: "main",
      target: { kind: "node", nodeId },
    }));
    const present = new Set(
      entry.after
        .map((child) => (loose(child).attrs as { nodeId?: string } | undefined)?.nodeId)
        .filter((nodeId): nodeId is string => nodeId !== undefined),
    );
    const relevantAnchors = anchors.filter((anchor) => present.has(anchor.target.nodeId));
    const diff = diffDocStates(before, after, { tabId: "main" });
    assert.equal(diff.ok, true, `${entry.name}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) continue;
    const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: relevantAnchors });
    assert.equal(
      applied.ok,
      true,
      `${entry.name}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
    );
    if (!applied.ok) continue;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true, entry.name);
    assert.deepEqual(applied.value.anchors, relevantAnchors, entry.name);
  }
});

test("diff keeps ordered mentions stationary when separate side matches tie global alignment", () => {
  const mentionId = id(58);
  const paragraphId = id(133);
  const cases = [
    {
      name: "ambiguous space",
      before: [{ type: "text", text: "hi " }, mentionNode(mentionId), { type: "text", text: " bob" }],
      after: [{ type: "text", text: "hi" }, mentionNode(mentionId), { type: "text", text: " bobs" }],
      anchors: [
        {
          id: "bob",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "text" as const, nodeId: paragraphId, start: 5, end: 8 },
        },
        {
          id: "mention",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "node" as const, nodeId: mentionId },
        },
      ],
      expected: [
        {
          id: "bob",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "text" as const, nodeId: paragraphId, start: 4, end: 7 },
        },
        {
          id: "mention",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "node" as const, nodeId: mentionId },
        },
      ],
    },
    {
      name: "repeated spaces and letters",
      before: [{ type: "text", text: "aa  " }, mentionNode(mentionId), { type: "text", text: " bb" }],
      after: [{ type: "text", text: "aa " }, mentionNode(mentionId), { type: "text", text: " bbb" }],
      anchors: [
        {
          id: "bb",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "text" as const, nodeId: paragraphId, start: 6, end: 8 },
        },
        {
          id: "mention",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "node" as const, nodeId: mentionId },
        },
      ],
      expected: [
        {
          id: "bb",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "text" as const, nodeId: paragraphId, start: 5, end: 7 },
        },
        {
          id: "mention",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "node" as const, nodeId: mentionId },
        },
      ],
    },
  ];
  for (const entry of cases) {
    const before = rawDocState([rawParagraph(paragraphId, entry.before)]);
    const after = rawDocState([rawParagraph(paragraphId, entry.after)]);
    const diff = diffDocStates(before, after, { tabId: "main" });
    assert.equal(diff.ok, true, `${entry.name}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) continue;
    assert.equal(
      diff.operations.some((operation) => operation.op === "move_node"),
      false,
      `${entry.name}: ${JSON.stringify(diff.operations)}`,
    );
    const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: entry.anchors });
    assert.equal(
      applied.ok,
      true,
      `${entry.name}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
    );
    if (!applied.ok) continue;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true, entry.name);
    assert.deepEqual(applied.value.anchors, entry.expected, entry.name);
  }
});

test("diff keeps the mention stationary when the long-text fallback alignment is used", () => {
  const mentionId = id(60);
  const paragraphId = id(135);
  for (const tailLength of [0, 40, 1900, 1993, 1994, 2500]) {
    const tail = "z".repeat(tailLength);
    const before = rawDocState([
      rawParagraph(paragraphId, [
        { type: "text", text: "hi " },
        mentionNode(mentionId),
        { type: "text", text: ` bob${tail}` },
      ]),
    ]);
    const after = rawDocState([
      rawParagraph(paragraphId, [
        { type: "text", text: "hi" },
        mentionNode(mentionId),
        { type: "text", text: ` bobs${tail}` },
      ]),
    ]);
    const anchors: DocAnchor[] = [
      {
        id: "bob",
        type: "comment",
        tabId: "main",
        target: { kind: "text", nodeId: paragraphId, start: 5, end: 8 },
      },
      {
        id: "mention",
        type: "comment",
        tabId: "main",
        target: { kind: "node", nodeId: mentionId },
      },
    ];
    const expected: DocAnchor[] = [
      {
        id: "bob",
        type: "comment",
        tabId: "main",
        target: { kind: "text", nodeId: paragraphId, start: 4, end: 7 },
      },
      anchors[1] as DocAnchor,
    ];
    const work = { inlineUnits: 0, sequenceUnits: 0, alignmentCells: 0 };
    const diff = diffDocStates(before, after, { tabId: "main", work });
    assert.equal(diff.ok, true, `tail ${tailLength}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) continue;
    assert.equal(
      diff.operations.some((operation) => operation.op === "move_node"),
      false,
      `tail ${tailLength}: ${JSON.stringify(diff.operations)}`,
    );
    const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
    assert.equal(
      applied.ok,
      true,
      `tail ${tailLength}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
    );
    if (!applied.ok) continue;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true, `tail ${tailLength}`);
    assert.deepEqual(applied.value.anchors, expected, `tail ${tailLength}`);
    console.log(`fallback alignment tail ${tailLength}: ${work.alignmentCells} cells`);
    if (tailLength >= 1994) {
      assert.ok(work.alignmentCells < 50_000, `tail ${tailLength} fallback work ${work.alignmentCells}`);
    }
  }

  const moveMention = id(61);
  const moveTail = "z".repeat(2000);
  const moveBefore = rawDocState([
    rawParagraph(paragraphId, [
      { type: "text", text: "aa" },
      mentionNode(moveMention),
      { type: "text", text: `bb${moveTail}` },
    ]),
  ]);
  const moveAfter = rawDocState([
    rawParagraph(paragraphId, [{ type: "text", text: `aa bb${moveTail}` }, mentionNode(moveMention)]),
  ]);
  const moveDiff = diffDocStates(moveBefore, moveAfter, { tabId: "main" });
  assert.equal(moveDiff.ok, true, moveDiff.ok ? "" : `${moveDiff.reason} ${moveDiff.detail ?? ""}`);
  if (moveDiff.ok) {
    assert.equal(
      moveDiff.operations.some((operation) => operation.op === "move_node"),
      true,
      JSON.stringify(moveDiff.operations),
    );
    const moveAnchor = {
      id: "moved",
      type: "comment" as const,
      tabId: "main",
      target: { kind: "node" as const, nodeId: moveMention },
    };
    const moveApplied = applyDocOperations(moveBefore, moveDiff.operations, {
      tabId: "main",
      anchors: [moveAnchor],
    });
    assert.equal(
      moveApplied.ok,
      true,
      moveApplied.ok ? "" : `${moveApplied.error.reason} ${moveApplied.error.pointer}`,
    );
    if (moveApplied.ok) {
      assert.equal(docStatesSemanticallyEqual(moveApplied.value.state, moveAfter), true);
      assert.deepEqual(moveApplied.value.anchors, [moveAnchor]);
    }
  }
});

test("diff preserves nearby text comments across the fallback cap in both directions", () => {
  const mentionId = id(62);
  const paragraphId = id(136);
  for (const tailLength of [0, 1988, 1989]) {
    const tail = "z".repeat(tailLength);
    const before = rawDocState([
      rawParagraph(paragraphId, [mentionNode(mentionId), { type: "text", text: ` hello world${tail}` }]),
    ]);
    const after = rawDocState([
      rawParagraph(paragraphId, [
        { type: "text", text: "hello " },
        mentionNode(mentionId),
        { type: "text", text: ` world${tail}` },
      ]),
    ]);
    const mentionAnchor: DocAnchor = {
      id: "mention",
      type: "comment",
      tabId: "main",
      target: { kind: "node", nodeId: mentionId },
    };
    const run = (
      from: DocState,
      to: DocState,
      helloStart: number,
      helloEnd: number,
      expectedStart: number,
      expectedEnd: number,
    ): void => {
      const anchors: DocAnchor[] = [
        {
          id: "hello",
          type: "comment",
          tabId: "main",
          target: { kind: "text", nodeId: paragraphId, start: helloStart, end: helloEnd },
        },
        mentionAnchor,
      ];
      const expected: DocAnchor[] = [
        {
          id: "hello",
          type: "comment",
          tabId: "main",
          target: { kind: "text", nodeId: paragraphId, start: expectedStart, end: expectedEnd },
        },
        mentionAnchor,
      ];
      const diff = diffDocStates(from, to, { tabId: "main" });
      assert.equal(diff.ok, true, `tail ${tailLength}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
      if (!diff.ok) return;
      assert.equal(
        diff.operations.some((operation) => operation.op === "move_node"),
        true,
        `tail ${tailLength}: ${JSON.stringify(diff.operations)}`,
      );
      const applied = applyDocOperations(from, diff.operations, { tabId: "main", anchors });
      assert.equal(
        applied.ok,
        true,
        `tail ${tailLength}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
      );
      if (!applied.ok) return;
      assert.equal(docStatesSemanticallyEqual(applied.value.state, to), true, `tail ${tailLength}`);
      assert.deepEqual(applied.value.anchors, expected, `tail ${tailLength}`);
    };
    run(before, after, 2, 7, 0, 5);
    run(after, before, 0, 5, 2, 7);
  }
});

test("diff moves a mention inside a long paragraph with end edits and nearby text anchors", () => {
  const mentionId = id(63);
  const paragraphId = id(137);
  const mentionAnchor: DocAnchor = {
    id: "mention",
    type: "comment",
    tabId: "main",
    target: { kind: "node", nodeId: mentionId },
  };
  for (const length of [400, 3008]) {
    const body = `A${"x".repeat(length - 2)}B`;
    const splitAt = Math.floor(length / 2);
    const before = rawDocState([rawParagraph(paragraphId, [mentionNode(mentionId), { type: "text", text: body }])]);
    const after = rawDocState([
      rawParagraph(paragraphId, [
        { type: "text", text: `C${body.slice(1, splitAt)}` },
        mentionNode(mentionId),
        { type: "text", text: `${body.slice(splitAt, -1)}D` },
      ]),
    ]);
    const assertDirection = (from: DocState, to: DocState, anchors: DocAnchor[], expected: DocAnchor[]): void => {
      const diff = diffDocStates(from, to, { tabId: "main" });
      assert.equal(diff.ok, true, `length ${length}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
      if (!diff.ok) return;
      assert.equal(
        diff.operations.some((operation) => operation.op === "move_node"),
        true,
        `length ${length}: ${JSON.stringify(diff.operations)}`,
      );
      const applied = applyDocOperations(from, diff.operations, { tabId: "main", anchors });
      assert.equal(
        applied.ok,
        true,
        `length ${length}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
      );
      if (!applied.ok) return;
      assert.equal(docStatesSemanticallyEqual(applied.value.state, to), true, `length ${length}`);
      assert.deepEqual(applied.value.anchors, expected, `length ${length}`);
    };
    const leftBefore: DocAnchor = {
      id: "left",
      type: "comment",
      tabId: "main",
      target: { kind: "text", nodeId: paragraphId, start: 2, end: 5 },
    };
    const right: DocAnchor = {
      id: "right",
      type: "comment",
      tabId: "main",
      target: { kind: "text", nodeId: paragraphId, start: length - 7, end: length - 2 },
    };
    const splitBefore: DocAnchor = {
      id: "split",
      type: "comment",
      tabId: "main",
      target: { kind: "text", nodeId: paragraphId, start: splitAt - 3, end: splitAt },
    };
    const leftAfter: DocAnchor = {
      ...leftBefore,
      target: { kind: "text", nodeId: paragraphId, start: 1, end: 4 },
    };
    const splitAfter: DocAnchor = {
      ...splitBefore,
      target: { kind: "text", nodeId: paragraphId, start: splitAt - 4, end: splitAt - 1 },
    };
    assertDirection(
      before,
      after,
      [leftBefore, right, splitBefore, mentionAnchor],
      [leftAfter, right, splitAfter, mentionAnchor],
    );
    assertDirection(
      after,
      before,
      [leftAfter, right, splitAfter, mentionAnchor],
      [leftBefore, right, splitBefore, mentionAnchor],
    );
  }
});

test("diff aligns emoji and grapheme clusters without splitting surrogate pairs", () => {
  const mentionId = id(59);
  const paragraphId = id(134);
  const emoji = "😀";
  const family = "👩‍👩‍👧‍👦";
  const cases = [
    {
      name: "emoji before and after mention",
      beforeContent: [mentionNode(mentionId), { type: "text", text: emoji }],
      afterContent: [{ type: "text", text: "👍" }, mentionNode(mentionId), { type: "text", text: `${emoji}a` }],
      anchors: [
        {
          id: "emoji",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "text" as const, nodeId: paragraphId, start: 1, end: 3 },
        },
        {
          id: "mention",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "node" as const, nodeId: mentionId },
        },
      ],
      expected: [
        {
          id: "emoji",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "text" as const, nodeId: paragraphId, start: 3, end: 5 },
        },
        {
          id: "mention",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "node" as const, nodeId: mentionId },
        },
      ],
    },
    {
      name: "family grapheme cluster",
      beforeContent: [mentionNode(mentionId), { type: "text", text: family }],
      afterContent: [{ type: "text", text: "X" }, mentionNode(mentionId), { type: "text", text: `${family}Y` }],
      anchors: [
        {
          id: "family",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "text" as const, nodeId: paragraphId, start: 1, end: 1 + family.length },
        },
        {
          id: "mention",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "node" as const, nodeId: mentionId },
        },
      ],
      expected: [
        {
          id: "family",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "text" as const, nodeId: paragraphId, start: 2, end: 2 + family.length },
        },
        {
          id: "mention",
          type: "comment" as const,
          tabId: "main",
          target: { kind: "node" as const, nodeId: mentionId },
        },
      ],
    },
  ];
  for (const entry of cases) {
    const before = rawDocState([rawParagraph(paragraphId, entry.beforeContent)]);
    const after = rawDocState([rawParagraph(paragraphId, entry.afterContent)]);
    const diff = diffDocStates(before, after, { tabId: "main" });
    assert.equal(diff.ok, true, `${entry.name}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) continue;
    const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors: entry.anchors });
    assert.equal(
      applied.ok,
      true,
      `${entry.name}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
    );
    if (!applied.ok) continue;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true, entry.name);
    assert.deepEqual(applied.value.anchors, entry.expected, entry.name);
  }
});

test("seeded randomized inline diffs replay exact targets and anchors", () => {
  let seed = 0x347c0de;
  const random = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const shuffle = <T>(values: T[]): T[] => {
    const copy = [...values];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(random() * (index + 1));
      [copy[index], copy[swapIndex]] = [copy[swapIndex] as T, copy[index] as T];
    }
    return copy;
  };
  const textTokens = ["a", "b", "x", " ", "  ", "😀", "👍", "👩‍👩‍👧‍👦", "e\u0301"];
  const randomText = (): string => {
    const count = Math.floor(random() * 4);
    let text = "";
    for (let index = 0; index < count; index += 1) {
      text += textTokens[Math.floor(random() * textTokens.length)] as string;
    }
    return text;
  };
  const buildContent = (mentionIds: readonly string[]): unknown[] => {
    const content: unknown[] = [{ type: "text", text: "KEEP " }];
    for (const mentionId of mentionIds) {
      const text = randomText();
      if (text !== "") content.push({ type: "text", text });
      if (random() < 0.25) content.push(hardBreakNode());
      content.push(mentionNode(mentionId));
      if (random() < 0.25) content.push(hardBreakNode());
    }
    const tail = randomText();
    if (tail !== "") content.push({ type: "text", text: tail });
    content.push({ type: "text", text: " KEEPEND" });
    return content;
  };
  const projectionLengthOf = (state: DocState, nodeId: string): number => {
    const paragraph = state.doc.content.find((node) => loose(node).attrs && loose(loose(node).attrs).nodeId === nodeId);
    if (paragraph === undefined) return 0;
    const content = Array.isArray(loose(paragraph).content) ? (loose(paragraph).content as unknown[]) : [];
    return content.reduce<number>((total, child) => {
      const record = loose(child);
      return total + (record.type === "text" ? String(record.text ?? "").length : 1);
    }, 0);
  };
  for (let caseIndex = 0; caseIndex < 120; caseIndex += 1) {
    const mentionCount = 1 + Math.floor(random() * 3);
    const mentionIds = Array.from({ length: mentionCount }, (_, index) => id(500 + caseIndex * 3 + index));
    const beforeOrder = shuffle(mentionIds);
    const afterOrder = shuffle(mentionIds);
    if (random() < 0.5 && afterOrder.length >= 2) {
      const swapAt = Math.floor(random() * (afterOrder.length - 1));
      [afterOrder[swapAt], afterOrder[swapAt + 1]] = [afterOrder[swapAt + 1] as string, afterOrder[swapAt] as string];
    }
    const paragraphId = id(5000 + caseIndex);
    const before = rawDocState([rawParagraph(paragraphId, buildContent(beforeOrder))]);
    const after = rawDocState([rawParagraph(paragraphId, buildContent(afterOrder))]);
    const beforeLength = projectionLengthOf(before, paragraphId);
    const afterLength = projectionLengthOf(after, paragraphId);
    const anchors: DocAnchor[] = [
      {
        id: `keep-${caseIndex}`,
        type: "comment",
        tabId: "main",
        target: { kind: "text", nodeId: paragraphId, start: 0, end: 4 },
      },
      {
        id: `keep-end-${caseIndex}`,
        type: "comment",
        tabId: "main",
        target: { kind: "text", nodeId: paragraphId, start: beforeLength - 7, end: beforeLength },
      },
      ...mentionIds.map((nodeId, index) => ({
        id: `mention-${caseIndex}-${index}`,
        type: "comment" as const,
        tabId: "main",
        target: { kind: "node" as const, nodeId },
      })),
    ];
    const expectedAnchors: DocAnchor[] = [
      {
        id: `keep-${caseIndex}`,
        type: "comment",
        tabId: "main",
        target: { kind: "text", nodeId: paragraphId, start: 0, end: 4 },
      },
      {
        id: `keep-end-${caseIndex}`,
        type: "comment",
        tabId: "main",
        target: { kind: "text", nodeId: paragraphId, start: afterLength - 7, end: afterLength },
      },
      ...mentionIds.map((nodeId, index) => ({
        id: `mention-${caseIndex}-${index}`,
        type: "comment" as const,
        tabId: "main",
        target: { kind: "node" as const, nodeId },
      })),
    ];
    const diff = diffDocStates(before, after, { tabId: "main" });
    assert.equal(diff.ok, true, `case ${caseIndex}: ${diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`}`);
    if (!diff.ok) continue;
    if (diff.operations.length === 0) {
      assert.equal(docStatesSemanticallyEqual(before, after), true, `case ${caseIndex} empty diff target`);
      assert.deepEqual(
        validateAnchors(anchors, after, { tabId: "main" }),
        expectedAnchors,
        `case ${caseIndex} empty diff anchors`,
      );
      continue;
    }
    const applied = applyDocOperations(before, diff.operations, { tabId: "main", anchors });
    assert.equal(
      applied.ok,
      true,
      `case ${caseIndex}: ${applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`}`,
    );
    if (!applied.ok) continue;
    assert.equal(docStatesSemanticallyEqual(applied.value.state, after), true, `case ${caseIndex} target state`);
    assert.deepEqual(applied.value.anchors, expectedAnchors, `case ${caseIndex} anchors`);
  }
});
