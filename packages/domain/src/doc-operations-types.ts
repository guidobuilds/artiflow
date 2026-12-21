import type {
  DocBlockNode,
  DocColumn,
  DocDocument,
  DocErrorReason,
  DocHeadingNode,
  DocInlineNode,
  DocListItemNode,
  DocLimits,
  DocMark,
  DocParagraphNode,
  DocState,
  DocSubtreeGuard,
  DocTableCellNode,
  DocTableHeaderNode,
  DocTableRowNode,
  DocValidationError,
} from "./doc.ts";

export type DocNodeRef = { readonly nodeId: string } | { readonly path: readonly number[] };

export type DocParentRef = "doc" | DocNodeRef;

export type DocDestination =
  | { readonly parent: DocParentRef; readonly index: number }
  | { readonly before: DocNodeRef }
  | { readonly after: DocNodeRef };

export type DocInsertableNode =
  DocBlockNode | DocInlineNode | DocListItemNode | DocTableRowNode | DocTableCellNode | DocTableHeaderNode;

export type DocAnyNode = DocDocument | DocInsertableNode;

export type DocIdGuard = { readonly kind: "id"; readonly guard: DocSubtreeGuard };

export type DocPositionGuard = {
  readonly kind: "position";
  readonly path: readonly number[];
  readonly nodeId: string;
  readonly guard?: DocSubtreeGuard;
};

export type DocGuard = DocIdGuard | DocPositionGuard;

export type DocAnchorTarget =
  | { readonly kind: "node"; readonly nodeId: string }
  | { readonly kind: "text"; readonly nodeId: string; readonly start: number; readonly end: number };

export type DocAnchor = {
  readonly id: string;
  readonly type: "comment" | "suggestion";
  readonly tabId: string;
  readonly target: DocAnchorTarget;
  readonly resolved?: boolean;
};

export type DocAnchorMap = Record<string, string[]>;

export type DocAnchorChange = {
  added: DocAnchor[];
  updated: { id: string; before: DocAnchor; after: DocAnchor }[];
  removed: DocAnchor[];
};

export type DocOperationChange = {
  op: string;
  opIndex: number;
  tabId?: string;
  role?: DocLogEntryRole;
  affectedNodeIds: string[];
  createdNodeIds: string[];
  removedNodeIds: string[];
  movedNodeIds: string[];
  anchorChanges: DocAnchorChange;
};

export type DocOperationErrorReason =
  | DocErrorReason
  | "empty_operations"
  | "unknown_operation"
  | "invalid_arguments"
  | "unknown_tab"
  | "invalid_move"
  | "invalid_merge"
  | "invalid_range"
  | "range_hits_object"
  | "invalid_unicode_split"
  | "identity_mismatch"
  | "position_out_of_bounds"
  | "invalid_anchor"
  | "anchor_unmappable"
  | "duplicate_anchor_id"
  | "concurrent_edit"
  | "invalid_operation";

export type DocOperationError = {
  code: "doc_invalid" | "unsupported_document_version" | "concurrent_edit";
  reason: DocOperationErrorReason;
  opIndex: number;
  pointer: string;
  tabId?: string;
  nodeId?: string;
  expected?: string;
  detail?: Record<string, unknown>;
  validation?: DocValidationError;
  currentSeq?: number;
  currentSourceSeq?: number;
  currentTargetSeq?: number;
};

export type DocInsertNodesOperation = {
  readonly op: "insert_nodes";
  readonly parent: DocParentRef;
  readonly index: number;
  readonly nodes: readonly DocInsertableNode[];
  readonly guards?: readonly DocGuard[];
};

export type DocMoveNodeOperation = {
  readonly op: "move_node";
  readonly node: DocNodeRef;
  readonly destination: DocDestination;
  readonly guards?: readonly DocGuard[];
};

export type DocCopyNodeOperation = {
  readonly op: "copy_node";
  readonly source: DocNodeRef;
  readonly destination: DocDestination;
  readonly idMap: Readonly<Record<string, string>>;
  readonly guards?: readonly DocGuard[];
};

export type DocReplaceNodeOperation = {
  readonly op: "replace_node";
  readonly node: DocNodeRef;
  readonly replacement: DocInsertableNode;
  readonly guards?: readonly DocGuard[];
};

export type DocDeleteNodeOperation = {
  readonly op: "delete_node";
  readonly node: DocNodeRef;
  readonly guards?: readonly DocGuard[];
};

export type DocSetAttrsOperation = {
  readonly op: "set_attrs";
  readonly node: DocNodeRef;
  readonly attrs: Record<string, unknown>;
  readonly guards?: readonly DocGuard[];
};

export type DocReplaceRangeOperation = {
  readonly op: "replace_range";
  readonly target: DocNodeRef;
  readonly start: number;
  readonly end: number;
  readonly content: readonly DocInlineNode[];
  readonly guards?: readonly DocGuard[];
};

export type DocFormatRangeOperation = {
  readonly op: "format_range";
  readonly target: DocNodeRef;
  readonly start: number;
  readonly end: number;
  readonly mode: "set" | "add" | "remove";
  readonly marks: readonly DocMark[];
  readonly guards?: readonly DocGuard[];
};

export type DocSplitNodeOperation = {
  readonly op: "split_node";
  readonly target: DocNodeRef;
  readonly at: { readonly childIndex: number; readonly offset?: number };
  readonly newNodeId: string;
  readonly guards?: readonly DocGuard[];
};

export type DocMergeNodesOperation = {
  readonly op: "merge_nodes";
  readonly target: DocNodeRef;
  readonly direction: "next" | "previous";
  readonly guards?: readonly DocGuard[];
};

export type DocInsertTableRowOperation = {
  readonly op: "insert_table_row";
  readonly table: DocNodeRef;
  readonly index: number;
  readonly row: DocTableRowNode;
  readonly guards?: readonly DocGuard[];
};

export type DocDeleteTableRowOperation = {
  readonly op: "delete_table_row";
  readonly table: DocNodeRef;
  readonly row: DocNodeRef;
  readonly guards?: readonly DocGuard[];
};

export type DocMoveTableRowOperation = {
  readonly op: "move_table_row";
  readonly table: DocNodeRef;
  readonly row: DocNodeRef;
  readonly toIndex: number;
  readonly guards?: readonly DocGuard[];
};

export type DocInsertTableColumnOperation = {
  readonly op: "insert_table_column";
  readonly table: DocNodeRef;
  readonly index: number;
  readonly column: DocColumn;
  readonly cells: readonly (DocTableHeaderNode | DocTableCellNode)[];
  readonly guards?: readonly DocGuard[];
};

export type DocDeleteTableColumnOperation = {
  readonly op: "delete_table_column";
  readonly table: DocNodeRef;
  readonly columnIndex: number;
  readonly guards?: readonly DocGuard[];
};

export type DocMoveTableColumnOperation = {
  readonly op: "move_table_column";
  readonly table: DocNodeRef;
  readonly columnIndex: number;
  readonly toIndex: number;
  readonly guards?: readonly DocGuard[];
};

export type DocMergeTableCellsOperation = {
  readonly op: "merge_table_cells";
  readonly table: DocNodeRef;
  readonly range: {
    readonly startRowIndex: number;
    readonly startColumnIndex: number;
    readonly endRowIndex: number;
    readonly endColumnIndex: number;
  };
  readonly guards?: readonly DocGuard[];
};

export type DocSplitTableCellOperation = {
  readonly op: "split_table_cell";
  readonly table: DocNodeRef;
  readonly cell: DocNodeRef;
  readonly newCells: readonly {
    readonly rowIndex: number;
    readonly columnIndex: number;
    readonly cell: DocTableCellNode;
  }[];
  readonly guards?: readonly DocGuard[];
};

export type DocRestoreStateOperation = {
  readonly op: "restore_state";
  readonly state: DocState;
  readonly restoredFromVersionId?: string;
  readonly restoreScope?: "document" | "tab" | "section" | "block" | "cell";
  readonly restoreTabId?: string;
  readonly restoreNodeId?: string;
};

export type DocTabOperation =
  | DocRestoreStateOperation
  | DocInsertNodesOperation
  | DocMoveNodeOperation
  | DocCopyNodeOperation
  | DocReplaceNodeOperation
  | DocDeleteNodeOperation
  | DocSetAttrsOperation
  | DocReplaceRangeOperation
  | DocFormatRangeOperation
  | DocSplitNodeOperation
  | DocMergeNodesOperation
  | DocInsertTableRowOperation
  | DocDeleteTableRowOperation
  | DocMoveTableRowOperation
  | DocInsertTableColumnOperation
  | DocDeleteTableColumnOperation
  | DocMoveTableColumnOperation
  | DocMergeTableCellsOperation
  | DocSplitTableCellOperation;

export type DocTextBlockNode = DocParagraphNode | DocHeadingNode;

export type DocOperationLogPayload = {
  opFormat: "doc";
  schemaVersion: 1;
  ops: readonly DocTabOperation[];
};

export type DocLogEntryRole = "single" | "source" | "target";

export type DocLogEntry = {
  artifactId: string;
  tabId: string;
  role: DocLogEntryRole;
  baseSeq: number;
  seq: number;
  payloadDigest: string;
  stateDigest: string;
  idempotencyKey: string;
  transactionId: string;
  payload: DocOperationLogPayload;
};

export type DocTabApplyOptions = {
  tabId?: string;
  artifactId?: string;
  baseSeq?: number;
  currentSeq?: number;
  anchors?: readonly DocAnchor[];
  reservedNodeIds?: readonly string[];
  limits?: Partial<DocLimits>;
};

export type DocTabApplyValue = {
  state: DocState;
  anchors: DocAnchor[];
  anchorMap: DocAnchorMap;
  digest: string;
  changes: DocOperationChange[];
  anchorChanges: DocAnchorChange;
  logEntry?: DocLogEntry;
};

export type DocTabApplyResult = { ok: true; value: DocTabApplyValue } | { ok: false; error: DocOperationError };

export type DocTabSnapshot = {
  tabId: string;
  state: DocState;
  seq: number;
  anchors?: readonly DocAnchor[];
};

export type DocTabBatchOperation = {
  readonly kind: "tab_batch";
  readonly tabId: string;
  readonly baseSeq: number;
  readonly operations: readonly DocTabOperation[];
};

export type DocMoveBetweenTabsOperation = {
  readonly kind: "move_between_tabs";
  readonly source: { readonly tabId: string; readonly baseSeq: number; readonly guards?: readonly DocGuard[] };
  readonly target: {
    readonly tabId: string;
    readonly baseSeq: number;
    readonly destination: DocDestination;
    readonly guards?: readonly DocGuard[];
  };
  readonly nodes: readonly DocNodeRef[];
};

export type DocCopyBetweenTabsOperation = {
  readonly kind: "copy_between_tabs";
  readonly source: {
    readonly tabId: string;
    readonly baseSeq: number;
    readonly node: DocNodeRef;
    readonly guards?: readonly DocGuard[];
  };
  readonly target: {
    readonly tabId: string;
    readonly baseSeq: number;
    readonly destination: DocDestination;
    readonly guards?: readonly DocGuard[];
  };
  readonly idMap: Readonly<Record<string, string>>;
};

export type DocDocumentOperation =
  DocTabBatchOperation | DocMoveBetweenTabsOperation | DocCopyBetweenTabsOperation;

export type DocDocumentBatchInput = {
  artifactId: string;
  tabs: readonly DocTabSnapshot[];
  operations: readonly DocDocumentOperation[];
  limits?: Partial<DocLimits>;
};

export type DocTabResult = {
  tabId: string;
  state: DocState;
  seq: number;
  anchors: DocAnchor[];
  anchorMap: DocAnchorMap;
  digest: string;
};

export type DocDocumentAnchorChange = DocAnchorChange & {
  operationIndex: number;
  tabId: string;
  role?: DocLogEntryRole;
};

export type DocDocumentApplyValue = {
  artifactId: string;
  tabs: DocTabResult[];
  affectedTabIds: string[];
  logs: DocLogEntry[];
  changes: DocOperationChange[];
  anchorChanges: DocDocumentAnchorChange[];
  transactionIds: string[];
  documentDigest: string;
};

export type DocDocumentApplyResult =
  { ok: true; value: DocDocumentApplyValue } | { ok: false; error: DocOperationError };
