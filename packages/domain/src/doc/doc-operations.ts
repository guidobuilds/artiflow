import {
  DOC_NODE_ID_PATTERN,
  docDigest,
  resolveDocLimits,
  validateDocState,
  type DocLimits,
  type DocState,
  type DocValidationError,
} from "./doc.ts";
import {
  buildAnchorMap,
  diffAnchors,
  migrateAnchorsForMove,
  preserveAnchorsForRestore,
  removeAnchorsForNodes,
  remapAnchorsForMerge,
  remapAnchorsForRange,
  remapAnchorsForSplit,
  assertAnchorIdsUniqueAcrossTabs,
  validateAnchors,
} from "./doc-operations-anchors.ts";
import { verifyGuards } from "./doc-operations-guards.ts";
import { buildLogEntry, documentDigestOf, transactionIdOf } from "./doc-operations-log.ts";
import {
  applyDeleteTableColumn,
  applyDeleteTableRow,
  applyInsertTableColumn,
  applyInsertTableRow,
  applyMergeTableCells,
  applyMoveTableColumn,
  applyMoveTableRow,
  applySplitTableCell,
} from "./doc-operations-table.ts";
import { formatInlineRange, rewriteInlineRange, splitInlineBlock } from "./doc-operations-text.ts";
import { contentOf, isPlainObject, nodeIdOf } from "./doc-nodes.ts";
import {
  OperationFailure,
  arePathsEqual,
  assertNodeId,
  cloneInsertableNode,
  cloneJson,
  collectSubtreeNodeIds,
  fail,
  indexStateNodes,
  isPathPrefix,
  isTextBlockNode,
  locateNode,
  parentReferenceOf,
  pointerForNodeId,
  pointerOf,
  resolveDestination,
  stateNodeIdSet,
  textOfNode,
  type OperationFailureInit,
} from "./doc-operations-tree.ts";
import type {
  DocAnchor,
  DocAnyNode,
  DocCopyBetweenTabsOperation,
  DocCopyNodeOperation,
  DocDeleteNodeOperation,
  DocDeleteTableColumnOperation,
  DocDeleteTableRowOperation,
  DocDocumentAnchorChange,
  DocDocumentApplyResult,
  DocDocumentApplyValue,
  DocDocumentBatchInput,
  DocDocumentOperation,
  DocFormatRangeOperation,
  DocGuard,
  DocInsertNodesOperation,
  DocInsertTableColumnOperation,
  DocInsertTableRowOperation,
  DocInsertableNode,
  DocLogEntry,
  DocMergeNodesOperation,
  DocMergeTableCellsOperation,
  DocMoveBetweenTabsOperation,
  DocMoveNodeOperation,
  DocMoveTableColumnOperation,
  DocMoveTableRowOperation,
  DocOperationChange,
  DocOperationError,
  DocOperationErrorReason,
  DocReplaceNodeOperation,
  DocReplaceRangeOperation,
  DocRestoreStateOperation,
  DocSetAttrsOperation,
  DocSplitNodeOperation,
  DocSplitTableCellOperation,
  DocTabApplyOptions,
  DocTabApplyResult,
  DocTabApplyValue,
  DocTabBatchOperation,
  DocTabOperation,
  DocTabResult,
  DocTabSnapshot,
} from "./doc-operations-types.ts";

export type {
  DocAnchor,
  DocAnchorChange,
  DocAnchorMap,
  DocAnchorTarget,
  DocAnyNode,
  DocCopyBetweenTabsOperation,
  DocCopyNodeOperation,
  DocDeleteNodeOperation,
  DocDeleteTableColumnOperation,
  DocDeleteTableRowOperation,
  DocDestination,
  DocDocumentAnchorChange,
  DocDocumentApplyResult,
  DocDocumentApplyValue,
  DocDocumentBatchInput,
  DocDocumentOperation,
  DocFormatRangeOperation,
  DocGuard,
  DocInsertNodesOperation,
  DocInsertTableColumnOperation,
  DocInsertTableRowOperation,
  DocInsertableNode,
  DocLogEntry,
  DocLogEntryRole,
  DocMergeNodesOperation,
  DocMergeTableCellsOperation,
  DocMoveBetweenTabsOperation,
  DocMoveNodeOperation,
  DocMoveTableColumnOperation,
  DocMoveTableRowOperation,
  DocNodeRef,
  DocOperationChange,
  DocOperationError,
  DocOperationErrorReason,
  DocParentRef,
  DocReplaceNodeOperation,
  DocReplaceRangeOperation,
  DocRestoreStateOperation,
  DocSetAttrsOperation,
  DocSplitNodeOperation,
  DocSplitTableCellOperation,
  DocTabApplyOptions,
  DocTabApplyResult,
  DocTabApplyValue,
  DocTabBatchOperation,
  DocTabOperation,
  DocTabResult,
  DocTabSnapshot,
} from "./doc-operations-types.ts";
export { buildAnchorMap, diffAnchors, removeAnchorsForNodes, validateAnchors } from "./doc-operations-anchors.ts";
export {
  documentDigestOf,
  idempotencyKeyOf,
  makeOperationPayload,
  payloadDigestOf,
  transactionIdOf,
} from "./doc-operations-log.ts";
export { verifyGuards } from "./doc-operations-guards.ts";
export {
  collectSubtreeNodeIds,
  indexStateNodes,
  isTextBlockNode,
  locateNode,
  textOfInlineContent,
  textOfNode,
} from "./doc-operations-tree.ts";
export { docNodeText } from "./doc-operations-tree.ts";

export const DOC_OPERATION_TAB_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

const pointerForOperationFailure = (pointer: string, opIndex: number): string => {
  if (pointer === "") return `/operations/${opIndex}`;
  if (
    pointer.startsWith("/doc") ||
    pointer.startsWith("/anchors") ||
    pointer.startsWith("/tabs") ||
    pointer.startsWith("/operations") ||
    pointer.startsWith("/options") ||
    pointer.startsWith("/artifactId")
  ) {
    return pointer;
  }
  return `/operations/${opIndex}${pointer}`;
};

const operationErrorFromFailure = (
  failure: OperationFailure,
  opIndex: number,
  fallbackTabId?: string,
): DocOperationError => {
  const init = failure.init;
  const tabId = init.tabId ?? fallbackTabId;
  return {
    code: init.code ?? "doc_invalid",
    reason: init.reason,
    opIndex,
    pointer: pointerForOperationFailure(init.pointer, opIndex),
    ...(tabId === undefined ? {} : { tabId }),
    ...(init.nodeId === undefined ? {} : { nodeId: init.nodeId }),
    ...(init.expected === undefined ? {} : { expected: init.expected }),
    ...(init.detail === undefined ? {} : { detail: init.detail }),
    ...(init.validation === undefined ? {} : { validation: init.validation }),
    ...(init.currentSeq === undefined ? {} : { currentSeq: init.currentSeq }),
    ...(init.currentSourceSeq === undefined ? {} : { currentSourceSeq: init.currentSourceSeq }),
    ...(init.currentTargetSeq === undefined ? {} : { currentTargetSeq: init.currentTargetSeq }),
  };
};

const errorResult = (
  reason: DocOperationErrorReason,
  pointer: string,
  extra: {
    opIndex?: number;
    tabId?: string;
    nodeId?: string;
    detail?: Record<string, unknown>;
    code?: "doc_invalid" | "unsupported_document_version" | "concurrent_edit";
  } = {},
): { ok: false; error: DocOperationError } => ({
  ok: false,
  error: {
    code: extra.code ?? "doc_invalid",
    reason,
    opIndex: extra.opIndex ?? 0,
    pointer,
    ...(extra.tabId === undefined ? {} : { tabId: extra.tabId }),
    ...(extra.nodeId === undefined ? {} : { nodeId: extra.nodeId }),
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
  },
});

const validationFailureInit = (error: DocValidationError, tabId?: string): OperationFailureInit => ({
  code: error.code === "unsupported_document_version" ? "unsupported_document_version" : "doc_invalid",
  reason: error.reason,
  pointer: error.pointer,
  ...(tabId === undefined ? {} : { tabId }),
  ...(error.nodeId === undefined ? {} : { nodeId: error.nodeId }),
  ...(error.expected === undefined ? {} : { expected: error.expected }),
  ...(error.detail === undefined ? {} : { detail: error.detail }),
  validation: error,
});

const validateWorkingState = (
  state: unknown,
  tabId: string | undefined,
  limits: Partial<DocLimits> | undefined,
): DocState => {
  const validation = validateDocState(state, {
    ...(limits === undefined ? {} : { limits }),
    ...(tabId === undefined ? {} : { tabId }),
  });
  if (!validation.ok) return fail(validationFailureInit(validation.error, tabId));
  return validation.value;
};

type OperationOutcome = {
  anchors: DocAnchor[];
  affectedNodeIds: string[];
  movedNodeIds: string[];
  dropRemovedAnchors: boolean;
  state?: DocState;
};

const uniqueIds = (ids: readonly string[]): string[] => [...new Set(ids)];

const validateCopyIdMap = (
  idMap: unknown,
  sourceIds: readonly string[],
  existingIds: ReadonlySet<string>,
  pointerBase = "/idMap",
): Map<string, string> => {
  if (!isPlainObject(idMap)) {
    return fail({ reason: "invalid_arguments", pointer: pointerBase, expected: "idMap object" });
  }
  const sourceSet = new Set(sourceIds);
  const keys = Object.keys(idMap);
  const missing = sourceIds.filter((id) => !(id in idMap));
  const extra = keys.filter((key) => !sourceSet.has(key));
  if (missing.length > 0 || extra.length > 0) {
    return fail({
      reason: "invalid_arguments",
      pointer: pointerBase,
      detail: { missing, extra },
    });
  }
  const mapped = new Map<string, string>();
  const used = new Set<string>();
  for (const sourceId of sourceIds) {
    const targetId = assertNodeId(idMap[sourceId], pointerOf(pointerBase, sourceId));
    if (used.has(targetId)) {
      return fail({
        reason: "duplicate_node_id",
        pointer: pointerOf(pointerBase, sourceId),
        nodeId: targetId,
        detail: { duplicateIn: "idMap", sourceId },
      });
    }
    used.add(targetId);
    if (existingIds.has(targetId)) {
      return fail({
        reason: "duplicate_node_id",
        pointer: pointerOf(pointerBase, sourceId),
        nodeId: targetId,
        detail: { sourceId, existing: true },
      });
    }
    mapped.set(sourceId, targetId);
  }
  return mapped;
};

const rewriteCopiedNode = <T extends DocAnyNode>(node: T, idMap: ReadonlyMap<string, string>): T => {
  const cloned = cloneJson(node);
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    const record = value as Record<string, unknown>;
    const attrs = record.attrs;
    if (isPlainObject(attrs)) {
      if (typeof attrs.nodeId === "string" && idMap.has(attrs.nodeId)) {
        attrs.nodeId = idMap.get(attrs.nodeId);
        if (record.type === "heading" && attrs.titleLink === true) delete attrs.titleLink;
      }
      if (record.type === "internalRef" && typeof attrs.targetNodeId === "string" && idMap.has(attrs.targetNodeId)) {
        attrs.targetNodeId = idMap.get(attrs.targetNodeId);
      }
    }
    if (Array.isArray(record.content)) {
      for (const child of record.content) visit(child);
    }
  };
  visit(cloned);
  return cloned;
};

const rewriteInternalRefTarget = (state: DocState, oldNodeId: string, newNodeId: string): void => {
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    const record = value as Record<string, unknown>;
    if (record.type === "internalRef" && isPlainObject(record.attrs)) {
      if (record.attrs.targetNodeId === oldNodeId) record.attrs.targetNodeId = newNodeId;
    }
    if (Array.isArray(record.content)) {
      for (const child of record.content) visit(child);
    }
  };
  visit(state.doc);
};

const splitTargetTypes = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "callout",
  "toggle",
  "listItem",
  "bulletList",
  "orderedList",
]);
const mergeTargetTypes = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "callout",
  "toggle",
  "listItem",
  "bulletList",
  "orderedList",
]);

const childProjectionLength = (child: unknown): number =>
  isPlainObject(child) && child.type === "text" && typeof child.text === "string" ? child.text.length : 1;

const inlineOffsetAt = (content: readonly unknown[], index: number): number => {
  let offset = 0;
  for (let childIndex = 0; childIndex < index; childIndex += 1) {
    offset += childProjectionLength(content[childIndex]);
  }
  return offset;
};

const executeTabOperation = (state: DocState, anchors: DocAnchor[], op: DocTabOperation): OperationOutcome => {
  switch (op.op) {
    case "insert_nodes": {
      const insert = op as DocInsertNodesOperation;
      if (!Array.isArray(insert.nodes) || insert.nodes.length === 0) {
        return fail({ reason: "invalid_arguments", pointer: "/nodes", expected: "non-empty array of nodes" });
      }
      const dest = resolveDestination(state, { parent: insert.parent, index: insert.index });
      const content = contentOf(dest.container);
      if (content === null) return fail({ reason: "invalid_arguments", pointer: "/parent" });
      const nodes = insert.nodes.map((node) => cloneInsertableNode(node));
      content.splice(dest.index, 0, ...nodes);
      return {
        anchors,
        affectedNodeIds: nodes.flatMap((node) => collectSubtreeNodeIds(node)),
        movedNodeIds: [],
        dropRemovedAnchors: false,
      };
    }
    case "move_node": {
      const move = op as DocMoveNodeOperation;
      const source = locateNode(state, move.node);
      const dest = resolveDestination(state, move.destination);
      if (isPathPrefix(source.path, dest.containerPath)) {
        return fail({
          reason: "invalid_move",
          pointer: "/destination",
          nodeId: source.nodeId,
          detail: { intoSelfOrDescendant: true },
        });
      }
      if (source.parent === null) {
        return fail({ reason: "invalid_move", pointer: "/node", detail: { root: true } });
      }
      const sourceContent = contentOf(source.parent);
      if (sourceContent === null) {
        return fail({ reason: "invalid_move", pointer: "/node" });
      }
      const sameParent = dest.container === source.parent;
      const sourceParentId = isTextBlockNode(source.parent) ? nodeIdOf(source.parent) : undefined;
      const sourceOffset = sourceParentId === undefined ? 0 : inlineOffsetAt(sourceContent, source.index);
      const movedLength = childProjectionLength(sourceContent[source.index]);
      let insertIndex = dest.index;
      if (sameParent && insertIndex > source.index) insertIndex -= 1;
      let destinationOffset: number | null = null;
      let destinationParentId: string | undefined;
      if (!sameParent) {
        const destContent = contentOf(dest.container);
        if (destContent === null) return fail({ reason: "invalid_move", pointer: "/destination" });
        if (isTextBlockNode(dest.container)) {
          destinationParentId = nodeIdOf(dest.container);
          if (destinationParentId !== undefined) destinationOffset = inlineOffsetAt(destContent, dest.index);
        }
      }
      const [moved] = sourceContent.splice(source.index, 1);
      const movedNode = moved as DocAnyNode;
      if (sameParent) {
        if (sourceParentId !== undefined) destinationOffset = inlineOffsetAt(sourceContent, insertIndex);
        sourceContent.splice(insertIndex, 0, movedNode);
      } else {
        const destContent = contentOf(dest.container);
        if (destContent === null) return fail({ reason: "invalid_move", pointer: "/destination" });
        destContent.splice(dest.index, 0, movedNode);
      }
      let nextAnchors = anchors;
      if (sameParent && sourceParentId !== undefined && destinationOffset !== null) {
        nextAnchors = remapAnchorsForRange(nextAnchors, {
          nodeId: sourceParentId,
          start: sourceOffset,
          end: sourceOffset + movedLength,
          delta: -movedLength,
        });
        nextAnchors = remapAnchorsForRange(nextAnchors, {
          nodeId: sourceParentId,
          start: destinationOffset,
          end: destinationOffset,
          delta: movedLength,
        });
      } else {
        if (sourceParentId !== undefined) {
          nextAnchors = remapAnchorsForRange(nextAnchors, {
            nodeId: sourceParentId,
            start: sourceOffset,
            end: sourceOffset + movedLength,
            delta: -movedLength,
          });
        }
        if (destinationParentId !== undefined && destinationOffset !== null) {
          nextAnchors = remapAnchorsForRange(nextAnchors, {
            nodeId: destinationParentId,
            start: destinationOffset,
            end: destinationOffset,
            delta: movedLength,
          });
        }
      }
      const movedIds = collectSubtreeNodeIds(movedNode);
      return {
        anchors: nextAnchors,
        affectedNodeIds: movedIds,
        movedNodeIds: movedIds,
        dropRemovedAnchors: false,
      };
    }
    case "copy_node": {
      const copy = op as DocCopyNodeOperation;
      const source = locateNode(state, copy.source);
      const sourceIds = collectSubtreeNodeIds(source.node);
      const existing = stateNodeIdSet(state);
      const idMap = validateCopyIdMap(copy.idMap, sourceIds, existing);
      const dest = resolveDestination(state, copy.destination);
      const cloned = rewriteCopiedNode(source.node, idMap);
      const content = contentOf(dest.container);
      if (content === null) return fail({ reason: "invalid_arguments", pointer: "/destination" });
      content.splice(dest.index, 0, cloned);
      const created = collectSubtreeNodeIds(cloned);
      return {
        anchors,
        affectedNodeIds: created,
        movedNodeIds: [],
        dropRemovedAnchors: false,
      };
    }
    case "replace_node": {
      const replace = op as DocReplaceNodeOperation;
      const target = locateNode(state, replace.node);
      const targetId = target.nodeId;
      if (targetId === undefined) return fail({ reason: "invalid_arguments", pointer: "/node" });
      if (!isPlainObject(replace.replacement)) {
        return fail({ reason: "invalid_arguments", pointer: "/replacement", expected: "replacement node" });
      }
      const replacement = cloneInsertableNode(replace.replacement);
      if (nodeIdOf(replacement) !== targetId) {
        return fail({
          reason: "identity_mismatch",
          pointer: "/replacement/attrs/nodeId",
          nodeId: targetId,
          expected: targetId,
        });
      }
      const oldIds = collectSubtreeNodeIds(target.node);
      const newIds = collectSubtreeNodeIds(replacement);
      const preserved = new Set(newIds);
      for (let index = 0; index < anchors.length; index += 1) {
        const anchor = anchors[index] as DocAnchor;
        if (oldIds.includes(anchor.target.nodeId) && !preserved.has(anchor.target.nodeId)) {
          return fail({
            reason: "anchor_unmappable",
            pointer: `/anchors/${index}`,
            nodeId: anchor.target.nodeId,
            detail: { anchorId: anchor.id, removedByReplace: true },
          });
        }
      }
      if (target.parent === null) return fail({ reason: "invalid_arguments", pointer: "/node" });
      const content = contentOf(target.parent);
      if (content === null) return fail({ reason: "invalid_arguments", pointer: "/node" });
      content[target.index] = replacement;
      return {
        anchors,
        affectedNodeIds: uniqueIds([...oldIds, ...newIds]),
        movedNodeIds: [],
        dropRemovedAnchors: false,
      };
    }
    case "restore_state": {
      const restore = op as DocRestoreStateOperation;
      if (!isPlainObject(restore.state)) {
        return fail({ reason: "invalid_arguments", pointer: "/state", expected: "doc state object" });
      }
      const nextState = cloneJson(restore.state);
      const beforeIds = indexStateNodes(state).map((entry) => entry.nodeId);
      const afterIds = indexStateNodes(nextState).map((entry) => entry.nodeId);
      return {
        state: nextState,
        anchors: preserveAnchorsForRestore(anchors, nextState),
        affectedNodeIds: uniqueIds([...beforeIds, ...afterIds]),
        movedNodeIds: [],
        dropRemovedAnchors: false,
      };
    }
    case "delete_node": {
      const remove = op as DocDeleteNodeOperation;
      const target = locateNode(state, remove.node);
      if (target.parent === null) return fail({ reason: "invalid_arguments", pointer: "/node" });
      const content = contentOf(target.parent);
      if (content === null) return fail({ reason: "invalid_arguments", pointer: "/node" });
      let removedOffset = 0;
      for (let index = 0; index < target.index; index += 1) {
        const child = content[index];
        removedOffset +=
          isPlainObject(child) && child.type === "text" && typeof child.text === "string" ? child.text.length : 1;
      }
      const [removed] = content.splice(target.index, 1);
      const removedLength =
        isPlainObject(removed) && removed.type === "text" && typeof removed.text === "string" ? removed.text.length : 1;
      let nextAnchors = anchors;
      const parentNodeId = isTextBlockNode(target.parent) ? nodeIdOf(target.parent) : undefined;
      if (parentNodeId !== undefined) {
        nextAnchors = remapAnchorsForRange(anchors, {
          nodeId: parentNodeId,
          start: removedOffset,
          end: removedOffset + removedLength,
          delta: -removedLength,
        });
      }
      return {
        anchors: nextAnchors,
        affectedNodeIds: collectSubtreeNodeIds(removed),
        movedNodeIds: [],
        dropRemovedAnchors: true,
      };
    }
    case "set_attrs": {
      const update = op as DocSetAttrsOperation;
      const target = locateNode(state, update.node);
      if (target.nodeId === undefined) return fail({ reason: "invalid_arguments", pointer: "/node" });
      if (!isPlainObject(update.attrs)) {
        return fail({ reason: "invalid_arguments", pointer: "/attrs", expected: "attribute object" });
      }
      const attrs = cloneJson(update.attrs);
      if ("nodeId" in attrs && attrs.nodeId !== target.nodeId) {
        return fail({
          reason: "identity_mismatch",
          pointer: "/attrs/nodeId",
          nodeId: target.nodeId,
          expected: target.nodeId,
        });
      }
      attrs.nodeId = target.nodeId;
      const record = target.node as { attrs?: unknown };
      if (!isPlainObject(record.attrs)) return fail({ reason: "invalid_arguments", pointer: "/node" });
      record.attrs = attrs;
      return {
        anchors,
        affectedNodeIds: [target.nodeId],
        movedNodeIds: [],
        dropRemovedAnchors: false,
      };
    }
    case "replace_range": {
      const edit = op as DocReplaceRangeOperation;
      const target = locateNode(state, edit.target);
      if (!isTextBlockNode(target.node) || target.nodeId === undefined) {
        return fail({ reason: "invalid_arguments", pointer: "/target", expected: "paragraph or heading" });
      }
      if (!Array.isArray(edit.content)) {
        return fail({ reason: "invalid_arguments", pointer: "/content", expected: "array of inline nodes" });
      }
      const node = target.node;
      const rewritten = rewriteInlineRange(node.content, edit.start, edit.end, edit.content);
      node.content = rewritten.content;
      const nextAnchors = remapAnchorsForRange(anchors, {
        nodeId: target.nodeId,
        start: edit.start,
        end: edit.end,
        delta: rewritten.delta,
      });
      return {
        anchors: nextAnchors,
        affectedNodeIds: [target.nodeId],
        movedNodeIds: [],
        dropRemovedAnchors: false,
      };
    }
    case "format_range": {
      const edit = op as DocFormatRangeOperation;
      const target = locateNode(state, edit.target);
      if (!isTextBlockNode(target.node) || target.nodeId === undefined) {
        return fail({ reason: "invalid_arguments", pointer: "/target", expected: "paragraph or heading" });
      }
      const node = target.node;
      node.content = formatInlineRange(node.content, edit.start, edit.end, edit.mode, edit.marks);
      return {
        anchors,
        affectedNodeIds: [target.nodeId],
        movedNodeIds: [],
        dropRemovedAnchors: false,
      };
    }
    case "split_node": {
      const split = op as DocSplitNodeOperation;
      const target = locateNode(state, split.target);
      if (!splitTargetTypes.has(target.node.type) || target.nodeId === undefined) {
        return fail({
          reason: "invalid_arguments",
          pointer: "/target",
          expected: "paragraph, heading, blockquote, callout, toggle, listItem or list",
        });
      }
      const newNodeId = assertNodeId(split.newNodeId, "/newNodeId");
      if (!isPlainObject(split.at)) {
        return fail({ reason: "invalid_arguments", pointer: "/at", expected: "split position object" });
      }
      if (target.parent === null) return fail({ reason: "invalid_arguments", pointer: "/target" });
      const parentContent = contentOf(target.parent);
      if (parentContent === null) return fail({ reason: "invalid_arguments", pointer: "/target" });
      const attrs = (target.node as { attrs?: unknown }).attrs;
      if (!isPlainObject(attrs)) return fail({ reason: "invalid_arguments", pointer: "/target" });
      let nextAnchors = anchors;
      const nextAttrs: Record<string, unknown> = { ...cloneJson(attrs), nodeId: newNodeId };
      if (target.node.type === "heading") delete nextAttrs.titleLink;
      const newNode = {
        ...target.node,
        attrs: nextAttrs,
      } as DocAnyNode;
      if (isTextBlockNode(target.node)) {
        const result = splitInlineBlock(target.node, split.at.childIndex, split.at.offset);
        target.node.content = result.left;
        (newNode as { content?: unknown }).content = result.right;
        nextAnchors = remapAnchorsForSplit(anchors, {
          nodeId: target.nodeId,
          newNodeId,
          splitOffset: result.splitOffset,
        });
      } else {
        if (split.at.offset !== undefined) {
          return fail({
            reason: "invalid_arguments",
            pointer: "/at/offset",
            expected: "no offset for container split",
          });
        }
        const content = contentOf(target.node);
        if (content === null) return fail({ reason: "invalid_arguments", pointer: "/target" });
        if (
          !Number.isSafeInteger(split.at.childIndex) ||
          split.at.childIndex < 0 ||
          split.at.childIndex > content.length
        ) {
          return fail({
            reason: "position_out_of_bounds",
            pointer: "/at/childIndex",
            detail: { childIndex: split.at.childIndex, length: content.length },
          });
        }
        const left = content.slice(0, split.at.childIndex);
        const right = content.slice(split.at.childIndex);
        (target.node as { content: unknown[] }).content = left;
        (newNode as { content: unknown[] }).content = right;
      }
      parentContent.splice(target.index + 1, 0, newNode);
      return {
        anchors: nextAnchors,
        affectedNodeIds: [target.nodeId, newNodeId],
        movedNodeIds: [],
        dropRemovedAnchors: false,
      };
    }
    case "merge_nodes": {
      const merge = op as DocMergeNodesOperation;
      const target = locateNode(state, merge.target);
      if (!mergeTargetTypes.has(target.node.type) || target.nodeId === undefined) {
        return fail({
          reason: "invalid_arguments",
          pointer: "/target",
          expected: "paragraph, heading, blockquote, callout, toggle, listItem or list",
        });
      }
      if (merge.direction !== "next" && merge.direction !== "previous") {
        return fail({ reason: "invalid_arguments", pointer: "/direction", expected: "next or previous" });
      }
      if (target.parent === null) return fail({ reason: "invalid_arguments", pointer: "/target" });
      const parentContent = contentOf(target.parent);
      if (parentContent === null) return fail({ reason: "invalid_arguments", pointer: "/target" });
      const otherIndex = target.index + (merge.direction === "next" ? 1 : -1);
      const otherRaw = parentContent[otherIndex];
      if (otherRaw === undefined || typeof otherRaw !== "object" || otherRaw === null) {
        return fail({
          reason: "invalid_merge",
          pointer: "/direction",
          detail: { otherIndex, available: parentContent.length },
        });
      }
      const other = otherRaw as DocAnyNode;
      const otherId = nodeIdOf(other);
      if (otherId === undefined || other.type !== target.node.type) {
        return fail({
          reason: "invalid_merge",
          pointer: "/direction",
          detail: { targetType: target.node.type, otherType: other.type },
        });
      }
      const targetContent = contentOf(target.node);
      const otherContent = contentOf(other);
      if (targetContent === null || otherContent === null) {
        return fail({ reason: "invalid_merge", pointer: "/target" });
      }
      const textMerge = isTextBlockNode(target.node);
      let merged: unknown[];
      let survivorShift = 0;
      let removedShift = 0;
      if (textMerge) {
        const targetLength = textOfNode(target.node).length;
        const otherLength = textOfNode(other).length;
        if (merge.direction === "next") {
          merged = [...targetContent, ...otherContent];
          survivorShift = 0;
          removedShift = targetLength;
        } else {
          merged = [...otherContent, ...targetContent];
          survivorShift = otherLength;
          removedShift = 0;
        }
      } else if (merge.direction === "next") {
        merged = [...targetContent, ...otherContent];
      } else {
        merged = [...otherContent, ...targetContent];
      }
      (target.node as { content: unknown[] }).content = merged;
      parentContent.splice(otherIndex, 1);
      rewriteInternalRefTarget(state, otherId, target.nodeId);
      const nextAnchors = remapAnchorsForMerge(anchors, {
        survivorId: target.nodeId,
        removedId: otherId,
        survivorShift,
        removedShift,
        textMerge,
      });
      return {
        anchors: nextAnchors,
        affectedNodeIds: [target.nodeId, otherId],
        movedNodeIds: [],
        dropRemovedAnchors: false,
      };
    }
    case "insert_table_row": {
      const outcome = applyInsertTableRow(state, op as DocInsertTableRowOperation);
      return { anchors, ...outcome };
    }
    case "delete_table_row": {
      const outcome = applyDeleteTableRow(state, op as DocDeleteTableRowOperation);
      return { anchors, ...outcome };
    }
    case "move_table_row": {
      const outcome = applyMoveTableRow(state, op as DocMoveTableRowOperation);
      return { anchors, ...outcome };
    }
    case "insert_table_column": {
      const outcome = applyInsertTableColumn(state, op as DocInsertTableColumnOperation);
      return { anchors, ...outcome };
    }
    case "delete_table_column": {
      const outcome = applyDeleteTableColumn(state, op as DocDeleteTableColumnOperation);
      return { anchors, ...outcome };
    }
    case "move_table_column": {
      const outcome = applyMoveTableColumn(state, op as DocMoveTableColumnOperation);
      return { anchors, ...outcome };
    }
    case "merge_table_cells": {
      const outcome = applyMergeTableCells(state, op as DocMergeTableCellsOperation);
      return { anchors, ...outcome };
    }
    case "split_table_cell": {
      const outcome = applySplitTableCell(state, op as DocSplitTableCellOperation);
      return { anchors, ...outcome };
    }
    default:
      return fail({
        reason: "unknown_operation",
        pointer: "",
        expected: "known doc operation",
        detail: { op: (op as { op?: unknown }).op },
      });
  }
};

type RunTabContext = {
  tabId?: string;
  limits?: Partial<DocLimits>;
  reservedNodeIds: ReadonlySet<string>;
};

type RunTabResult =
  | { ok: true; value: { state: DocState; anchors: DocAnchor[]; changes: DocOperationChange[] } }
  | { ok: false; error: DocOperationError };

const runTabOperations = (
  initialState: DocState,
  initialAnchors: DocAnchor[],
  operations: readonly DocTabOperation[],
  context: RunTabContext,
): RunTabResult => {
  let state = initialState;
  let anchors = initialAnchors;
  const changes: DocOperationChange[] = [];
  for (let opIndex = 0; opIndex < operations.length; opIndex += 1) {
    try {
      const raw = operations[opIndex];
      if (!isPlainObject(raw) || typeof raw.op !== "string") {
        return fail({ reason: "unknown_operation", pointer: `/operations/${opIndex}`, expected: "operation object" });
      }
      const op = raw as DocTabOperation;
      verifyGuards(state, (op as { guards?: readonly DocGuard[] }).guards, "/guards");
      const beforeLocations = indexStateNodes(state);
      const beforeIds = new Set(beforeLocations.map((entry) => entry.nodeId));
      const beforeAnchors = anchors;
      const outcome = executeTabOperation(state, anchors, op);
      state = validateWorkingState(outcome.state ?? state, context.tabId, context.limits);
      anchors = outcome.anchors;
      const afterLocations = indexStateNodes(state);
      const afterIds = new Set(afterLocations.map((entry) => entry.nodeId));
      const createdNodeIds = afterLocations
        .filter((entry) => !beforeIds.has(entry.nodeId))
        .map((entry) => entry.nodeId);
      const removedNodeIds = beforeLocations
        .filter((entry) => !afterIds.has(entry.nodeId))
        .map((entry) => entry.nodeId);
      if (outcome.dropRemovedAnchors && removedNodeIds.length > 0) {
        anchors = removeAnchorsForNodes(anchors, new Set(removedNodeIds)).remaining;
      }
      anchors = validateAnchors(anchors, state, {
        ...(context.tabId === undefined ? {} : { tabId: context.tabId }),
        reason: "anchor_unmappable",
        pointerBase: "/anchors",
      });
      for (const nodeId of afterIds) {
        if (context.reservedNodeIds.has(nodeId)) {
          return fail({
            reason: "duplicate_node_id",
            pointer: pointerForNodeId(state, nodeId),
            nodeId,
            detail: { duplicateIn: "document", nodeId },
          });
        }
      }
      const anchorChanges = diffAnchors(beforeAnchors, anchors);
      changes.push({
        op: op.op,
        opIndex,
        ...(context.tabId === undefined ? {} : { tabId: context.tabId }),
        affectedNodeIds: uniqueIds([...outcome.affectedNodeIds, ...createdNodeIds, ...removedNodeIds]),
        createdNodeIds,
        removedNodeIds,
        movedNodeIds: uniqueIds(outcome.movedNodeIds),
        anchorChanges,
      });
    } catch (caught) {
      if (caught instanceof OperationFailure) {
        return { ok: false, error: operationErrorFromFailure(caught, opIndex, context.tabId) };
      }
      throw caught;
    }
  }
  return { ok: true, value: { state, anchors, changes } };
};

const validateApplyOptions = (
  options: DocTabApplyOptions,
): { artifactId?: string; tabId?: string; baseSeq?: number; currentSeq?: number } => {
  if (!isPlainObject(options)) {
    return fail({ reason: "invalid_arguments", pointer: "/options", expected: "options object" });
  }
  const artifactId = options.artifactId;
  if (artifactId !== undefined && (typeof artifactId !== "string" || artifactId.length === 0)) {
    return fail({ reason: "invalid_arguments", pointer: "/options/artifactId", expected: "non-empty string" });
  }
  const tabId = options.tabId;
  if (tabId !== undefined && (typeof tabId !== "string" || !DOC_OPERATION_TAB_ID_PATTERN.test(tabId))) {
    return fail({ reason: "invalid_arguments", pointer: "/options/tabId", expected: "valid tab id" });
  }
  const baseSeq = options.baseSeq;
  if (baseSeq !== undefined && (!Number.isSafeInteger(baseSeq) || baseSeq < 0)) {
    return fail({ reason: "invalid_arguments", pointer: "/options/baseSeq", expected: "non-negative integer" });
  }
  const currentSeq = options.currentSeq;
  if (currentSeq !== undefined && (!Number.isSafeInteger(currentSeq) || currentSeq < 0)) {
    return fail({ reason: "invalid_arguments", pointer: "/options/currentSeq", expected: "non-negative integer" });
  }
  if (options.reservedNodeIds !== undefined) {
    if (
      !Array.isArray(options.reservedNodeIds) ||
      options.reservedNodeIds.some((value) => typeof value !== "string" || !DOC_NODE_ID_PATTERN.test(value))
    ) {
      return fail({
        reason: "invalid_arguments",
        pointer: "/options/reservedNodeIds",
        expected: "array of doc node ids",
      });
    }
  }
  return {
    ...(artifactId === undefined ? {} : { artifactId }),
    ...(tabId === undefined ? {} : { tabId }),
    ...(baseSeq === undefined ? {} : { baseSeq }),
    ...(currentSeq === undefined ? {} : { currentSeq }),
  };
};

export function applyDocOperations(
  stateInput: DocState,
  operations: readonly DocTabOperation[],
  options: DocTabApplyOptions = {},
): DocTabApplyResult {
  try {
    const validatedOptions = validateApplyOptions(options);
    const limits = resolveDocLimits(options.limits);
    if (
      validatedOptions.baseSeq !== undefined &&
      validatedOptions.currentSeq !== undefined &&
      validatedOptions.baseSeq !== validatedOptions.currentSeq
    ) {
      return {
        ok: false,
        error: {
          code: "concurrent_edit",
          reason: "concurrent_edit",
          opIndex: 0,
          pointer: "/options/baseSeq",
          ...(validatedOptions.tabId === undefined ? {} : { tabId: validatedOptions.tabId }),
          currentSeq: validatedOptions.currentSeq,
          detail: { baseSeq: validatedOptions.baseSeq, currentSeq: validatedOptions.currentSeq },
        },
      };
    }
    if (!Array.isArray(operations) || operations.length === 0) {
      return errorResult("empty_operations", "/operations", { opIndex: 0 });
    }
    if (operations.length > limits.maxOpsPerBatch) {
      return errorResult("limit_exceeded", "/operations", {
        opIndex: 0,
        detail: { limit: "maxOpsPerBatch", actual: operations.length, max: limits.maxOpsPerBatch },
      });
    }
    const initialState = validateWorkingState(stateInput, validatedOptions.tabId, options.limits);
    const initialAnchors = validateAnchors(options.anchors ?? [], initialState, {
      ...(validatedOptions.tabId === undefined ? {} : { tabId: validatedOptions.tabId }),
      reason: "invalid_anchor",
      pointerBase: "/anchors",
    });
    const reservedNodeIds = new Set(options.reservedNodeIds ?? []);
    const run = runTabOperations(initialState, initialAnchors, operations, {
      ...(validatedOptions.tabId === undefined ? {} : { tabId: validatedOptions.tabId }),
      ...(options.limits === undefined ? {} : { limits: options.limits }),
      reservedNodeIds,
    });
    if (!run.ok) return run;
    const { state, anchors, changes } = run.value;
    const digest = docDigest(state);
    const anchorChanges = diffAnchors(initialAnchors, anchors);
    let logEntry: DocLogEntry | undefined;
    if (
      validatedOptions.artifactId !== undefined &&
      validatedOptions.tabId !== undefined &&
      validatedOptions.baseSeq !== undefined
    ) {
      const currentSeq = validatedOptions.currentSeq ?? validatedOptions.baseSeq;
      logEntry = buildLogEntry({
        artifactId: validatedOptions.artifactId,
        tabId: validatedOptions.tabId,
        role: "single",
        baseSeq: validatedOptions.baseSeq,
        seq: currentSeq + 1,
        stateDigest: digest,
        ops: operations,
      });
    }
    const value: DocTabApplyValue = {
      state,
      anchors,
      anchorMap: buildAnchorMap(anchors),
      digest,
      changes,
      anchorChanges,
      ...(logEntry === undefined ? {} : { logEntry }),
    };
    return { ok: true, value };
  } catch (caught) {
    if (caught instanceof OperationFailure) {
      return {
        ok: false,
        error: operationErrorFromFailure(caught, 0, isPlainObject(options) ? options.tabId : undefined),
      };
    }
    throw caught;
  }
}

class DocumentOperationFailure extends Error {
  readonly error: DocOperationError;

  constructor(error: DocOperationError) {
    super(error.reason);
    this.error = error;
  }
}

type WorkingTab = {
  tabId: string;
  state: DocState;
  seq: number;
  anchors: DocAnchor[];
};

const workingTabOf = (tabs: WorkingTab[], tabId: string): WorkingTab | undefined =>
  tabs.find((tab) => tab.tabId === tabId);

const assertDocumentsUnique = (tabs: readonly WorkingTab[], opIndex: number): void => {
  const sorted = [...tabs].sort((left, right) => (left.tabId < right.tabId ? -1 : left.tabId > right.tabId ? 1 : 0));
  const seen = new Map<string, { tabId: string; pointer: string }>();
  for (const tab of sorted) {
    for (const entry of indexStateNodes(tab.state)) {
      const previous = seen.get(entry.nodeId);
      if (previous !== undefined) {
        return fail({
          reason: "duplicate_node_id",
          pointer: entry.pointer,
          tabId: tab.tabId,
          nodeId: entry.nodeId,
          detail: {
            firstTabId: previous.tabId,
            secondTabId: tab.tabId,
            firstPointer: previous.pointer,
            opIndex,
          },
        });
      }
      seen.set(entry.nodeId, { tabId: tab.tabId, pointer: entry.pointer });
    }
  }
};

const makeDocumentOperationError = (
  failure: OperationFailure,
  opIndex: number,
  fallbackTabId?: string,
): DocOperationError => operationErrorFromFailure(failure, opIndex, fallbackTabId);

const rewrapTabBatchError = (error: DocOperationError, outerIndex: number, tabId: string): DocOperationError => {
  const innerIndex = error.opIndex;
  const suffix = error.pointer.startsWith(`/operations/${innerIndex}`)
    ? error.pointer.slice(`/operations/${innerIndex}`.length)
    : error.pointer.startsWith("/operations")
      ? error.pointer
      : error.pointer;
  const pointer = error.pointer.startsWith(`/operations/${innerIndex}`)
    ? `/operations/${outerIndex}/operations/${innerIndex}${suffix}`
    : error.pointer;
  return {
    ...error,
    opIndex: outerIndex,
    tabId: error.tabId ?? tabId,
    pointer,
    detail: { ...error.detail, tabOperationIndex: innerIndex },
  };
};

export function applyDocDocumentBatch(input: DocDocumentBatchInput): DocDocumentApplyResult {
  let currentOpIndex = 0;
  try {
    if (!isPlainObject(input)) {
      return errorResult("invalid_arguments", "/options", { opIndex: 0 });
    }
    const artifactId = input.artifactId;
    if (typeof artifactId !== "string" || artifactId.length === 0) {
      return errorResult("invalid_arguments", "/artifactId", { opIndex: 0 });
    }
    const limits = resolveDocLimits(input.limits);
    if (!Array.isArray(input.tabs) || input.tabs.length === 0) {
      return errorResult("invalid_arguments", "/tabs", { opIndex: 0 });
    }
    if (!Array.isArray(input.operations) || input.operations.length === 0) {
      return errorResult("empty_operations", "/operations", { opIndex: 0 });
    }
    if (input.operations.length > limits.maxOpsPerBatch) {
      return errorResult("limit_exceeded", "/operations", {
        opIndex: 0,
        detail: { limit: "maxOpsPerBatch", actual: input.operations.length, max: limits.maxOpsPerBatch },
      });
    }
    const workingTabs: WorkingTab[] = [];
    const seenTabIds = new Set<string>();
    for (let tabIndex = 0; tabIndex < input.tabs.length; tabIndex += 1) {
      const snapshot = input.tabs[tabIndex] as DocTabSnapshot;
      if (!isPlainObject(snapshot)) {
        return fail({
          reason: "invalid_arguments",
          pointer: `/tabs/${tabIndex}`,
          expected: "tab snapshot object",
        });
      }
      const tabId = snapshot.tabId;
      if (typeof tabId !== "string" || !DOC_OPERATION_TAB_ID_PATTERN.test(tabId)) {
        return fail({
          reason: "invalid_arguments",
          pointer: `/tabs/${tabIndex}/tabId`,
          expected: "valid tab id",
        });
      }
      if (seenTabIds.has(tabId)) {
        return fail({
          reason: "invalid_arguments",
          pointer: `/tabs/${tabIndex}/tabId`,
          detail: { duplicateTabId: tabId },
        });
      }
      seenTabIds.add(tabId);
      const seq = snapshot.seq;
      if (!Number.isSafeInteger(seq) || seq < 0) {
        return fail({
          reason: "invalid_arguments",
          pointer: `/tabs/${tabIndex}/seq`,
          expected: "non-negative integer",
        });
      }
      const validation = validateDocState(snapshot.state, {
        ...(input.limits === undefined ? {} : { limits: input.limits }),
        tabId,
      });
      if (!validation.ok) {
        return fail({
          ...validationFailureInit(validation.error, tabId),
          pointer: `/tabs/${tabIndex}/state${validation.error.pointer}`,
        });
      }
      const anchors = validateAnchors(snapshot.anchors ?? [], validation.value, {
        tabId,
        reason: "invalid_anchor",
        pointerBase: `/tabs/${tabIndex}/anchors`,
      });
      workingTabs.push({ tabId, state: validation.value, seq, anchors });
    }
    assertAnchorIdsUniqueAcrossTabs(workingTabs);

    const logs: DocLogEntry[] = [];
    const changes: DocOperationChange[] = [];
    const anchorChanges: DocDocumentAnchorChange[] = [];
    const affectedTabIds = new Set<string>();

    for (let opIndex = 0; opIndex < input.operations.length; opIndex += 1) {
      currentOpIndex = opIndex;
      const rawOp = input.operations[opIndex];
      if (!isPlainObject(rawOp) || typeof rawOp.kind !== "string") {
        return fail({ reason: "unknown_operation", pointer: `/operations/${opIndex}` });
      }
      const op = rawOp as DocDocumentOperation;
      if (op.kind === "tab_batch") {
        const batch = op as DocTabBatchOperation;
        const tabId = batch.tabId;
        if (typeof tabId !== "string" || !DOC_OPERATION_TAB_ID_PATTERN.test(tabId)) {
          return fail({ reason: "invalid_arguments", pointer: `/operations/${opIndex}/tabId` });
        }
        const tab = workingTabOf(workingTabs, tabId);
        if (tab === undefined) {
          return fail({
            reason: "unknown_tab",
            pointer: `/operations/${opIndex}/tabId`,
            tabId,
            detail: { tabId },
          });
        }
        if (!Number.isSafeInteger(batch.baseSeq) || batch.baseSeq < 0) {
          return fail({ reason: "invalid_arguments", pointer: `/operations/${opIndex}/baseSeq` });
        }
        if (batch.baseSeq !== tab.seq) {
          return fail({
            code: "concurrent_edit",
            reason: "concurrent_edit",
            pointer: `/operations/${opIndex}/baseSeq`,
            tabId,
            currentSeq: tab.seq,
            detail: { tabId, baseSeq: batch.baseSeq, currentSeq: tab.seq },
          });
        }
        if (!Array.isArray(batch.operations) || batch.operations.length === 0) {
          return fail({
            reason: "empty_operations",
            pointer: `/operations/${opIndex}/operations`,
            tabId,
          });
        }
        if (batch.operations.length > limits.maxOpsPerBatch) {
          return fail({
            reason: "limit_exceeded",
            pointer: `/operations/${opIndex}/operations`,
            tabId,
            detail: {
              limit: "maxOpsPerBatch",
              actual: batch.operations.length,
              max: limits.maxOpsPerBatch,
            },
          });
        }
        const beforeAnchors = tab.anchors;
        const run = runTabOperations(tab.state, tab.anchors, batch.operations, {
          tabId,
          ...(input.limits === undefined ? {} : { limits: input.limits }),
          reservedNodeIds: new Set(),
        });
        if (!run.ok) throw new DocumentOperationFailure(rewrapTabBatchError(run.error, opIndex, tabId));
        tab.state = run.value.state;
        tab.anchors = run.value.anchors;
        tab.seq += 1;
        affectedTabIds.add(tabId);
        assertDocumentsUnique(workingTabs, opIndex);
        assertAnchorIdsUniqueAcrossTabs(workingTabs);
        const digest = docDigest(tab.state);
        logs.push(
          buildLogEntry({
            artifactId,
            tabId,
            role: "single",
            baseSeq: batch.baseSeq,
            seq: tab.seq,
            stateDigest: digest,
            ops: batch.operations,
          }),
        );
        for (const change of run.value.changes) {
          changes.push({ ...change, opIndex, tabId, role: "single" });
        }
        const tabAnchorChange = diffAnchors(beforeAnchors, tab.anchors);
        anchorChanges.push({ ...tabAnchorChange, operationIndex: opIndex, tabId, role: "single" });
        continue;
      }

      if (op.kind === "move_between_tabs") {
        const move = op as DocMoveBetweenTabsOperation;
        if (!isPlainObject(move.source) || !isPlainObject(move.target)) {
          return fail({ reason: "invalid_arguments", pointer: `/operations/${opIndex}` });
        }
        const sourceTab = workingTabOf(workingTabs, move.source.tabId);
        const targetTab = workingTabOf(workingTabs, move.target.tabId);
        if (sourceTab === undefined) {
          return fail({
            reason: "unknown_tab",
            pointer: `/operations/${opIndex}/source/tabId`,
            tabId: move.source.tabId,
            detail: { tabId: move.source.tabId, role: "source" },
          });
        }
        if (targetTab === undefined) {
          return fail({
            reason: "unknown_tab",
            pointer: `/operations/${opIndex}/target/tabId`,
            tabId: move.target.tabId,
            detail: { tabId: move.target.tabId, role: "target" },
          });
        }
        if (sourceTab.tabId === targetTab.tabId) {
          return fail({
            reason: "invalid_move",
            pointer: `/operations/${opIndex}/target/tabId`,
            tabId: targetTab.tabId,
            detail: { sameTab: true },
          });
        }
        if (!Number.isSafeInteger(move.source.baseSeq) || move.source.baseSeq < 0) {
          return fail({ reason: "invalid_arguments", pointer: `/operations/${opIndex}/source/baseSeq` });
        }
        if (!Number.isSafeInteger(move.target.baseSeq) || move.target.baseSeq < 0) {
          return fail({ reason: "invalid_arguments", pointer: `/operations/${opIndex}/target/baseSeq` });
        }
        if (move.source.baseSeq !== sourceTab.seq || move.target.baseSeq !== targetTab.seq) {
          return fail({
            code: "concurrent_edit",
            reason: "concurrent_edit",
            pointer: `/operations/${opIndex}/source/baseSeq`,
            tabId: sourceTab.tabId,
            currentSeq: sourceTab.seq,
            currentSourceSeq: sourceTab.seq,
            currentTargetSeq: targetTab.seq,
            detail: {
              sourceTabId: sourceTab.tabId,
              targetTabId: targetTab.tabId,
              sourceBaseSeq: move.source.baseSeq,
              targetBaseSeq: move.target.baseSeq,
              currentSourceSeq: sourceTab.seq,
              currentTargetSeq: targetTab.seq,
            },
          });
        }
        verifyGuards(sourceTab.state, move.source.guards, "/source/guards");
        verifyGuards(targetTab.state, move.target.guards, "/target/guards");
        if (!Array.isArray(move.nodes) || move.nodes.length === 0) {
          return fail({ reason: "invalid_arguments", pointer: `/operations/${opIndex}/nodes` });
        }
        const locatedNodes = move.nodes.map((ref) => locateNode(sourceTab.state, ref));
        for (const located of locatedNodes) {
          if (located.nodeId === undefined) {
            return fail({
              reason: "invalid_arguments",
              pointer: `/operations/${opIndex}/nodes`,
              detail: { nodeWithoutId: true, type: located.node.type },
            });
          }
        }
        const first = locatedNodes[0];
        if (first === undefined) return fail({ reason: "invalid_arguments", pointer: `/operations/${opIndex}/nodes` });
        for (const located of locatedNodes) {
          if (located.parent !== first.parent || !arePathsEqual(located.path.slice(0, -1), first.path.slice(0, -1))) {
            return fail({
              reason: "invalid_move",
              pointer: `/operations/${opIndex}/nodes`,
              detail: { requireSiblings: true },
            });
          }
        }
        const sortedLocations = [...locatedNodes].sort((left, right) => left.index - right.index);
        const movedNodeIds = sortedLocations.map((located) => located.nodeId as string);
        if (new Set(movedNodeIds).size !== movedNodeIds.length) {
          return fail({
            reason: "invalid_arguments",
            pointer: `/operations/${opIndex}/nodes`,
            detail: { duplicateNode: true },
          });
        }
        if (first.parent === null) {
          return fail({ reason: "invalid_move", pointer: `/operations/${opIndex}/nodes` });
        }
        const sourceContent = contentOf(first.parent);
        if (sourceContent === null) {
          return fail({ reason: "invalid_move", pointer: `/operations/${opIndex}/nodes` });
        }
        const sourceBeforeIds = new Set(indexStateNodes(sourceTab.state).map((entry) => entry.nodeId));
        const sourceBeforeAnchors = sourceTab.anchors;
        const targetBeforeIds = new Set(indexStateNodes(targetTab.state).map((entry) => entry.nodeId));
        const targetBeforeAnchors = targetTab.anchors;
        const movedNodes = sortedLocations.map((located) => cloneJson(located.node) as DocInsertableNode);
        const movedSet = new Set<string>();
        for (const node of movedNodes) {
          for (const id of collectSubtreeNodeIds(node)) movedSet.add(id);
        }
        const destination = resolveDestination(targetTab.state, move.target.destination);
        const targetParentRef = parentReferenceOf(targetTab.state, destination.containerPath);
        const descending = [...sortedLocations].sort((left, right) => right.index - left.index);
        for (const located of descending) sourceContent.splice(located.index, 1);
        const migrated = migrateAnchorsForMove(sourceTab.anchors, targetTab.anchors, movedSet, targetTab.tabId);
        const targetContent = contentOf(destination.container);
        if (targetContent === null) {
          return fail({ reason: "invalid_move", pointer: `/operations/${opIndex}/target/destination` });
        }
        targetContent.splice(destination.index, 0, ...movedNodes);
        const sourceState = validateWorkingState(sourceTab.state, sourceTab.tabId, input.limits);
        const targetState = validateWorkingState(targetTab.state, targetTab.tabId, input.limits);
        const sourceAnchors = validateAnchors(migrated.source, sourceState, {
          tabId: sourceTab.tabId,
          reason: "anchor_unmappable",
          pointerBase: "/anchors",
        });
        const targetAnchors = validateAnchors(migrated.target, targetState, {
          tabId: targetTab.tabId,
          reason: "anchor_unmappable",
          pointerBase: "/anchors",
        });
        sourceTab.state = sourceState;
        sourceTab.anchors = sourceAnchors;
        sourceTab.seq += 1;
        targetTab.state = targetState;
        targetTab.anchors = targetAnchors;
        targetTab.seq += 1;
        affectedTabIds.add(sourceTab.tabId);
        affectedTabIds.add(targetTab.tabId);
        assertDocumentsUnique(workingTabs, opIndex);
        assertAnchorIdsUniqueAcrossTabs(workingTabs);
        const sourceOps: DocTabOperation[] = descending.map((located) => ({
          op: "delete_node" as const,
          node: { nodeId: located.nodeId as string },
        }));
        const targetInsert: DocTabOperation = {
          op: "insert_nodes",
          parent: targetParentRef,
          index: destination.index,
          nodes: cloneJson(movedNodes) as DocInsertableNode[],
        };
        const transactionId = transactionIdOf({
          artifactId,
          intervention: {
            kind: "move_between_tabs",
            source: { tabId: sourceTab.tabId, baseSeq: move.source.baseSeq },
            target: { tabId: targetTab.tabId, baseSeq: move.target.baseSeq },
            nodeIds: movedNodeIds,
            destination: move.target.destination,
          },
        });
        logs.push(
          buildLogEntry({
            artifactId,
            tabId: sourceTab.tabId,
            role: "source",
            baseSeq: move.source.baseSeq,
            seq: sourceTab.seq,
            stateDigest: docDigest(sourceTab.state),
            ops: sourceOps,
            transactionId,
          }),
          buildLogEntry({
            artifactId,
            tabId: targetTab.tabId,
            role: "target",
            baseSeq: move.target.baseSeq,
            seq: targetTab.seq,
            stateDigest: docDigest(targetTab.state),
            ops: [targetInsert],
            transactionId,
          }),
        );
        const sourceAfterIds = new Set(indexStateNodes(sourceTab.state).map((entry) => entry.nodeId));
        const targetAfterIds = new Set(indexStateNodes(targetTab.state).map((entry) => entry.nodeId));
        const sourceRemoved = [...sourceBeforeIds].filter((id) => !sourceAfterIds.has(id));
        const targetCreated = [...targetAfterIds].filter((id) => !targetBeforeIds.has(id));
        const sourceAnchorChange = diffAnchors(sourceBeforeAnchors, sourceTab.anchors);
        const targetAnchorChange = diffAnchors(targetBeforeAnchors, targetTab.anchors);
        changes.push(
          {
            op: "move_between_tabs",
            opIndex,
            tabId: sourceTab.tabId,
            role: "source",
            affectedNodeIds: uniqueIds(sourceRemoved),
            createdNodeIds: [],
            removedNodeIds: sourceRemoved,
            movedNodeIds: [],
            anchorChanges: sourceAnchorChange,
          },
          {
            op: "move_between_tabs",
            opIndex,
            tabId: targetTab.tabId,
            role: "target",
            affectedNodeIds: uniqueIds(targetCreated),
            createdNodeIds: targetCreated,
            removedNodeIds: [],
            movedNodeIds: [],
            anchorChanges: targetAnchorChange,
          },
        );
        anchorChanges.push(
          { ...sourceAnchorChange, operationIndex: opIndex, tabId: sourceTab.tabId, role: "source" },
          { ...targetAnchorChange, operationIndex: opIndex, tabId: targetTab.tabId, role: "target" },
        );
        continue;
      }

      if (op.kind === "copy_between_tabs") {
        const copy = op as DocCopyBetweenTabsOperation;
        if (!isPlainObject(copy.source) || !isPlainObject(copy.target)) {
          return fail({ reason: "invalid_arguments", pointer: `/operations/${opIndex}` });
        }
        const sourceTab = workingTabOf(workingTabs, copy.source.tabId);
        const targetTab = workingTabOf(workingTabs, copy.target.tabId);
        if (sourceTab === undefined) {
          return fail({
            reason: "unknown_tab",
            pointer: `/operations/${opIndex}/source/tabId`,
            tabId: copy.source.tabId,
          });
        }
        if (targetTab === undefined) {
          return fail({
            reason: "unknown_tab",
            pointer: `/operations/${opIndex}/target/tabId`,
            tabId: copy.target.tabId,
          });
        }
        if (sourceTab.tabId === targetTab.tabId) {
          return fail({
            reason: "invalid_move",
            pointer: `/operations/${opIndex}/target/tabId`,
            tabId: targetTab.tabId,
            detail: { sameTab: true },
          });
        }
        if (
          !Number.isSafeInteger(copy.source.baseSeq) ||
          copy.source.baseSeq < 0 ||
          !Number.isSafeInteger(copy.target.baseSeq) ||
          copy.target.baseSeq < 0
        ) {
          return fail({ reason: "invalid_arguments", pointer: `/operations/${opIndex}/source/baseSeq` });
        }
        if (copy.source.baseSeq !== sourceTab.seq || copy.target.baseSeq !== targetTab.seq) {
          return fail({
            code: "concurrent_edit",
            reason: "concurrent_edit",
            pointer: `/operations/${opIndex}/source/baseSeq`,
            tabId: sourceTab.tabId,
            currentSeq: sourceTab.seq,
            currentSourceSeq: sourceTab.seq,
            currentTargetSeq: targetTab.seq,
            detail: {
              sourceTabId: sourceTab.tabId,
              targetTabId: targetTab.tabId,
              sourceBaseSeq: copy.source.baseSeq,
              targetBaseSeq: copy.target.baseSeq,
              currentSourceSeq: sourceTab.seq,
              currentTargetSeq: targetTab.seq,
            },
          });
        }
        verifyGuards(sourceTab.state, copy.source.guards, "/source/guards");
        verifyGuards(targetTab.state, copy.target.guards, "/target/guards");
        const source = locateNode(sourceTab.state, copy.source.node);
        const sourceIds = collectSubtreeNodeIds(source.node);
        const documentIds = new Set<string>();
        for (const tab of workingTabs) {
          for (const entry of indexStateNodes(tab.state)) documentIds.add(entry.nodeId);
        }
        const idMap = validateCopyIdMap(copy.idMap, sourceIds, documentIds, `/operations/${opIndex}/idMap`);
        const targetBeforeIds = new Set(indexStateNodes(targetTab.state).map((entry) => entry.nodeId));
        const targetBeforeAnchors = targetTab.anchors;
        const destination = resolveDestination(targetTab.state, copy.target.destination);
        const targetParentRef = parentReferenceOf(targetTab.state, destination.containerPath);
        const copied = rewriteCopiedNode(source.node, idMap);
        const targetContent = contentOf(destination.container);
        if (targetContent === null) {
          return fail({ reason: "invalid_move", pointer: `/operations/${opIndex}/target/destination` });
        }
        targetContent.splice(destination.index, 0, copied);
        const targetState = validateWorkingState(targetTab.state, targetTab.tabId, input.limits);
        const targetAnchors = validateAnchors(targetTab.anchors, targetState, {
          tabId: targetTab.tabId,
          reason: "anchor_unmappable",
          pointerBase: "/anchors",
        });
        targetTab.state = targetState;
        targetTab.anchors = targetAnchors;
        targetTab.seq += 1;
        affectedTabIds.add(targetTab.tabId);
        assertDocumentsUnique(workingTabs, opIndex);
        assertAnchorIdsUniqueAcrossTabs(workingTabs);
        const insertOp: DocTabOperation = {
          op: "insert_nodes",
          parent: targetParentRef,
          index: destination.index,
          nodes: cloneJson([copied]) as DocInsertableNode[],
        };
        const transactionId = transactionIdOf({
          artifactId,
          intervention: {
            kind: "copy_between_tabs",
            source: { tabId: sourceTab.tabId, baseSeq: copy.source.baseSeq },
            target: { tabId: targetTab.tabId, baseSeq: copy.target.baseSeq },
            idMap: copy.idMap,
            destination: copy.target.destination,
          },
        });
        logs.push(
          buildLogEntry({
            artifactId,
            tabId: targetTab.tabId,
            role: "target",
            baseSeq: copy.target.baseSeq,
            seq: targetTab.seq,
            stateDigest: docDigest(targetTab.state),
            ops: [insertOp],
            transactionId,
          }),
        );
        const targetAfterIds = new Set(indexStateNodes(targetTab.state).map((entry) => entry.nodeId));
        const targetCreated = [...targetAfterIds].filter((id) => !targetBeforeIds.has(id));
        const targetAnchorChange = diffAnchors(targetBeforeAnchors, targetTab.anchors);
        changes.push({
          op: "copy_between_tabs",
          opIndex,
          tabId: targetTab.tabId,
          role: "target",
          affectedNodeIds: uniqueIds(targetCreated),
          createdNodeIds: targetCreated,
          removedNodeIds: [],
          movedNodeIds: [],
          anchorChanges: targetAnchorChange,
        });
        anchorChanges.push({
          ...targetAnchorChange,
          operationIndex: opIndex,
          tabId: targetTab.tabId,
          role: "target",
        });
        continue;
      }

      return fail({
        reason: "unknown_operation",
        pointer: `/operations/${opIndex}/kind`,
        expected: "tab_batch, move_between_tabs or copy_between_tabs",
      });
    }

    assertDocumentsUnique(workingTabs, currentOpIndex);
    assertAnchorIdsUniqueAcrossTabs(workingTabs);
    const tabResults: DocTabResult[] = [...workingTabs]
      .sort((left, right) => (left.tabId < right.tabId ? -1 : left.tabId > right.tabId ? 1 : 0))
      .map((tab) => ({
        tabId: tab.tabId,
        state: tab.state,
        seq: tab.seq,
        anchors: tab.anchors,
        anchorMap: buildAnchorMap(tab.anchors),
        digest: docDigest(tab.state),
      }));
    const transactionIds = [...new Set(logs.map((entry) => entry.transactionId))];
    const value: DocDocumentApplyValue = {
      artifactId,
      tabs: tabResults,
      affectedTabIds: [...affectedTabIds].sort(),
      logs,
      changes,
      anchorChanges,
      transactionIds,
      documentDigest: documentDigestOf(tabResults.map((tab) => ({ tabId: tab.tabId, digest: tab.digest }))),
    };
    return { ok: true, value };
  } catch (caught) {
    if (caught instanceof DocumentOperationFailure) {
      return { ok: false, error: caught.error };
    }
    if (caught instanceof OperationFailure) {
      return { ok: false, error: makeDocumentOperationError(caught, currentOpIndex) };
    }
    throw caught;
  }
}
