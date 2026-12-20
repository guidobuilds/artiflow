import type {
  DocV2BlockNode,
  DocV2Column,
  DocV2Document,
  DocV2ErrorReason,
  DocV2HeadingNode,
  DocV2InlineNode,
  DocV2ListItemNode,
  DocV2Limits,
  DocV2Mark,
  DocV2ParagraphNode,
  DocV2State,
  DocV2SubtreeGuard,
  DocV2TableCellNode,
  DocV2TableHeaderNode,
  DocV2TableRowNode,
  DocV2ValidationError,
} from "./doc-v2.ts";

export type DocV2NodeRef = { readonly nodeId: string } | { readonly path: readonly number[] };

export type DocV2ParentRef = "doc" | DocV2NodeRef;

export type DocV2Destination =
  | { readonly parent: DocV2ParentRef; readonly index: number }
  | { readonly before: DocV2NodeRef }
  | { readonly after: DocV2NodeRef };

export type DocV2InsertableNode =
  DocV2BlockNode | DocV2InlineNode | DocV2ListItemNode | DocV2TableRowNode | DocV2TableCellNode | DocV2TableHeaderNode;

export type DocV2AnyNode = DocV2Document | DocV2InsertableNode;

export type DocV2IdGuard = { readonly kind: "id"; readonly guard: DocV2SubtreeGuard };

export type DocV2PositionGuard = {
  readonly kind: "position";
  readonly path: readonly number[];
  readonly nodeId: string;
  readonly guard?: DocV2SubtreeGuard;
};

export type DocV2Guard = DocV2IdGuard | DocV2PositionGuard;

export type DocV2AnchorTarget =
  | { readonly kind: "node"; readonly nodeId: string }
  | { readonly kind: "text"; readonly nodeId: string; readonly start: number; readonly end: number };

export type DocV2Anchor = {
  readonly id: string;
  readonly type: "comment" | "suggestion";
  readonly tabId: string;
  readonly target: DocV2AnchorTarget;
  readonly resolved?: boolean;
};

export type DocV2AnchorMap = Record<string, string[]>;

export type DocV2AnchorChange = {
  added: DocV2Anchor[];
  updated: { id: string; before: DocV2Anchor; after: DocV2Anchor }[];
  removed: DocV2Anchor[];
};

export type DocV2OperationChange = {
  op: string;
  opIndex: number;
  tabId?: string;
  role?: DocV2LogEntryRole;
  affectedNodeIds: string[];
  createdNodeIds: string[];
  removedNodeIds: string[];
  movedNodeIds: string[];
  anchorChanges: DocV2AnchorChange;
};

export type DocV2OperationErrorReason =
  | DocV2ErrorReason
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

export type DocV2OperationError = {
  code: "doc_invalid" | "unsupported_document_version" | "concurrent_edit";
  reason: DocV2OperationErrorReason;
  opIndex: number;
  pointer: string;
  tabId?: string;
  nodeId?: string;
  expected?: string;
  detail?: Record<string, unknown>;
  validation?: DocV2ValidationError;
  currentSeq?: number;
  currentSourceSeq?: number;
  currentTargetSeq?: number;
};

export type DocV2InsertNodesOperation = {
  readonly op: "insert_nodes";
  readonly parent: DocV2ParentRef;
  readonly index: number;
  readonly nodes: readonly DocV2InsertableNode[];
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2MoveNodeOperation = {
  readonly op: "move_node";
  readonly node: DocV2NodeRef;
  readonly destination: DocV2Destination;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2CopyNodeOperation = {
  readonly op: "copy_node";
  readonly source: DocV2NodeRef;
  readonly destination: DocV2Destination;
  readonly idMap: Readonly<Record<string, string>>;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2ReplaceNodeOperation = {
  readonly op: "replace_node";
  readonly node: DocV2NodeRef;
  readonly replacement: DocV2InsertableNode;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2DeleteNodeOperation = {
  readonly op: "delete_node";
  readonly node: DocV2NodeRef;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2SetAttrsOperation = {
  readonly op: "set_attrs";
  readonly node: DocV2NodeRef;
  readonly attrs: Record<string, unknown>;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2ReplaceRangeOperation = {
  readonly op: "replace_range";
  readonly target: DocV2NodeRef;
  readonly start: number;
  readonly end: number;
  readonly content: readonly DocV2InlineNode[];
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2FormatRangeOperation = {
  readonly op: "format_range";
  readonly target: DocV2NodeRef;
  readonly start: number;
  readonly end: number;
  readonly mode: "set" | "add" | "remove";
  readonly marks: readonly DocV2Mark[];
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2SplitNodeOperation = {
  readonly op: "split_node";
  readonly target: DocV2NodeRef;
  readonly at: { readonly childIndex: number; readonly offset?: number };
  readonly newNodeId: string;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2MergeNodesOperation = {
  readonly op: "merge_nodes";
  readonly target: DocV2NodeRef;
  readonly direction: "next" | "previous";
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2InsertTableRowOperation = {
  readonly op: "insert_table_row";
  readonly table: DocV2NodeRef;
  readonly index: number;
  readonly row: DocV2TableRowNode;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2DeleteTableRowOperation = {
  readonly op: "delete_table_row";
  readonly table: DocV2NodeRef;
  readonly row: DocV2NodeRef;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2MoveTableRowOperation = {
  readonly op: "move_table_row";
  readonly table: DocV2NodeRef;
  readonly row: DocV2NodeRef;
  readonly toIndex: number;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2InsertTableColumnOperation = {
  readonly op: "insert_table_column";
  readonly table: DocV2NodeRef;
  readonly index: number;
  readonly column: DocV2Column;
  readonly cells: readonly (DocV2TableHeaderNode | DocV2TableCellNode)[];
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2DeleteTableColumnOperation = {
  readonly op: "delete_table_column";
  readonly table: DocV2NodeRef;
  readonly columnIndex: number;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2MoveTableColumnOperation = {
  readonly op: "move_table_column";
  readonly table: DocV2NodeRef;
  readonly columnIndex: number;
  readonly toIndex: number;
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2MergeTableCellsOperation = {
  readonly op: "merge_table_cells";
  readonly table: DocV2NodeRef;
  readonly range: {
    readonly startRowIndex: number;
    readonly startColumnIndex: number;
    readonly endRowIndex: number;
    readonly endColumnIndex: number;
  };
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2SplitTableCellOperation = {
  readonly op: "split_table_cell";
  readonly table: DocV2NodeRef;
  readonly cell: DocV2NodeRef;
  readonly newCells: readonly {
    readonly rowIndex: number;
    readonly columnIndex: number;
    readonly cell: DocV2TableCellNode;
  }[];
  readonly guards?: readonly DocV2Guard[];
};

export type DocV2RestoreStateOperation = {
  readonly op: "restore_state";
  readonly state: DocV2State;
  readonly restoredFromVersionId?: string;
  readonly restoreScope?: "document" | "tab" | "section" | "block" | "cell";
  readonly restoreTabId?: string;
  readonly restoreNodeId?: string;
};

export type DocV2TabOperation =
  | DocV2RestoreStateOperation
  | DocV2InsertNodesOperation
  | DocV2MoveNodeOperation
  | DocV2CopyNodeOperation
  | DocV2ReplaceNodeOperation
  | DocV2DeleteNodeOperation
  | DocV2SetAttrsOperation
  | DocV2ReplaceRangeOperation
  | DocV2FormatRangeOperation
  | DocV2SplitNodeOperation
  | DocV2MergeNodesOperation
  | DocV2InsertTableRowOperation
  | DocV2DeleteTableRowOperation
  | DocV2MoveTableRowOperation
  | DocV2InsertTableColumnOperation
  | DocV2DeleteTableColumnOperation
  | DocV2MoveTableColumnOperation
  | DocV2MergeTableCellsOperation
  | DocV2SplitTableCellOperation;

export type DocV2TextBlockNode = DocV2ParagraphNode | DocV2HeadingNode;

export type DocV2OperationLogPayload = {
  opFormat: "doc-v2";
  schemaVersion: 1;
  ops: readonly DocV2TabOperation[];
};

export type DocV2LogEntryRole = "single" | "source" | "target";

export type DocV2LogEntry = {
  artifactId: string;
  tabId: string;
  role: DocV2LogEntryRole;
  baseSeq: number;
  seq: number;
  payloadDigest: string;
  stateDigest: string;
  idempotencyKey: string;
  transactionId: string;
  payload: DocV2OperationLogPayload;
};

export type DocV2TabApplyOptions = {
  tabId?: string;
  artifactId?: string;
  baseSeq?: number;
  currentSeq?: number;
  anchors?: readonly DocV2Anchor[];
  reservedNodeIds?: readonly string[];
  limits?: Partial<DocV2Limits>;
};

export type DocV2TabApplyValue = {
  state: DocV2State;
  anchors: DocV2Anchor[];
  anchorMap: DocV2AnchorMap;
  digest: string;
  changes: DocV2OperationChange[];
  anchorChanges: DocV2AnchorChange;
  logEntry?: DocV2LogEntry;
};

export type DocV2TabApplyResult = { ok: true; value: DocV2TabApplyValue } | { ok: false; error: DocV2OperationError };

export type DocV2TabSnapshot = {
  tabId: string;
  state: DocV2State;
  seq: number;
  anchors?: readonly DocV2Anchor[];
};

export type DocV2TabBatchOperation = {
  readonly kind: "tab_batch";
  readonly tabId: string;
  readonly baseSeq: number;
  readonly operations: readonly DocV2TabOperation[];
};

export type DocV2MoveBetweenTabsOperation = {
  readonly kind: "move_between_tabs";
  readonly source: { readonly tabId: string; readonly baseSeq: number; readonly guards?: readonly DocV2Guard[] };
  readonly target: {
    readonly tabId: string;
    readonly baseSeq: number;
    readonly destination: DocV2Destination;
    readonly guards?: readonly DocV2Guard[];
  };
  readonly nodes: readonly DocV2NodeRef[];
};

export type DocV2CopyBetweenTabsOperation = {
  readonly kind: "copy_between_tabs";
  readonly source: {
    readonly tabId: string;
    readonly baseSeq: number;
    readonly node: DocV2NodeRef;
    readonly guards?: readonly DocV2Guard[];
  };
  readonly target: {
    readonly tabId: string;
    readonly baseSeq: number;
    readonly destination: DocV2Destination;
    readonly guards?: readonly DocV2Guard[];
  };
  readonly idMap: Readonly<Record<string, string>>;
};

export type DocV2DocumentOperation =
  DocV2TabBatchOperation | DocV2MoveBetweenTabsOperation | DocV2CopyBetweenTabsOperation;

export type DocV2DocumentBatchInput = {
  artifactId: string;
  tabs: readonly DocV2TabSnapshot[];
  operations: readonly DocV2DocumentOperation[];
  limits?: Partial<DocV2Limits>;
};

export type DocV2TabResult = {
  tabId: string;
  state: DocV2State;
  seq: number;
  anchors: DocV2Anchor[];
  anchorMap: DocV2AnchorMap;
  digest: string;
};

export type DocV2DocumentAnchorChange = DocV2AnchorChange & {
  operationIndex: number;
  tabId: string;
  role?: DocV2LogEntryRole;
};

export type DocV2DocumentApplyValue = {
  artifactId: string;
  tabs: DocV2TabResult[];
  affectedTabIds: string[];
  logs: DocV2LogEntry[];
  changes: DocV2OperationChange[];
  anchorChanges: DocV2DocumentAnchorChange[];
  transactionIds: string[];
  documentDigest: string;
};

export type DocV2DocumentApplyResult =
  { ok: true; value: DocV2DocumentApplyValue } | { ok: false; error: DocV2OperationError };
