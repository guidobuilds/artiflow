import { validateDocV2State, type DocV2State } from "./doc-v2.ts";
import { buildDocV2TableGrid, docV2TableGridCellByNodeId, docV2TableGridCellAt } from "./doc-v2-table-grid.ts";
import {
  cloneJson,
  collectSubtreeNodeIds,
  findNodeById,
  findNodeByPath,
  indexStateNodes,
  isPlainObject,
  nodeIdOf,
} from "./doc-v2-operations-tree.ts";

export const DOC_V2_RESTORE_SCOPES = ["document", "tab", "section", "block", "cell"] as const;
export type DocV2RestoreScope = (typeof DOC_V2_RESTORE_SCOPES)[number];

export type DocV2RestoreSelection =
  | { readonly scope: "document" }
  | { readonly scope: "tab"; readonly tabId: string }
  | { readonly scope: "section"; readonly tabId?: string; readonly nodeId: string }
  | { readonly scope: "block"; readonly tabId?: string; readonly nodeId: string }
  | { readonly scope: "cell"; readonly tabId?: string; readonly nodeId: string };

export type DocV2RestoreTabSource = { readonly tabId: string; readonly state: DocV2State };
export type DocV2RestoreTabCurrent = { readonly tabId: string; readonly state: DocV2State };

export type DocV2RestorePlanFailure = {
  readonly ok: false;
  readonly kind: "validation" | "operation_rejected" | "not_found";
  readonly reason: string;
  readonly tabId?: string;
  readonly nodeId?: string;
  readonly detail?: Record<string, unknown>;
};

export type DocV2RestorePlanResult =
  | {
      readonly ok: true;
      readonly scope: DocV2RestoreScope;
      readonly tabs: readonly { readonly tabId: string; readonly state: DocV2State }[];
    }
  | DocV2RestorePlanFailure;

const fail = (
  kind: DocV2RestorePlanFailure["kind"],
  reason: string,
  extra: Omit<DocV2RestorePlanFailure, "ok" | "kind" | "reason"> = {},
): DocV2RestorePlanFailure => ({ ok: false, kind, reason, ...extra });

const validateTarget = (
  state: DocV2State,
  tabId: string,
): { ok: true; state: DocV2State } | DocV2RestorePlanFailure => {
  const validated = validateDocV2State(state, { tabId });
  if (!validated.ok) return fail("validation", validated.error.reason, { tabId, detail: { pointer: validated.error.pointer } });
  return { ok: true, state: validated.value };
};

const tabState = (tabs: readonly { tabId: string; state: DocV2State }[], tabId: string): DocV2State | null =>
  tabs.find((tab) => tab.tabId === tabId)?.state ?? null;

const headingLevelOf = (node: unknown): number | null => {
  if (!isPlainObject(node) || node.type !== "heading" || !isPlainObject(node.attrs)) return null;
  const level = node.attrs.level;
  return typeof level === "number" ? level : 1;
};

const sectionEndOf = (content: readonly unknown[], startIndex: number, level: number): number => {
  for (let index = startIndex + 1; index < content.length; index += 1) {
    const nextLevel = headingLevelOf(content[index]);
    if (nextLevel !== null && nextLevel <= level) return index;
  }
  return content.length;
};

const topLevelContentOf = (state: DocV2State): unknown[] => state.doc.content as unknown[];

const topLevelIndexById = (state: DocV2State, nodeId: string): number =>
  topLevelContentOf(state).findIndex((node) => nodeIdOf(node as never) === nodeId);

const restoreSection = (
  source: DocV2State,
  current: DocV2State,
  nodeId: string,
  tabId: string,
): { ok: true; state: DocV2State } | DocV2RestorePlanFailure => {
  const sourceLocated = findNodeById(source, nodeId);
  if (sourceLocated === null) return fail("not_found", "node_not_found", { tabId, nodeId });
  if (sourceLocated.path.length !== 1) return fail("validation", "invalid_restore_selection", { tabId, nodeId });
  const sourceLevel = headingLevelOf(sourceLocated.node);
  if (sourceLevel === null) return fail("validation", "invalid_restore_selection", { tabId, nodeId, detail: { expected: "heading" } });
  const sourceContent = topLevelContentOf(source);
  const sourceIndex = sourceLocated.index;
  const sourceEnd = sectionEndOf(sourceContent, sourceIndex, sourceLevel);
  const slice = cloneJson(sourceContent.slice(sourceIndex, sourceEnd));
  const next = cloneJson(current);
  const nextContent = topLevelContentOf(next);
  const currentIndex = topLevelIndexById(next, nodeId);
  if (currentIndex >= 0) {
    const currentLevel = headingLevelOf(nextContent[currentIndex]) ?? sourceLevel;
    const currentEnd = sectionEndOf(nextContent, currentIndex, currentLevel);
    nextContent.splice(currentIndex, currentEnd - currentIndex, ...cloneJson(slice));
  } else {
    nextContent.splice(Math.min(sourceIndex, nextContent.length), 0, ...cloneJson(slice));
  }
  return validateTarget(next, tabId);
};

const restoreBlock = (
  source: DocV2State,
  current: DocV2State,
  nodeId: string,
  tabId: string,
): { ok: true; state: DocV2State } | DocV2RestorePlanFailure => {
  const sourceLocated = findNodeById(source, nodeId);
  if (sourceLocated === null) return fail("not_found", "node_not_found", { tabId, nodeId });
  const next = cloneJson(current);
  const currentLocated = findNodeById(next, nodeId);
  if (currentLocated !== null) {
    if (currentLocated.parent === null) return fail("validation", "invalid_restore_selection", { tabId, nodeId });
    const content = (currentLocated.parent as { content?: unknown }).content;
    if (!Array.isArray(content)) return fail("validation", "invalid_restore_selection", { tabId, nodeId });
    content[currentLocated.index] = cloneJson(sourceLocated.node);
    return validateTarget(next, tabId);
  }
  if (sourceLocated.path.length === 1) {
    const content = topLevelContentOf(next);
    content.splice(Math.min(sourceLocated.index, content.length), 0, cloneJson(sourceLocated.node));
    return validateTarget(next, tabId);
  }
  const parentPath = sourceLocated.path.slice(0, -1);
  const sourceParent = findNodeByPath(source, parentPath);
  const parentId = sourceParent === null ? undefined : nodeIdOf(sourceParent.node);
  if (parentId === undefined) return fail("not_found", "restore_parent_not_found", { tabId, nodeId });
  const parent = findNodeById(next, parentId);
  if (parent === null) return fail("not_found", "restore_parent_not_found", { tabId, nodeId, detail: { parentId } });
  const content = (parent.node as { content?: unknown }).content;
  if (!Array.isArray(content)) return fail("validation", "invalid_restore_selection", { tabId, nodeId });
  content.splice(Math.min(sourceLocated.index, content.length), 0, cloneJson(sourceLocated.node));
  return validateTarget(next, tabId);
};

const tableAncestorOf = (state: DocV2State, nodeId: string): { nodeId: string; node: unknown } | null => {
  const located = indexStateNodes(state).find((entry) => entry.nodeId === nodeId);
  if (located === undefined) return null;
  for (let length = located.path.length - 1; length >= 1; length -= 1) {
    const ancestor = findNodeByPath(state, located.path.slice(0, length));
    if (ancestor === null) continue;
    if ((ancestor.node as { type?: unknown }).type !== "table") continue;
    const tableId = nodeIdOf(ancestor.node);
    if (tableId !== undefined) return { nodeId: tableId, node: ancestor.node };
  }
  return null;
};

const restoreCell = (
  source: DocV2State,
  current: DocV2State,
  nodeId: string,
  tabId: string,
): { ok: true; state: DocV2State } | DocV2RestorePlanFailure => {
  const sourceLocated = findNodeById(source, nodeId);
  if (sourceLocated === null) return fail("not_found", "node_not_found", { tabId, nodeId });
  const sourceType = (sourceLocated.node as { type?: unknown }).type;
  if (sourceType !== "tableCell" && sourceType !== "tableHeader")
    return fail("validation", "invalid_restore_selection", { tabId, nodeId, detail: { expected: "table cell" } });
  const sourceTable = tableAncestorOf(source, nodeId);
  if (sourceTable === null) return fail("validation", "invalid_restore_selection", { tabId, nodeId, detail: { expected: "table cell" } });
  const sourceGrid = buildDocV2TableGrid(sourceTable.node as Parameters<typeof buildDocV2TableGrid>[0]);
  const sourceCell = docV2TableGridCellByNodeId(sourceGrid, nodeId);
  if (sourceCell === undefined) return fail("not_found", "node_not_found", { tabId, nodeId });
  const next = cloneJson(current);
  const currentTableLocated = findNodeById(next, sourceTable.nodeId);
  if (currentTableLocated === null || (currentTableLocated.node as { type?: unknown }).type !== "table")
    return fail("not_found", "node_not_found", { tabId, nodeId: sourceTable.nodeId, detail: { tableId: sourceTable.nodeId } });
  const currentTable = currentTableLocated.node as Parameters<typeof buildDocV2TableGrid>[0];
  const currentGrid = buildDocV2TableGrid(currentTable);
  const currentCell =
    docV2TableGridCellAt(currentGrid, sourceCell.rowIndex, sourceCell.columnIndex) ??
    docV2TableGridCellByNodeId(currentGrid, nodeId);
  if (currentCell === undefined)
    return fail("not_found", "node_not_found", {
      tabId,
      nodeId,
      detail: { tableId: sourceTable.nodeId, rowIndex: sourceCell.rowIndex, columnIndex: sourceCell.columnIndex },
    });
  const row = currentTable.content[currentCell.rowIndex];
  if (row === undefined) return fail("not_found", "node_not_found", { tabId, nodeId, detail: { tableId: sourceTable.nodeId } });
  const rowContent = row.content;
  const indexInRow = rowContent.findIndex((entry) => nodeIdOf(entry) === currentCell.nodeId);
  if (indexInRow < 0) return fail("not_found", "node_not_found", { tabId, nodeId, detail: { tableId: sourceTable.nodeId } });
  // SAFETY: sourceCell.cell is a validated table cell object; cloning preserves its plain-object shape.
  const replacement = cloneJson(sourceCell.cell) as unknown as Record<string, unknown>;
  const sourceAttrs = isPlainObject(replacement.attrs) ? replacement.attrs : {};
  replacement.type = currentCell.kind;
  replacement.attrs = { ...sourceAttrs, nodeId: currentCell.nodeId };
  rowContent[indexInRow] = replacement as never;
  return validateTarget(next, tabId);
};

export function planDocV2Restore(input: {
  readonly sourceTabs: readonly DocV2RestoreTabSource[];
  readonly currentTabs: readonly DocV2RestoreTabCurrent[];
  readonly selection: DocV2RestoreSelection;
}): DocV2RestorePlanResult {
  const selection = input.selection;
  if (!isPlainObject(selection) || !(DOC_V2_RESTORE_SCOPES as readonly string[]).includes(selection.scope))
    return fail("validation", "invalid_restore_selection");
  if (selection.scope === "document") {
    if (input.sourceTabs.length === 0) return fail("validation", "invalid_restore_selection");
    const tabs: { tabId: string; state: DocV2State }[] = [];
    for (const sourceTab of input.sourceTabs) {
      if (tabState(input.currentTabs, sourceTab.tabId) === null)
        return fail("not_found", "unknown_tab", { tabId: sourceTab.tabId });
      const valid = validateTarget(cloneJson(sourceTab.state), sourceTab.tabId);
      if (!valid.ok) return valid;
      tabs.push({ tabId: sourceTab.tabId, state: valid.state });
    }
    return { ok: true, scope: "document", tabs };
  }
  const tabId = selection.scope === "tab" ? selection.tabId : (selection.tabId ?? "main");
  if (typeof tabId !== "string" || tabId.length === 0) return fail("validation", "tab_id_required");
  const source = tabState(input.sourceTabs, tabId);
  if (source === null) return fail("not_found", "unknown_tab", { tabId });
  const current = tabState(input.currentTabs, tabId);
  if (current === null) return fail("not_found", "unknown_tab", { tabId });
  if (selection.scope === "tab") {
    const valid = validateTarget(cloneJson(source), tabId);
    return valid.ok ? { ok: true, scope: "tab", tabs: [{ tabId, state: valid.state }] } : valid;
  }
  const nodeId = selection.nodeId;
  if (typeof nodeId !== "string" || nodeId.length === 0) return fail("validation", "node_id_required", { tabId });
  const restored =
    selection.scope === "section"
      ? restoreSection(source, current, nodeId, tabId)
      : selection.scope === "block"
        ? restoreBlock(source, current, nodeId, tabId)
        : restoreCell(source, current, nodeId, tabId);
  if (!restored.ok) return restored;
  return { ok: true, scope: selection.scope, tabs: [{ tabId, state: restored.state }] };
}

export const docV2NodeSubtreeIds = (node: unknown): string[] => collectSubtreeNodeIds(node);
