import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { applyDocV2DocumentBatch, applyDocV2Operations, type DocV2Anchor } from "@artiflow/domain/doc-v2-operations";
import { planDocV2Restore } from "@artiflow/domain/doc-v2-history";

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId: id },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});

const heading = (id: string, text: string, level = 1) => ({
  type: "heading" as const,
  attrs: { nodeId: id, level },
  content: [{ type: "text" as const, text }],
});

const table = (
  tableId: string,
  rows: Array<{ rowId: string; cells: Array<{ id: string; pid: string; text: string }> }>,
) => ({
  type: "table" as const,
  attrs: {
    nodeId: tableId,
    columns: [
      { key: "c1", label: "C1", type: "text" as const, formula: null },
      { key: "c2", label: "C2", type: "text" as const, formula: null },
    ],
  },
  content: rows.map((row, index) => ({
    type: "tableRow" as const,
    attrs: { nodeId: row.rowId },
    content: row.cells.map((cell) => ({
      type: index === 0 ? ("tableHeader" as const) : ("tableCell" as const),
      attrs: { nodeId: cell.id },
      content: [paragraph(cell.pid, cell.text)],
    })),
  })),
});

const okState = (content: unknown[]): DocV2State => {
  const checked = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason} at ${checked.error.pointer}`);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const plainTextOf = (value: unknown): string => {
  if (typeof value !== "object" || value === null) return "";
  const record = value as Record<string, unknown>;
  if (record.type === "text") return String(record.text ?? "");
  const content = Array.isArray(record.content) ? record.content : [];
  return content.map((child) => plainTextOf(child)).join("");
};

const textOf = (state: DocV2State, id: string): string => {
  const visit = (node: unknown): string | null => {
    if (typeof node !== "object" || node === null) return null;
    const record = node as Record<string, unknown>;
    const attrs = record.attrs as Record<string, unknown> | undefined;
    if (attrs?.nodeId === id) return plainTextOf(record);
    if (!Array.isArray(record.content)) return null;
    for (const child of record.content) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(state.doc) ?? "";
};

test("restore_state replaces one tab state, preserves compatible anchors and replays exactly", () => {
  const a = nodeId(1);
  const b = nodeId(2);
  const c = nodeId(3);
  const before = okState([paragraph(a, "Old text"), paragraph(b, "Keep me")]);
  const target = okState([paragraph(a, "Old"), paragraph(b, "Keep me"), paragraph(c, "Added later")]);
  const anchors: DocV2Anchor[] = [
    { id: "comment-a", type: "comment", tabId: "main", target: { kind: "text", nodeId: a, start: 0, end: 3 } },
    { id: "comment-b", type: "comment", tabId: "main", target: { kind: "node", nodeId: b } },
  ];
  const applied = applyDocV2Operations(
    before,
    [{ op: "restore_state", state: target, restoredFromVersionId: "v-prev", restoreScope: "tab" } as never],
    { tabId: "main", anchors },
  );
  assert.equal(applied.ok, true, applied.ok ? "" : applied.error.reason);
  if (!applied.ok) return;
  assert.deepEqual(applied.value.state, target);
  assert.deepEqual(applied.value.anchors.map((anchor) => anchor.id).sort(), ["comment-a", "comment-b"]);
  const commentA = applied.value.anchors.find((anchor) => anchor.id === "comment-a");
  assert.ok(commentA);
  assert.equal(commentA.target.kind, "text");
  if (commentA.target.kind === "text") {
    assert.equal(commentA.target.end <= textOf(target, a).length, true, "text anchor keeps a valid range");
    assert.equal(commentA.target.start < commentA.target.end, true);
  }
  assert.equal(applied.value.logEntry === undefined, true);
});

test("restore_state turns an out-of-range text anchor into a node anchor and drops missing targets", () => {
  const a = nodeId(10);
  const gone = nodeId(11);
  const before = okState([paragraph(a, "A long paragraph"), paragraph(gone, "Gone soon")]);
  const target = okState([paragraph(a, "")]);
  const anchors: DocV2Anchor[] = [
    { id: "comment-a", type: "comment", tabId: "main", target: { kind: "text", nodeId: a, start: 2, end: 6 } },
    { id: "comment-gone", type: "comment", tabId: "main", target: { kind: "node", nodeId: gone } },
  ];
  const applied = applyDocV2Operations(
    before,
    [{ op: "restore_state", state: target, restoreScope: "document" } as never],
    { tabId: "main", anchors },
  );
  assert.equal(applied.ok, true, applied.ok ? "" : applied.error.reason);
  if (!applied.ok) return;
  const kept = applied.value.anchors.find((anchor) => anchor.id === "comment-a");
  assert.ok(kept);
  assert.equal(kept.target.kind, "node");
  assert.equal(
    applied.value.anchors.some((anchor) => anchor.id === "comment-gone"),
    false,
  );
});

test("restore_state validates the incoming state atomically and refuses duplicate reserved ids", () => {
  const a = nodeId(20);
  const before = okState([paragraph(a, "One")]);
  const bad = {
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [{ type: "paragraph", attrs: { nodeId: "bad" }, content: [] }],
    },
  };
  const refused = applyDocV2Operations(before, [{ op: "restore_state", state: bad } as never], { tabId: "main" });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.error.code, "doc_invalid");

  const shared = nodeId(21);
  const target = okState([paragraph(shared, "Two")]);
  const batch = applyDocV2DocumentBatch({
    artifactId: "artifactId",
    tabs: [
      { tabId: "main", state: okState([paragraph(shared, "In main")]), seq: 1 },
      { tabId: "second", state: okState([paragraph(a, "In second")]), seq: 2 },
    ],
    operations: [
      { kind: "tab_batch", tabId: "second", baseSeq: 2, operations: [{ op: "restore_state", state: target } as never] },
    ],
  });
  assert.equal(batch.ok, false);
  if (!batch.ok) assert.equal(batch.error.reason, "duplicate_node_id");
});

test("planDocV2Restore restores document and tab scopes while preserving other tabs", () => {
  const mainOld = okState([paragraph(nodeId(30), "Main old")]);
  const mainNow = okState([paragraph(nodeId(30), "Main now"), paragraph(nodeId(31), "Later")]);
  const notesOld = okState([paragraph(nodeId(32), "Notes old")]);
  const notesNow = okState([paragraph(nodeId(32), "Notes now")]);
  const addedTab = okState([paragraph(nodeId(33), "Added after snapshot")]);

  const documentPlan = planDocV2Restore({
    sourceTabs: [
      { tabId: "main", state: mainOld },
      { tabId: "notes", state: notesOld },
    ],
    currentTabs: [
      { tabId: "main", state: mainNow },
      { tabId: "notes", state: notesNow },
      { tabId: "added", state: addedTab },
    ],
    selection: { scope: "document" },
  });
  assert.equal(documentPlan.ok, true, documentPlan.ok ? "" : documentPlan.reason);
  if (!documentPlan.ok) return;
  assert.deepEqual(
    documentPlan.tabs.map((tab) => tab.tabId),
    ["main", "notes"],
  );
  assert.deepEqual(documentPlan.tabs.find((tab) => tab.tabId === "main")?.state, mainOld);
  assert.deepEqual(documentPlan.tabs.find((tab) => tab.tabId === "notes")?.state, notesOld);

  const tabPlan = planDocV2Restore({
    sourceTabs: [
      { tabId: "main", state: mainOld },
      { tabId: "notes", state: notesOld },
    ],
    currentTabs: [
      { tabId: "main", state: mainNow },
      { tabId: "notes", state: notesNow },
    ],
    selection: { scope: "tab", tabId: "notes" },
  });
  assert.equal(tabPlan.ok, true);
  if (!tabPlan.ok) return;
  assert.deepEqual(
    tabPlan.tabs.map((tab) => tab.tabId),
    ["notes"],
  );
  assert.deepEqual(tabPlan.tabs[0]?.state, notesOld);
});

test("planDocV2Restore restores a section and a block without touching compatible later edits", () => {
  const h1 = nodeId(40);
  const p1 = nodeId(41);
  const h2 = nodeId(42);
  const p2 = nodeId(43);
  const source = okState([
    heading(h1, "Intro", 1),
    paragraph(p1, "Old intro"),
    heading(h2, "Next", 1),
    paragraph(p2, "Next old"),
  ]);
  const current = okState([
    heading(h1, "Intro", 1),
    paragraph(p1, "New intro"),
    heading(h2, "Next", 1),
    paragraph(p2, "Next changed later"),
  ]);
  const section = planDocV2Restore({
    sourceTabs: [{ tabId: "main", state: source }],
    currentTabs: [{ tabId: "main", state: current }],
    selection: { scope: "section", tabId: "main", nodeId: h1 },
  });
  assert.equal(section.ok, true, section.ok ? "" : `${section.reason}`);
  if (!section.ok) return;
  const sectionState = section.tabs[0]?.state;
  assert.ok(sectionState);
  assert.equal(textOf(sectionState, h1), "Intro");
  assert.equal(textOf(sectionState, p1), "Old intro");
  assert.equal(textOf(sectionState, p2), "Next changed later");

  const block = planDocV2Restore({
    sourceTabs: [{ tabId: "main", state: source }],
    currentTabs: [{ tabId: "main", state: current }],
    selection: { scope: "block", tabId: "main", nodeId: p1 },
  });
  assert.equal(block.ok, true, block.ok ? "" : block.reason);
  if (!block.ok) return;
  const blockState = block.tabs[0]?.state;
  assert.ok(blockState);
  assert.equal(textOf(blockState, p1), "Old intro");
  assert.equal(textOf(blockState, p2), "Next changed later");
  assert.equal(blockState.doc.content.length, current.doc.content.length);
});

test("planDocV2Restore restores a deleted block at its historical index and a table cell in place", () => {
  const a = nodeId(50);
  const b = nodeId(51);
  const c = nodeId(52);
  const source = okState([paragraph(a, "A"), paragraph(b, "B old"), paragraph(c, "C")]);
  const current = okState([paragraph(a, "A later"), paragraph(c, "C")]);
  const block = planDocV2Restore({
    sourceTabs: [{ tabId: "main", state: source }],
    currentTabs: [{ tabId: "main", state: current }],
    selection: { scope: "block", tabId: "main", nodeId: b },
  });
  assert.equal(block.ok, true, block.ok ? "" : block.reason);
  if (!block.ok) return;
  const restored = block.tabs[0]?.state;
  assert.ok(restored);
  assert.deepEqual(
    restored.doc.content.map((node) => node.attrs.nodeId),
    [a, b, c],
  );
  assert.equal(textOf(restored, a), "A later", "later compatible edit outside the block survives");

  const tId = nodeId(60);
  const row1 = nodeId(61);
  const row2 = nodeId(62);
  const h1 = nodeId(63);
  const h2 = nodeId(64);
  const c1 = nodeId(65);
  const c2 = nodeId(66);
  const p80 = nodeId(80);
  const p81 = nodeId(81);
  const p82 = nodeId(82);
  const p83 = nodeId(83);
  const sourceTable = okState([
    table(tId, [
      {
        rowId: row1,
        cells: [
          { id: h1, pid: p80, text: "H1 old" },
          { id: h2, pid: p81, text: "H2" },
        ],
      },
      {
        rowId: row2,
        cells: [
          { id: c1, pid: p82, text: "C1 old" },
          { id: c2, pid: p83, text: "C2" },
        ],
      },
    ]),
  ]);
  const currentTable = okState([
    table(tId, [
      {
        rowId: row1,
        cells: [
          { id: h1, pid: p80, text: "H1 now" },
          { id: h2, pid: p81, text: "H2" },
        ],
      },
      {
        rowId: row2,
        cells: [
          { id: c1, pid: p82, text: "C1 now" },
          { id: c2, pid: p83, text: "C2 later" },
        ],
      },
    ]),
  ]);
  const cell = planDocV2Restore({
    sourceTabs: [{ tabId: "main", state: sourceTable }],
    currentTabs: [{ tabId: "main", state: currentTable }],
    selection: { scope: "cell", tabId: "main", nodeId: c1 },
  });
  assert.equal(cell.ok, true, cell.ok ? "" : cell.reason);
  if (!cell.ok) return;
  const cellState = cell.tabs[0]?.state;
  assert.ok(cellState);
  const row = cellState.doc.content[0] as {
    content: Array<{ content: Array<{ attrs: { nodeId: string }; content: unknown[] }> }>;
  };
  const restoredCell = row.content[1]?.content[0];
  assert.equal(restoredCell?.attrs.nodeId, c1, "the current cell identity survives");
  assert.equal(textOf(cellState, c1), "C1 old");
  assert.equal(textOf(cellState, c2), "C2 later", "other cells keep later edits");
});

test("planDocV2Restore refuses unknown tabs, nodes, non-heading sections and missing table cells", () => {
  const h = nodeId(70);
  const p = nodeId(71);
  const source = okState([heading(h, "H", 1), paragraph(p, "P")]);
  const missingTab = planDocV2Restore({
    sourceTabs: [{ tabId: "main", state: source }],
    currentTabs: [{ tabId: "main", state: source }],
    selection: { scope: "tab", tabId: "other" },
  });
  assert.equal(missingTab.ok, false);
  if (!missingTab.ok) assert.equal(missingTab.reason, "unknown_tab");

  const missingNode = planDocV2Restore({
    sourceTabs: [{ tabId: "main", state: source }],
    currentTabs: [{ tabId: "main", state: source }],
    selection: { scope: "block", tabId: "main", nodeId: nodeId(99) },
  });
  assert.equal(missingNode.ok, false);
  if (!missingNode.ok) assert.equal(missingNode.reason, "node_not_found");

  const badSection = planDocV2Restore({
    sourceTabs: [{ tabId: "main", state: source }],
    currentTabs: [{ tabId: "main", state: source }],
    selection: { scope: "section", tabId: "main", nodeId: p },
  });
  assert.equal(badSection.ok, false);
  if (!badSection.ok) assert.equal(badSection.reason, "invalid_restore_selection");

  const badCell = planDocV2Restore({
    sourceTabs: [{ tabId: "main", state: source }],
    currentTabs: [{ tabId: "main", state: source }],
    selection: { scope: "cell", tabId: "main", nodeId: p },
  });
  assert.equal(badCell.ok, false);
});
