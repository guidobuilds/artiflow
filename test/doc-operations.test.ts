import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  createDocSubtreeGuard,
  DOC_LIMITS,
  docDigest,
  resolveDocLimits,
  validateDocState,
  type DocHeadingNode,
  type DocInternalRefNode,
  type DocMark,
  type DocMathInlineNode,
  type DocParagraphNode,
  type DocState,
  type DocTableCellNode,
  type DocTableHeaderNode,
  type DocTableRowNode,
  type DocTextNode,
} from "@artiflow/domain/doc";
import {
  applyDocDocumentBatch,
  applyDocOperations,
  buildAnchorMap,
  documentDigestOf,
  type DocAnchor,
  type DocDocumentBatchInput,
  type DocTabApplyOptions,
  type DocTabOperation,
} from "@artiflow/domain/doc-operations";
import { diffDocStates, docStatesSemanticallyEqual } from "@artiflow/domain/doc-editor";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const deepFreeze = <T>(value: T): T => {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const text = (value: string, marks?: DocMark[]): DocTextNode => ({
  type: "text",
  text: value,
  ...(marks === undefined ? {} : { marks }),
});

const paragraph = (nodeId: string, content: unknown[]): DocParagraphNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: content as DocParagraphNode["content"],
});

const heading = (nodeId: string, level: number, content: unknown[]): DocHeadingNode => ({
  type: "heading",
  attrs: { nodeId, level },
  content: content as DocHeadingNode["content"],
});

const mathInline = (nodeId: string, source: string): DocMathInlineNode => ({
  type: "mathInline",
  attrs: { nodeId, source },
});

const internalRef = (nodeId: string, targetNodeId: string, label: string): DocInternalRefNode => ({
  type: "internalRef",
  attrs: { nodeId, targetNodeId, label },
});

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const okState = (input: unknown): DocState => {
  const result = validateDocState(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const baseDoc = () => {
  const ids = {
    heading: nodeIdOf(1),
    richParagraph: nodeIdOf(2),
    math: nodeIdOf(3),
    ref: nodeIdOf(4),
    secondParagraph: nodeIdOf(5),
    quote: nodeIdOf(6),
    quoteParagraph: nodeIdOf(7),
    list: nodeIdOf(8),
    listItemOne: nodeIdOf(9),
    listParagraphOne: nodeIdOf(10),
    listItemTwo: nodeIdOf(11),
    listParagraphTwo: nodeIdOf(12),
    finalParagraph: nodeIdOf(13),
  };
  const state = okState(
    rawState([
      heading(ids.heading, 1, [text("Título ñ")]),
      paragraph(ids.richParagraph, [
        text("Hola "),
        text("mundo", [{ type: "bold" }]),
        mathInline(ids.math, "x^2"),
        internalRef(ids.ref, ids.heading, "arriba"),
      ]),
      paragraph(ids.secondParagraph, [text("Segundo 🎯 fin")]),
      {
        type: "blockquote",
        attrs: { nodeId: ids.quote },
        content: [paragraph(ids.quoteParagraph, [text("Cita")])],
      },
      {
        type: "bulletList",
        attrs: { nodeId: ids.list },
        content: [
          {
            type: "listItem",
            attrs: { nodeId: ids.listItemOne },
            content: [paragraph(ids.listParagraphOne, [text("Uno")])],
          },
          {
            type: "listItem",
            attrs: { nodeId: ids.listItemTwo },
            content: [paragraph(ids.listParagraphTwo, [text("Dos")])],
          },
        ],
      },
      paragraph(ids.finalParagraph, [text("Final ñandú")]),
    ]),
  );
  return { state, ids };
};

const tableCell = (
  kind: "tableHeader" | "tableCell",
  nodeId: string,
  paragraphId: string,
  value: string,
): DocTableHeaderNode | DocTableCellNode =>
  kind === "tableHeader"
    ? { type: "tableHeader", attrs: { nodeId }, content: [paragraph(paragraphId, [text(value)])] }
    : { type: "tableCell", attrs: { nodeId }, content: [paragraph(paragraphId, [text(value)])] };

const tableRow = (nodeId: string, cells: (DocTableHeaderNode | DocTableCellNode)[]): DocTableRowNode => ({
  type: "tableRow",
  attrs: { nodeId },
  content: cells,
});

const tableDoc = () => {
  const ids = {
    table: nodeIdOf(1),
    headerRow: nodeIdOf(2),
    headerCellOne: nodeIdOf(3),
    headerParagraphOne: nodeIdOf(4),
    headerCellTwo: nodeIdOf(5),
    headerParagraphTwo: nodeIdOf(6),
    headerCellThree: nodeIdOf(7),
    headerParagraphThree: nodeIdOf(8),
    bodyRowOne: nodeIdOf(9),
    bodyCellOne: nodeIdOf(10),
    bodyParagraphOne: nodeIdOf(11),
    bodyCellTwo: nodeIdOf(12),
    bodyParagraphTwo: nodeIdOf(13),
    bodyCellThree: nodeIdOf(14),
    bodyParagraphThree: nodeIdOf(15),
    bodyRowTwo: nodeIdOf(16),
    bodyCellFour: nodeIdOf(17),
    bodyParagraphFour: nodeIdOf(18),
    bodyCellFive: nodeIdOf(19),
    bodyParagraphFive: nodeIdOf(20),
    bodyCellSix: nodeIdOf(21),
    bodyParagraphSix: nodeIdOf(22),
  };
  const state = okState(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: ids.table,
          columns: [
            { key: "item", label: "Ítem", type: "text" },
            { key: "price", label: "Precio", type: "number" },
            { key: "total", label: "Total", type: "formula", formula: "[price] * 2" },
          ],
        },
        content: [
          tableRow(ids.headerRow, [
            tableCell("tableHeader", ids.headerCellOne, ids.headerParagraphOne, "Ítem"),
            tableCell("tableHeader", ids.headerCellTwo, ids.headerParagraphTwo, "Precio"),
            tableCell("tableHeader", ids.headerCellThree, ids.headerParagraphThree, "Total"),
          ]),
          tableRow(ids.bodyRowOne, [
            tableCell("tableCell", ids.bodyCellOne, ids.bodyParagraphOne, "Café"),
            tableCell("tableCell", ids.bodyCellTwo, ids.bodyParagraphTwo, "3"),
            tableCell("tableCell", ids.bodyCellThree, ids.bodyParagraphThree, "6"),
          ]),
          tableRow(ids.bodyRowTwo, [
            tableCell("tableCell", ids.bodyCellFour, ids.bodyParagraphFour, "Té"),
            tableCell("tableCell", ids.bodyCellFive, ids.bodyParagraphFive, "2"),
            tableCell("tableCell", ids.bodyCellSix, ids.bodyParagraphSix, "4"),
          ]),
        ],
      },
    ]),
  );
  return { state, ids };
};

const nodeAnchor = (
  id: string,
  tabId: string,
  nodeId: string,
  type: "comment" | "suggestion" = "comment",
): DocAnchor => ({
  id,
  type,
  tabId,
  target: { kind: "node", nodeId },
});

const textAnchor = (id: string, tabId: string, nodeId: string, start: number, end: number): DocAnchor => ({
  id,
  type: "comment",
  tabId,
  target: { kind: "text", nodeId, start, end },
});

const applyOk = (state: DocState, operations: readonly DocTabOperation[], options?: DocTabApplyOptions) => {
  const result = applyDocOperations(state, operations, options);
  assert.equal(
    result.ok,
    true,
    result.ok ? "" : `${result.error.reason} op ${result.error.opIndex} at ${result.error.pointer}`,
  );
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const applyErr = (state: DocState, operations: readonly DocTabOperation[], options?: DocTabApplyOptions) => {
  const result = applyDocOperations(state, operations, options);
  assert.equal(result.ok, false, "operation batch is rejected");
  if (result.ok) throw new Error("unreachable");
  return result.error;
};

const documentOk = (input: DocDocumentBatchInput) => {
  const result = applyDocDocumentBatch(input);
  assert.equal(
    result.ok,
    true,
    result.ok ? "" : `${result.error.reason} op ${result.error.opIndex} at ${result.error.pointer}`,
  );
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const documentErr = (input: DocDocumentBatchInput) => {
  const result = applyDocDocumentBatch(input);
  assert.equal(result.ok, false, "document batch is rejected");
  if (result.ok) throw new Error("unreachable");
  return result.error;
};

const nodeText = (state: DocState, nodeId: string): string => {
  const found = state.doc.content.find((node) => {
    const attrs = (node as { attrs?: { nodeId?: string } }).attrs;
    return attrs?.nodeId === nodeId;
  });
  if (found === undefined || (found as { type: string }).type !== "paragraph") return "";
  return ((found as { content: { text?: string }[] }).content ?? []).map((child) => child.text ?? "\uFFFC").join("");
};

const findNode = (state: DocState, nodeId: string): Record<string, unknown> | undefined => {
  let found: Record<string, unknown> | undefined;
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    const record = value as Record<string, unknown>;
    const attrs = record.attrs;
    if (typeof attrs === "object" && attrs !== null && (attrs as { nodeId?: unknown }).nodeId === nodeId) {
      found = record;
    }
    if (Array.isArray(record.content)) for (const child of record.content) visit(child);
    if (typeof record.doc === "object" && record.doc !== null) visit(record.doc);
  };
  visit(state);
  return found;
};

test("insert, move and delete preserve identity and immutability with anchor removal", () => {
  const { state, ids } = baseDoc();
  const frozen = deepFreeze(clone(state));
  const insertedId = nodeIdOf(100);
  const inserted = applyOk(
    clone(state),
    [
      {
        op: "insert_nodes",
        parent: "doc",
        index: 2,
        nodes: [paragraph(insertedId, [text("Nuevo")])],
      },
    ],
    { tabId: "main", anchors: [nodeAnchor("a1", "main", ids.finalParagraph)] },
  );
  assert.equal(inserted.state.doc.content[2]?.type, "paragraph");
  assert.equal(findNode(inserted.state, insertedId)?.type, "paragraph");
  assert.deepEqual(inserted.changes[0]?.createdNodeIds, [insertedId]);
  assert.deepEqual(inserted.anchorMap, { [ids.finalParagraph]: ["a1"] });
  assert.deepEqual(clone(state), clone(frozen), "input state stays untouched");

  const moved = applyOk(clone(state), [
    { op: "move_node", node: { nodeId: ids.finalParagraph }, destination: { parent: "doc", index: 0 } },
  ]);
  assert.equal(ids.finalParagraph, (moved.state.doc.content[0]?.attrs as { nodeId?: string })?.nodeId);
  assert.equal(moved.changes[0]?.movedNodeIds.includes(ids.finalParagraph), true);
  assert.equal(moved.changes[0]?.createdNodeIds.length, 0);
  assert.equal(moved.changes[0]?.removedNodeIds.length, 0);

  const deleted = applyOk(clone(state), [{ op: "delete_node", node: { path: [2] } }], {
    tabId: "main",
    anchors: [nodeAnchor("a-del", "main", ids.secondParagraph), nodeAnchor("a-keep", "main", ids.heading)],
  });
  assert.equal(findNode(deleted.state, ids.secondParagraph), undefined);
  assert.deepEqual(
    deleted.anchors.map((anchor) => anchor.id),
    ["a-keep"],
  );
  assert.deepEqual(deleted.changes[0]?.removedNodeIds, [ids.secondParagraph]);
  assert.equal(
    deleted.anchorChanges.removed.some((anchor) => anchor.id === "a-del"),
    true,
  );
});

test("replace and set_attrs preserve node identity and reject unmappable anchors", () => {
  const { state, ids } = baseDoc();
  const replaced = applyOk(
    clone(state),
    [
      {
        op: "replace_node",
        node: { nodeId: ids.secondParagraph },
        replacement: paragraph(ids.secondParagraph, [text("Reemplazo 🎯")]),
      },
    ],
    {
      tabId: "main",
      anchors: [
        nodeAnchor("root", "main", ids.secondParagraph),
        textAnchor("range", "main", ids.secondParagraph, 0, 5),
      ],
    },
  );
  assert.equal(nodeText(replaced.state, ids.secondParagraph), "Reemplazo 🎯");
  assert.equal(replaced.anchors.length, 2);
  assert.equal(replaced.anchors[1]?.target.kind, "text");
});

test("replace rejects anchors on removed descendants and set_attrs enforces identity and validation", () => {
  const { state, ids } = baseDoc();
  const frozen = deepFreeze(clone(state));
  const anchorError = applyErr(
    clone(state),
    [
      {
        op: "replace_node",
        node: { nodeId: ids.richParagraph },
        replacement: paragraph(ids.richParagraph, [text("Sin fórmula")]),
      },
    ],
    { tabId: "main", anchors: [nodeAnchor("math-anchor", "main", ids.math)] },
  );
  assert.equal(anchorError.reason, "anchor_unmappable");
  assert.equal(anchorError.opIndex, 0);
  assert.deepEqual(clone(state), clone(frozen));

  const positioned = applyOk(clone(state), [
    { op: "set_attrs", node: { nodeId: ids.heading }, attrs: { nodeId: ids.heading, level: 3 } },
  ]);
  assert.equal((findNode(positioned.state, ids.heading)?.attrs as { level?: number })?.level, 3);

  const identityError = applyErr(clone(state), [
    { op: "set_attrs", node: { nodeId: ids.heading }, attrs: { nodeId: nodeIdOf(999) } },
  ]);
  assert.equal(identityError.reason, "identity_mismatch");

  const invalidAttrs = applyErr(clone(state), [
    { op: "set_attrs", node: { nodeId: ids.heading }, attrs: { level: 9 } },
  ]);
  assert.equal(invalidAttrs.code, "doc_invalid");
  assert.equal(invalidAttrs.reason, "invalid_attribute");
  assert.equal(invalidAttrs.opIndex, 0);
});

test("range replace and marks handle offsets, Unicode boundaries and anchor shifts", () => {
  const ids = {
    paragraph: nodeIdOf(1),
    late: nodeIdOf(2),
  };
  const state = okState(
    rawState([paragraph(ids.paragraph, [text("Alfa Beta")]), paragraph(ids.late, [text("Segundo 🎯 fin")])]),
  );
  const edited = applyOk(
    clone(state),
    [
      {
        op: "replace_range",
        target: { nodeId: ids.paragraph },
        start: 0,
        end: 4,
        content: [text("Alpha")],
      },
    ],
    { tabId: "main", anchors: [textAnchor("beta", "main", ids.paragraph, 5, 9)] },
  );
  assert.equal(nodeText(edited.state, ids.paragraph), "Alpha Beta");
  assert.deepEqual(edited.anchors[0]?.target, { kind: "text", nodeId: ids.paragraph, start: 6, end: 10 });
  const betaText = nodeText(edited.state, ids.paragraph).slice(6, 10);
  assert.equal(betaText, "Beta");

  const formatted = applyOk(
    clone(state),
    [
      {
        op: "format_range",
        target: { nodeId: ids.paragraph },
        start: 0,
        end: 4,
        mode: "set",
        marks: [{ type: "bold" }],
      },
      {
        op: "format_range",
        target: { nodeId: ids.paragraph },
        start: 0,
        end: 4,
        mode: "add",
        marks: [{ type: "italic" }],
      },
    ],
    { tabId: "main" },
  );
  const firstParagraph = findNode(formatted.state, ids.paragraph) as {
    content: { text: string; marks?: { type: string }[] }[];
  };
  assert.equal(firstParagraph.content[0]?.text, "Alfa");
  assert.deepEqual(
    firstParagraph.content[0]?.marks?.map((mark) => mark.type),
    ["bold", "italic"],
  );
  assert.equal(firstParagraph.content[1]?.text, " Beta");
  assert.equal(firstParagraph.content[1]?.marks, undefined);

  const removed = applyOk(clone(state), [
    {
      op: "format_range",
      target: { nodeId: ids.paragraph },
      start: 5,
      end: 9,
      mode: "remove",
      marks: [{ type: "bold" }],
    },
  ]);
  assert.equal(nodeText(removed.state, ids.paragraph), "Alfa Beta");

  const surrogateError = applyErr(clone(state), [
    { op: "replace_range", target: { nodeId: ids.late }, start: 9, end: 10, content: [text("x")] },
  ]);
  assert.equal(surrogateError.reason, "invalid_unicode_split");
  assert.equal(surrogateError.opIndex, 0);

  const overlap = applyOk(
    clone(state),
    [{ op: "replace_range", target: { nodeId: ids.paragraph }, start: 0, end: 4, content: [text("X")] }],
    { tabId: "main", anchors: [textAnchor("alpha", "main", ids.paragraph, 1, 3)] },
  );
  assert.equal(nodeText(overlap.state, ids.paragraph), "X Beta");
  assert.deepEqual(overlap.anchors, []);
  assert.deepEqual(
    overlap.anchorChanges.removed.map((anchor) => anchor.id),
    ["alpha"],
  );

  const richBase = baseDoc();
  const objectError = applyErr(clone(richBase.state), [
    { op: "format_range", target: { nodeId: richBase.ids.richParagraph }, start: 0, end: 12, mode: "set", marks: [] },
  ]);
  assert.equal(objectError.reason, "range_hits_object");
  const replaceAcrossObject = applyErr(clone(richBase.state), [
    { op: "replace_range", target: { nodeId: richBase.ids.richParagraph }, start: 0, end: 12, content: [text("x")] },
  ]);
  assert.equal(replaceAcrossObject.reason, "range_hits_object", "direct text ranges still reject inline objects");
});

test("split and merge remap anchors, text offsets and internal references", () => {
  const ids = {
    paragraph: nodeIdOf(1),
    refParagraph: nodeIdOf(20),
    ref: nodeIdOf(21),
    newParagraph: nodeIdOf(100),
  };
  const state = okState(
    rawState([
      paragraph(ids.paragraph, [text("Alfa Beta")]),
      paragraph(ids.refParagraph, [internalRef(ids.ref, ids.paragraph, "ir")]),
    ]),
  );
  const split = applyOk(
    clone(state),
    [
      {
        op: "split_node",
        target: { nodeId: ids.paragraph },
        at: { childIndex: 0, offset: 5 },
        newNodeId: ids.newParagraph,
      },
    ],
    {
      tabId: "main",
      anchors: [
        nodeAnchor("root", "main", ids.paragraph),
        textAnchor("left", "main", ids.paragraph, 0, 4),
        textAnchor("right", "main", ids.paragraph, 5, 9),
        nodeAnchor("ref-anchor", "main", ids.refParagraph),
      ],
    },
  );
  assert.equal(nodeText(split.state, ids.paragraph), "Alfa ");
  assert.equal(nodeText(split.state, ids.newParagraph), "Beta");
  assert.deepEqual(split.anchorMap[ids.paragraph], ["left", "root"]);
  assert.deepEqual(split.anchorMap[ids.newParagraph], ["right"]);
  assert.deepEqual(split.anchors.find((anchor) => anchor.id === "right")?.target, {
    kind: "text",
    nodeId: ids.newParagraph,
    start: 0,
    end: 4,
  });

  const merged = applyOk(
    split.state,
    [
      {
        op: "merge_nodes",
        target: { nodeId: ids.newParagraph },
        direction: "previous",
      },
    ],
    { tabId: "main", anchors: split.anchors },
  );
  assert.equal(nodeText(merged.state, ids.paragraph), "");
  assert.equal(nodeText(merged.state, ids.newParagraph), "Alfa Beta");
  const mergedRoot = merged.anchors.find((anchor) => anchor.id === "root")?.target;
  assert.deepEqual(mergedRoot, { kind: "node", nodeId: ids.newParagraph });
  const mergedLeft = merged.anchors.find((anchor) => anchor.id === "left")?.target;
  assert.deepEqual(mergedLeft, { kind: "text", nodeId: ids.newParagraph, start: 0, end: 4 });
  const mergedRight = merged.anchors.find((anchor) => anchor.id === "right")?.target;
  assert.deepEqual(mergedRight, { kind: "text", nodeId: ids.newParagraph, start: 5, end: 9 });
  const mergedRef = findNode(merged.state, ids.ref)?.attrs as { targetNodeId?: string };
  assert.equal(mergedRef.targetNodeId, ids.newParagraph);

  const mergeNextState = okState(
    rawState([paragraph(ids.paragraph, [text("Aa")]), paragraph(ids.newParagraph, [text("Bb")])]),
  );
  const mergedNext = applyOk(
    mergeNextState,
    [{ op: "merge_nodes", target: { nodeId: ids.paragraph }, direction: "next" }],
    { tabId: "main", anchors: [textAnchor("bb", "main", ids.newParagraph, 0, 2)] },
  );
  assert.equal(nodeText(mergedNext.state, ids.paragraph), "AaBb");
  assert.deepEqual(mergedNext.anchors[0]?.target, { kind: "text", nodeId: ids.paragraph, start: 2, end: 4 });

  const straddle = applyErr(
    state,
    [
      {
        op: "split_node",
        target: { nodeId: ids.paragraph },
        at: { childIndex: 0, offset: 5 },
        newNodeId: ids.newParagraph,
      },
    ],
    { tabId: "main", anchors: [textAnchor("straddle", "main", ids.paragraph, 3, 7)] },
  );
  assert.equal(straddle.reason, "anchor_unmappable");
  assert.equal(straddle.opIndex, 0);

  const incompatible = applyErr(baseDoc().state, [
    { op: "merge_nodes", target: { nodeId: baseDoc().ids.heading }, direction: "next" },
  ]);
  assert.equal(incompatible.reason, "invalid_merge");
});

test("copy regenerates IDs, remaps internal references and never copies anchors", () => {
  const { state, ids } = baseDoc();
  const newRoot = nodeIdOf(200);
  const newMath = nodeIdOf(201);
  const newRef = nodeIdOf(202);
  const copied = applyOk(
    clone(state),
    [
      {
        op: "copy_node",
        source: { nodeId: ids.richParagraph },
        destination: { parent: "doc", index: 2 },
        idMap: {
          [ids.richParagraph]: newRoot,
          [ids.math]: newMath,
          [ids.ref]: newRef,
        },
      },
    ],
    {
      tabId: "main",
      anchors: [nodeAnchor("orig", "main", ids.richParagraph), nodeAnchor("math", "main", ids.math)],
    },
  );
  assert.deepEqual(copied.changes[0]?.createdNodeIds, [newRoot, newMath, newRef]);
  const copiedNode = findNode(copied.state, newRoot);
  assert.equal(copiedNode?.type, "paragraph");
  const copiedRef = findNode(copied.state, newRef)?.attrs as { targetNodeId?: string };
  assert.equal(copiedRef.targetNodeId, ids.heading, "references outside the copied subtree stay unchanged");
  assert.deepEqual(
    copied.anchors.map((anchor) => anchor.id),
    ["orig", "math"],
  );
  assert.equal(copied.anchorMap[newRoot], undefined);

  const missingMap = applyErr(clone(state), [
    {
      op: "copy_node",
      source: { nodeId: ids.richParagraph },
      destination: { parent: "doc", index: 2 },
      idMap: { [ids.richParagraph]: newRoot },
    },
  ]);
  assert.equal(missingMap.reason, "invalid_arguments");
  assert.equal(missingMap.opIndex, 0);

  const collision = applyErr(clone(state), [
    {
      op: "copy_node",
      source: { nodeId: ids.richParagraph },
      destination: { parent: "doc", index: 2 },
      idMap: {
        [ids.richParagraph]: ids.finalParagraph,
        [ids.math]: newMath,
        [ids.ref]: newRef,
      },
    },
  ]);
  assert.equal(collision.reason, "duplicate_node_id");
  assert.equal(collision.nodeId, ids.finalParagraph);
  assert.equal(collision.opIndex, 0);

  const reservedCollision = applyErr(
    clone(state),
    [
      {
        op: "copy_node",
        source: { nodeId: ids.richParagraph },
        destination: { parent: "doc", index: 2 },
        idMap: {
          [ids.richParagraph]: newRoot,
          [ids.math]: newMath,
          [ids.ref]: newRef,
        },
      },
    ],
    { reservedNodeIds: [newMath] },
  );
  assert.equal(reservedCollision.reason, "duplicate_node_id");
  assert.equal(reservedCollision.nodeId, newMath);
});

test("guards verify subtree digests by id and position before mutating", () => {
  const { state, ids } = baseDoc();
  const guard = createDocSubtreeGuard(state, ids.richParagraph);
  assert.equal(guard.ok, true);
  if (!guard.ok) throw new Error("unreachable");
  const ok = applyOk(clone(state), [
    {
      op: "set_attrs",
      node: { nodeId: ids.heading },
      attrs: { level: 2 },
      guards: [
        { kind: "id", guard: guard.value },
        { kind: "position", path: [1], nodeId: ids.richParagraph, guard: guard.value },
      ],
    },
  ]);
  assert.equal((findNode(ok.state, ids.heading)?.attrs as { level?: number })?.level, 2);

  const changed = applyOk(clone(state), [
    {
      op: "format_range",
      target: { nodeId: ids.richParagraph },
      start: 0,
      end: 4,
      mode: "set",
      marks: [{ type: "italic" }],
    },
  ]);
  const stale = applyErr(changed.state, [
    {
      op: "set_attrs",
      node: { nodeId: ids.heading },
      attrs: { level: 2 },
      guards: [{ kind: "id", guard: guard.value }],
    },
  ]);
  assert.equal(stale.reason, "guard_mismatch");
  assert.equal(stale.opIndex, 0);

  const wrongPosition = applyErr(clone(state), [
    {
      op: "set_attrs",
      node: { nodeId: ids.heading },
      attrs: { level: 2 },
      guards: [{ kind: "position", path: [1], nodeId: ids.heading }],
    },
  ]);
  assert.equal(wrongPosition.reason, "guard_mismatch");

  const outOfBounds = applyErr(clone(state), [
    {
      op: "set_attrs",
      node: { nodeId: ids.heading },
      attrs: { level: 2 },
      guards: [{ kind: "position", path: [99], nodeId: ids.heading }],
    },
  ]);
  assert.equal(outOfBounds.reason, "position_out_of_bounds");
});

test("atomic batches report typed indexed failures and never return partial state", () => {
  const { state, ids } = baseDoc();
  const frozen = deepFreeze(clone(state));
  const invalidFinal = applyErr(clone(state), [
    { op: "insert_nodes", parent: "doc", index: 0, nodes: [paragraph(nodeIdOf(100), [text("Ok")])] },
    { op: "delete_node", node: { nodeId: ids.quoteParagraph } },
  ]);
  assert.equal(invalidFinal.code, "doc_invalid");
  assert.equal(invalidFinal.reason, "invalid_content");
  assert.equal(invalidFinal.opIndex, 1);
  assert.match(invalidFinal.pointer, /^\/doc\/content\/4\/content/);
  assert.deepEqual(clone(state), clone(frozen));

  const duplicate = applyErr(clone(state), [
    { op: "insert_nodes", parent: "doc", index: 0, nodes: [paragraph(nodeIdOf(100), [text("Uno")])] },
    { op: "insert_nodes", parent: "doc", index: 0, nodes: [paragraph(nodeIdOf(100), [text("Dos")])] },
  ]);
  assert.equal(duplicate.reason, "duplicate_node_id");
  assert.equal(duplicate.opIndex, 1);
  assert.equal(duplicate.nodeId, nodeIdOf(100));

  const empty = applyErr(clone(state), []);
  assert.equal(empty.reason, "empty_operations");
  const tooMany = applyErr(
    clone(state),
    Array.from({ length: 51 }, () => ({
      op: "set_attrs" as const,
      node: { nodeId: ids.heading },
      attrs: { level: 1 },
    })),
  );
  assert.equal(tooMany.reason, "limit_exceeded");

  const unsupported = applyDocOperations({ formatVersion: 3, kind: "doc", doc: { type: "doc" } } as never, [
    { op: "set_attrs", node: { nodeId: ids.heading }, attrs: { level: 1 } },
  ]);
  assert.equal(unsupported.ok, false);
  if (!unsupported.ok) {
    assert.equal(unsupported.error.code, "unsupported_document_version");
    assert.equal(unsupported.error.reason, "unsupported_document_version");
  }
});

test("anchor validation rejects malformed anchors and builds a sorted map", () => {
  const { state, ids } = baseDoc();
  const invalidTarget = applyErr(
    clone(state),
    [{ op: "set_attrs", node: { nodeId: ids.heading }, attrs: { level: 2 } }],
    {
      tabId: "main",
      anchors: [nodeAnchor("bad", "main", nodeIdOf(999))],
    },
  );
  assert.equal(invalidTarget.reason, "invalid_anchor");
  const duplicate = applyErr(clone(state), [{ op: "set_attrs", node: { nodeId: ids.heading }, attrs: { level: 2 } }], {
    tabId: "main",
    anchors: [nodeAnchor("dup", "main", ids.heading), nodeAnchor("dup", "main", ids.heading)],
  });
  assert.equal(duplicate.reason, "duplicate_anchor_id");
  const badRange = applyErr(clone(state), [{ op: "set_attrs", node: { nodeId: ids.heading }, attrs: { level: 2 } }], {
    tabId: "main",
    anchors: [textAnchor("bad-range", "main", ids.heading, 4, 2)],
  });
  assert.equal(badRange.reason, "invalid_anchor");
  const map = buildAnchorMap([
    nodeAnchor("b", "main", ids.heading),
    textAnchor("a", "main", ids.heading, 0, 2),
    nodeAnchor("c", "main", ids.finalParagraph),
  ]);
  assert.deepEqual(map, { [ids.heading]: ["a", "b"], [ids.finalParagraph]: ["c"] });
});

test("single tab batch derives stable log keys and sequence", () => {
  const { state, ids } = baseDoc();
  const frozenOp = deepFreeze([
    { op: "set_attrs", node: { nodeId: ids.heading }, attrs: { level: 2 } },
  ] as DocTabOperation[]);
  const options = { artifactId: "art-1", tabId: "main", baseSeq: 4, anchors: [] };
  const first = applyOk(clone(state), clone(frozenOp), options);
  assert.equal(first.logEntry?.baseSeq, 4);
  assert.equal(first.logEntry?.seq, 5);
  assert.equal(first.logEntry?.role, "single");
  assert.match(first.logEntry?.idempotencyKey ?? "", /^doc2:art-1:main:4:[0-9a-f]{64}$/);
  assert.equal(first.logEntry?.payload.opFormat, "doc");
  assert.equal(first.logEntry?.payload.schemaVersion, 1);
  const second = applyOk(clone(state), clone(frozenOp), options);
  assert.deepEqual(second.logEntry?.idempotencyKey, first.logEntry?.idempotencyKey);
  assert.equal(second.digest, first.digest);

  const stale = applyDocOperations(clone(state), clone(frozenOp), {
    artifactId: "art-1",
    tabId: "main",
    baseSeq: 4,
    currentSeq: 5,
  });
  assert.equal(stale.ok, false);
  if (!stale.ok) {
    assert.equal(stale.error.code, "concurrent_edit");
    assert.equal(stale.error.currentSeq, 5);
  }
});

test("move_between_tabs migrates anchors, keeps IDs and derives two distinct log keys", () => {
  const main = baseDoc();
  const targetIds = { destination: nodeIdOf(50), targetAnchor: nodeIdOf(51) };
  const targetState = okState(rawState([paragraph(targetIds.destination, [text("Destino")])]));
  const anchorsMain = [
    nodeAnchor("moved-node", "main", main.ids.secondParagraph),
    textAnchor("moved-range", "main", main.ids.secondParagraph, 3, 8),
    nodeAnchor("stays", "main", main.ids.heading),
  ];
  const anchorsTarget = [nodeAnchor("target-anchor", "t2", targetIds.destination, "suggestion")];
  const guard = createDocSubtreeGuard(main.state, main.ids.secondParagraph);
  assert.equal(guard.ok, true);
  if (!guard.ok) throw new Error("unreachable");
  const input: DocDocumentBatchInput = deepFreeze({
    artifactId: "art-1",
    tabs: [
      { tabId: "main", state: main.state, seq: 7, anchors: anchorsMain },
      { tabId: "t2", state: targetState, seq: 3, anchors: anchorsTarget },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "main", baseSeq: 7, guards: [{ kind: "id", guard: guard.value }] },
        target: { tabId: "t2", baseSeq: 3, destination: { parent: "doc", index: 1 } },
        nodes: [{ nodeId: main.ids.secondParagraph }],
      },
    ],
  });
  const result = documentOk(input);
  const source = result.tabs.find((tab) => tab.tabId === "main");
  const target = result.tabs.find((tab) => tab.tabId === "t2");
  assert.ok(source !== undefined && target !== undefined);
  assert.equal(source.seq, 8);
  assert.equal(target.seq, 4);
  assert.equal(findNode(source.state, main.ids.secondParagraph), undefined);
  assert.equal(findNode(target.state, main.ids.secondParagraph) !== undefined, true);
  assert.deepEqual(result.affectedTabIds, ["main", "t2"]);
  assert.deepEqual(
    source.anchors.map((anchor) => anchor.id),
    ["stays"],
  );
  assert.deepEqual(target.anchors.map((anchor) => anchor.id).sort(), ["moved-node", "moved-range", "target-anchor"]);
  const movedAnchor = target.anchors.find((anchor) => anchor.id === "moved-node");
  assert.equal(movedAnchor?.tabId, "t2");
  assert.equal(movedAnchor?.target.nodeId, main.ids.secondParagraph);
  const movedRange = target.anchors.find((anchor) => anchor.id === "moved-range");
  assert.deepEqual(movedRange?.target, {
    kind: "text",
    nodeId: main.ids.secondParagraph,
    start: 3,
    end: 8,
  });
  assert.equal(result.logs.length, 2);
  const sourceLog = result.logs.find((entry) => entry.role === "source");
  const targetLog = result.logs.find((entry) => entry.role === "target");
  assert.ok(sourceLog !== undefined && targetLog !== undefined);
  assert.equal(sourceLog.tabId, "main");
  assert.equal(targetLog.tabId, "t2");
  assert.equal(sourceLog.baseSeq, 7);
  assert.equal(targetLog.baseSeq, 3);
  assert.equal(sourceLog.seq, 8);
  assert.equal(targetLog.seq, 4);
  assert.notEqual(sourceLog.idempotencyKey, targetLog.idempotencyKey);
  assert.match(sourceLog.idempotencyKey, /^doc2:art-1:main:7:[0-9a-f]{64}$/);
  assert.match(targetLog.idempotencyKey, /^doc2:art-1:t2:3:[0-9a-f]{64}$/);
  assert.equal(sourceLog.transactionId, targetLog.transactionId);
  assert.deepEqual(
    sourceLog.payload.ops.map((op) => op.op),
    ["delete_node"],
  );
  assert.deepEqual(
    targetLog.payload.ops.map((op) => op.op),
    ["insert_nodes"],
  );
  assert.equal(result.transactionIds.length, 1);
  assert.equal(
    result.documentDigest,
    documentDigestOf(result.tabs.map((tab) => ({ tabId: tab.tabId, digest: tab.digest }))),
  );

  const replayed = documentOk(clone(input));
  assert.deepEqual(replayed, result, "same intervention returns the same logical result and keys");

  const sourceOriginal = main.state;
  const targetOriginal = targetState;
  const sourceReplay = applyOk(clone(sourceOriginal), clone(sourceLog.payload.ops));
  assert.equal(docDigest(sourceReplay.state), source.digest);
  const targetReplay = applyOk(clone(targetOriginal), clone(targetLog.payload.ops));
  assert.equal(docDigest(targetReplay.state), target.digest);

  const staleInput: DocDocumentBatchInput = {
    artifactId: "art-1",
    tabs: [
      { tabId: "main", state: source.state, seq: source.seq, anchors: source.anchors },
      { tabId: "t2", state: target.state, seq: target.seq, anchors: target.anchors },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "main", baseSeq: 7 },
        target: { tabId: "t2", baseSeq: 3, destination: { parent: "doc", index: 0 } },
        nodes: [{ nodeId: main.ids.finalParagraph }],
      },
    ],
  };
  const conflict = documentErr(staleInput);
  assert.equal(conflict.code, "concurrent_edit");
  assert.equal(conflict.reason, "concurrent_edit");
  assert.equal(conflict.currentSourceSeq, 8);
  assert.equal(conflict.currentTargetSeq, 4);
  assert.equal(conflict.detail?.currentSourceSeq, 8);
  assert.equal(conflict.detail?.currentTargetSeq, 4);
});

test("opposite moves fail atomically on stale bases and reject invalid tabs or anchor collisions", () => {
  const tabAState = okState(rawState([paragraph(nodeIdOf(10), [text("A")])]));
  const tabBState = okState(rawState([paragraph(nodeIdOf(20), [text("B")])]));
  const first = documentOk({
    artifactId: "art-opp",
    tabs: [
      { tabId: "a", state: tabAState, seq: 5 },
      { tabId: "b", state: tabBState, seq: 5 },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "a", baseSeq: 5 },
        target: { tabId: "b", baseSeq: 5, destination: { parent: "doc", index: 1 } },
        nodes: [{ nodeId: nodeIdOf(10) }],
      },
    ],
  });
  const tabA = first.tabs.find((tab) => tab.tabId === "a");
  const tabB = first.tabs.find((tab) => tab.tabId === "b");
  assert.ok(tabA !== undefined && tabB !== undefined);
  assert.equal(tabA.seq, 6);
  assert.equal(tabB.seq, 6);

  const opposite = documentErr({
    artifactId: "art-opp",
    tabs: [
      { tabId: "a", state: tabA.state, seq: tabA.seq },
      { tabId: "b", state: tabB.state, seq: tabB.seq },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "b", baseSeq: 5 },
        target: { tabId: "a", baseSeq: 5, destination: { parent: "doc", index: 0 } },
        nodes: [{ nodeId: nodeIdOf(20) }],
      },
    ],
  });
  assert.equal(opposite.code, "concurrent_edit");
  assert.equal(opposite.opIndex, 0);
  assert.equal(opposite.currentSourceSeq, 6);
  assert.equal(opposite.currentTargetSeq, 6);

  const atomicOpposite = documentErr({
    artifactId: "art-opp",
    tabs: [
      { tabId: "a", state: tabAState, seq: 5 },
      { tabId: "b", state: tabBState, seq: 5 },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "a", baseSeq: 5 },
        target: { tabId: "b", baseSeq: 5, destination: { parent: "doc", index: 1 } },
        nodes: [{ nodeId: nodeIdOf(10) }],
      },
      {
        kind: "move_between_tabs",
        source: { tabId: "b", baseSeq: 5 },
        target: { tabId: "a", baseSeq: 5, destination: { parent: "doc", index: 0 } },
        nodes: [{ nodeId: nodeIdOf(20) }],
      },
    ],
  });
  assert.equal(atomicOpposite.code, "concurrent_edit");
  assert.equal(atomicOpposite.opIndex, 1);

  const sameTab = documentErr({
    artifactId: "art-opp",
    tabs: [{ tabId: "a", state: tabAState, seq: 5 }],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "a", baseSeq: 5 },
        target: { tabId: "a", baseSeq: 5, destination: { parent: "doc", index: 0 } },
        nodes: [{ nodeId: nodeIdOf(10) }],
      },
    ],
  });
  assert.equal(sameTab.reason, "invalid_move");

  const unknownTab = documentErr({
    artifactId: "art-opp",
    tabs: [{ tabId: "a", state: tabAState, seq: 5 }],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "a", baseSeq: 5 },
        target: { tabId: "missing", baseSeq: 0, destination: { parent: "doc", index: 0 } },
        nodes: [{ nodeId: nodeIdOf(10) }],
      },
    ],
  });
  assert.equal(unknownTab.reason, "unknown_tab");

  const collision = documentErr({
    artifactId: "art-opp",
    tabs: [
      {
        tabId: "a",
        state: tabAState,
        seq: 5,
        anchors: [nodeAnchor("shared-anchor", "a", nodeIdOf(10))],
      },
      {
        tabId: "b",
        state: tabBState,
        seq: 5,
        anchors: [nodeAnchor("shared-anchor", "b", nodeIdOf(20))],
      },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "a", baseSeq: 5 },
        target: { tabId: "b", baseSeq: 5, destination: { parent: "doc", index: 1 } },
        nodes: [{ nodeId: nodeIdOf(10) }],
      },
    ],
  });
  assert.equal(collision.reason, "duplicate_anchor_id");
  assert.equal(collision.opIndex, 0);

  const invalidAnchor = documentErr({
    artifactId: "art-opp",
    tabs: [
      {
        tabId: "a",
        state: tabAState,
        seq: 5,
        anchors: [nodeAnchor("missing-target", "a", nodeIdOf(999))],
      },
      { tabId: "b", state: tabBState, seq: 5 },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "a", baseSeq: 5 },
        target: { tabId: "b", baseSeq: 5, destination: { parent: "doc", index: 1 } },
        nodes: [{ nodeId: nodeIdOf(10) }],
      },
    ],
  });
  assert.equal(invalidAnchor.reason, "invalid_anchor");
});

test("copy_between_tabs remaps IDs, rejects collisions and does not copy anchors", () => {
  const sourceIds = { paragraph: nodeIdOf(2), newParagraph: nodeIdOf(200) };
  const targetIds = { paragraph: nodeIdOf(50) };
  const sourceState = okState(rawState([paragraph(sourceIds.paragraph, [text("Origen")])]));
  const targetState = okState(rawState([paragraph(targetIds.paragraph, [text("Destino")])]));
  const result = documentOk({
    artifactId: "art-copy",
    tabs: [
      {
        tabId: "a",
        state: sourceState,
        seq: 1,
        anchors: [nodeAnchor("source-anchor", "a", sourceIds.paragraph)],
      },
      { tabId: "b", state: targetState, seq: 2, anchors: [nodeAnchor("target-anchor", "b", targetIds.paragraph)] },
    ],
    operations: [
      {
        kind: "copy_between_tabs",
        source: { tabId: "a", baseSeq: 1, node: { nodeId: sourceIds.paragraph } },
        target: { tabId: "b", baseSeq: 2, destination: { parent: "doc", index: 1 } },
        idMap: { [sourceIds.paragraph]: sourceIds.newParagraph },
      },
    ],
  });
  const source = result.tabs.find((tab) => tab.tabId === "a");
  const target = result.tabs.find((tab) => tab.tabId === "b");
  assert.ok(source !== undefined && target !== undefined);
  assert.equal(source.seq, 1);
  assert.equal(target.seq, 3);
  assert.equal(findNode(source.state, sourceIds.newParagraph), undefined);
  assert.equal(findNode(target.state, sourceIds.newParagraph) !== undefined, true);
  assert.deepEqual(
    source.anchors.map((anchor) => anchor.id),
    ["source-anchor"],
  );
  assert.deepEqual(
    target.anchors.map((anchor) => anchor.id),
    ["target-anchor"],
  );
  assert.equal(result.logs.length, 1);
  assert.equal(result.logs[0]?.role, "target");
  assert.match(result.logs[0]?.idempotencyKey ?? "", /^doc2:art-copy:b:2:[0-9a-f]{64}$/);
  assert.deepEqual(
    result.logs[0]?.payload.ops.map((op) => op.op),
    ["insert_nodes"],
  );
  const targetOriginal = clone(targetState);
  const replay = applyOk(targetOriginal, clone(result.logs[0]?.payload.ops as DocTabOperation[]));
  assert.equal(docDigest(replay.state), target.digest);

  const collision = documentErr({
    artifactId: "art-copy",
    tabs: [
      { tabId: "a", state: sourceState, seq: 1 },
      { tabId: "b", state: targetState, seq: 2 },
    ],
    operations: [
      {
        kind: "copy_between_tabs",
        source: { tabId: "a", baseSeq: 1, node: { nodeId: sourceIds.paragraph } },
        target: { tabId: "b", baseSeq: 2, destination: { parent: "doc", index: 1 } },
        idMap: { [sourceIds.paragraph]: targetIds.paragraph },
      },
    ],
  });
  assert.equal(collision.reason, "duplicate_node_id");
  assert.equal(collision.opIndex, 0);
  assert.equal(collision.nodeId, targetIds.paragraph);
});

test("document-level uniqueness rejects IDs duplicated across tabs atomically", () => {
  const tabAState = okState(rawState([paragraph(nodeIdOf(2), [text("A")])]));
  const tabBState = okState(rawState([paragraph(nodeIdOf(3), [text("B")])]));
  const result = documentErr({
    artifactId: "art-uniq",
    tabs: [
      { tabId: "a", state: tabAState, seq: 0 },
      { tabId: "b", state: tabBState, seq: 0 },
    ],
    operations: [
      {
        kind: "tab_batch",
        tabId: "a",
        baseSeq: 0,
        operations: [
          { op: "insert_nodes", parent: "doc", index: 1, nodes: [paragraph(nodeIdOf(3), [text("Choque")])] },
        ],
      },
    ],
  });
  assert.equal(result.reason, "duplicate_node_id");
  assert.equal(result.nodeId, nodeIdOf(3));
  assert.equal(result.opIndex, 0);
});

test("table structural operations preserve cell identity, remap anchors and keep formulas valid", () => {
  const { state, ids } = tableDoc();
  const newRow = nodeIdOf(30);
  const cells = [nodeIdOf(31), nodeIdOf(32), nodeIdOf(33), nodeIdOf(34), nodeIdOf(35), nodeIdOf(36)];
  const insertedRow = applyOk(
    clone(state),
    [
      {
        op: "insert_table_row",
        table: { nodeId: ids.table },
        index: 2,
        row: tableRow(newRow, [
          tableCell("tableCell", cells[0] as string, cells[1] as string, "Agua"),
          tableCell("tableCell", cells[2] as string, cells[3] as string, "1"),
          tableCell("tableCell", cells[4] as string, cells[5] as string, "2"),
        ]),
      },
    ],
    { tabId: "main", anchors: [nodeAnchor("cell", "main", ids.bodyCellOne)] },
  );
  const table = findNode(insertedRow.state, ids.table) as { content: { attrs: { nodeId: string } }[] };
  assert.deepEqual(
    table.content.map((row) => row.attrs.nodeId),
    [ids.headerRow, ids.bodyRowOne, newRow, ids.bodyRowTwo],
  );
  assert.equal(insertedRow.anchors[0]?.id, "cell");

  const movedRow = applyOk(
    clone(state),
    [{ op: "move_table_row", table: { nodeId: ids.table }, row: { nodeId: ids.bodyRowOne }, toIndex: 2 }],
    { tabId: "main", anchors: [nodeAnchor("cell", "main", ids.bodyCellOne)] },
  );
  const movedTable = findNode(movedRow.state, ids.table) as { content: { attrs: { nodeId: string } }[] };
  assert.deepEqual(
    movedTable.content.map((row) => row.attrs.nodeId),
    [ids.headerRow, ids.bodyRowTwo, ids.bodyRowOne],
  );
  assert.equal(movedRow.anchors[0]?.target.nodeId, ids.bodyCellOne);

  const rowDelete = applyOk(
    clone(state),
    [{ op: "delete_table_row", table: { nodeId: ids.table }, row: { nodeId: ids.bodyRowTwo } }],
    {
      tabId: "main",
      anchors: [nodeAnchor("removed", "main", ids.bodyCellFour), nodeAnchor("kept", "main", ids.bodyCellOne)],
    },
  );
  assert.deepEqual(
    rowDelete.anchors.map((anchor) => anchor.id),
    ["kept"],
  );
  assert.equal(
    rowDelete.anchorChanges.removed.some((anchor) => anchor.id === "removed"),
    true,
  );

  const headerDelete = applyErr(clone(state), [
    { op: "delete_table_row", table: { nodeId: ids.table }, row: { nodeId: ids.headerRow } },
  ]);
  assert.equal(headerDelete.reason, "invalid_arguments");
  const headerMove = applyErr(clone(state), [
    { op: "move_table_row", table: { nodeId: ids.table }, row: { nodeId: ids.headerRow }, toIndex: 1 },
  ]);
  assert.equal(headerMove.reason, "invalid_arguments");
  const indexZeroRow = applyErr(clone(state), [
    {
      op: "insert_table_row",
      table: { nodeId: ids.table },
      index: 0,
      row: tableRow(newRow, [
        tableCell("tableCell", cells[0] as string, cells[1] as string, "X"),
        tableCell("tableCell", cells[2] as string, cells[3] as string, "1"),
        tableCell("tableCell", cells[4] as string, cells[5] as string, "2"),
      ]),
    },
  ]);
  assert.equal(indexZeroRow.reason, "position_out_of_bounds");

  const insertedColumn = applyOk(clone(state), [
    {
      op: "insert_table_column",
      table: { nodeId: ids.table },
      index: 1,
      column: { key: "qty", label: "Cantidad", type: "number", formula: null },
      cells: [
        tableCell("tableHeader", nodeIdOf(40), nodeIdOf(41), "Cantidad"),
        tableCell("tableCell", nodeIdOf(42), nodeIdOf(43), "1"),
        tableCell("tableCell", nodeIdOf(44), nodeIdOf(45), "2"),
      ],
    },
  ]);
  const colTable = findNode(insertedColumn.state, ids.table) as {
    attrs: { columns: { key: string }[] };
    content: { content: unknown[] }[];
  };
  assert.deepEqual(
    colTable.attrs.columns.map((column) => column.key),
    ["item", "qty", "price", "total"],
  );
  assert.equal(
    colTable.content.every((row) => row.content.length === 4),
    true,
  );

  const movedColumn = applyOk(
    clone(state),
    [{ op: "move_table_column", table: { nodeId: ids.table }, columnIndex: 1, toIndex: 2 }],
    { tabId: "main", anchors: [nodeAnchor("price-cell", "main", ids.bodyCellTwo)] },
  );
  const movedColTable = findNode(movedColumn.state, ids.table) as {
    attrs: { columns: { key: string }[] };
    content: { attrs: { nodeId: string }; content: { attrs: { nodeId: string } }[] }[];
  };
  assert.deepEqual(
    movedColTable.attrs.columns.map((column) => column.key),
    ["item", "total", "price"],
  );
  const bodyOne = movedColTable.content.find((row) => row.attrs.nodeId === ids.bodyRowOne);
  assert.deepEqual(
    bodyOne?.content.map((cell) => cell.attrs.nodeId),
    [ids.bodyCellOne, ids.bodyCellThree, ids.bodyCellTwo],
  );
  assert.equal(movedColumn.anchors[0]?.target.nodeId, ids.bodyCellTwo);

  const formulaBreak = applyErr(clone(state), [
    { op: "delete_table_column", table: { nodeId: ids.table }, columnIndex: 1 },
  ]);
  assert.equal(formulaBreak.reason, "unknown_column");
  assert.equal(formulaBreak.opIndex, 0);

  const columnDelete = applyOk(
    clone(state),
    [{ op: "delete_table_column", table: { nodeId: ids.table }, columnIndex: 2 }],
    { tabId: "main", anchors: [nodeAnchor("total-cell", "main", ids.bodyCellThree)] },
  );
  const deletedColTable = findNode(columnDelete.state, ids.table) as {
    attrs: { columns: { key: string }[] };
    content: { content: unknown[] }[];
  };
  assert.deepEqual(
    deletedColTable.attrs.columns.map((column) => column.key),
    ["item", "price"],
  );
  assert.equal(
    deletedColTable.content.every((row) => row.content.length === 2),
    true,
  );
  assert.equal(columnDelete.anchors.length, 0);
  assert.equal(
    columnDelete.anchorChanges.removed.some((anchor) => anchor.id === "total-cell"),
    true,
  );

  const lastColumn = applyErr(clone(state), [
    { op: "delete_table_column", table: { nodeId: ids.table }, columnIndex: 2 },
    { op: "delete_table_column", table: { nodeId: ids.table }, columnIndex: 1 },
    { op: "delete_table_column", table: { nodeId: ids.table }, columnIndex: 0 },
  ]);
  assert.equal(lastColumn.reason, "invalid_arguments");
  assert.equal(lastColumn.opIndex, 2);
});

test("table attributes can update formulas through set_attrs without losing cells", () => {
  const { state, ids } = tableDoc();
  const table = findNode(state, ids.table) as { attrs: { columns: { key: string; formula?: string | null }[] } };
  const columns = clone(table.attrs.columns).map((column) =>
    column.key === "total" ? { ...column, formula: "[price] * 3" } : column,
  );
  const updated = applyOk(clone(state), [{ op: "set_attrs", node: { nodeId: ids.table }, attrs: { columns } }], {
    tabId: "main",
    anchors: [nodeAnchor("cell", "main", ids.bodyCellOne)],
  });
  const updatedTable = findNode(updated.state, ids.table) as {
    attrs: { columns: { key: string; formula?: string | null }[] };
  };
  assert.match(updatedTable.attrs.columns[2]?.formula ?? "", /\* 3/);
  assert.equal(updated.anchors[0]?.target.nodeId, ids.bodyCellOne);
});

test("multi-tab tab_batch logs, map results and tab-scoped errors are deterministic", () => {
  const { state, ids } = baseDoc();
  const result = documentOk({
    artifactId: "art-tabs",
    tabs: [{ tabId: "main", state, seq: 0, anchors: [nodeAnchor("a", "main", ids.heading)] }],
    operations: [
      {
        kind: "tab_batch",
        tabId: "main",
        baseSeq: 0,
        operations: [
          {
            op: "format_range",
            target: { nodeId: ids.heading },
            start: 0,
            end: 4,
            mode: "set",
            marks: [{ type: "bold" }],
          },
        ],
      },
    ],
  });
  const tab = result.tabs[0];
  assert.equal(tab?.seq, 1);
  assert.deepEqual(tab?.anchorMap, { [ids.heading]: ["a"] });
  assert.deepEqual(result.logs[0]?.payload.ops[0]?.op, "format_range");
  assert.equal(result.changes[0]?.opIndex, 0);
  assert.deepEqual(result.anchorChanges[0]?.added, []);
  assert.deepEqual(result.anchorChanges[0]?.updated, []);
  assert.deepEqual(result.anchorChanges[0]?.removed, []);

  const failed = documentErr({
    artifactId: "art-tabs",
    tabs: [{ tabId: "main", state, seq: 0 }],
    operations: [
      {
        kind: "tab_batch",
        tabId: "main",
        baseSeq: 0,
        operations: [
          { op: "insert_nodes", parent: "doc", index: 0, nodes: [paragraph(nodeIdOf(100), [text("ok")])] },
          { op: "set_attrs", node: { nodeId: ids.heading }, attrs: { level: 9 } },
        ],
      },
    ],
  });
  assert.equal(failed.reason, "invalid_attribute");
  assert.equal(failed.opIndex, 0);
  assert.equal(failed.detail?.tabOperationIndex, 1);

  const stale = documentErr({
    artifactId: "art-tabs",
    tabs: [{ tabId: "missing", state, seq: 0 }],
    operations: [
      {
        kind: "tab_batch",
        tabId: "other",
        baseSeq: 0,
        operations: [{ op: "set_attrs", node: { nodeId: ids.heading }, attrs: { level: 1 } }],
      },
    ],
  });
  assert.equal(stale.reason, "unknown_tab");

  const staleTab = documentErr({
    artifactId: "art-tabs",
    tabs: [{ tabId: "main", state: tab?.state as DocState, seq: 1 }],
    operations: [
      {
        kind: "tab_batch",
        tabId: "main",
        baseSeq: 0,
        operations: [{ op: "set_attrs", node: { nodeId: ids.heading }, attrs: { level: 1 } }],
      },
    ],
  });
  assert.equal(staleTab.code, "concurrent_edit");
  assert.equal(staleTab.currentSeq, 1);
  assert.equal(staleTab.opIndex, 0);

  const tooManyDocumentOps = documentErr({
    artifactId: "art-tabs",
    tabs: [{ tabId: "main", state, seq: 0 }],
    operations: Array.from({ length: 51 }, () => ({
      kind: "tab_batch" as const,
      tabId: "main",
      baseSeq: 0,
      operations: [{ op: "set_attrs" as const, node: { nodeId: ids.heading }, attrs: { level: 1 } }],
    })),
  });
  assert.equal(tooManyDocumentOps.reason, "limit_exceeded");
});

test("validating and applying a Doc resolve limits through the same function", () => {
  assert.deepEqual(resolveDocLimits(), DOC_LIMITS);
  assert.deepEqual(resolveDocLimits({ maxDepth: 5 }), { ...DOC_LIMITS, maxDepth: 5 });
  assert.deepEqual(resolveDocLimits({ maxDepth: undefined }), DOC_LIMITS);
  for (const maxDepth of [0, -1, 1.5, Number.NaN]) {
    const expected = new RangeError("invalid doc limit: maxDepth");
    assert.throws(() => resolveDocLimits({ maxDepth }), expected);
    assert.throws(() => validateDocState({}, { limits: { maxDepth } }), expected);
  }
  const sources = ["doc/doc.ts", "doc/doc-operations.ts"].map((file) =>
    readFileSync(new URL(`../packages/domain/src/${file}`, import.meta.url), "utf8"),
  );
  assert.equal(sources.join("\n").match(/invalid doc limit/g)?.length, 1);
});

test("inline move_node remaps text anchors in source, destination and same-parent moves", () => {
  const ids = {
    destination: nodeIdOf(10),
    source: nodeIdOf(11),
    mention: nodeIdOf(12),
  };
  const mention = { type: "mention", attrs: { nodeId: ids.mention, label: "María", userId: null } };
  const moved = okState(
    rawState([
      paragraph(ids.destination, [text("abcdefgh")]),
      paragraph(ids.source, [text("de "), mention, text(" f")]),
    ]),
  );
  const destinationAnchor = textAnchor("destination", "main", ids.destination, 4, 8);
  const sourceAnchor = textAnchor("source", "main", ids.source, 4, 6);
  const movedResult = applyOk(
    clone(moved),
    [
      {
        op: "move_node",
        node: { nodeId: ids.mention },
        destination: { parent: { nodeId: ids.destination }, index: 0 },
      },
    ],
    { tabId: "main", anchors: [destinationAnchor, sourceAnchor] },
  );
  assert.equal(nodeText(movedResult.state, ids.destination), "\uFFFCabcdefgh");
  assert.equal(nodeText(movedResult.state, ids.source), "de  f");
  assert.deepEqual(movedResult.anchors[0]?.target, {
    kind: "text",
    nodeId: ids.destination,
    start: 5,
    end: 9,
  });
  assert.deepEqual(movedResult.anchors[1]?.target, {
    kind: "text",
    nodeId: ids.source,
    start: 3,
    end: 5,
  });

  const sameParent = okState(rawState([paragraph(ids.destination, [mention, text("abcdefgh")])]));
  const sameAnchor = textAnchor("same", "main", ids.destination, 4, 8);
  const sameResult = applyOk(
    clone(sameParent),
    [
      {
        op: "move_node",
        node: { nodeId: ids.mention },
        destination: { parent: { nodeId: ids.destination }, index: 2 },
      },
    ],
    { tabId: "main", anchors: [sameAnchor] },
  );
  assert.equal(nodeText(sameResult.state, ids.destination), "abcdefgh\uFFFC");
  assert.deepEqual(sameResult.anchors[0]?.target, {
    kind: "text",
    nodeId: ids.destination,
    start: 3,
    end: 7,
  });
});

test("document batch applies inline moves with source and destination anchors and a joined-paragraph diff", () => {
  const ids = {
    destination: nodeIdOf(10),
    source: nodeIdOf(11),
    mention: nodeIdOf(12),
  };
  const mention = { type: "mention", attrs: { nodeId: ids.mention, label: "María", userId: null } };
  const before = okState(
    rawState([
      paragraph(ids.destination, [text("abcdefgh")]),
      paragraph(ids.source, [text("de "), mention, text(" f")]),
    ]),
  );
  const anchors = [
    textAnchor("destination", "main", ids.destination, 4, 8),
    textAnchor("source", "main", ids.source, 4, 6),
    nodeAnchor("moved", "main", ids.mention),
  ];
  const moved = documentOk(
    deepFreeze({
      artifactId: "art-inline-move",
      tabs: [{ tabId: "main", state: before, seq: 1, anchors }],
      operations: [
        {
          kind: "tab_batch",
          tabId: "main",
          baseSeq: 1,
          operations: [
            {
              op: "move_node",
              node: { nodeId: ids.mention },
              destination: { parent: { nodeId: ids.destination }, index: 0 },
            },
          ],
        },
      ],
    }),
  );
  const movedTab = moved.tabs.find((entry) => entry.tabId === "main");
  assert.ok(movedTab !== undefined);
  assert.deepEqual(
    movedTab.anchors.map((anchor) => anchor.target),
    [
      { kind: "text", nodeId: ids.destination, start: 5, end: 9 },
      { kind: "text", nodeId: ids.source, start: 3, end: 5 },
      { kind: "node", nodeId: ids.mention },
    ],
  );

  const joinBefore = okState(
    rawState([paragraph(ids.destination, [text("abc")]), paragraph(ids.source, [text("de "), mention, text(" f")])]),
  );
  const joinAfter = okState(rawState([paragraph(ids.destination, [text("abe "), mention, text(" f")])]));
  const diff = diffDocStates(joinBefore, joinAfter, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  const joinAnchors = [nodeAnchor("moved", "main", ids.mention), textAnchor("source", "main", ids.source, 4, 6)];
  const joined = documentOk(
    deepFreeze({
      artifactId: "art-inline-join",
      tabs: [{ tabId: "main", state: joinBefore, seq: 1, anchors: joinAnchors }],
      operations: [{ kind: "tab_batch", tabId: "main", baseSeq: 1, operations: diff.operations }],
    }),
  );
  const joinedTab = joined.tabs.find((entry) => entry.tabId === "main");
  assert.ok(joinedTab !== undefined);
  assert.equal(docStatesSemanticallyEqual(joinedTab.state, joinAfter), true);
  assert.deepEqual(joinedTab.anchors, [joinAnchors[0]]);
});
