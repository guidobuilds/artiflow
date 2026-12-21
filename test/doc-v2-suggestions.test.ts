import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { applyDocV2Operations } from "@artiflow/domain/doc-v2-operations";
import {
  docV2SuggestionAsOf,
  docV2SuggestionDiverged,
  docV2SuggestionPreviews,
  docV2SuggestionSectionOf,
  groupDocV2Suggestions,
  normalizeDocV2SuggestionOperations,
  type DocV2SuggestionGroupInput,
} from "@artiflow/domain/doc-v2-suggestions";
import {
  authorizeDocV2SuggestionCreate,
  authorizeDocV2SuggestionDecision,
} from "@artiflow/domain/doc-v2-permissions";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const ids = {
  heading: nodeIdOf(1),
  price: nodeIdOf(2),
  note: nodeIdOf(3),
  table: nodeIdOf(4),
  row: nodeIdOf(5),
  cell: nodeIdOf(6),
  cellParagraph: nodeIdOf(7),
  newBlock: nodeIdOf(8),
  bodyRow: nodeIdOf(9),
  bodyCell: nodeIdOf(10),
  bodyParagraph: nodeIdOf(11),
};

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});

const heading = (nodeId: string, text: string, level = 1) => ({
  type: "heading" as const,
  attrs: { nodeId, level },
  content: [{ type: "text" as const, text }],
});

const stateOf = (): DocV2State => {
  const validated = validateDocV2State(
    rawState([
      heading(ids.heading, "Presupuesto"),
      paragraph(ids.price, "El precio es $15.000 por mes."),
      paragraph(ids.note, "Nota de alcance."),
      {
        type: "table",
        attrs: { nodeId: ids.table, columns: [{ key: "c1", label: "C1", type: "text", formula: null }] },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: ids.row },
            content: [
              {
                type: "tableHeader",
                attrs: { nodeId: ids.cell },
                content: [paragraph(ids.cellParagraph, "Valor")],
              },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: ids.bodyRow },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: ids.bodyCell },
                content: [paragraph(ids.bodyParagraph, "15.000")],
              },
            ],
          },
        ],
      },
    ]),
  );
  assert.equal(validated.ok, true, validated.ok ? "" : JSON.stringify(validated.error));
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const author = {
  authorId: "user-a",
  authorKind: "person" as const,
  surface: "web" as const,
  sessionId: "session-a",
  incarnation: "inc-1",
};

test("text suggestions normalize path refs, add guards, preview original and proposed and keep the section", () => {
  const state = stateOf();
  const normalized = normalizeDocV2SuggestionOperations({
    state,
    tabId: "main",
    ops: [
      {
        op: "replace_range",
        target: { path: [1] },
        start: 13,
        end: 20,
        content: [{ type: "text", text: "$18.000" }],
      },
    ],
  });
  assert.equal(normalized.ok, true, normalized.ok ? "" : JSON.stringify(normalized));
  if (!normalized.ok) return;
  assert.equal(normalized.value.category, "text");
  assert.deepEqual(normalized.value.members, [ids.price]);
  assert.equal(normalized.value.sectionNodeId, ids.heading);
  const primaryOp = normalized.value.operations[0];
  assert.equal(primaryOp?.op, "replace_range");
  if (primaryOp?.op !== "replace_range") return;
  assert.deepEqual(primaryOp.target, { nodeId: ids.price });
  const guards = primaryOp.guards ?? [];
  assert.equal(guards.length, 1);
  assert.equal(guards[0]?.kind, "id");
  const original = normalized.value.original.find((entry) => entry.nodeId === ids.price);
  const proposed = normalized.value.proposed.find((entry) => entry.nodeId === ids.price);
  assert.equal(original?.text, "El precio es $15.000 por mes.");
  assert.equal(proposed?.text, "El precio es $18.000 por mes.");
  assert.notEqual(original?.guard, proposed?.guard);
});

test("structure and table suggestions classify operations and reject restore_state or invalid targets atomically", () => {
  const state = stateOf();
  const structure = normalizeDocV2SuggestionOperations({
    state,
    tabId: "main",
    ops: [
      {
        op: "insert_nodes",
        parent: "doc",
        index: 3,
        nodes: [paragraph(ids.newBlock, "Bloque nuevo")],
      },
    ],
  });
  assert.equal(structure.ok, true, structure.ok ? "" : JSON.stringify(structure));
  if (structure.ok) {
    assert.equal(structure.value.category, "structure");
    assert.deepEqual(structure.value.members, [ids.newBlock]);
    assert.equal(structure.value.original.find((entry) => entry.nodeId === ids.newBlock)?.exists, false);
    assert.equal(structure.value.proposed.find((entry) => entry.nodeId === ids.newBlock)?.text, "Bloque nuevo");
  }
  const table = normalizeDocV2SuggestionOperations({
    state,
    tabId: "main",
    ops: [
      {
        op: "delete_table_row",
        table: { nodeId: ids.table },
        row: { nodeId: ids.bodyRow },
      },
    ],
  });
  assert.equal(table.ok, true, table.ok ? "" : JSON.stringify(table));
  if (table.ok) {
    assert.equal(table.value.category, "table");
    assert.equal(table.value.members.includes(ids.bodyRow), true);
  }
  const restore = normalizeDocV2SuggestionOperations({
    state,
    tabId: "main",
    ops: [{ op: "restore_state", state }],
  });
  assert.equal(restore.ok, false);
  if (!restore.ok) assert.equal(restore.reason, "suggestion_operation_not_allowed");
  const missing = normalizeDocV2SuggestionOperations({
    state,
    tabId: "main",
    ops: [{ op: "delete_node", node: { nodeId: nodeIdOf(99) } }],
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.reason, "node_not_found");
  const invalidRange = normalizeDocV2SuggestionOperations({
    state,
    tabId: "main",
    ops: [
      {
        op: "replace_range",
        target: { nodeId: ids.price },
        start: 0,
        end: 9999,
        content: [{ type: "text", text: "x" }],
      },
    ],
  });
  assert.equal(invalidRange.ok, false);
});

test("divergence reports original, proposed and current when the target changed after proposing", () => {
  const state = stateOf();
  const normalized = normalizeDocV2SuggestionOperations({
    state,
    tabId: "main",
    ops: [
      {
        op: "replace_range",
        target: { nodeId: ids.price },
        start: 13,
        end: 20,
        content: [{ type: "text", text: "$18.000" }],
      },
    ],
  });
  assert.equal(normalized.ok, true);
  if (!normalized.ok) return;
  const edited = applyDocV2Operations(
    state,
    [
      {
        op: "replace_range",
        target: { nodeId: ids.price },
        start: 13,
        end: 20,
        content: [{ type: "text", text: "$17.500" }],
      },
    ],
    { tabId: "main" },
  );
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  const current = docV2SuggestionPreviews(edited.value.state, normalized.value.members);
  assert.equal(docV2SuggestionDiverged(normalized.value.original, current), true);
  assert.equal(normalized.value.original[0]?.text, "El precio es $15.000 por mes.");
  assert.equal(normalized.value.proposed[0]?.text, "El precio es $18.000 por mes.");
  assert.equal(current[0]?.text, "El precio es $17.500 por mes.");
  const same = docV2SuggestionPreviews(state, normalized.value.members);
  assert.equal(docV2SuggestionDiverged(normalized.value.original, same), false);
  assert.equal(docV2SuggestionSectionOf(state, ids.note), ids.heading);
});

test("grouped views group by block, section, category, author and intervention", () => {
  const preview = docV2SuggestionPreviews(stateOf(), [ids.price]);
  const base: DocV2SuggestionGroupInput = {
    id: "sgv_aaaaaaaaaaaa",
    tabId: "main",
    status: "open",
    category: "text",
    authorId: "user-a",
    authorKind: "person",
    surface: "web",
    authorName: "Ana",
    intervention: "mcp-1",
    members: [ids.price],
    sectionNodeId: ids.heading,
    original: preview,
  };
  const second: DocV2SuggestionGroupInput = {
    ...base,
    id: "sgv_bbbbbbbbbbbb",
    category: "structure",
    members: [ids.note],
    intervention: "mcp-2",
    authorId: "user-b",
    surface: "mcp",
    authorKind: "agent",
  };
  for (const [by, expected] of [
    ["block", ["block:n_" + "0".repeat(31) + "3", "block:n_" + "0".repeat(31) + "2"]],
    ["section", [`section:${ids.heading}`]],
    ["category", ["category:structure", "category:text"]],
    ["author", ["author:user-a:web", "author:user-b:mcp"]],
    ["intervention", ["intervention:mcp-1", "intervention:mcp-2"]],
  ] as const) {
    const groups = groupDocV2Suggestions([base, second], by);
    assert.deepEqual(
      groups.map((group) => group.groupKey).sort(),
      [...expected].sort(),
      by,
    );
    assert.equal(
      groups.reduce((total, group) => total + group.count, 0),
      2,
      by,
    );
  }
  const shared = groupDocV2Suggestions([base, { ...second, members: base.members, sectionNodeId: base.sectionNodeId }], "block");
  assert.equal(shared.length, 1);
  assert.equal(shared[0]?.count, 2);
  assert.equal(shared[0]?.openCount, 2);
  const asOf = docV2SuggestionAsOf({
    artifactId: "artifact-1",
    tabId: "main",
    baseSeq: 1,
    baseDigest: "a".repeat(64),
    intervention: "mcp-1",
    operations: [],
    members: [ids.price],
    category: "text",
  });
  assert.match(asOf, /^[0-9a-f]{64}$/);
});

test("suggestion permissions let commenters propose and only editors decide while keeping write scopes", () => {
  const commenter = authorizeDocV2SuggestionCreate({ actor: author, role: "commenter" });
  assert.deepEqual(commenter, { ok: true });
  const readerCreate = authorizeDocV2SuggestionCreate({ actor: author, role: "reader" });
  assert.equal(readerCreate.ok, false);
  const commenterDecision = authorizeDocV2SuggestionDecision({
    actor: author,
    role: "commenter",
    verdict: "accept",
  });
  assert.equal(commenterDecision.ok, false);
  const commenterWithdraw = authorizeDocV2SuggestionDecision({
    actor: author,
    role: "commenter",
    verdict: "withdraw",
  });
  assert.deepEqual(commenterWithdraw, { ok: true });
  const editorAccept = authorizeDocV2SuggestionDecision({
    actor: { ...author, authorKind: "agent", surface: "mcp", scopes: ["artifacts:read", "artifacts:write"] },
    role: "editor",
    verdict: "accept",
  });
  assert.deepEqual(editorAccept, { ok: true });
  const noScope = authorizeDocV2SuggestionCreate({
    actor: { ...author, authorKind: "agent", surface: "mcp", scopes: ["artifacts:read"] },
    role: "commenter",
  });
  assert.equal(noScope.ok, false);
  if (!noScope.ok) assert.equal(noScope.reason, "insufficient_scope");
});
