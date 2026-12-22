import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { BubbleMenu } from "@tiptap/react/menus";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type Selection } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { liftListItem, sinkListItem } from "@tiptap/pm/schema-list";

import { validateDocState, type DocIndexConfig, type DocMark, type DocState } from "@artiflow/domain/doc";
import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import { renderDocPlainText } from "@artiflow/domain/doc-export";
import {
  docOutline,
  docSectionOrderAfterMove,
  indexConfigOf,
  moveDocSection,
  refreshDocIndexBlocks,
  replaceAllDoc,
  replaceDocMatch,
  setDocIndexConfig,
  type DocSearchMatch,
} from "@artiflow/domain/doc-navigation";
import {
  createInitialDocState,
  docStateToEditorJson,
  docStatesSemanticallyEqual,
  editorJsonToDocState,
} from "@artiflow/domain/doc-editor";
import { mergeDocStates, type DocCollabConflict } from "@artiflow/domain/doc-collab";
import { ARTIFACT_TITLE_LIMIT } from "@artiflow/contracts/artifacts";
import { artifactShortcuts } from "../lib/artifact-shortcuts.ts";
import { ArtifactShortcutsWindow } from "@/components/chrome/artifact-shortcuts-window.tsx";

import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { renameArtifact } from "../lib/artifact-api.ts";
import { queryKeys } from "@/query/keys.ts";
import { createDocSyncClient, type DocSyncClient } from "./doc-sync-client.ts";
import { getArtifactDetail, getDocument, isDocDocument, type Document } from "../lib/editor-api.ts";
import { listTabs } from "../lib/tabs-api.ts";
import { editorTabSearch } from "../lib/route-search.ts";
import { DEFAULT_TAB_ID, tabLabel } from "../lib/viewer-tabs.ts";
import {
  browserPageZoomStorage,
  clampPageZoom,
  nextPageZoom,
  pageZoomLabel,
  PAGE_ZOOM_DEFAULT,
  readPageZoom,
  writePageZoom,
} from "../lib/document-page.ts";
import { useSession } from "../query/session.ts";
import { useOnline } from "../lib/use-online.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu.tsx";
import { publishDocTab, saveDocProtection } from "./doc-api.ts";
import { listCommentParticipants, type CommentAuthor } from "../lib/comments-api.ts";
import { DocHistoryPanel } from "./doc-history-panel.tsx";
import {
  DocLocalOutbox,
  browserDocLocalStorage,
  browserDocSessionStorage,
  loadDocSyncIdentity,
} from "./doc-local-storage.ts";
import { docEditorExtensions } from "./doc-extensions.ts";
import { focusSourceBlockById, redirectSourceBlockKey } from "./doc-source-focus.ts";
import { docClipboard } from "./doc-clipboard.ts";
import { docImageInput } from "./doc-image-input.ts";
import { DocImageDialog, DocImagePanel } from "./doc-image-ui.tsx";
import { docAssetUrl, importDocImageUrl, uploadDocImage } from "./doc-image-api.ts";
import {
  docImageNodeOf,
  findDocNode,
  insertImageBlockAfter,
  replaceImageBlockAsset,
  setTextAlignment,
  updateImageBlock,
} from "./doc-image-actions.ts";
import { docLinkNavigation } from "./doc-link-navigation.ts";
import { DocComments, type DocCommentsHandle } from "./doc-comments.tsx";
import {
  DocSuggestions,
  createDocSuggestion,
  decideDocSuggestion,
  type DocSuggestionsHandle,
} from "./doc-suggestions.tsx";
import { groupSuggestedOperations, suggestionKeyOf, suggestOperationsBetween } from "./doc-suggest-edits.ts";
import { DocSuggestionCoalescer, type DocSuggestionDraft } from "./doc-suggest-coalescer.ts";
import { docEscapeIntent } from "./doc-escape.ts";
import {
  createDocSuggestionMarksPlugin,
  DOC_SUGGESTION_MARKS_KEY,
  type DocSuggestionMarkEntry,
} from "./doc-suggestion-marks.ts";
import { followDocumentLink } from "./link-navigation.ts";
import {
  blockPlainText,
  createDocNodeMint,
  deleteBlocks,
  duplicateBlocks,
  formatBlocks,
  insertBlockAfter,
  insertReferenceAfter,
  moveBlocks,
  moveBlocksToIndex,
  setBlockPlainText,
  setBlocksType,
  stateNodeIds,
  type BlockActionKind,
  type BlockActionResult,
} from "./doc-actions.ts";
import {
  BLOCK_INSERT_ITEMS,
  blockLabelOf,
  editorAriaAttributes,
  filterSlashItems,
  isInlineInsertId,
  isRichInsertId,
  moveSlashIndex,
  normalizeLinkHref,
  STYLE_ITEMS,
  type InsertItemId,
} from "./doc-controls.ts";
import { DocRichInsertDialog, type RichInsertPayload } from "./doc-rich.tsx";
import { DocHeader } from "./doc-header.tsx";
import { DocInsertTableDialog } from "./doc-insert-dialogs.tsx";
import { DocMentionMenu } from "./doc-mention-menu.tsx";
import { DocModeSelector, type DocModeValue } from "./doc-mode-selector.tsx";
import { DocSelectionBar } from "./doc-selection-bar.tsx";
import { DocSlashMenu } from "./doc-slash-menu.tsx";
import { DocTableMenu } from "./doc-table-menu.tsx";
import { DocToolbar } from "./doc-toolbar.tsx";
import { useNarrowViewport, useTouchInput } from "./doc-viewport-hooks.ts";
import {
  DocFindBar,
  DocIndexSettings,
  DocOutlinePanel,
  DocReferencePicker,
  DocTabsDock,
  outlineOpenByDefault,
  type DocOutlineTab,
  type DocReferenceEntry,
  type DocReplaceOutcome,
} from "./doc-side-panel.tsx";
import {
  applyTableAction,
  insertTableBlockAfter,
  TABLE_ACTION_ITEMS,
  tableActionDisabledReason,
  tableCopyText,
  type TableActionId,
} from "./doc-table-actions.ts";
import {
  applyTableCellText,
  applyTableColumnUpdate,
  applyTablePaste,
  findDocTable,
  tableColumnIndexForCell,
  tablePasteNotice,
  type TableColumnPatch,
} from "./doc-table-data-actions.ts";
import { DocTableDataPanel } from "./doc-table-data-panel.tsx";
import { changeBetween, DocLocalHistory, linkedHeadingTitle, type HistoryEntry } from "./doc-history.ts";
import { applyDocNodeIds } from "./doc-editor-identities.ts";
import { applyDocStatePatch } from "./doc-editor-patch.ts";
import { captureReaderScroll, restoreReaderScroll } from "./doc-reader-scroll.ts";
import { DocSyncCoordinator, type DocCoordinatorSnapshot } from "./doc-sync-coordinator.ts";
import { DocLocalDraftStore } from "./doc-draft-storage.ts";
import { deriveDocSyncView } from "./doc-sync-state.ts";
import { useActiveAnnouncement, useGenerationLive } from "../components/chrome/agent-presence.tsx";
import { docPeoplePresenceOf, docPresenceTargetId } from "./doc-presence.ts";
import { createDocSearchMarksPlugin, DOC_SEARCH_MARKS_KEY } from "./doc-search-marks.ts";
import {
  createDocPresenceMarksPlugin,
  DOC_PRESENCE_MARKS_KEY,
  localPresenceAtSelection,
} from "./doc-presence-marks.ts";
import { DocPresenceBar, useDocPeoplePresence, useDocPresenceFollow } from "./doc-presence-ui.tsx";
import {
  DOC_ANNOUNCEMENT_REFRESH_META,
  docAnnouncementExtension,
  docAnnouncementTargetIdOf,
  docAnnouncementView,
  type DocEditAnnouncement,
} from "./doc-announcement.ts";
import {
  DOC_RESERVATION_REFRESH_META,
  docOutlineWithReservationLabels,
  docReservationExtension,
  docSanitizeReservationUndoTarget,
  docStateBlockHoldsPlaceholder,
  type DocReservationInfo,
} from "./doc-reservations.ts";

const openDocSyncClient = (input: Parameters<typeof createDocSyncClient>[0]): DocSyncClient =>
  createDocSyncClient(input);

const headingNodeIdOf = (state: DocState, nodeId: string | null): string | null => {
  if (nodeId === null) return null;
  const stack: unknown[] = [...state.doc.content];
  while (stack.length > 0) {
    const candidate = stack.pop();
    if (typeof candidate !== "object" || candidate === null) continue;
    const node = candidate as { type?: unknown; attrs?: { nodeId?: unknown }; content?: unknown };
    if (node.attrs?.nodeId === nodeId) return node.type === "heading" ? nodeId : null;
    if (Array.isArray(node.content)) stack.push(...node.content);
  }
  return null;
};

const protectionKey = new PluginKey("docProtection");

type SlashState = { top: number; left: number; query: string; index: number };

type MentionState = {
  top: number;
  left: number;
  query: string;
  index: number;
  people: readonly CommentAuthor[];
};

type TableCellContext = { tableId: string; cellId: string };

type TableMenuState = TableCellContext & {
  x: number;
  y: number;
  disabled: Partial<Record<TableActionId, string>>;
};

type PendingTableRange = { tableId: string; anchorCellId: string; headCellId: string };

const tableCellContextAtSelection = (editor: Editor): TableCellContext | null => {
  const { $from } = editor.state.selection;
  let cellId: string | null = null;
  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    const node = $from.node(depth);
    if (cellId === null && (node.type.name === "tableCell" || node.type.name === "tableHeader")) {
      const id = node.attrs.nodeId;
      if (typeof id === "string") cellId = id;
    }
    if (node.type.name === "table") {
      const tableId = node.attrs.nodeId;
      if (cellId !== null && typeof tableId === "string") return { tableId, cellId };
      return null;
    }
  }
  return null;
};

const tableCellContextAtTarget = (editor: Editor, target: EventTarget | null): TableCellContext | null => {
  if (!(target instanceof Element)) return null;
  const cell = target.closest("td[data-node-id], th[data-node-id]");
  if (cell === null || !editor.view.dom.contains(cell)) return null;
  const cellId = cell.getAttribute("data-node-id");
  const table = cell.closest("table[data-node-id]");
  const tableId = table?.getAttribute("data-node-id") ?? null;
  if (cellId === null || tableId === null) return null;
  return { tableId, cellId };
};

const focusTableCell = (editor: Editor, cellId: string, focus: boolean): boolean => {
  const found = positionOfNodeId(editor, cellId);
  if (found === null) return false;
  const cell = editor.state.doc.nodeAt(found.pos);
  if (cell === null) return false;
  let target: number | null = null;
  const start = found.pos;
  const end = found.pos + found.node.nodeSize;
  editor.state.doc.descendants((child, pos) => {
    if (target !== null) return false;
    if (pos > start && pos < end && child.isTextblock) {
      target = pos + 1;
      return false;
    }
    return true;
  });
  if (target === null) return false;
  editor.commands.setTextSelection(target);
  if (focus) editor.view.focus();
  return true;
};

type TableCellEntry = {
  nodeId: string;
  pos: number;
  rowIndex: number;
  columnIndex: number;
  rowSpan: number;
  colSpan: number;
};

const tableCellEntriesAtSelection = (
  editor: Editor,
): { entries: TableCellEntry[]; grid: Map<string, TableCellEntry>; rowCount: number; columnCount: number } | null => {
  const { $from } = editor.state.selection;
  let tablePos: number | null = null;
  let tableNode: ProseMirrorNode | null = null;
  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === "table") {
      tablePos = $from.before(depth);
      tableNode = node;
      break;
    }
  }
  if (tablePos === null || tableNode === null) return null;
  const entries: TableCellEntry[] = [];
  const grid = new Map<string, TableCellEntry>();
  let rowCount = 0;
  let columnCount = 0;
  const rows: { node: ProseMirrorNode; pos: number }[] = [];
  let rowPos = tablePos + 1;
  tableNode.forEach((row, _offset, rowIndex) => {
    rows.push({ node: row, pos: rowPos });
    rowPos += row.nodeSize;
    rowCount = rowIndex + 1;
  });
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]!;
    let columnIndex = 0;
    let cellPos = row.pos + 1;
    row.node.forEach((cell, _cellOffset, cellIndex) => {
      void cellIndex;
      while (grid.has(`${rowIndex}:${columnIndex}`)) columnIndex += 1;
      const id = cell.attrs.nodeId;
      if (typeof id !== "string") {
        cellPos += cell.nodeSize;
        return;
      }
      const rawRowSpan = Number(cell.attrs.rowSpan);
      const rawColSpan = Number(cell.attrs.colSpan);
      const rowSpan = Number.isInteger(rawRowSpan) && rawRowSpan > 1 ? rawRowSpan : 1;
      const colSpan = Number.isInteger(rawColSpan) && rawColSpan > 1 ? rawColSpan : 1;
      const entry: TableCellEntry = { nodeId: id, pos: cellPos, rowIndex, columnIndex, rowSpan, colSpan };
      entries.push(entry);
      for (let rowSpanIndex = rowIndex; rowSpanIndex < rowIndex + rowSpan; rowSpanIndex += 1) {
        for (let colSpanIndex = columnIndex; colSpanIndex < columnIndex + colSpan; colSpanIndex += 1) {
          grid.set(`${rowSpanIndex}:${colSpanIndex}`, entry);
        }
      }
      columnIndex += colSpan;
      columnCount = Math.max(columnCount, columnIndex);
      cellPos += cell.nodeSize;
    });
  }
  return { entries, grid, rowCount, columnCount };
};

const moveTableSelection = (editor: Editor, event: KeyboardEvent): boolean => {
  const context = tableCellContextAtSelection(editor);
  if (context === null) return false;
  const grid = tableCellEntriesAtSelection(editor);
  if (grid === null) return false;
  const origin = grid.entries.find((entry) => entry.nodeId === context.cellId);
  if (origin === undefined) return false;
  let target: TableCellEntry | undefined;
  if (event.key === "Tab") {
    const ordered = [...grid.entries].sort((left, right) =>
      left.rowIndex === right.rowIndex ? left.columnIndex - right.columnIndex : left.rowIndex - right.rowIndex,
    );
    const index = ordered.findIndex((entry) => entry.nodeId === origin.nodeId);
    target = ordered[index + (event.shiftKey ? -1 : 1)];
  } else if (event.key === "ArrowDown") {
    target = grid.grid.get(`${origin.rowIndex + 1}:${origin.columnIndex}`);
  } else if (event.key === "ArrowUp") {
    target = grid.grid.get(`${origin.rowIndex - 1}:${origin.columnIndex}`);
  }
  if (target === undefined) return false;
  event.preventDefault();
  focusTableCell(editor, target.nodeId, true);
  return true;
};

type SavedSelection = {
  anchorNodeId: string | null;
  anchorOffset: number;
  headNodeId: string | null;
  headOffset: number;
};

const topNodeAtSelection = (editor: Editor): { nodeId: string | null; label: string } => {
  const { selection, doc } = editor.state;
  const { $from } = selection;
  for (let depth = 1; depth <= $from.depth; depth += 1) {
    const node = $from.node(depth);
    if (depth === 1) {
      return {
        nodeId: typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : null,
        label: blockLabelOf(node),
      };
    }
  }
  if (selection instanceof Object && "node" in selection) {
    const node = (selection as { node?: { attrs?: Record<string, unknown>; type?: { name: string } } }).node;
    if (node !== undefined)
      return { nodeId: typeof node.attrs?.nodeId === "string" ? node.attrs.nodeId : null, label: blockLabelOf(node) };
  }
  const first = doc.firstChild;
  return {
    nodeId: first !== null && typeof first.attrs.nodeId === "string" ? first.attrs.nodeId : null,
    label: blockLabelOf(first ?? undefined),
  };
};

const selectionNodeOf = (selection: Selection, side: "from" | "to"): { nodeId: string | null; offset: number } => {
  const $pos = side === "from" ? selection.$from : selection.$to;
  for (let depth = $pos.depth; depth >= 1; depth -= 1) {
    const node = $pos.node(depth);
    if (typeof node.attrs.nodeId === "string") {
      return { nodeId: node.attrs.nodeId, offset: Math.max(0, $pos.pos - $pos.start(depth)) };
    }
  }
  return { nodeId: null, offset: 0 };
};

const captureSelectionOf = (selection: Selection): SavedSelection => {
  const anchor = selectionNodeOf(selection, "from");
  const head = selectionNodeOf(selection, "to");
  return { anchorNodeId: anchor.nodeId, anchorOffset: anchor.offset, headNodeId: head.nodeId, headOffset: head.offset };
};

const captureSelection = (editor: Editor | null): SavedSelection | null => {
  if (editor === null || editor.isDestroyed) return null;
  return captureSelectionOf(editor.state.selection);
};

const positionOfNodeId = (
  editor: Editor,
  nodeId: string,
): { pos: number; node: { nodeSize: number; isTextblock: boolean } } | null => {
  let found: { pos: number; node: { nodeSize: number; isTextblock: boolean } } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (typeof node.attrs.nodeId === "string" && node.attrs.nodeId === nodeId) {
      found = { pos, node: { nodeSize: node.nodeSize, isTextblock: node.isTextblock } };
      return false;
    }
    return true;
  });
  return found;
};

const restoreSelection = (editor: Editor, saved: SavedSelection | null): void => {
  if (saved === null || editor.isDestroyed) return;
  const anchorPos = saved.anchorNodeId === null ? null : positionOfNodeId(editor, saved.anchorNodeId);
  if (anchorPos === null) return;
  const maxOffset = Math.max(0, anchorPos.node.nodeSize - 2);
  if (anchorPos.node.isTextblock) {
    const from = anchorPos.pos + 1 + Math.min(saved.anchorOffset, maxOffset);
    const headPos = saved.headNodeId === null ? null : positionOfNodeId(editor, saved.headNodeId);
    const to =
      headPos !== null && headPos.node.isTextblock
        ? headPos.pos + 1 + Math.min(saved.headOffset, Math.max(0, headPos.node.nodeSize - 2))
        : from;
    try {
      editor.commands.setTextSelection({ from, to });
    } catch {
      return;
    }
  }
};

const mappedSelectionKept = (editor: Editor, saved: SavedSelection | null): boolean => {
  if (saved === null) return true;
  const selection = editor.state.selection;
  const anchor = selectionNodeOf(selection, "from");
  const head = selectionNodeOf(selection, "to");
  if (saved.anchorNodeId === null || anchor.nodeId !== saved.anchorNodeId) return false;
  if (saved.headNodeId === null || head.nodeId !== saved.headNodeId) return false;
  if (saved.anchorOffset === saved.headOffset) return selection.empty;
  return !selection.empty;
};

const isIndexBlockNode = (node: ProseMirrorNode): boolean =>
  node.type.name === "bulletList" && node.attrs.index !== null && node.attrs.index !== undefined;

const indexSpansOf = (doc: ProseMirrorNode): { from: number; to: number }[] => {
  const spans: { from: number; to: number }[] = [];
  doc.forEach((node, offset) => {
    if (isIndexBlockNode(node)) spans.push({ from: offset, to: offset + node.nodeSize });
  });
  return spans;
};

const insideIndexSpan = (spans: readonly { from: number; to: number }[], pos: number): boolean =>
  spans.some((span) => pos >= span.from && pos < span.to);

const nearestEditableTextblock = (
  doc: ProseMirrorNode,
  spans: readonly { from: number; to: number }[],
  before: number,
  after: number,
): number | null => {
  let next: number | null = null;
  let previous: number | null = null;
  doc.descendants((child, pos) => {
    if (!child.isTextblock || insideIndexSpan(spans, pos)) return true;
    if (pos >= after && next === null) {
      next = pos + 1;
      return false;
    }
    if (pos < before) previous = pos + 1;
    return true;
  });
  return next ?? previous;
};

const focusBlockById = (editor: Editor, nodeId: string): boolean => {
  const found = positionOfNodeId(editor, nodeId);
  if (found === null) return false;
  const node = editor.state.doc.nodeAt(found.pos);
  if (node === null) return false;
  const spans = indexSpansOf(editor.state.doc);
  let targetPos: number | null = null;
  if (node.isTextblock && !insideIndexSpan(spans, found.pos)) targetPos = found.pos + 1;
  else if (!isIndexBlockNode(node)) {
    const start = found.pos;
    const end = found.pos + found.node.nodeSize;
    editor.state.doc.descendants((child, pos) => {
      if (targetPos !== null) return false;
      if (pos > start && pos < end && child.isTextblock && !insideIndexSpan(spans, pos)) {
        targetPos = pos + 1;
        return false;
      }
      return true;
    });
  }
  if (targetPos !== null) editor.commands.setTextSelection(targetPos);
  else if (
    (node.type.name === "mermaidBlock" || node.type.name === "mathBlock") &&
    focusSourceBlockById(editor, nodeId)
  )
    return true;
  else if (isIndexBlockNode(node) || insideIndexSpan(spans, found.pos)) {
    const nearby = nearestEditableTextblock(editor.state.doc, spans, found.pos, found.pos + found.node.nodeSize);
    if (nearby === null) return false;
    editor.commands.setTextSelection(nearby);
  } else editor.commands.setNodeSelection(found.pos);
  editor.view.focus();
  return true;
};

const conflictTitleOf = (conflict: DocCollabConflict): string =>
  conflict.kind === "text" ? "Two edits landed in the same block" : "Two edits changed the same block";

const conflictDetailOf = (conflict: DocCollabConflict): string =>
  `Keep both to place the incoming version and your draft together at this ${conflict.blockType ?? "block"}.`;

const firstHeadingTitle = (state: DocState): { nodeId: string; text: string; titleLink: boolean } | null => {
  const first = state.doc.content[0];
  if (first?.type !== "heading" || first.attrs.level !== 1 || typeof first.attrs.nodeId !== "string") return null;
  return {
    nodeId: first.attrs.nodeId,
    text: blockPlainText(state, [first.attrs.nodeId]),
    titleLink: first.attrs.titleLink === true,
  };
};

const clearHeadingTitleLink = (state: DocState, nodeId: string): DocState => {
  const first = state.doc.content[0];
  if (first?.type !== "heading" || first.attrs.nodeId !== nodeId || first.attrs.titleLink !== true) return state;
  const { titleLink: _removed, ...attrs } = first.attrs;
  const validated = validateDocState({
    ...state,
    doc: { ...state.doc, content: [{ ...first, attrs }, ...state.doc.content.slice(1)] },
  });
  return validated.ok ? validated.value : state;
};

const clearEditorTitleLink = (editor: Editor, nodeId: string): void => {
  const target: { pos: number; attrs: Record<string, unknown> } = { pos: -1, attrs: {} };
  editor.state.doc.descendants((node, pos) => {
    if (target.pos >= 0) return false;
    if (node.type.name === "heading" && node.attrs.nodeId === nodeId && node.attrs.titleLink === true) {
      target.pos = pos;
      target.attrs = { ...node.attrs };
      return false;
    }
    return true;
  });
  if (target.pos < 0) return;
  const tr = editor.state.tr.setNodeMarkup(target.pos, undefined, { ...target.attrs, titleLink: false });
  tr.setMeta("preventUpdate", true);
  editor.view.dispatch(tr);
};

const defaultCoordinatorSnapshot = (state: DocState): DocCoordinatorSnapshot => ({
  connection: "connecting",
  conflicts: [],
  hasConflict: false,
  localPending: false,
  queuedPending: false,
  rejected: false,
  rejectedReason: null,
  preparationError: null,
  localState: state,
  serverSeq: 0,
  synced: false,
});

export type DocEditorPageProps = {
  artifactId: string;
  tabId: string;
  initial: Document;
  canEdit: boolean;
  role: ArtifactAccess;
  title: string;
  reading: boolean;
  onReadingChange: (next: boolean) => void;
  onPermissionCheck?: () => void;
  embed?: boolean;
  readerRefresh?: boolean;
};

export function DocEditorPage({
  artifactId,
  tabId,
  initial,
  canEdit,
  role,
  title,
  reading,
  onReadingChange,
  onPermissionCheck,
  embed = false,
  readerRefresh = false,
}: DocEditorPageProps) {
  const session = useSession();
  const browserOnline = useOnline();
  const touchInput = useTouchInput();
  const compact = useNarrowViewport();
  const queryClient = useQueryClient();
  const [displayTitle, setDisplayTitle] = useState(title);
  const displayTitleRef = useRef(title);
  useEffect(() => {
    displayTitleRef.current = title;
    setDisplayTitle(title);
  }, [title]);
  const setDocTitle = useCallback((next: string): void => {
    displayTitleRef.current = next;
    setDisplayTitle(next);
  }, []);
  const titleRenameTimerRef = useRef<number | null>(null);
  const titleRenamePendingRef = useRef<string | null>(null);
  const titleRenameSeqRef = useRef(0);
  const generationLive = useGenerationLive({
    artifactId,
    tabId,
    enabled: canEdit && !embed,
    probe: 0,
    kind: "doc",
  });
  const liveSnapshot = generationLive?.snapshot ?? null;
  const activeDocAnnouncement = useActiveAnnouncement(liveSnapshot, "doc", tabId);
  const liveReservations: readonly DocReservationInfo[] = useMemo(
    () =>
      (liveSnapshot?.generation?.reservations ?? []).map((entry) => ({
        id: entry.id,
        label: entry.label,
        state: entry.state,
        ...(entry.withdrawnExplicitly === true ? { withdrawnExplicitly: true } : {}),
      })),
    [liveSnapshot],
  );
  const generationActive = liveSnapshot?.generation?.status === "active";
  const pendingReservations = useMemo(
    () => liveReservations.filter((entry) => entry.state === "pending"),
    [liveReservations],
  );
  const activeReservationId = docPresenceTargetId(liveSnapshot);
  const [initialDocument] = useState<Document>(initial);
  const editorRef = useRef<Editor | null>(null);
  const editorFocusRef = useRef<HTMLElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const clientRef = useRef<DocSyncClient | null>(null);
  const coordinatorRef = useRef<DocSyncCoordinator | null>(null);
  const draftStoreRef = useRef<DocLocalDraftStore | null>(null);
  const localStateRef = useRef<DocState>(initialDocument.doc);
  const historyRef = useRef(new DocLocalHistory());
  const pendingHistorySelectionRef = useRef<SavedSelection | null>(null);
  const pendingFocusNodeRef = useRef<string | null>(null);
  const readerAppliedSeqRef = useRef<number | null>(null);
  const selectionBeforeEditRef = useRef<SavedSelection | null>(null);
  const activeBlockIdRef = useRef<string | null>(null);
  const applyingEditorRef = useRef(false);
  const historyApplyingRef = useRef(false);
  const lastAnnouncementRef = useRef<string | null>(null);
  const docAnnouncementRef = useRef<DocEditAnnouncement | null>(null);
  const protectedNodesRef = useRef<string[]>(initialDocument.protectedNodes);
  const reservationInfoRef = useRef<{
    pending: readonly DocReservationInfo[];
    all: readonly DocReservationInfo[];
    activeReservationId: string | null;
    generationActive: boolean;
  }>({ pending: [], all: [], activeReservationId: null, generationActive: false });
  const selectedBlocksRef = useRef<string[]>([]);
  const editableNowRef = useRef(false);
  const slashStateRef = useRef<SlashState | null>(null);
  const handleMenuRef = useRef(false);
  const dragRef = useRef<{
    blockId: string;
    startX: number;
    startY: number;
    dragging: boolean;
    pointerId: number;
    ids: string[];
  } | null>(null);
  const dropRef = useRef<{ insertionIndex: number } | null>(null);
  type EditorCallbacks = {
    onUpdate: (updated: Editor) => void;
    onSelection: (updated: Editor) => void;
    undo: () => void;
    redo: () => void;
    openLink: () => void;
    followRef: (targetNodeId: string) => void;
    canEditNow: () => boolean;
    openSlash: (position: { top: number; left: number }) => void;
    slashKey: (event: KeyboardEvent) => boolean;
    suggestUndo: () => boolean;
    openMention: (position: { top: number; left: number }) => void;
    mentionKey: (event: KeyboardEvent) => boolean;
    sourceKey: (event: KeyboardEvent) => boolean;
    tableKey: (event: KeyboardEvent) => boolean;
    tableClick: (event: MouseEvent) => void;
    tableContextMenu: (event: MouseEvent) => boolean;
    tablePaste: (event: ClipboardEvent) => boolean;
    tableTextInput: () => boolean;
    imageFiles: (files: File[], afterNodeId: string | null) => void;
    imageUrl: (url: string, afterNodeId: string | null) => void;
    imageResize: (nodeId: string, width: number) => void;
    indexEditBlocked: () => void;
  };
  const callbacksRef = useRef<EditorCallbacks>({
    onUpdate: () => {},
    onSelection: () => {},
    undo: () => {},
    redo: () => {},
    openLink: () => {},
    followRef: () => {},
    canEditNow: () => false,
    openSlash: () => {},
    slashKey: () => false,
    suggestUndo: () => false,
    openMention: () => {},
    mentionKey: () => false,
    sourceKey: () => false,
    tableKey: () => false,
    tableClick: () => {},
    tableContextMenu: () => false,
    tablePaste: () => false,
    tableTextInput: () => false,
    imageFiles: () => {},
    imageUrl: () => {},
    imageResize: () => {},
    indexEditBlocked: () => {},
  });

  const [localState, setLocalState] = useState<DocState>(initialDocument.doc);
  useEffect(
    () => () => {
      if (titleRenameTimerRef.current !== null) window.clearTimeout(titleRenameTimerRef.current);
    },
    [],
  );
  const [protectedNodes, setProtectedNodesState] = useState<string[]>(initialDocument.protectedNodes);
  const [syncTick, setSyncTick] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const [historyTick, setHistoryTick] = useState(0);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [hoverBlockId, setHoverBlockId] = useState<string | null>(null);
  const [activeBlockLabel, setActiveBlockLabel] = useState("Text");
  const [selectedBlocks, setSelectedBlocks] = useState<string[]>([]);
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null);
  const [gutterTop, setGutterTop] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(() =>
    outlineOpenByDefault(typeof window === "undefined" ? 1440 : window.innerWidth),
  );
  const outlineExplicitRef = useRef(false);
  const [agentPillVisible, setAgentPillVisible] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(min-width: 1280px)");
    const onChange = (event: MediaQueryListEvent): void => {
      if (outlineExplicitRef.current) return;
      setOutlineOpen(event.matches);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  const [findOpen, setFindOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [referenceDialog, setReferenceDialog] = useState<
    { mode: "inline" } | { mode: "block"; afterId: string | null } | null
  >(null);
  const [closedIndexSettingsId, setClosedIndexSettingsId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(() => readPageZoom(browserPageZoomStorage()));
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const navigate = useNavigate();
  const [localPermissionLost, setLocalPermissionLost] = useState(false);
  const docAnnouncement = canEdit && !embed && !localPermissionLost ? docAnnouncementView(activeDocAnnouncement) : null;
  docAnnouncementRef.current = docAnnouncement;
  const docAnnouncementTargetId = docAnnouncementTargetIdOf(docAnnouncement);
  const presenceTargetId = docAnnouncementTargetId ?? activeReservationId;
  const reservationActiveId = docAnnouncement === null ? activeReservationId : null;
  reservationInfoRef.current = {
    pending: pendingReservations,
    all: liveReservations,
    activeReservationId: reservationActiveId,
    generationActive,
  };
  const reservationSignature = `${liveReservations.map((entry) => `${entry.id}:${entry.label}:${entry.state}:${entry.withdrawnExplicitly === true ? "explicit" : ""}`).join("|")}|${generationActive ? "active" : "idle"}|${reservationActiveId ?? ""}`;
  const docAnnouncementKey =
    docAnnouncement === null
      ? ""
      : `${docAnnouncement.announcementId}|${docAnnouncement.expiresAt}|${JSON.stringify(docAnnouncement.target)}`;
  const commentsRef = useRef<DocCommentsHandle | null>(null);
  const suggestionsRef = useRef<DocSuggestionsHandle | null>(null);
  const [suggestionEntries, setSuggestionEntries] = useState<readonly DocSuggestionMarkEntry[]>([]);
  const suggestionEntriesRef = useRef(suggestionEntries);
  suggestionEntriesRef.current = suggestionEntries;
  const [searchState, setSearchState] = useState({
    query: "",
    caseSensitive: false,
    activeIndex: 0,
  });
  const searchStateRef = useRef(searchState);
  searchStateRef.current = searchState;
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const changeZoom = useCallback((next: number): void => {
    const clamped = clampPageZoom(next);
    setZoom(clamped);
    writePageZoom(browserPageZoomStorage(), clamped);
  }, []);
  const tabsQuery = useQuery({
    queryKey: queryKeys.artifact.tabs(artifactId),
    queryFn: () => listTabs(artifactId),
    enabled: !embed,
  });
  const listedTabs = tabsQuery.data?.ok ? tabsQuery.data.value.tabs : [];
  const otherTabs = listedTabs.filter((tab) => tab.tabId !== tabId);
  const otherTabDocuments = useQueries({
    queries: otherTabs.map((tab) => ({
      queryKey: queryKeys.artifact.document(artifactId, tab.tabId),
      queryFn: () => getDocument(artifactId, tab.tabId),
      staleTime: 30_000,
      retry: false,
      enabled: !embed,
    })),
  });
  const otherTabSignature = otherTabDocuments
    .map((result) =>
      result.data !== undefined && result.data.ok && isDocDocument(result.data.value) ? result.data.value.seq : "x",
    )
    .join(",");
  const otherTabStates = useMemo(() => {
    const out: { tabId: string; state: DocState }[] = [];
    otherTabs.forEach((tab, index) => {
      const result = otherTabDocuments[index]?.data;
      if (result !== undefined && result.ok && isDocDocument(result.value)) {
        out.push({ tabId: tab.tabId, state: result.value.doc });
      }
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listedTabs, otherTabSignature, tabId]);
  const tabsWithState = useCallback(
    (current: DocState): { tabId: string; state: DocState }[] => {
      const entries: { tabId: string; state: DocState }[] = [{ tabId, state: current }];
      for (const entry of otherTabStates) {
        if (entry.tabId !== tabId) entries.push(entry);
      }
      if (listedTabs.length === 0) return entries;
      const byId = new Map(entries.map((entry) => [entry.tabId, entry]));
      return listedTabs
        .map((tab) => byId.get(tab.tabId))
        .filter((entry): entry is { tabId: string; state: DocState } => entry !== undefined);
    },
    [listedTabs, otherTabStates, tabId],
  );
  const tabsWithStateRef = useRef(tabsWithState);
  tabsWithStateRef.current = tabsWithState;
  const currentOutline = useMemo(
    () => docOutlineWithReservationLabels(docOutline(localState), pendingReservations),
    [localState, pendingReservations],
  );
  const outlineTabs: DocOutlineTab[] = useMemo(() => {
    if (listedTabs.length <= 1) {
      return [{ tabId, label: tabId === DEFAULT_TAB_ID ? "Main" : "Tab", active: true, entries: currentOutline }];
    }
    return listedTabs.map((tab) => {
      if (tab.tabId === tabId) {
        return { tabId: tab.tabId, label: tabLabel(tab), active: true, entries: currentOutline };
      }
      const other = otherTabStates.find((entry) => entry.tabId === tab.tabId);
      return {
        tabId: tab.tabId,
        label: tabLabel(tab),
        active: false,
        entries: other === undefined ? [] : docOutline(other.state),
      };
    });
  }, [currentOutline, listedTabs, otherTabStates, tabId]);
  const referenceEntries: DocReferenceEntry[] = useMemo(() => {
    const entries: DocReferenceEntry[] = [];
    for (const tab of outlineTabs) {
      for (const entry of tab.entries) {
        entries.push({
          nodeId: entry.nodeId,
          title: entry.title,
          level: entry.level,
          tabId: tab.tabId,
          tabLabel: tab.label,
          active: tab.active,
        });
      }
    }
    return entries;
  }, [outlineTabs]);
  const referenceEntriesRef = useRef<DocReferenceEntry[]>([]);
  referenceEntriesRef.current = referenceEntries;
  const [slashState, setSlashStateState] = useState<SlashState | null>(null);
  const setSlashState = useCallback((next: SlashState | null): void => {
    slashStateRef.current = next;
    setSlashStateState(next);
  }, []);
  const mentionStateRef = useRef<MentionState | null>(null);
  const [mentionState, setMentionStateState] = useState<MentionState | null>(null);
  const setMentionState = useCallback((next: MentionState | null): void => {
    mentionStateRef.current = next;
    setMentionStateState(next);
  }, []);
  const [tableMenu, setTableMenu] = useState<TableMenuState | null>(null);
  const [tableDialog, setTableDialog] = useState<{ afterId: string | null } | null>(null);
  const [richDialog, setRichDialog] = useState<
    | { mode: "block"; afterId: string | null; kind: "callout" | "toggle" }
    | { mode: "inline"; kind: "date" | "mention" | "localSelect" }
    | null
  >(null);
  const [imageDialog, setImageDialog] = useState<
    { mode: "insert"; afterId: string | null } | { mode: "replace"; nodeId: string } | null
  >(null);
  const [tablePanelOpen, setTablePanelOpen] = useState(false);
  const [activeTableCell, setActiveTableCell] = useState<TableCellContext | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const suggestionCoalescerRef = useRef<DocSuggestionCoalescer | null>(null);
  const suggestBaseStateRef = useRef<DocState | null>(null);
  const suggestDraftStatesRef = useRef<DocState[]>([]);
  const suggestDraftKeyRef = useRef<string | null>(null);
  const activeSuggestionsRef = useRef<Map<string, { id: string; opsKey: string }>>(new Map());
  const suggestionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const suggestInterventionKeysRef = useRef<Set<string>>(new Set());
  const focusVisibleToggle = useCallback((label: string): void => {
    window.requestAnimationFrame(() => {
      const buttons = Array.from(document.querySelectorAll<HTMLElement>(`button[aria-label="${label}"]`));
      const visible = buttons.find((button) => button.getClientRects().length > 0) ?? buttons[0];
      if (visible !== undefined) visible.focus();
      else {
        const currentEditor = editorRef.current;
        if (currentEditor !== null && !currentEditor.isDestroyed) currentEditor.view.focus();
      }
    });
  }, []);
  const closeFind = useCallback((): void => {
    setFindOpen(false);
    setSearchState({ query: "", caseSensitive: false, activeIndex: 0 });
  }, []);
  const openFind = useCallback((): void => {
    setFindOpen(true);
    setSearchFocusSignal((count) => count + 1);
  }, []);
  const closeOutline = useCallback((): void => {
    outlineExplicitRef.current = true;
    setOutlineOpen(false);
    focusVisibleToggle("Show outline");
  }, [focusVisibleToggle]);
  const openOutline = useCallback((): void => {
    outlineExplicitRef.current = true;
    setOutlineOpen(true);
  }, []);
  const closeHistory = useCallback((): void => {
    setHistoryOpen(false);
  }, []);
  const closeTablePanel = useCallback((): void => {
    setTablePanelOpen(false);
    focusVisibleToggle("Table data");
  }, [focusVisibleToggle]);
  const closeLinkEditor = useCallback((): void => {
    setLinkOpen(false);
    focusVisibleToggle("Link");
  }, [focusVisibleToggle]);
  const tableRangeRef = useRef<PendingTableRange | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const [linkError, setLinkError] = useState("");
  const linkRangeRef = useRef<{ from: number; to: number } | null>(null);
  const [dragBlockId, setDragBlockId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ top: number } | null>(null);
  const [handleMenuOpen, setHandleMenuOpenState] = useState(false);
  const handleMenuWasOpenRef = useRef(false);
  const setHandleMenuOpen = useCallback((open: boolean): void => {
    if (open && dragRef.current !== null) return;
    handleMenuRef.current = open;
    setHandleMenuOpenState(open);
  }, []);
  useLayoutEffect(() => {
    const wasOpen = handleMenuWasOpenRef.current;
    handleMenuWasOpenRef.current = handleMenuOpen;
    if (!wasOpen || handleMenuOpen || !touchInput) return;
    const current = editorRef.current;
    if (current === null || current.isDestroyed) return;
    if (document.activeElement !== current.view.dom) current.view.focus();
  }, [handleMenuOpen, touchInput]);
  const sessionUser = session.data ?? null;

  const setProtectedNodes = useCallback((next: string[]): void => {
    protectedNodesRef.current = next;
    setProtectedNodesState(next);
    const editor = editorRef.current;
    if (editor !== null && !editor.isDestroyed) {
      editor.view.dispatch(editor.state.tr.setMeta(protectionKey, true));
    }
  }, []);

  const protectionExtension = useMemo(
    () =>
      Extension.create({
        name: "docProtectionDecorations",
        addProseMirrorPlugins: () => [
          new Plugin({
            key: protectionKey,
            props: {
              decorations: (state) => {
                const protectedIds = new Set(protectedNodesRef.current);
                const selectedIds = new Set(selectedBlocksRef.current);
                const decorations: Decoration[] = [];
                state.doc.forEach((node, offset) => {
                  const id = typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : null;
                  if (id !== null && protectedIds.has(id)) {
                    decorations.push(
                      Decoration.node(offset, offset + node.nodeSize, {
                        class: "doc-protected-block",
                        "data-protected": "true",
                      }),
                    );
                  }
                  if (id !== null && selectedIds.has(id)) {
                    decorations.push(
                      Decoration.node(offset, offset + node.nodeSize, {
                        class: "doc-block-selected",
                        "data-selected-block": "true",
                      }),
                    );
                  }
                  if (
                    editableNowRef.current &&
                    node.type.name === "paragraph" &&
                    node.content.size === 0 &&
                    (state.doc.childCount === 1 ||
                      (state.doc.childCount === 2 &&
                        state.doc.firstChild?.type.name === "heading" &&
                        state.doc.firstChild.attrs.level === 1))
                  ) {
                    decorations.push(
                      Decoration.node(offset, offset + node.nodeSize, {
                        class: "is-editor-empty",
                        "data-placeholder": "Write, or press / to insert",
                      }),
                    );
                  }
                });
                return DecorationSet.create(state.doc, decorations);
              },
            },
          }),
        ],
      }),
    [],
  );

  const reservationExtension = useMemo(
    () =>
      docReservationExtension({
        reservations: () => reservationInfoRef.current.all,
        activeReservationId: () => reservationInfoRef.current.activeReservationId,
        generationActive: () => reservationInfoRef.current.generationActive,
        editable: () => editableNowRef.current,
        applying: () => applyingEditorRef.current,
      }),
    [],
  );

  const extensions = useMemo(
    () => [
      ...docEditorExtensions({
        undo: () => callbacksRef.current.undo(),
        redo: () => callbacksRef.current.redo(),
        link: () => callbacksRef.current.openLink(),
        imageSrc: (sha256) => docAssetUrl(artifactId, sha256),
        onResize: (nodeId, width) => callbacksRef.current.imageResize(nodeId, width),
        onIndexEditBlocked: () => callbacksRef.current.indexEditBlocked(),
      }),
      docLinkNavigation({ editable: () => editableNowRef.current }),
      docClipboard({ editable: () => editableNowRef.current }),
      docImageInput({
        editable: () => callbacksRef.current.canEditNow(),
        files: (files, afterNodeId) => callbacksRef.current.imageFiles(files, afterNodeId),
        url: (url, afterNodeId) => callbacksRef.current.imageUrl(url, afterNodeId),
      }),
      protectionExtension,
      reservationExtension,
      docAnnouncementExtension({ announcement: () => docAnnouncementRef.current }),
    ],
    [artifactId, protectionExtension, reservationExtension],
  );

  const initialEditorContent = useMemo(() => docStateToEditorJson(initialDocument.doc), [initialDocument.doc]);
  const initialEditable = useMemo(() => (!canEdit ? false : !reading), []);

  const editorOptions = useMemo(
    () => ({
      extensions,
      content: initialEditorContent,
      editable: initialEditable,
      editorProps: {
        attributes: {
          class: "doc-editor-content markdown-editor",
          "aria-label": "Document content",
          role: "textbox",
          "aria-multiline": "true",
          spellcheck: "true",
        },
        handleDOMEvents: {
          contextmenu: (_view: unknown, event: Event) =>
            event instanceof MouseEvent ? callbacksRef.current.tableContextMenu(event) : false,
          click: (_view: unknown, event: Event) => {
            if (event instanceof MouseEvent) callbacksRef.current.tableClick(event);
            return false;
          },
        },
        handleClick: (_view: unknown, _pos: number, event: MouseEvent) => {
          const target = event.target instanceof Element ? event.target.closest("[data-ref-target]") : null;
          if (target === null) return false;
          const targetNodeId = target.getAttribute("data-ref-target") ?? "";
          if (targetNodeId !== "") callbacksRef.current.followRef(targetNodeId);
          return false;
        },
        handlePaste: (_view: unknown, event: Event) => {
          if (typeof ClipboardEvent !== "undefined" && event instanceof ClipboardEvent) {
            return callbacksRef.current.tablePaste(event);
          }
          return false;
        },
        handleTextInput: () => callbacksRef.current.tableTextInput(),
        handleKeyDown: (
          view: {
            state: {
              selection: {
                from: number;
                empty: boolean;
                $from: {
                  parent: {
                    textBetween: (from: number, to: number, blockSeparator?: string, leafText?: string) => string;
                    type: { name: string };
                  };
                  parentOffset: number;
                };
              };
            };
            coordsAtPos: (pos: number) => { bottom: number; left: number };
          },
          event: KeyboardEvent,
        ) => {
          if (event.key === "Enter" || event.key === " ") {
            const reference = event.target instanceof Element ? event.target.closest("[data-ref-target]") : null;
            if (reference !== null) {
              const targetNodeId = reference.getAttribute("data-ref-target") ?? "";
              if (targetNodeId !== "") {
                event.preventDefault();
                callbacksRef.current.followRef(targetNodeId);
                return true;
              }
            }
          }
          if (callbacksRef.current.tableKey(event)) return true;
          if (
            (event.metaKey || event.ctrlKey) &&
            !event.shiftKey &&
            !event.altKey &&
            event.key.toLowerCase() === "z" &&
            callbacksRef.current.suggestUndo()
          )
            return true;
          if (callbacksRef.current.sourceKey(event)) return true;
          if (callbacksRef.current.mentionKey(event)) return true;
          if (callbacksRef.current.slashKey(event)) return true;
          if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
            const { $from, empty } = view.state.selection;
            if (!empty) return false;
            const anchor = window.getSelection()?.anchorNode ?? null;
            const anchorElement = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
            if (anchorElement?.closest(".doc-code-block, [data-block-type]") !== null) return false;
            const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, "\uFFFC");
            if ($from.parent.type.name === "codeBlock") return false;
            if (textBefore !== "" && !/\s$/.test(textBefore)) return false;
            if (!callbacksRef.current.canEditNow()) return false;
            event.preventDefault();
            const coords = view.coordsAtPos(view.state.selection.from);
            callbacksRef.current.openSlash({
              top: coords.bottom + 6,
              left: Math.min(coords.left, window.innerWidth - 250),
            });
            return true;
          }
          if (event.key === "@" && !event.metaKey && !event.ctrlKey && !event.altKey) {
            const { $from, empty } = view.state.selection;
            if (!empty) return false;
            const anchor = window.getSelection()?.anchorNode ?? null;
            const anchorElement = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
            if (anchorElement?.closest(".doc-code-block, [data-block-type]") !== null) return false;
            const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, "\uFFFC");
            if ($from.parent.type.name === "codeBlock") return false;
            if (textBefore !== "" && !/\s$/.test(textBefore)) return false;
            if (!callbacksRef.current.canEditNow()) return false;
            event.preventDefault();
            const coords = view.coordsAtPos(view.state.selection.from);
            callbacksRef.current.openMention({
              top: coords.bottom + 6,
              left: Math.min(coords.left, window.innerWidth - 250),
            });
            return true;
          }
          return false;
        },
      },
      onUpdate: ({ editor: updated }: { editor: Editor }) => {
        callbacksRef.current.onUpdate(updated);
      },
      onSelectionUpdate: ({ editor: updated }: { editor: Editor }) => {
        callbacksRef.current.onSelection(updated);
      },
    }),
    [extensions, initialEditorContent, initialEditable],
  );

  const editor = useEditor(editorOptions);
  editorRef.current = editor;
  editorFocusRef.current = editor === null ? null : editor.view.dom;

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.registerPlugin(createDocSuggestionMarksPlugin(() => suggestionEntriesRef.current));
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(DOC_SUGGESTION_MARKS_KEY);
    };
  }, [editor]);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(DOC_SUGGESTION_MARKS_KEY, true));
  }, [editor, suggestionEntries]);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.registerPlugin(createDocSearchMarksPlugin(() => searchStateRef.current));
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(DOC_SEARCH_MARKS_KEY);
    };
  }, [editor]);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(DOC_SEARCH_MARKS_KEY, true));
  }, [editor, searchState]);

  useEffect(() => {
    if (searchState.query === "") return;
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed) return;
    const frame = window.requestAnimationFrame(() => {
      const active = currentEditor.view.dom.querySelector<HTMLElement>(".doc-search-match.is-active");
      active?.scrollIntoView({ block: "center" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [searchState]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openFind();
        return;
      }
      if (mod && !event.altKey && (event.key === "+" || event.key === "=")) {
        event.preventDefault();
        changeZoom(nextPageZoom(zoomRef.current, 1));
        return;
      }
      if (mod && !event.altKey && event.key === "-") {
        event.preventDefault();
        changeZoom(nextPageZoom(zoomRef.current, -1));
        return;
      }
      if (mod && !event.altKey && event.key === "0") {
        event.preventDefault();
        changeZoom(PAGE_ZOOM_DEFAULT);
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing = target !== null && target.closest("input, textarea, select, [contenteditable='true']") !== null;
      if (mod || event.altKey || typing) return;
      if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (event.key.toLowerCase() === "f") {
        event.preventDefault();
        onReadingChange(!reading);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [changeZoom, onReadingChange, openFind, reading]);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.registerPlugin(
      createDocPresenceMarksPlugin(() => {
        const client = clientRef.current;
        if (client === null) return [];
        return docPeoplePresenceOf(client.awareness.getStates(), {
          artifactId,
          tabId,
          selfConnectionId: client.doc.clientID,
        });
      }),
    );
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(DOC_PRESENCE_MARKS_KEY);
    };
  }, [editor, artifactId, tabId]);
  const presenceFollow = useDocPresenceFollow({
    targetId: presenceTargetId,
    contentKey: liveSnapshot?.shareableSeq ?? 0,
    live: liveSnapshot?.generation?.status === "active",
    enabled: canEdit && !embed && !localPermissionLost,
    editor,
    scrollerRef,
  });
  const presencePeople = useDocPeoplePresence(
    canEdit && !embed && !localPermissionLost ? clientRef.current : null,
    artifactId,
    tabId,
  );
  const headerPeople = presencePeople.map((person) => ({
    id: person.userId === "" ? person.connectionId : person.userId,
    name: person.name,
  }));

  void syncTick;
  const coordinatorSnapshot = coordinatorRef.current?.snapshot() ?? defaultCoordinatorSnapshot(localState);
  const canSuggest = (role === "owner" || role === "editor" || role === "commenter") && !localPermissionLost && !embed;
  const editableNow =
    canEdit && !localPermissionLost && !reading && !suggesting && editor !== null && coordinatorRef.current !== null;
  const suggestEditableNow = suggesting && canSuggest && !localPermissionLost && !reading && editor !== null;
  const editorEditableNow = editableNow || suggestEditableNow;
  const readOnlySession = !canEdit || localPermissionLost;
  const readOnlyView = reading || (readOnlySession && !suggesting);
  const modeValue: DocModeValue = readOnlyView ? "viewing" : suggesting && canSuggest ? "suggesting" : "editing";

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    let frame = 0;
    const update = (): void => {
      frame = 0;
      const content = editorRef.current?.view.dom ?? null;
      if (content === null) return;
      const threshold = scroller.getBoundingClientRect().top + 140;
      const headings = Array.from(content.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"));
      const headingIdOf = (heading: HTMLElement): string | null =>
        heading.getAttribute("data-node-id") ??
        heading.closest<HTMLElement>("[data-node-id]")?.getAttribute("data-node-id") ??
        null;
      let active: string | null = null;
      const maxScroll = scroller.scrollHeight - scroller.clientHeight;
      if (maxScroll > 2 && scroller.scrollTop >= maxScroll - 2) {
        const last = headings[headings.length - 1];
        active = last === undefined ? null : headingIdOf(last);
      } else {
        for (const heading of headings) {
          if (heading.getBoundingClientRect().top <= threshold) {
            active = headingIdOf(heading) ?? active;
          } else break;
        }
      }
      setActiveHeadingId(active ?? currentOutline[0]?.nodeId ?? null);
    };
    const onScroll = (): void => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, [currentOutline, editor, localState]);

  useEffect(() => {
    setClosedIndexSettingsId(null);
  }, [activeBlockId]);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    try {
      const raw = sessionStorage.getItem("artiflow:doc-ref-jump");
      if (raw === null) return;
      const pending = JSON.parse(raw) as { tabId?: string; nodeId?: string };
      if (pending.tabId !== tabId || typeof pending.nodeId !== "string") return;
      sessionStorage.removeItem("artiflow:doc-ref-jump");
      const targetNodeId = pending.nodeId;
      window.requestAnimationFrame(() => {
        const element = editor.view.dom.querySelector<HTMLElement>(`[data-node-id="${targetNodeId}"]`);
        element?.scrollIntoView({ block: "center" });
        focusBlockById(editor, targetNodeId);
      });
    } catch (error) {
      void error;
    }
  }, [editor, tabId]);

  callbacksRef.current.canEditNow = () => editableNow;
  callbacksRef.current.indexEditBlocked = () => {
    setNotice("The table of contents is generated and cannot be edited. Change the headings instead.");
  };
  callbacksRef.current.sourceKey = (event) => {
    const current = editorRef.current;
    return current !== null && !current.isDestroyed && redirectSourceBlockKey(current, event);
  };
  selectedBlocksRef.current = selectedBlocks;
  editableNowRef.current = editableNow;

  const syncActiveTable = useCallback((current: Editor): void => {
    const next = tableCellContextAtSelection(current);
    setActiveTableCell((previous) =>
      previous?.tableId === next?.tableId && previous?.cellId === next?.cellId ? previous : next,
    );
  }, []);

  const patchEditorToState = useCallback(
    (
      next: DocState,
      options: {
        selectionBefore?: SavedSelection | null;
        focusNodeId?: string | null;
        preserveMappedSelection?: boolean;
      } = {},
    ): void => {
      const currentEditor = editorRef.current;
      if (currentEditor === null || currentEditor.isDestroyed) return;
      const pendingSelection = options.selectionBefore ?? pendingHistorySelectionRef.current;
      pendingHistorySelectionRef.current = null;
      const saved = pendingSelection ?? captureSelection(currentEditor);
      const focusId = options.focusNodeId ?? pendingFocusNodeRef.current;
      if (options.focusNodeId === undefined) pendingFocusNodeRef.current = null;
      applyingEditorRef.current = true;
      try {
        applyDocStatePatch(currentEditor, next);
        if (options.preserveMappedSelection !== true || !mappedSelectionKept(currentEditor, saved)) {
          restoreSelection(currentEditor, saved);
        }
        if (focusId !== null) focusBlockById(currentEditor, focusId);
        const active = topNodeAtSelection(currentEditor);
        if (active.nodeId !== null) {
          activeBlockIdRef.current = active.nodeId;
          setActiveBlockId(active.nodeId);
        }
        setActiveBlockLabel(active.label);
        syncActiveTable(currentEditor);
      } finally {
        applyingEditorRef.current = false;
      }
    },
    [syncActiveTable],
  );

  useEffect(() => {
    if (editor === null) return;
    editor.setEditable(editorEditableNow);
  }, [editor, editorEditableNow]);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    const attributes = editorAriaAttributes(readOnlyView);
    const dom = editor.view.dom;
    dom.setAttribute("role", attributes.role ?? "textbox");
    if (attributes["aria-readonly"] !== undefined) dom.setAttribute("aria-readonly", attributes["aria-readonly"]);
    else dom.removeAttribute("aria-readonly");
    if (attributes["aria-multiline"] !== undefined) dom.setAttribute("aria-multiline", attributes["aria-multiline"]);
    else dom.removeAttribute("aria-multiline");
  }, [editor, readOnlyView]);

  useEffect(() => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed) return;
    applyingEditorRef.current = true;
    try {
      currentEditor.view.dispatch(currentEditor.state.tr.setMeta(protectionKey, true));
    } finally {
      applyingEditorRef.current = false;
    }
  }, [selectedBlocks, protectedNodes, editableNow]);

  useEffect(() => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed) return;
    currentEditor.view.dispatch(
      currentEditor.state.tr
        .setMeta(DOC_RESERVATION_REFRESH_META, true)
        .setMeta(DOC_ANNOUNCEMENT_REFRESH_META, true)
        .setMeta("addToHistory", false),
    );
  }, [reservationSignature, docAnnouncementKey]);

  useEffect(() => {
    if (!readOnlyView) return;
    setLinkOpen(false);
    setSlashState(null);
    setMentionState(null);
    setTableMenu(null);
    setTableDialog(null);
    setImageDialog(null);
    setTablePanelOpen(false);
    setSelectedBlocks([]);
    setSelectionAnchor(null);
  }, [readOnlyView, setSlashState]);

  useEffect(() => {
    if (selectedBlocks.length === 0) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (slashStateRef.current !== null) return;
      if (event.defaultPrevented) {
        const current = editorRef.current;
        const target = event.target;
        if (
          current === null ||
          current.isDestroyed ||
          !(target instanceof Node) ||
          !current.view.dom.contains(target)
        ) {
          return;
        }
      }
      setSelectedBlocks([]);
      setSelectionAnchor(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedBlocks.length]);

  useEffect(() => {
    const flush = (): void => coordinatorRef.current?.flushNow(true);
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      const snapshot = coordinatorRef.current?.snapshot();
      if (snapshot === undefined) return;
      flush();
      if (snapshot.preparationError !== null) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, []);

  const commitLocalState = useCallback(
    (
      next: DocState,
      options: {
        recordHistoryFrom?: DocState;
        fromEditor?: boolean;
        selectionBefore?: SavedSelection | null;
        forceNewHistory?: boolean;
        keepGroupHistory?: boolean;
      } = {},
    ): boolean => {
      const coordinator = coordinatorRef.current;
      if (coordinator === null) return false;
      const refreshed = refreshDocIndexBlocks(next, { tabId, tabs: tabsWithStateRef.current(next) });
      if ("value" in refreshed && refreshed.changed) next = refreshed.value;
      if (options.recordHistoryFrom !== undefined && !historyApplyingRef.current) {
        historyRef.current.record(
          { state: options.recordHistoryFrom, selection: options.selectionBefore ?? null },
          next,
          performance.now(),
          {
            forceNew: options.forceNewHistory === true || options.fromEditor !== true,
            keepGroup: options.keepGroupHistory === true,
          },
        );
      }
      const accepted = coordinator.syncFromEditor(next);
      if (!accepted) {
        patchEditorToState(coordinator.editorSnapshot(), { selectionBefore: options.selectionBefore });
        return false;
      }
      if (options.fromEditor !== true) {
        patchEditorToState(next, { selectionBefore: options.selectionBefore });
      }
      localStateRef.current = next;
      setLocalState(next);
      setHistoryTick((tick) => tick + 1);
      return true;
    },
    [patchEditorToState],
  );

  const applyTargetState = useCallback(
    (target: DocState, selectionBefore: SavedSelection | null = captureSelection(editorRef.current)): boolean => {
      const previous = localStateRef.current;
      if (docStatesSemanticallyEqual(previous, target)) return true;
      return commitLocalState(target, { recordHistoryFrom: previous, selectionBefore, forceNewHistory: true });
    },
    [commitLocalState],
  );

  const scheduleTitleRename = useCallback(
    (nextTitle: string, nodeId: string): void => {
      if (role !== "owner") return;
      if (nextTitle === "" || nextTitle.length > ARTIFACT_TITLE_LIMIT) return;
      if (nextTitle === displayTitleRef.current.trim()) return;
      titleRenamePendingRef.current = nextTitle;
      const seq = titleRenameSeqRef.current + 1;
      titleRenameSeqRef.current = seq;
      if (titleRenameTimerRef.current !== null) window.clearTimeout(titleRenameTimerRef.current);
      titleRenameTimerRef.current = window.setTimeout(() => {
        titleRenameTimerRef.current = null;
        const pending = titleRenamePendingRef.current;
        titleRenamePendingRef.current = null;
        if (pending === null || seq !== titleRenameSeqRef.current) return;
        if (pending === displayTitleRef.current.trim()) return;
        const headingNow = firstHeadingTitle(localStateRef.current);
        if (
          headingNow === null ||
          headingNow.nodeId !== nodeId ||
          !headingNow.titleLink ||
          headingNow.text.trim() !== pending
        )
          return;
        void renameArtifact(artifactId, pending).then((result) => {
          if (seq !== titleRenameSeqRef.current) return;
          if (!result.ok) {
            setNotice(result.error);
            return;
          }
          setDocTitle(result.value.title);
          void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
        });
      }, 400);
    },
    [artifactId, queryClient, role, setDocTitle],
  );

  const focusEditorFromTitle = useCallback((): void => {
    const current = editorRef.current;
    if (current === null || current.isDestroyed) return;
    const doc = current.state.doc;
    const last = doc.lastChild;
    const placeholderDoc =
      (doc.childCount === 1 && last?.type.name === "paragraph" && last.content.size === 0) ||
      (doc.childCount === 2 &&
        doc.firstChild?.type.name === "heading" &&
        doc.firstChild.attrs.level === 1 &&
        last?.type.name === "paragraph" &&
        last.content.size === 0);
    if (placeholderDoc === true && last !== null) {
      current.commands.setTextSelection(doc.content.size - last.nodeSize + 1);
    }
    current.view.focus();
  }, []);

  const applyHistoryEntry = useCallback(
    (entry: HistoryEntry, direction: "undo" | "redo"): void => {
      const current = localStateRef.current;
      const selection = entry.selection ?? null;
      pendingHistorySelectionRef.current = selection;
      let target = entry.state;
      let skippedRemoteConflict = false;
      if (entry.forward !== undefined && !docStatesSemanticallyEqual(current, entry.forward)) {
        const merged = mergeDocStates({
          base: entry.forward,
          local: current,
          remote: entry.state,
          tabId,
        });
        if (merged.ok) {
          if (merged.value.conflicts.length === 0) target = merged.value.remotePreference;
          else {
            target = merged.value.localPreference;
            skippedRemoteConflict = true;
          }
        }
      }
      const sanitized = docSanitizeReservationUndoTarget({
        current,
        target,
        reservations: reservationInfoRef.current.all,
        generationActive: reservationInfoRef.current.generationActive,
        lockedCompletedId: entry.reservationId ?? null,
      });
      const blockedByRemote =
        !docStatesSemanticallyEqual(target, current) && docStatesSemanticallyEqual(sanitized, current);
      target = sanitized;
      const blocked = skippedRemoteConflict || blockedByRemote;

      let titleToCommit: string | null = null;
      let titleRollback: string | null = null;
      const rename = entry.titleRename;
      if (rename !== undefined && role === "owner") {
        const expectedFrom = direction === "undo" ? rename.afterTitle : rename.beforeTitle;
        const desiredTo = direction === "undo" ? rename.beforeTitle : rename.afterTitle;
        const currentHeading = linkedHeadingTitle(current);
        const targetHeading = linkedHeadingTitle(target);
        const displayed = displayTitleRef.current.trim();
        const currentMatches =
          currentHeading !== null && currentHeading.nodeId === rename.nodeId && currentHeading.text === expectedFrom;
        const displayMatches = displayed === expectedFrom || displayed === desiredTo;
        const targetMatches =
          targetHeading !== null && targetHeading.nodeId === rename.nodeId && targetHeading.text === desiredTo;
        if (!currentMatches || !displayMatches || !targetMatches) {
          pendingHistorySelectionRef.current = null;
          setNotice("The title or heading changed in another session, so that step was left as it is.");
          setHistoryTick((tick) => tick + 1);
          return;
        }
        if (titleRenameTimerRef.current !== null) {
          window.clearTimeout(titleRenameTimerRef.current);
          titleRenameTimerRef.current = null;
        }
        titleRenamePendingRef.current = null;
        titleRenameSeqRef.current += 1;
        if (desiredTo !== "" && desiredTo.length <= ARTIFACT_TITLE_LIMIT && displayed !== desiredTo) {
          titleToCommit = desiredTo;
          titleRollback = displayTitleRef.current;
        }
      }

      const settleHistory = (appliedState: DocState, applied: boolean): void => {
        if (blocked) setNotice("The section changed in another session, so that step was left as it is.");
        if (blocked && !applied) {
          if (direction === "undo") historyRef.current.discardFutureTail();
          else historyRef.current.discardPastTail();
          return;
        }
        if (direction === "undo") historyRef.current.settleFutureBase(appliedState);
        else historyRef.current.settlePastBase(appliedState);
      };

      const applyTarget = (): void => {
        if (docStatesSemanticallyEqual(current, target)) {
          pendingHistorySelectionRef.current = null;
          const currentEditor = editorRef.current;
          if (currentEditor !== null && !currentEditor.isDestroyed) restoreSelection(currentEditor, selection);
          settleHistory(current, false);
          setHistoryTick((tick) => tick + 1);
          return;
        }
        historyApplyingRef.current = true;
        let applied = false;
        try {
          applied = commitLocalState(target, { selectionBefore: selection });
        } finally {
          historyApplyingRef.current = false;
        }
        settleHistory(applied ? target : localStateRef.current, applied);
        setHistoryTick((tick) => tick + 1);
      };

      if (titleToCommit === null) {
        applyTarget();
        return;
      }
      setDocTitle(titleToCommit);
      applyTarget();
      void renameArtifact(artifactId, titleToCommit).then((result) => {
        if (!result.ok) {
          setDocTitle(titleRollback ?? displayTitleRef.current);
          setNotice(result.error);
          return;
        }
        setDocTitle(result.value.title);
        void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
      });
    },
    [artifactId, commitLocalState, queryClient, role, setDocTitle, tabId],
  );

  const undoTarget = useCallback((): void => {
    if (!editableNow || historyApplyingRef.current) return;
    const entry = historyRef.current.undo({
      state: localStateRef.current,
      selection: captureSelection(editorRef.current),
    });
    if (entry === null) return;
    applyHistoryEntry(entry, "undo");
  }, [applyHistoryEntry, editableNow]);

  const redoTarget = useCallback((): void => {
    if (!editableNow || historyApplyingRef.current) return;
    const entry = historyRef.current.redo({
      state: localStateRef.current,
      selection: captureSelection(editorRef.current),
    });
    if (entry === null) return;
    applyHistoryEntry(entry, "redo");
  }, [applyHistoryEntry, editableNow]);

  callbacksRef.current.undo = undoTarget;
  callbacksRef.current.redo = redoTarget;

  const syncActiveBlockFromEditor = useCallback(
    (updated: Editor, options: { followHover?: boolean } = {}): void => {
      const active = topNodeAtSelection(updated);
      if (active.nodeId !== null) {
        activeBlockIdRef.current = active.nodeId;
        setActiveBlockId(active.nodeId);
        if (options.followHover === true) setHoverBlockId(active.nodeId);
      }
      setActiveBlockLabel(active.label);
      syncActiveTable(updated);
    },
    [syncActiveTable],
  );

  const syncLocalPresence = useCallback((currentEditor: Editor): void => {
    const client = clientRef.current;
    if (client === null || currentEditor.isDestroyed) return;
    client.setLocalPresence(localPresenceAtSelection(currentEditor));
  }, []);

  callbacksRef.current.onSelection = (updated: Editor) => {
    selectionBeforeEditRef.current = captureSelection(updated);
    syncActiveBlockFromEditor(updated, { followHover: true });
    syncLocalPresence(updated);
  };

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    syncLocalPresence(editor);
  }, [editor, localState, syncLocalPresence]);

  const enqueueSuggestionTask = useCallback((task: () => Promise<void>): Promise<void> => {
    const next = suggestionQueueRef.current.then(task, task);
    suggestionQueueRef.current = next.catch(() => {});
    return next;
  }, []);

  const withdrawActiveSuggestion = useCallback(
    (key: string): Promise<void> =>
      enqueueSuggestionTask(async () => {
        const active = activeSuggestionsRef.current.get(key);
        if (active === undefined) return;
        activeSuggestionsRef.current.delete(key);
        suggestInterventionKeysRef.current.delete(key);
        await decideDocSuggestion(artifactId, {
          tabId,
          suggestionId: active.id,
          verdict: "withdraw",
          idempotencyKey: `sug-coalesce-withdraw-${active.id}-${crypto.randomUUID()}`,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.docSuggestions(artifactId) });
      }),
    [artifactId, enqueueSuggestionTask, queryClient, tabId],
  );

  const getSuggestionCoalescer = useCallback((): DocSuggestionCoalescer => {
    if (suggestionCoalescerRef.current === null) {
      suggestionCoalescerRef.current = new DocSuggestionCoalescer({
        delayMs: 650,
        submit: (draft: DocSuggestionDraft) =>
          enqueueSuggestionTask(async () => {
            const opsKey = JSON.stringify(draft.ops);
            const active = activeSuggestionsRef.current.get(draft.key);
            if (active !== undefined && active.opsKey === opsKey) {
              setNotice("Suggestion sent for review.");
              return;
            }
            if (active !== undefined) {
              activeSuggestionsRef.current.delete(draft.key);
              await decideDocSuggestion(artifactId, {
                tabId,
                suggestionId: active.id,
                verdict: "withdraw",
                idempotencyKey: `sug-coalesce-withdraw-${active.id}-${crypto.randomUUID()}`,
              });
            }
            setNotice("Sending suggestion…");
            const result = await createDocSuggestion(artifactId, { tabId, ops: draft.ops });
            if (!result.ok) {
              suggestionCoalescerRef.current?.restore(draft, { schedule: false });
              setNotice(result.message);
              return;
            }
            if (result.id !== "") {
              activeSuggestionsRef.current.set(draft.key, { id: result.id, opsKey });
              suggestInterventionKeysRef.current.add(draft.key);
            }
            setNotice("Suggestion sent for review.");
            void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.docSuggestions(artifactId) });
          }),
      });
    }
    return suggestionCoalescerRef.current;
  }, [artifactId, enqueueSuggestionTask, queryClient, tabId]);

  useEffect(() => {
    if (suggesting) return;
    suggestionCoalescerRef.current?.flush();
    const base = suggestBaseStateRef.current;
    if (base === null) return;
    suggestBaseStateRef.current = null;
    suggestDraftStatesRef.current = [];
    suggestDraftKeyRef.current = null;
    suggestInterventionKeysRef.current.clear();
    const currentEditor = editorRef.current;
    if (currentEditor !== null && !currentEditor.isDestroyed) {
      patchEditorToState(base, { selectionBefore: captureSelection(currentEditor) });
    }
  }, [suggesting, patchEditorToState]);

  useEffect(() => {
    if (!suggesting) return;
    const active = activeSuggestionsRef.current;
    if (active.size === 0) return;
    const byId = new Map(suggestionEntries.map((entry) => [entry.id, entry] as const));
    let reverted = false;
    let baselineAdvanced = false;
    for (const [key, info] of active) {
      const entry = byId.get(info.id);
      if (entry === undefined || entry.status === "open") continue;
      active.delete(key);
      suggestInterventionKeysRef.current.delete(key);
      if (entry.status === "accepted") baselineAdvanced = true;
      else reverted = true;
    }
    if (baselineAdvanced) {
      suggestBaseStateRef.current = null;
      suggestDraftStatesRef.current = [];
      suggestDraftKeyRef.current = null;
    }
    if (reverted) {
      suggestBaseStateRef.current = null;
      suggestDraftStatesRef.current = [];
      suggestDraftKeyRef.current = null;
      suggestInterventionKeysRef.current.clear();
      const committed = coordinatorRef.current?.editorSnapshot();
      if (committed !== undefined) {
        patchEditorToState(committed, { selectionBefore: captureSelection(editorRef.current) });
        setNotice("The suggestion was rejected or withdrawn, so the text returned to the saved version.");
      }
    }
  }, [suggestionEntries, suggesting, patchEditorToState]);

  useEffect(
    () => () => {
      const coalescer = suggestionCoalescerRef.current;
      suggestionCoalescerRef.current = null;
      if (coalescer !== null) {
        coalescer.flush();
        coalescer.dispose();
      }
    },
    [artifactId, tabId],
  );

  const handleEditorUpdate = useCallback(
    (updated: Editor): void => {
      if (applyingEditorRef.current || !(editableNow || suggestEditableNow)) return;
      const coordinator = coordinatorRef.current;
      const previous = coordinator?.editorSnapshot() ?? localStateRef.current;
      const converted = editorJsonToDocState(updated.getJSON(), {
        tabId,
        mintNodeId: createDocNodeMint(previous),
      });
      if (!converted.ok) {
        setNotice("This edit cannot be represented in the structured document.");
        patchEditorToState(previous);
        return;
      }
      if (suggesting) {
        const coalescer = getSuggestionCoalescer();
        let base = suggestBaseStateRef.current ?? previous;
        if (
          suggestBaseStateRef.current !== null &&
          !docStatesSemanticallyEqual(suggestBaseStateRef.current, previous)
        ) {
          base = previous;
        }
        if (suggestBaseStateRef.current === null || suggestBaseStateRef.current !== base) {
          suggestBaseStateRef.current = base;
          suggestDraftStatesRef.current = [base];
          suggestDraftKeyRef.current = null;
        }
        const selectionAfterEdit = captureSelection(updated);
        const anchorKey =
          selectionAfterEdit?.anchorNodeId === null || selectionAfterEdit?.anchorNodeId === undefined
            ? null
            : `block:${selectionAfterEdit.anchorNodeId}`;
        const ops = suggestOperationsBetween(base, converted.value);
        if (docStatesSemanticallyEqual(base, converted.value)) {
          const key =
            suggestDraftKeyRef.current ?? anchorKey ?? suggestionKeyOf(ops) ?? activeBlockIdRef.current ?? "document";
          suggestBaseStateRef.current = null;
          suggestDraftStatesRef.current = [];
          suggestDraftKeyRef.current = null;
          suggestionCoalescerRef.current?.cancel();
          void withdrawActiveSuggestion(key);
          setNotice("");
          return;
        }
        if (ops === null) {
          setNotice("That change cannot be suggested yet; try editing text or adding a paragraph.");
          return;
        }
        const groups = groupSuggestedOperations(ops);
        const editKey =
          groups.find((group) => group.key === anchorKey)?.key ??
          groups[0]?.key ??
          suggestionKeyOf(ops) ??
          anchorKey ??
          activeBlockIdRef.current ??
          "document";
        if (suggestDraftKeyRef.current !== editKey) {
          suggestDraftStatesRef.current = [base];
          suggestDraftKeyRef.current = editKey;
        }
        suggestDraftStatesRef.current.push(converted.value);
        for (const group of groups) coalescer.push(group.key, group.ops);
        setNotice("Suggestion pending; it will be sent when you pause.");
        return;
      }
      const previousHeading = firstHeadingTitle(previous);
      let next = converted.value;
      let nextHeading = firstHeadingTitle(next);
      let clearedEditorLinkNodeId: string | null = null;
      if (
        role !== "owner" &&
        previousHeading !== null &&
        nextHeading !== null &&
        previousHeading.nodeId === nextHeading.nodeId &&
        previousHeading.titleLink &&
        nextHeading.text !== previousHeading.text
      ) {
        next = clearHeadingTitleLink(next, nextHeading.nodeId);
        nextHeading = firstHeadingTitle(next);
        if (nextHeading !== null && !nextHeading.titleLink) clearedEditorLinkNodeId = nextHeading.nodeId;
      }
      const previousActiveId = activeBlockIdRef.current;
      let selectionBefore = selectionBeforeEditRef.current;
      if (
        selectionBefore !== null &&
        selectionBefore.anchorNodeId !== null &&
        !stateNodeIds(previous).has(selectionBefore.anchorNodeId) &&
        previousActiveId !== null
      ) {
        selectionBefore = {
          anchorNodeId: previousActiveId,
          anchorOffset: 9999,
          headNodeId: previousActiveId,
          headOffset: 9999,
        };
      }
      if (docStatesSemanticallyEqual(previous, next)) {
        syncActiveBlockFromEditor(updated, { followHover: true });
        return;
      }
      let refreshedIndex = false;
      const withRefreshedIndex = refreshDocIndexBlocks(next, { tabId, tabs: tabsWithStateRef.current(next) });
      if ("value" in withRefreshedIndex && withRefreshedIndex.changed) {
        next = withRefreshedIndex.value;
        refreshedIndex = true;
      }
      const previousChange = changeBetween(previous, next);
      const revealsReservation =
        previousChange !== null &&
        previousChange.action === "text" &&
        (() => {
          const reservation = reservationInfoRef.current.all.find((entry) => entry.id === previousChange.key);
          return (
            reservation !== undefined &&
            reservation.state !== "completed" &&
            docStateBlockHoldsPlaceholder(previous, reservation.id, reservation.label)
          );
        })();
      const accepted = commitLocalState(next, {
        recordHistoryFrom: previous,
        fromEditor: true,
        selectionBefore,
        keepGroupHistory: revealsReservation,
      });
      if (accepted) {
        if (refreshedIndex) patchEditorToState(next, { selectionBefore });
        if (clearedEditorLinkNodeId !== null) {
          applyingEditorRef.current = true;
          try {
            clearEditorTitleLink(updated, clearedEditorLinkNodeId);
          } finally {
            applyingEditorRef.current = false;
          }
        }
        if (
          role === "owner" &&
          previousHeading !== null &&
          nextHeading !== null &&
          previousHeading.nodeId === nextHeading.nodeId &&
          previousHeading.titleLink &&
          nextHeading.titleLink &&
          nextHeading.text !== previousHeading.text
        ) {
          const candidate = nextHeading.text.trim();
          const candidateValid = candidate !== "" && candidate.length <= ARTIFACT_TITLE_LIMIT;
          if (candidateValid && candidate !== displayTitleRef.current.trim()) {
            scheduleTitleRename(candidate, nextHeading.nodeId);
          }
        }
        let patched = 0;
        applyingEditorRef.current = true;
        try {
          patched = applyDocNodeIds(updated, next);
        } finally {
          applyingEditorRef.current = false;
        }
        if (patched > 0) pendingFocusNodeRef.current = null;
      }
      syncActiveBlockFromEditor(updated, { followHover: true });
    },
    [
      artifactId,
      commitLocalState,
      editableNow,
      patchEditorToState,
      getSuggestionCoalescer,
      queryClient,
      role,
      scheduleTitleRename,
      suggestEditableNow,
      suggesting,
      tabId,
      syncActiveBlockFromEditor,
    ],
  );

  callbacksRef.current.onUpdate = handleEditorUpdate;

  const openLinkEditor = useCallback(() => {
    if (!editableNow) return;
    const ed = editorRef.current;
    if (ed === null || ed.isDestroyed) return;
    const { from, to } = ed.state.selection;
    if (from === to) {
      setNotice("Select some text before adding a link.");
      return;
    }
    linkRangeRef.current = { from, to };
    let existingHref = "";
    ed.state.doc.nodesBetween(from, to, (node) => {
      if (existingHref !== "") return;
      const link = node.marks.find((mark) => mark.type.name === "link");
      if (link !== undefined && typeof link.attrs.href === "string") existingHref = link.attrs.href;
    });
    setLinkValue(existingHref);
    setLinkError("");
    setLinkOpen(true);
  }, [editableNow]);

  callbacksRef.current.openLink = openLinkEditor;
  callbacksRef.current.openSlash = (position: { top: number; left: number }) => {
    if (!editableNow) return;
    setSlashState({ ...position, query: "", index: 0 });
  };
  callbacksRef.current.openMention = (position: { top: number; left: number }) => {
    if (!editableNow || mentionStateRef.current !== null) return;
    setMentionState({ ...position, query: "", index: 0, people: [] });
    void listCommentParticipants(artifactId).then((result) => {
      if (!result.ok) return;
      setMentionStateState((current) => {
        if (current === null) return null;
        const next = { ...current, people: result.value };
        mentionStateRef.current = next;
        return next;
      });
    });
  };

  useEffect(() => {
    if (slashState === null) return;
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent && event.key === "Escape") {
        setSlashState(null);
        return;
      }
      if (event instanceof PointerEvent && event.target instanceof Element) {
        if (event.target.closest("[data-doc-slash-menu]") === null) setSlashState(null);
      }
    };
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("pointerdown", close);
    };
  }, [slashState, setSlashState]);

  useEffect(() => {
    if (mentionState === null) return;
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent && event.key === "Escape") {
        setMentionState(null);
        return;
      }
      if (event instanceof PointerEvent && event.target instanceof Element) {
        if (event.target.closest("[data-doc-mention-menu]") === null) setMentionState(null);
      }
    };
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("pointerdown", close);
    };
  }, [mentionState, setMentionState]);

  useEffect(() => {
    if (notice === "") return;
    const timer = window.setTimeout(() => setNotice(""), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const firstBlockId = localState.doc.content[0]?.attrs.nodeId ?? null;
  const gutterBlockId = hoverBlockId ?? activeBlockId ?? (touchInput ? firstBlockId : null);

  const updateGutterPosition = useCallback(() => {
    const currentEditor = editorRef.current;
    const stage = stageRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || stage === null || gutterBlockId === null) {
      setGutterTop(null);
      return;
    }
    const nodes = Array.from(currentEditor.view.dom.querySelectorAll<HTMLElement>("[data-node-id]"));
    const element =
      nodes.find(
        (candidate) => candidate.dataset.nodeId === gutterBlockId && candidate.parentElement === currentEditor.view.dom,
      ) ?? nodes.find((candidate) => candidate.dataset.nodeId === gutterBlockId);
    if (element === undefined) {
      setGutterTop(null);
      return;
    }
    const rect = element.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    setGutterTop(rect.top - stageRect.top);
  }, [gutterBlockId]);

  useLayoutEffect(() => {
    updateGutterPosition();
  }, [updateGutterPosition, localState, selectedBlocks, protectedNodes, reading]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const onScroll = (): void => updateGutterPosition();
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      scroller?.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [updateGutterPosition]);

  const onEditorPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === "touch") return;
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed) return;
    const dom = currentEditor.view.dom;
    if (!(event.target instanceof Element) || !dom.contains(event.target)) return;
    let element: Element | null = event.target;
    while (element !== null && element.parentElement !== dom && element !== dom) element = element.parentElement;
    const nodeId = element instanceof HTMLElement && element.parentElement === dom ? element.dataset.nodeId : undefined;
    if (typeof nodeId === "string" && nodeId !== hoverBlockId) setHoverBlockId(nodeId);
  };

  const targetBlockIds = useCallback((): string[] => {
    if (selectedBlocks.length > 0) return selectedBlocks;
    return activeBlockId === null ? [] : [activeBlockId];
  }, [activeBlockId, selectedBlocks]);

  const blockIdsFor = useCallback(
    (blockId: string | null): string[] => {
      if (blockId !== null) {
        if (selectedBlocks.length > 0 && selectedBlocks.includes(blockId)) return selectedBlocks;
        return [blockId];
      }
      return targetBlockIds();
    },
    [selectedBlocks, targetBlockIds],
  );

  const runAction = useCallback(
    (
      action: (state: DocState) => BlockActionResult,
      options: { focusNew?: boolean; restoreFocus?: boolean } = {},
    ): BlockActionResult | null => {
      if (!editableNow) return null;
      const selectionBefore = captureSelection(editorRef.current);
      const result = action(localStateRef.current);
      if (!result.ok) {
        setNotice("The action could not be applied.");
        return result;
      }
      const focusId = result.focusNodeId ?? (options.focusNew === true ? result.newNodeId : undefined);
      if (focusId !== undefined) pendingFocusNodeRef.current = focusId;
      if (!applyTargetState(result.value, selectionBefore)) {
        pendingFocusNodeRef.current = null;
        return result;
      }
      if (options.restoreFocus === true || options.focusNew === true) {
        const currentEditor = editorRef.current;
        if (currentEditor !== null && !currentEditor.isDestroyed) {
          if (focusId !== undefined) {
            focusBlockById(currentEditor, focusId);
            window.requestAnimationFrame(() => {
              const latest = editorRef.current;
              if (latest === null || latest.isDestroyed) return;
              if (latest.view.dom.contains(document.activeElement)) return;
              focusBlockById(latest, focusId);
            });
          } else {
            restoreSelection(currentEditor, selectionBefore);
            currentEditor.view.focus();
          }
        }
      }
      const ids = stateNodeIds(localStateRef.current);
      setSelectedBlocks((current) => current.filter((id) => ids.has(id)));
      return result;
    },
    [applyTargetState, editableNow],
  );

  const imageResize = useCallback(
    (nodeId: string, width: number): void => {
      runAction((state) => updateImageBlock(state, nodeId, { width }), { restoreFocus: false });
    },
    [runAction],
  );
  callbacksRef.current.imageResize = imageResize;

  const insertImageFromSource = useCallback(
    async (
      load: () => Promise<{ ok: true; asset: { sha256: string } } | { ok: false; error: string }>,
      afterNodeId: string | null,
    ): Promise<string | null> => {
      setNotice("Uploading image…");
      const loaded = await load();
      if (!loaded.ok) {
        setNotice(`That image could not be used. Try PNG, JPEG, WebP or GIF.`);
        return null;
      }
      const applied = runAction(
        (state) => insertImageBlockAfter(state, afterNodeId, { sha256: loaded.asset.sha256 }, { replaceEmpty: true }),
        { focusNew: true },
      );
      if (applied === null || !applied.ok) {
        setNotice("The image could not be inserted.");
        return null;
      }
      setNotice("Image inserted.");
      return applied.newNodeId ?? afterNodeId;
    },
    [runAction],
  );

  callbacksRef.current.imageFiles = (files, afterNodeId) => {
    void (async () => {
      let target = afterNodeId;
      for (const file of files) {
        if (!editableNowRef.current) break;
        const next = await insertImageFromSource(() => uploadDocImage(artifactId, file), target);
        if (next !== null) target = next;
      }
    })();
  };

  callbacksRef.current.imageUrl = (url, afterNodeId) => {
    void (async () => {
      await insertImageFromSource(() => importDocImageUrl(artifactId, url), afterNodeId);
    })();
  };

  const openTableMenuAt = useCallback((position: { x: number; y: number; tableId: string; cellId: string }): void => {
    const currentRange = tableRangeRef.current;
    const range =
      currentRange !== null &&
      currentRange.tableId === position.tableId &&
      currentRange.anchorCellId !== currentRange.headCellId
        ? { anchorCellId: currentRange.anchorCellId, headCellId: currentRange.headCellId }
        : null;
    const disabled: Partial<Record<TableActionId, string>> = {};
    for (const item of TABLE_ACTION_ITEMS) {
      const reason = tableActionDisabledReason(localStateRef.current, item.id, {
        cellId: position.cellId,
        range,
      });
      if (reason !== undefined) disabled[item.id] = reason;
    }
    setTableMenu({ ...position, disabled });
  }, []);

  const executeTableAction = useCallback(
    (action: TableActionId, cellId: string): void => {
      if (!editableNow) return;
      if (action === "copy_markdown" || action === "copy_tsv") {
        const format = action === "copy_markdown" ? "markdown" : "tsv";
        const text = tableCopyText(localStateRef.current, cellId, format);
        if (text === null) {
          setNotice("The table could not be copied.");
          return;
        }
        if (navigator.clipboard?.writeText !== undefined) {
          void navigator.clipboard.writeText(text).then(
            () => setNotice(`Copied table as ${format === "markdown" ? "Markdown" : "TSV"}.`),
            () => setNotice("Could not copy the table."),
          );
        }
        return;
      }
      const currentRange = tableRangeRef.current;
      const range =
        currentRange !== null && currentRange.anchorCellId !== currentRange.headCellId
          ? { anchorCellId: currentRange.anchorCellId, headCellId: currentRange.headCellId }
          : null;
      runAction((state) => applyTableAction(state, action, { cellId, range }), { restoreFocus: true });
    },
    [editableNow, runAction],
  );

  callbacksRef.current.tableContextMenu = (event: MouseEvent): boolean => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return false;
    const context = tableCellContextAtTarget(currentEditor, event.target);
    if (context === null) return false;
    event.preventDefault();
    const currentRange = tableRangeRef.current;
    const keepRange =
      currentRange !== null &&
      currentRange.tableId === context.tableId &&
      (currentRange.anchorCellId === context.cellId || currentRange.headCellId === context.cellId);
    if (!keepRange) {
      tableRangeRef.current = {
        tableId: context.tableId,
        anchorCellId: context.cellId,
        headCellId: context.cellId,
      };
    }
    focusTableCell(currentEditor, context.cellId, false);
    openTableMenuAt({ x: event.clientX, y: event.clientY, ...context });
    return true;
  };

  callbacksRef.current.tableClick = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return;
    const context = tableCellContextAtTarget(currentEditor, event.target);
    if (context === null) {
      if (!event.shiftKey) tableRangeRef.current = null;
      return;
    }
    const currentRange = tableRangeRef.current;
    if (event.shiftKey && currentRange !== null && currentRange.tableId === context.tableId) {
      tableRangeRef.current = { ...currentRange, headCellId: context.cellId };
      return;
    }
    tableRangeRef.current = {
      tableId: context.tableId,
      anchorCellId: context.cellId,
      headCellId: context.cellId,
    };
    const selectionCell = tableCellContextAtSelection(currentEditor);
    if (selectionCell?.cellId !== context.cellId) {
      focusTableCell(currentEditor, context.cellId, true);
    }
  };

  const isFormulaCellContext = (context: TableCellContext): boolean => {
    const table = findDocTable(localStateRef.current, context.tableId);
    if (table === null) return false;
    const columnIndex = tableColumnIndexForCell(localStateRef.current, context.cellId);
    return columnIndex !== null && table.attrs.columns[columnIndex]?.type === "formula";
  };

  callbacksRef.current.tableKey = (event: KeyboardEvent): boolean => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return false;
    const selectionContext = tableCellContextAtSelection(currentEditor);
    if (
      selectionContext !== null &&
      isFormulaCellContext(selectionContext) &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.key !== "Tab" &&
      event.key !== "Escape" &&
      (event.key.length === 1 || event.key === "Backspace" || event.key === "Delete" || event.key === "Enter")
    ) {
      event.preventDefault();
      return true;
    }
    const isMenuKey = (event.key === "F10" && event.shiftKey) || event.key === "ContextMenu";
    if (isMenuKey) {
      const context = tableCellContextAtSelection(currentEditor);
      if (context === null) return false;
      event.preventDefault();
      tableRangeRef.current = {
        tableId: context.tableId,
        anchorCellId: context.cellId,
        headCellId: context.cellId,
      };
      const element = currentEditor.view.dom.querySelector<HTMLElement>(
        `td[data-node-id="${context.cellId}"], th[data-node-id="${context.cellId}"]`,
      );
      const rect = element?.getBoundingClientRect();
      openTableMenuAt({
        x: rect === undefined ? 24 : rect.left + 12,
        y: rect === undefined ? 24 : rect.bottom + 4,
        ...context,
      });
      return true;
    }
    if (event.key === "Tab" || event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (event.metaKey || event.ctrlKey || event.altKey) return false;
      return moveTableSelection(currentEditor, event);
    }
    return false;
  };

  callbacksRef.current.tableTextInput = (): boolean => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return false;
    const context = tableCellContextAtSelection(currentEditor);
    return context !== null && isFormulaCellContext(context);
  };

  callbacksRef.current.tablePaste = (event: ClipboardEvent): boolean => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return false;
    const context = tableCellContextAtSelection(currentEditor);
    if (context === null) return false;
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (text === "") return false;
    const tabular = /\t|\r?\n/.test(text);
    if (!tabular) {
      if (isFormulaCellContext(context)) {
        event.preventDefault();
        return true;
      }
      return false;
    }
    event.preventDefault();
    const preview = applyTablePaste(localStateRef.current, context.tableId, context.cellId, text);
    if (!preview.ok) {
      setNotice("The table could not be pasted.");
      return true;
    }
    runAction((state) => applyTablePaste(state, context.tableId, context.cellId, text));
    setNotice(tablePasteNotice(preview));
    return true;
  };

  const selectBlock = (blockId: string, range: boolean, toggle: boolean): void => {
    setActiveBlockId(blockId);
    setHoverBlockId(blockId);
    if (range && selectionAnchor !== null) {
      const blocks = localStateRef.current.doc.content.map((node) => node.attrs.nodeId);
      const start = blocks.indexOf(selectionAnchor);
      const end = blocks.indexOf(blockId);
      if (start !== -1 && end !== -1) {
        const [from, to] = start <= end ? [start, end] : [end, start];
        setSelectedBlocks(blocks.slice(from, to + 1));
        return;
      }
    }
    setSelectionAnchor(blockId);
    setSelectedBlocks((current) => {
      if (toggle) {
        return current.includes(blockId) ? current.filter((id) => id !== blockId) : [...current, blockId];
      }
      return current.includes(blockId) && current.length > 1 ? current.filter((id) => id !== blockId) : [blockId];
    });
  };

  const updateProtection = useCallback(
    async (add: string[], remove: string[]): Promise<void> => {
      if (!canEdit || (add.length === 0 && remove.length === 0)) return;
      const result = await saveDocProtection(artifactId, { tabId, add, remove });
      if (!result.ok) {
        setNotice("Protection could not be updated.");
        return;
      }
      setProtectedNodes(result.protectedNodes);
    },
    [artifactId, canEdit, setProtectedNodes, tabId],
  );

  const toggleProtectionForTarget = (targets: string[] = targetBlockIds()): void => {
    if (targets.length === 0 || !canEdit) return;
    const currentlyProtected = targets.filter((id) => protectedNodesRef.current.includes(id));
    const unprotected = targets.filter((id) => !protectedNodesRef.current.includes(id));
    if (currentlyProtected.length === targets.length) void updateProtection([], targets);
    else void updateProtection(unprotected, []);
  };

  const moveSelected = (direction: -1 | 1, ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => moveBlocks(state, ids, direction));
  };

  const duplicateSelected = (ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => duplicateBlocks(state, ids));
  };

  const deleteSelected = (ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => deleteBlocks(state, ids));
    setSelectedBlocks([]);
  };

  const formatSelected = (mark: DocMark | "clear", ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => formatBlocks(state, ids, mark));
  };

  const convertSelected = (kind: BlockActionKind, ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => setBlocksType(state, ids, kind));
  };

  const insertWithFocus = useCallback(
    (afterId: string | null, kind: Exclude<InsertItemId, "image" | "reference">): void => {
      if (!editableNow || isRichInsertId(kind)) return;
      runAction(
        (state) =>
          insertBlockAfter(state, afterId, kind, {
            replaceEmpty: true,
            tabs: tabsWithStateRef.current(state),
            tabId,
          }),
        { focusNew: true },
      );
    },
    [editableNow, runAction, tabId],
  );

  const requestInsert = useCallback(
    (afterId: string | null, kind: InsertItemId): void => {
      if (!editableNow) return;
      if (kind === "reference") {
        setReferenceDialog({ mode: "inline" });
        return;
      }
      if (kind === "table") {
        setTableDialog({ afterId });
        return;
      }
      if (isInlineInsertId(kind)) {
        setRichDialog({ mode: "inline", kind });
        return;
      }
      if (kind === "callout" || kind === "toggle") {
        setRichDialog({ mode: "block", afterId, kind });
        return;
      }
      if (kind === "image") {
        setImageDialog({ mode: "insert", afterId });
        return;
      }
      insertWithFocus(afterId, kind);
    },
    [editableNow, insertWithFocus],
  );

  const insertAfterActive = (kind: InsertItemId): void => {
    requestInsert(activeBlockId, kind);
  };

  const insertAfterBlock = (blockId: string | null, kind: InsertItemId): void => {
    requestInsert(blockId, kind);
  };

  const insertSlashItem = (kind: InsertItemId): void => {
    setSlashState(null);
    requestInsert(activeBlockId, kind);
  };

  const submitTableDialog = (rows: number, columns: number): void => {
    const pending = tableDialog;
    setTableDialog(null);
    if (pending === null || !editableNow) return;
    editorRef.current?.view.focus();
    runAction((state) => insertTableBlockAfter(state, pending.afterId, { rows, columns }, { replaceEmpty: true }), {
      focusNew: true,
    });
  };

  const submitRichDialog = (payload: RichInsertPayload): void => {
    const pending = richDialog;
    setRichDialog(null);
    if (pending === null || !editableNow) return;
    if (pending.mode === "block") {
      if (payload.kind !== "callout" && payload.kind !== "toggle") return;
      runAction(
        (state) =>
          insertBlockAfter(state, pending.afterId, payload.kind, {
            replaceEmpty: true,
            ...(payload.kind === "callout"
              ? { callout: { kind: payload.calloutKind, title: payload.title } }
              : { toggle: { title: payload.title, open: payload.open } }),
          }),
        { focusNew: true },
      );
      return;
    }
    const current = editorRef.current;
    if (current === null || current.isDestroyed) return;
    if (payload.kind === "date") {
      current
        .chain()
        .focus()
        .insertContent({ type: "date", attrs: { nodeId: null, start: payload.start, end: payload.end } })
        .run();
      return;
    }
    if (payload.kind === "mention") {
      current
        .chain()
        .focus()
        .insertContent({ type: "mention", attrs: { nodeId: null, label: payload.label, userId: payload.userId } })
        .run();
      return;
    }
    if (payload.kind !== "localSelect") return;
    current
      .chain()
      .focus()
      .insertContent({
        type: "localSelect",
        attrs: { nodeId: null, options: payload.options, values: [], multiple: payload.multiple },
      })
      .run();
  };

  const jumpToTabNode = useCallback(
    (targetTabId: string, targetNodeId: string): void => {
      try {
        sessionStorage.setItem("artiflow:doc-ref-jump", JSON.stringify({ tabId: targetTabId, nodeId: targetNodeId }));
      } catch (error) {
        void error;
      }
      void navigate({
        to: "/edit/$artifactId",
        params: { artifactId },
        search: editorTabSearch(targetTabId),
      });
    },
    [navigate],
  );

  const followRef = useCallback(
    (targetNodeId: string): void => {
      const current = editorRef.current;
      if (current === null || current.isDestroyed) return;
      const found = positionOfNodeId(current, targetNodeId);
      if (found === null) {
        const elsewhere = referenceEntriesRef.current.find(
          (entry) => entry.nodeId === targetNodeId && entry.tabId !== tabId,
        );
        if (elsewhere !== undefined) {
          jumpToTabNode(elsewhere.tabId, targetNodeId);
          return;
        }
        setNotice("That section no longer exists.");
        return;
      }
      const element = current.view.dom.querySelector<HTMLElement>(`[data-node-id="${targetNodeId}"]`);
      element?.scrollIntoView({ block: "center" });
      focusBlockById(current, targetNodeId);
    },
    [jumpToTabNode, tabId],
  );
  callbacksRef.current.followRef = followRef;

  const selectHeading = useCallback((nodeId: string): void => {
    const current = editorRef.current;
    if (current === null || current.isDestroyed) return;
    const element = current.view.dom.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`);
    const scroller = scrollerRef.current;
    if (element !== null && scroller !== null) {
      const scrollerRect = scroller.getBoundingClientRect();
      const elementRect = element.getBoundingClientRect();
      const top = scroller.scrollTop + (elementRect.top - scrollerRect.top) - 24;
      scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    } else {
      element?.scrollIntoView({ block: "start" });
    }
    focusBlockById(current, nodeId);
  }, []);

  const moveSection = (headingNodeId: string, direction: "up" | "down"): void => {
    if (!editableNow) return;
    const result = moveDocSection(localStateRef.current, headingNodeId, direction, { tabId });
    if (!result.ok) {
      setNotice("The section could not be moved.");
      return;
    }
    applyTargetState(result.value, captureSelection(editorRef.current));
  };

  const insertReference = (entry: { nodeId: string; title: string; tabId?: string }, afterId?: string | null): void => {
    if (!editableNow) return;
    const current = editorRef.current;
    const label = entry.title === "" ? "Untitled section" : entry.title;
    if (afterId === undefined) {
      if (current === null || current.isDestroyed) return;
      const selection = current.state.selection.$from;
      const parentName = selection.parent.type.name;
      if (parentName === "heading") {
        let headingId: string | null = null;
        for (let depth = selection.depth; depth > 0; depth -= 1) {
          const node = selection.node(depth);
          if (node.type.name !== "heading") continue;
          const candidate = node.attrs.nodeId;
          if (typeof candidate === "string" && candidate !== "") headingId = candidate;
          break;
        }
        runAction((state) => insertReferenceAfter(state, headingId ?? activeBlockId, entry.nodeId, label));
        return;
      }
      if (parentName === "paragraph") {
        const mint = createDocNodeMint(localStateRef.current);
        const inserted = current
          .chain()
          .focus()
          .insertContent({
            type: "internalRef",
            attrs: { nodeId: mint(), targetNodeId: entry.nodeId, label },
          })
          .run();
        if (!inserted) setNotice("The reference could not be inserted here.");
        return;
      }
    }
    runAction((state) =>
      insertReferenceAfter(state, afterId === undefined ? activeBlockId : afterId, entry.nodeId, label),
    );
  };

  const applyIndexConfig = (config: DocIndexConfig): void => {
    if (activeBlockId === null) return;
    if (!editableNow) return;
    const blockId = activeBlockId;
    const result = runAction(
      (state) => {
        const updated = setDocIndexConfig(state, blockId, config, {
          tabId,
          tabs: tabsWithStateRef.current(state),
        });
        if (!updated.ok) return { ok: false, reason: updated.reason };
        return { ok: true, value: updated.value };
      },
      { focusNew: false },
    );
    if (result !== null && !result.ok) setNotice("The table of contents could not be updated.");
  };

  const applyReplacedState = (
    previous: DocState,
    nextState: DocState,
    outcome: { replacements: number; skippedLocked: number },
  ): DocReplaceOutcome => {
    if (outcome.replacements === 0) return outcome;
    const beforeTitle = linkedHeadingTitle(previous);
    const accepted = applyTargetState(nextState, captureSelection(editorRef.current));
    if (!accepted) return { error: "unsaved" };
    const afterTitle = linkedHeadingTitle(nextState);
    if (
      role === "owner" &&
      beforeTitle !== null &&
      afterTitle !== null &&
      beforeTitle.nodeId === afterTitle.nodeId &&
      beforeTitle.text !== afterTitle.text
    ) {
      const nextTitle = afterTitle.text.trim();
      if (
        nextTitle !== "" &&
        nextTitle.length <= ARTIFACT_TITLE_LIMIT &&
        nextTitle !== displayTitleRef.current.trim()
      ) {
        setDocTitle(nextTitle);
        void renameArtifact(artifactId, nextTitle).then((renamed) => {
          if (!renamed.ok) {
            setNotice(renamed.error);
            return;
          }
          setDocTitle(renamed.value.title);
          void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
        });
      }
    }
    return outcome;
  };

  const replaceGlobally = (input: {
    query: string;
    replacement: string;
    caseSensitive: boolean;
  }): DocReplaceOutcome => {
    if (!editableNow) return { error: "read_only" };
    const previous = localStateRef.current;
    const result = replaceAllDoc(previous, {
      query: input.query,
      replacement: input.replacement,
      caseSensitive: input.caseSensitive,
      lockedNodeIds: protectedNodesRef.current,
    });
    if (!result.ok) return { error: result.reason };
    return applyReplacedState(previous, result.value.state, {
      replacements: result.value.replacements,
      skippedLocked: result.value.skippedLocked,
    });
  };

  const replaceSingleMatch = (match: DocSearchMatch, replacement: string): DocReplaceOutcome => {
    if (!editableNow) return { error: "read_only" };
    const previous = localStateRef.current;
    const result = replaceDocMatch(previous, {
      blockNodeId: match.blockNodeId,
      start: match.start,
      end: match.end,
      replacement,
      lockedNodeIds: protectedNodesRef.current,
    });
    if (!result.ok) return { error: result.reason };
    return applyReplacedState(previous, result.value.state, {
      replacements: result.value.replacements,
      skippedLocked: result.value.skippedLocked,
    });
  };

  const slashKey = useCallback(
    (event: KeyboardEvent): boolean => {
      const current = slashStateRef.current;
      if (current === null) return false;
      const items = filterSlashItems(current.query);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setSlashState({ ...current, index: moveSlashIndex(current.index, delta, items.length) });
        return true;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const item = items[Math.min(current.index, Math.max(0, items.length - 1))];
        if (item !== undefined) insertSlashItem(item.id);
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlashState(null);
        return true;
      }
      if (event.key === "Backspace") {
        event.preventDefault();
        if (current.query === "") setSlashState(null);
        else setSlashState({ ...current, query: current.query.slice(0, -1), index: 0 });
        return true;
      }
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
        event.preventDefault();
        setSlashState({ ...current, query: current.query + event.key, index: 0 });
        return true;
      }
      return false;
    },
    [insertSlashItem, setSlashState],
  );

  const mentionPeople = mentionState === null ? [] : mentionState.people;
  const filteredPeople = useMemo(() => {
    if (mentionState === null) return [];
    const needle = mentionState.query.trim().toLowerCase();
    if (needle === "") return mentionPeople;
    return mentionPeople.filter(
      (person) => person.name.toLowerCase().includes(needle) || person.id.toLowerCase().includes(needle),
    );
  }, [mentionPeople, mentionState]);
  const insertMentionPerson = useCallback(
    (person: { id: string; name: string }): void => {
      setMentionState(null);
      const current = editorRef.current;
      if (current === null || current.isDestroyed) return;
      current
        .chain()
        .focus()
        .insertContent({ type: "mention", attrs: { nodeId: null, label: person.name, userId: person.id } })
        .run();
    },
    [setMentionState],
  );
  const mentionKey = useCallback(
    (event: KeyboardEvent): boolean => {
      const current = mentionStateRef.current;
      if (current === null) return false;
      const needle = current.query.trim().toLowerCase();
      const items =
        needle === ""
          ? current.people
          : current.people.filter(
              (person) => person.name.toLowerCase().includes(needle) || person.id.toLowerCase().includes(needle),
            );
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const index = items.length === 0 ? 0 : moveSlashIndex(current.index, delta, items.length);
        setMentionState({ ...current, index });
        return true;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const person = items[Math.min(current.index, Math.max(0, items.length - 1))];
        if (person !== undefined) insertMentionPerson(person);
        else setMentionState(null);
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMentionState(null);
        return true;
      }
      if (event.key === "Backspace") {
        event.preventDefault();
        if (current.query === "") setMentionState(null);
        else setMentionState({ ...current, query: current.query.slice(0, -1), index: 0 });
        return true;
      }
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
        event.preventDefault();
        setMentionState({ ...current, query: current.query + event.key, index: 0 });
        return true;
      }
      return false;
    },
    [insertMentionPerson, setMentionState],
  );
  callbacksRef.current.mentionKey = mentionKey;
  callbacksRef.current.slashKey = slashKey;
  callbacksRef.current.suggestUndo = (): boolean => {
    if (!suggesting) return false;
    const states = suggestDraftStatesRef.current;
    if (states.length <= 1) {
      setNotice("Nothing to undo in Suggesting mode.");
      return true;
    }
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed) return true;
    const selectionBefore = captureSelection(currentEditor);
    states.pop();
    const target = states[states.length - 1];
    const base = states[0];
    if (target === undefined || base === undefined) return true;
    patchEditorToState(target, { selectionBefore });
    const ops = suggestOperationsBetween(base, target);
    if (ops === null) {
      for (const key of suggestInterventionKeysRef.current) void withdrawActiveSuggestion(key);
      suggestionCoalescerRef.current?.cancel();
      suggestBaseStateRef.current = null;
      suggestDraftStatesRef.current = [];
      suggestDraftKeyRef.current = null;
      suggestInterventionKeysRef.current.clear();
      setNotice("Suggestion undone and withdrawn.");
      return true;
    }
    const groups = groupSuggestedOperations(ops);
    const nextKeys = new Set(groups.map((group) => group.key));
    for (const key of suggestInterventionKeysRef.current) {
      if (!nextKeys.has(key)) void withdrawActiveSuggestion(key);
    }
    for (const group of groups) suggestionCoalescerRef.current?.push(group.key, group.ops);
    setNotice("Suggestion pending; it will be sent when you pause.");
    return true;
  };

  const applyLink = (remove: boolean): void => {
    const currentEditor = editorRef.current;
    const range = linkRangeRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || range === null) {
      setLinkOpen(false);
      return;
    }
    if (remove) {
      const linkType = currentEditor.schema.marks.link;
      if (linkType !== undefined) {
        const transaction = currentEditor.state.tr.removeMark(range.from, range.to, linkType);
        currentEditor.view.dispatch(transaction);
      }
      currentEditor.view.focus();
      setLinkOpen(false);
      setLinkValue("");
      setLinkError("");
      return;
    }
    const href = normalizeLinkHref(linkValue);
    if (href === null) {
      setLinkError("Enter a full URL, such as https://example.com.");
      return;
    }
    currentEditor.chain().focus().setTextSelection(range).setMark("link", { href, title: null }).run();
    setLinkOpen(false);
    setLinkError("");
  };

  const openLinkInEditorState = (): void => {
    openLinkEditor();
  };

  const openCurrentLink = (): void => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed) return;
    const href = normalizeLinkHref(linkValue);
    if (href === null) {
      setLinkError("Enter a full URL, such as https://example.com.");
      return;
    }
    followDocumentLink(currentEditor.view, href);
    setLinkOpen(false);
    setLinkError("");
    currentEditor.view.focus();
  };

  const activeConflict = coordinatorSnapshot.conflicts[0] ?? null;

  const onPermissionCheckRef = useRef(onPermissionCheck);
  onPermissionCheckRef.current = onPermissionCheck;

  const sessionKey = sessionUser === null ? null : `${sessionUser.id}:${artifactId}:${tabId}`;

  useEffect(() => {
    if (sessionUser === null || sessionKey === null || !canEdit) return;
    const local = browserDocLocalStorage();
    const sessionStorage = browserDocSessionStorage();
    const outboxStorage = new DocLocalOutbox({ userId: sessionUser.id, artifactId, tabId, local });
    const draftStore = new DocLocalDraftStore({ userId: sessionUser.id, artifactId, tabId, local });
    draftStoreRef.current = draftStore;
    const storedRaw = outboxStorage.load();
    const identity = loadDocSyncIdentity({
      userId: sessionUser.id,
      artifactId,
      tabId,
      outboxRaw: storedRaw,
      session: sessionStorage,
    });
    const client = openDocSyncClient({
      origin: window.location.origin,
      artifactId,
      tabId,
      user: { id: sessionUser.id, name: sessionUser.name ?? "Someone", kind: "person", surface: "web" },
      sessionId: identity.sessionId,
      incarnation: identity.incarnation,
      storage: outboxStorage,
      autoReconnect: true,
      reconnectDelayMs: 400,
    });
    clientRef.current = client;
    let coordinator: DocSyncCoordinator;
    coordinator = new DocSyncCoordinator({
      tabId,
      transport: client,
      initial: initialDocument.doc,
      initialSeq: initialDocument.seq ?? 0,
      mintNodeId: () => createDocNodeMint(coordinator.editorSnapshot())(),
      draftStore,
      onEditorState: (next) => {
        patchEditorToState(next, { preserveMappedSelection: true });
        localStateRef.current = next;
        setLocalState(next);
      },
      onChange: () => setSyncTick((tick) => tick + 1),
      onNotice: (text) => setNotice(text),
      onRejected: (ack) => {
        if (ack.kind === "forbidden") {
          setLocalPermissionLost(true);
          onPermissionCheckRef.current?.();
        }
      },
    });
    coordinatorRef.current = coordinator;
    const draft = draftStore.load();
    if (draft !== null) coordinator.hydrateDraft(draft);
    else coordinator.hydrateOutbox(client.outbox());
    const unsubscribe = client.subscribe((event) => {
      if (event.type === "connection") {
        coordinator.handleConnection(event.status);
        return;
      }
      if (event.type === "title") {
        setDocTitle(event.title);
        return;
      }
      if (event.type === "state") {
        coordinator.handleStateEvent(event.state);
        return;
      }
      if (event.type === "ack") {
        coordinator.handleAck(event.ack);
        return;
      }
      if (event.type === "conflict" && event.ack.status === "conflict") {
        coordinator.handleConflict(event.ack);
      }
    });
    const refreshPresenceMarks = (): void => {
      const currentEditor = editorRef.current;
      if (currentEditor === null || currentEditor.isDestroyed) return;
      currentEditor.view.dispatch(currentEditor.state.tr.setMeta(DOC_PRESENCE_MARKS_KEY, true));
    };
    client.awareness.on("change", refreshPresenceMarks);
    const currentEditor = editorRef.current;
    if (currentEditor !== null && !currentEditor.isDestroyed) {
      client.setLocalPresence(localPresenceAtSelection(currentEditor));
    }
    refreshPresenceMarks();
    client.connect();
    coordinator.handleConnection(client.connection());
    setSyncTick((tick) => tick + 1);
    return () => {
      client.awareness.off("change", refreshPresenceMarks);
      coordinator.flushNow(true);
      unsubscribe();
      coordinator.dispose();
      if (coordinatorRef.current === coordinator) coordinatorRef.current = null;
      if (draftStoreRef.current === draftStore) draftStoreRef.current = null;
      if (clientRef.current === client) clientRef.current = null;
      client.close();
    };
  }, [sessionKey, artifactId, tabId, canEdit, initialDocument, patchEditorToState, role, setDocTitle]);

  const readerTitleQuery = useQuery({
    queryKey: ["doc-reader-title", artifactId],
    queryFn: async (): Promise<string | null> => {
      const result = await getArtifactDetail(artifactId);
      if (!result.ok) return null;
      const nextTitle = result.value.title;
      return typeof nextTitle === "string" && nextTitle.trim() !== "" ? nextTitle : null;
    },
    enabled: !canEdit && !embed && !localPermissionLost && browserOnline,
    refetchInterval: 750,
  });

  useEffect(() => {
    const nextTitle = readerTitleQuery.data;
    if (nextTitle === null || nextTitle === undefined) return;
    setDocTitle(nextTitle);
  }, [readerTitleQuery.data, setDocTitle]);

  const readerDocumentQuery = useQuery({
    queryKey: queryKeys.artifact.document(artifactId, tabId),
    queryFn: () => getDocument(artifactId, tabId),
    enabled: readerRefresh && !localPermissionLost && browserOnline,
    refetchInterval: 1000,
    refetchIntervalInBackground: false,
    staleTime: 0,
    retry: false,
  });

  useEffect(() => {
    if (!readerRefresh || localPermissionLost || !browserOnline) return;
    const result = readerDocumentQuery.data;
    if (result === undefined) return;
    if (!result.ok) {
      if (result.code === "forbidden" || result.code === "not_found" || result.code === "unauthorized") {
        setLocalPermissionLost(true);
        onPermissionCheckRef.current?.();
      }
      return;
    }
    const document = result.value;
    if (!isDocDocument(document) || document.readOnly !== true) return;
    const seq = document.seq;
    if (typeof seq === "number") {
      if (readerAppliedSeqRef.current !== null && seq < readerAppliedSeqRef.current) return;
      readerAppliedSeqRef.current = seq;
    }
    const next = document.doc;
    if (typeof document.title === "string" && document.title.trim() !== "") setDocTitle(document.title);
    if (docStatesSemanticallyEqual(localStateRef.current, next)) return;
    const currentEditor = editorRef.current;
    const selectionBefore = captureSelection(currentEditor);
    const scroller = scrollerRef.current;
    const content = currentEditor !== null && !currentEditor.isDestroyed ? currentEditor.view.dom : null;
    const anchor =
      scroller !== null && content !== null
        ? captureReaderScroll({ scroller, content, stableIds: stateNodeIds(next) })
        : null;
    const scrollTop = scroller?.scrollTop ?? 0;
    localStateRef.current = next;
    setLocalState(next);
    patchEditorToState(next, { selectionBefore });
    if (scroller !== null && content !== null) {
      const restored = restoreReaderScroll({ scroller, content, anchor });
      if (restored !== null) {
        window.requestAnimationFrame(() => {
          if (scrollerRef.current !== scroller) return;
          if (Math.abs(scroller.scrollTop - restored) > 1) return;
          restoreReaderScroll({ scroller, content, anchor });
        });
      } else {
        scroller.scrollTop = scrollTop;
      }
    }
  }, [browserOnline, localPermissionLost, patchEditorToState, readerDocumentQuery.data, readerRefresh, setDocTitle]);

  const historyWasOpenRef = useRef(false);
  useEffect(() => {
    if (historyOpen) {
      historyWasOpenRef.current = true;
      return;
    }
    if (!historyWasOpenRef.current) return;
    historyWasOpenRef.current = false;
    focusVisibleToggle("History");
  }, [historyOpen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (document.querySelector("[data-doc-suggestions], [data-doc-comments], [data-doc-history]") !== null) return;
      const intent = docEscapeIntent({
        tablePanelOpen,
        linkOpen,
        dialogOpen: imageDialog !== null || richDialog !== null || tableDialog !== null,
        tableMenuOpen: tableMenu !== null,
        slashOpen: slashStateRef.current !== null,
        selectionCount: selectedBlocks.length,
        handleMenuOpen,
        sidePanelOpen: findOpen || referenceDialog !== null || shortcutsOpen,
      });
      if (intent === null) return;
      event.preventDefault();
      if (intent === "tablePanel") {
        closeTablePanel();
        return;
      }
      if (intent === "link") {
        closeLinkEditor();
        return;
      }
      if (referenceDialog !== null) {
        setReferenceDialog(null);
        return;
      }
      if (shortcutsOpen) {
        setShortcutsOpen(false);
        return;
      }
      closeFind();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    findOpen,
    referenceDialog,
    shortcutsOpen,
    closeFind,
    selectedBlocks.length,
    imageDialog,
    richDialog,
    tableDialog,
    tableMenu,
    tablePanelOpen,
    linkOpen,
    handleMenuOpen,
    closeTablePanel,
    closeLinkEditor,
  ]);

  const activeTools = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (current === null) {
        return {
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          highlight: false,
          subscript: false,
          superscript: false,
          code: false,
          link: false,
          bulletList: false,
          orderedList: false,
          taskList: false,
          codeBlock: false,
        };
      }
      return {
        bold: current.isActive("bold"),
        italic: current.isActive("italic"),
        underline: current.isActive("underline"),
        strike: current.isActive("strike"),
        highlight: current.isActive("highlight"),
        subscript: current.isActive("subscript"),
        superscript: current.isActive("superscript"),
        code: current.isActive("code"),
        link: current.isActive("link"),
        bulletList: current.isActive("bulletList"),
        orderedList: current.isActive("orderedList"),
        taskList: current.isActive("taskList"),
        codeBlock: current.isActive("codeBlock"),
      };
    },
  });

  const disabledReason = !canEdit
    ? "Read-only access"
    : localPermissionLost
      ? "Your edit permission changed"
      : reading
        ? "Switch to Editing to change the document"
        : suggesting
          ? "Suggesting mode: write in the document to propose a change"
          : editor === null
            ? "Loading editor"
            : undefined;
  const canUndo = historyRef.current.canUndo && disabledReason === undefined;
  const canRedo = historyRef.current.canRedo && disabledReason === undefined;
  void historyTick;
  const tableActionContext =
    activeTableCell === null
      ? null
      : {
          cellId: activeTableCell.cellId,
          range:
            tableRangeRef.current !== null &&
            tableRangeRef.current.tableId === activeTableCell.tableId &&
            tableRangeRef.current.anchorCellId !== tableRangeRef.current.headCellId
              ? {
                  anchorCellId: tableRangeRef.current.anchorCellId,
                  headCellId: tableRangeRef.current.headCellId,
                }
              : null,
        };
  const tableActionDisabledFor = (id: TableActionId): string | undefined =>
    tableActionContext === null
      ? "The cursor is not inside a table"
      : tableActionDisabledReason(localState, id, tableActionContext);
  const runToolbarTableAction = (id: TableActionId): void => {
    if (activeTableCell === null) return;
    executeTableAction(id, activeTableCell.cellId);
  };

  const activeImageNode = docImageNodeOf(localState, activeBlockId);
  const activeBlockNode = activeBlockId === null ? null : findDocNode(localState, activeBlockId);
  const activeTextBlock =
    activeBlockNode !== null && (activeBlockNode.type === "paragraph" || activeBlockNode.type === "heading")
      ? activeBlockNode
      : null;
  const activeAlignment: "left" | "center" | "right" | null =
    activeImageNode !== null
      ? (activeImageNode.attrs.alignment ?? "left")
      : activeTextBlock !== null
        ? (activeTextBlock.attrs.alignment ?? "left")
        : null;
  const alignmentDisabledReason =
    disabledReason ?? (activeAlignment === null ? "Place the cursor in text or select an image" : undefined);
  const applyAlignment = (alignment: "left" | "center" | "right"): void => {
    if (!editableNow) return;
    if (activeImageNode !== null) {
      runAction(
        (state) =>
          updateImageBlock(state, activeImageNode.attrs.nodeId, {
            alignment: alignment === "left" ? null : alignment,
          }),
        { restoreFocus: true },
      );
      return;
    }
    if (activeTextBlock !== null) {
      runAction((state) => setTextAlignment(state, [activeTextBlock.attrs.nodeId], alignment), {
        restoreFocus: true,
      });
      return;
    }
    setNotice("Place the cursor in text or select an image to align it.");
  };
  const activeImageUrl = activeImageNode === null ? "" : docAssetUrl(artifactId, activeImageNode.attrs.sha256);
  const downloadActiveImage = (): void => {
    if (activeImageNode === null) return;
    const url = docAssetUrl(artifactId, activeImageNode.attrs.sha256);
    void (async () => {
      try {
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) {
          setNotice("The image could not be downloaded.");
          return;
        }
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = objectUrl;
        const extension = (blob.type.split("/")[1] ?? "img").replace("jpeg", "jpg");
        anchor.download = `image-${activeImageNode.attrs.sha256.slice(0, 8)}.${extension}`;
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(objectUrl);
        setNotice("Image downloaded.");
      } catch {
        setNotice("The image could not be downloaded.");
      }
    })();
  };
  const imageDialogNode = imageDialog?.mode === "replace" ? docImageNodeOf(localState, imageDialog.nodeId) : null;

  const runCommand = (run: (current: Editor) => void): void => {
    const current = editorRef.current;
    if (current === null || current.isDestroyed || disabledReason !== undefined) return;
    run(current);
  };

  const indentList = (direction: -1 | 1): void => {
    runCommand((current) => {
      const { $from } = current.state.selection;
      for (let depth = $from.depth; depth > 0; depth -= 1) {
        const node = $from.node(depth);
        if (node.type.name === "listItem" || node.type.name === "taskItem") {
          const command = direction === 1 ? sinkListItem(node.type) : liftListItem(node.type);
          command(current.state, current.view.dispatch);
          current.view.focus();
          return;
        }
      }
      setNotice(
        direction === 1
          ? "Place the cursor in a list item to indent it."
          : "Place the cursor in a list item to outdent it.",
      );
    });
  };

  const publishDocument = async (): Promise<void> => {
    if (publishing || !canEdit || localPermissionLost) return;
    setPublishing(true);
    coordinatorRef.current?.flushNow(true);
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const snap = coordinatorRef.current?.snapshot();
      if (snap === undefined || (!snap.localPending && !snap.queuedPending)) break;
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }
    const result = await publishDocTab(artifactId, tabId);
    setPublishing(false);
    if (!result.ok) {
      if (result.error === "no_pending_operations") {
        setNotice("No unpublished changes to publish.");
        return;
      }
      if (result.error === "concurrent_edit") {
        setNotice("The document changed while publishing. Try again.");
        return;
      }
      if (result.status === 403) {
        setNotice("You do not have permission to publish.");
        return;
      }
      setNotice("The document could not be published. Try again.");
      return;
    }
    setNotice(`Published version ${result.revisionNumber}.`);
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.tabs(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.docHistory(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.revisions(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.document(artifactId, tabId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
  };

  const syncView = deriveDocSyncView({
    readOnly: readOnlySession,
    browserOnline,
    connection: coordinatorSnapshot.connection,
    localPending: coordinatorSnapshot.localPending,
    queuedPending: coordinatorSnapshot.queuedPending,
    hasConflict: coordinatorSnapshot.hasConflict,
    rejected: coordinatorSnapshot.rejected,
    preparationFailed: coordinatorSnapshot.preparationError !== null,
  });
  const connectionLabel = syncView.connectionLabel;
  const saveLabel = syncView.saveLabel;
  const statusTone = syncView.tone;

  useEffect(() => {
    const next = syncView.announcement;
    if (next === lastAnnouncementRef.current) return;
    lastAnnouncementRef.current = next;
    setAnnouncement(next ?? "");
  }, [syncView.announcement]);

  const targetIds = targetBlockIds();
  const gutterLabel = blockLabelOf(
    localStateRef.current.doc.content.find((node) => node.attrs.nodeId === gutterBlockId),
  );
  const gutterTargetIds = blockIdsFor(gutterBlockId);
  const gutterProtected = gutterBlockId !== null && protectedNodes.includes(gutterBlockId);
  const onlyContent = initialDocument.doc.doc.content[0];
  const autoFocusTitle =
    displayTitle === "Untitled document" ||
    (initialDocument.doc.doc.content.length === 1 &&
      onlyContent?.type === "paragraph" &&
      (onlyContent.content?.length ?? 0) === 0);
  const slashItems = slashState === null ? [] : filterSlashItems(slashState.query);
  const slashActiveIndex =
    slashItems.length === 0 || slashState === null ? 0 : Math.min(slashState.index, slashItems.length - 1);

  const readDropTarget = (_clientX: number, clientY: number): void => {
    const currentEditor = editorRef.current;
    const stage = stageRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || stage === null) return;
    const elements = Array.from(currentEditor.view.dom.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && typeof child.dataset.nodeId === "string",
    );
    if (elements.length === 0) {
      dropRef.current = null;
      setDropIndicator(null);
      return;
    }
    const blocks = localStateRef.current.doc.content.map((node) => node.attrs.nodeId);
    const stageRect = stage.getBoundingClientRect();
    const firstRect = elements[0]!.getBoundingClientRect();
    if (clientY <= firstRect.top) {
      const index = blocks.indexOf(elements[0]!.dataset.nodeId ?? "");
      dropRef.current = { insertionIndex: index === -1 ? 0 : index };
      setDropIndicator({ top: firstRect.top - stageRect.top });
      return;
    }
    for (let position = 0; position < elements.length; position += 1) {
      const element = elements[position]!;
      const rect = element.getBoundingClientRect();
      const index = blocks.indexOf(element.dataset.nodeId ?? "");
      if (index === -1) continue;
      if (clientY < rect.top) {
        dropRef.current = { insertionIndex: index };
        setDropIndicator({ top: rect.top - stageRect.top });
        return;
      }
      if (clientY <= rect.bottom) {
        const after = clientY > rect.top + rect.height / 2;
        dropRef.current = { insertionIndex: after ? index + 1 : index };
        setDropIndicator({ top: (after ? rect.bottom : rect.top) - stageRect.top });
        return;
      }
    }
    const lastElement = elements[elements.length - 1]!;
    const lastRect = lastElement.getBoundingClientRect();
    const lastIndex = blocks.indexOf(lastElement.dataset.nodeId ?? "");
    dropRef.current = { insertionIndex: lastIndex === -1 ? blocks.length : lastIndex + 1 };
    setDropIndicator({ top: lastRect.bottom - stageRect.top });
  };

  const onHandlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (gutterBlockId === null) return;
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      selectBlock(gutterBlockId, event.shiftKey, event.metaKey || event.ctrlKey);
      return;
    }
    if (disabledReason !== undefined || event.button !== 0) return;
    event.preventDefault();
    const ids = selectedBlocks.includes(gutterBlockId) && selectedBlocks.length > 0 ? selectedBlocks : [gutterBlockId];
    dragRef.current = {
      blockId: gutterBlockId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
      pointerId: event.pointerId,
      ids,
    };
    if (typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const onHandlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const info = dragRef.current;
    if (info === null || info.pointerId !== event.pointerId) return;
    if (!info.dragging && Math.hypot(event.clientX - info.startX, event.clientY - info.startY) > 5) {
      info.dragging = true;
      setDragBlockId(info.blockId);
      setHandleMenuOpen(false);
    }
    if (info.dragging) readDropTarget(event.clientX, event.clientY);
  };

  const onHandlePointerEnd = (event: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean): void => {
    const info = dragRef.current;
    if (info === null || info.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (
      typeof event.currentTarget.releasePointerCapture === "function" &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (cancelled || info.dragging) {
      const drop = dropRef.current;
      dropRef.current = null;
      setDropIndicator(null);
      setDragBlockId(null);
      if (!cancelled && drop !== null) {
        runAction((state) => moveBlocksToIndex(state, info.ids, drop.insertionIndex));
      }
      return;
    }
    setHandleMenuOpen(true);
  };

  const tableDataErrorText = (reason: string): string => {
    const messages: Record<string, string> = {
      invalid_formula: "This formula is not complete.",
      unknown_column: "The formula references an unknown column.",
      formula_cycle: "The formula cannot reference itself.",
      invalid_attribute: "The column settings are not valid.",
      selection_missing: "Select another cell first.",
      merged_cells: "A table with merged cells cannot grow by pasting.",
      limit_exceeded: "The pasted block exceeds the table limits.",
      empty_clipboard: "The clipboard has no table data.",
    };
    return messages[reason] ?? "The change could not be applied.";
  };

  const commitTableDataAction = (action: (state: DocState) => BlockActionResult): string | undefined => {
    if (!editableNow) return disabledReason ?? "The table is not editable";
    const preview = action(localStateRef.current);
    if (!preview.ok) return tableDataErrorText(preview.reason);
    runAction(action);
    return undefined;
  };

  const panelTable = activeTableCell === null ? null : findDocTable(localState, activeTableCell.tableId);

  const panelUpdateColumn = (columnIndex: number, patch: TableColumnPatch): string | undefined => {
    if (activeTableCell === null) return undefined;
    const tableId = activeTableCell.tableId;
    return commitTableDataAction((state) => applyTableColumnUpdate(state, tableId, columnIndex, patch));
  };

  const panelUpdateCell = (cellId: string, text: string): string | undefined => {
    if (activeTableCell === null) return undefined;
    const tableId = activeTableCell.tableId;
    return commitTableDataAction((state) => applyTableCellText(state, tableId, cellId, text));
  };

  const panelPaste = (cellId: string, text: string): string | undefined => {
    if (activeTableCell === null || !editableNow) return "The table is not editable";
    const tableId = activeTableCell.tableId;
    const preview = applyTablePaste(localStateRef.current, tableId, cellId, text);
    if (!preview.ok) return tableDataErrorText(preview.reason);
    runAction((state) => applyTablePaste(state, tableId, cellId, text));
    setNotice(tablePasteNotice(preview));
    return undefined;
  };

  const copyLocalChanges = (): void => {
    let text = "";
    try {
      text = renderDocPlainText(localStateRef.current, { tabId });
    } catch {
      setNotice("The changes could not be copied.");
      return;
    }
    if (navigator.clipboard?.writeText === undefined) {
      setNotice("The changes could not be copied.");
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => setNotice("Changes copied."),
      () => setNotice("The changes could not be copied."),
    );
  };

  const selectedIndex = (() => {
    if (activeBlockId === null) return null;
    for (const block of localState.doc.content as unknown[]) {
      if (typeof block !== "object" || block === null) continue;
      const record = block as { attrs?: { nodeId?: unknown } };
      if (record.attrs?.nodeId !== activeBlockId) continue;
      const config = indexConfigOf(record);
      if (config !== null) return { nodeId: activeBlockId, config };
    }
    return null;
  })();
  const gutterHeading = (() => {
    if (gutterBlockId === null) return null;
    for (const block of localState.doc.content as unknown[]) {
      if (typeof block !== "object" || block === null) continue;
      const record = block as { type?: unknown; attrs?: { nodeId?: unknown; level?: unknown } };
      if (record.type === "heading" && record.attrs?.nodeId === gutterBlockId) return true;
    }
    return false;
  })();
  const docShortcuts = artifactShortcuts(
    "doc",
    artifactControlsOf({
      access: role,
      artifact: "doc",
      entry: "app",
      phase: "ready",
      playing: reading,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
  );

  return (
    <div
      className={`doc-editor-shell relative flex h-dvh w-full flex-col overflow-hidden bg-bg text-fg${agentPillVisible ? " doc-agent-active" : ""}`}
      data-doc-editor=""
      style={{ "--doc-page-zoom": String(zoom) } as CSSProperties}
    >
      <DocHeader
        artifactId={artifactId}
        title={displayTitle}
        revisionNumber={initial.revisionNumber}
        embed={embed}
        role={role}
        canEdit={canEdit}
        localPermissionLost={localPermissionLost}
        connectionLabel={connectionLabel}
        saveLabel={saveLabel}
        statusTone={statusTone}
        announcement={announcement}
        onReconnect={clientRef.current === null ? undefined : () => clientRef.current?.reconnect()}
        autoFocusTitle={autoFocusTitle}
        onNotice={setNotice}
        currentTabId={tabId}
        onTitleEnter={focusEditorFromTitle}
        onTitleRenamed={(nextTitle) => {
          if (role !== "owner") return;
          setDocTitle(nextTitle);
          const headingNow = firstHeadingTitle(localStateRef.current);
          if (headingNow !== null && headingNow.titleLink) {
            runAction((state) => setBlockPlainText(state, headingNow.nodeId, nextTitle), {
              focusNew: false,
            });
          } else {
            setNotice("The document name changed. The heading is independent and keeps its own text.");
          }
        }}
        commentsControl={
          <>
            <DocComments
              ref={commentsRef}
              artifactId={artifactId}
              tabId={tabId}
              revisionId={initialDocument.revisionId}
              canCreate={
                (role === "owner" || role === "editor" || role === "commenter") && !localPermissionLost && !embed
              }
              commentLocked={localPermissionLost || embed}
              editor={editor}
              state={localState}
              documentSeq={coordinatorSnapshot.serverSeq}
              currentUserId={sessionUser?.id ?? null}
              onNotice={setNotice}
              layout="inline"
            />
            <DocSuggestions
              artifactId={artifactId}
              tabId={tabId}
              role={role}
              locked={localPermissionLost || embed}
              currentUserId={sessionUser?.id ?? null}
              documentSeq={coordinatorSnapshot.serverSeq}
              onNotice={setNotice}
              onEntriesChange={setSuggestionEntries}
              ref={suggestionsRef}
            />
          </>
        }
        historyOpen={historyOpen}
        onToggleHistory={() => setHistoryOpen((open) => !open)}
        onPublish={() => void publishDocument()}
        publishing={publishing}
        onOpenFind={openFind}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onReload={() => window.location.reload()}
        onToggleFullScreen={() => onReadingChange(!reading)}
        canDelete={role === "owner" && !embed && !localPermissionLost}
        people={canEdit && !embed && !localPermissionLost ? headerPeople : undefined}
      />
      {canEdit && !embed && !localPermissionLost ? (
        <DocPresenceBar
          artifactId={artifactId}
          tabId={tabId}
          client={clientRef.current}
          snapshot={liveSnapshot}
          targetId={presenceTargetId}
          saveLabel={saveLabel}
          following={presenceFollow.following}
          onFollow={presenceFollow.follow}
          onStopFollowing={presenceFollow.stopFollowing}
          onVisibleChange={setAgentPillVisible}
        />
      ) : null}
      {localPermissionLost ? (
        <div role="status" className="doc-permission-bar">
          <p className="m-0 min-w-0 flex-1 text-[12.5px] text-fg">
            Your edit permission changed. What you had not saved is kept on this device.
          </p>
          <button type="button" className="doc-secondary-button" onClick={copyLocalChanges}>
            Copy my changes
          </button>
        </div>
      ) : null}
      {readOnlyView ? null : (
        <div className="doc-toolbar-row relative z-20 flex shrink-0 items-start justify-center gap-2 px-3 pt-1.5">
          <DocToolbar
            activeTools={activeTools ?? null}
            activeBlockLabel={activeBlockLabel}
            disabledReason={disabledReason}
            canUndo={canUndo}
            canRedo={canRedo}
            linkOpen={linkOpen}
            onUndo={undoTarget}
            onRedo={redoTarget}
            onConvert={(kind) => convertSelected(kind)}
            onCommand={(command) => runCommand((current) => current.chain().focus().toggleMark(command).run())}
            onLink={openLinkInEditorState}
            onIndent={indentList}
            onInsert={insertAfterActive}
            activeAlignment={activeAlignment}
            alignmentDisabledReason={alignmentDisabledReason}
            onAlign={applyAlignment}
            onInsertImage={() => {
              if (!editableNow || disabledReason !== undefined) return;
              setImageDialog({ mode: "insert", afterId: activeBlockId });
            }}
            tableCellActive={activeTableCell !== null}
            tableActionDisabled={tableActionDisabledFor}
            onTableAction={runToolbarTableAction}
            tablePanelOpen={tablePanelOpen}
            onToggleTableData={() => {
              if (activeTableCell === null) return;
              setTablePanelOpen((open) => !open);
            }}
            returnFocus={editorFocusRef}
            keepFocusOnPointerOpen={touchInput}
          />
          {compact ? (
            <DocModeSelector
              compact
              mode={modeValue}
              canEdit={canEdit}
              canSuggest={canSuggest}
              localPermissionLost={localPermissionLost}
              onEditing={() => {
                if (canEdit && !localPermissionLost) {
                  setSuggesting(false);
                  onReadingChange(false);
                }
              }}
              onSuggesting={() => {
                setSuggesting(true);
                onReadingChange(false);
              }}
              onViewing={() => {
                setSuggesting(false);
                onReadingChange(true);
              }}
              returnFocus={editorFocusRef}
            />
          ) : (
            <div className="doc-mode-dock absolute top-1.5 right-4">
              <DocModeSelector
                mode={modeValue}
                canEdit={canEdit}
                canSuggest={canSuggest}
                localPermissionLost={localPermissionLost}
                onEditing={() => {
                  if (canEdit && !localPermissionLost) {
                    setSuggesting(false);
                    onReadingChange(false);
                  }
                }}
                onSuggesting={() => {
                  setSuggesting(true);
                  onReadingChange(false);
                }}
                onViewing={() => {
                  setSuggesting(false);
                  onReadingChange(true);
                }}
                returnFocus={editorFocusRef}
              />
            </div>
          )}
        </div>
      )}
      {readOnlyView ? (
        <div
          className={
            compact
              ? "doc-toolbar-row relative z-20 flex shrink-0 items-start justify-end px-3 pt-1.5"
              : "doc-mode-row relative z-20 flex h-[46px] shrink-0 items-start justify-end px-4"
          }
        >
          <DocModeSelector
            compact={compact}
            mode={modeValue}
            canEdit={canEdit}
            canSuggest={canSuggest}
            localPermissionLost={localPermissionLost}
            onEditing={() => {
              if (canEdit && !localPermissionLost) {
                setSuggesting(false);
                onReadingChange(false);
              }
            }}
            onSuggesting={() => {
              setSuggesting(true);
              onReadingChange(false);
            }}
            onViewing={() => {
              setSuggesting(false);
              onReadingChange(true);
            }}
            returnFocus={editorFocusRef}
          />
        </div>
      ) : null}
      {activeImageNode !== null ? (
        <DocImagePanel
          artifactId={artifactId}
          image={{
            nodeId: activeImageNode.attrs.nodeId,
            sha256: activeImageNode.attrs.sha256,
            alt: activeImageNode.attrs.alt,
            caption: activeImageNode.attrs.caption,
            width: activeImageNode.attrs.width,
            alignment: activeImageNode.attrs.alignment,
            link: activeImageNode.attrs.link ?? null,
          }}
          disabledReason={disabledReason}
          onApply={(details) => {
            const result = runAction(
              (state) =>
                updateImageBlock(state, activeImageNode.attrs.nodeId, {
                  alt: details.alt,
                  caption: details.caption,
                  link: details.link,
                }),
              { restoreFocus: false },
            );
            return result === null || result.ok ? null : result.reason;
          }}
          onWidth={(width) => {
            runAction((state) => updateImageBlock(state, activeImageNode.attrs.nodeId, { width }), {
              restoreFocus: false,
            });
          }}
          onAlign={(alignment) => applyAlignment(alignment)}
          onReplace={() => setImageDialog({ mode: "replace", nodeId: activeImageNode.attrs.nodeId })}
          onRemove={() => {
            runAction((state) => deleteBlocks(state, [activeImageNode.attrs.nodeId]), { restoreFocus: false });
          }}
          onOpen={() => {
            if (activeImageUrl === "") return;
            const target = new URL(activeImageUrl, window.location.origin);
            if (target.origin !== window.location.origin) return;
            const anchor = document.createElement("a");
            anchor.href = target.pathname + target.search;
            anchor.target = "_blank";
            anchor.rel = "noopener noreferrer";
            anchor.click();
          }}
          onCopyLink={() => {
            if (activeImageUrl === "") return;
            const absolute = new URL(activeImageUrl, window.location.origin).toString();
            if (navigator.clipboard?.writeText === undefined) {
              setNotice("The image link could not be copied.");
              return;
            }
            void navigator.clipboard.writeText(absolute).then(
              () => setNotice("Image link copied."),
              () => setNotice("The image link could not be copied."),
            );
          }}
          onDownload={downloadActiveImage}
        />
      ) : null}
      {linkOpen && !readOnlyView ? (
        <div role="dialog" aria-label="Link editor" className="doc-link-bar">
          <label className="text-[12px] font-medium text-fg-muted" htmlFor="doc-link-url">
            Link URL
          </label>
          <input
            id="doc-link-url"
            aria-label="Link URL"
            autoFocus
            className="doc-link-input"
            value={linkValue}
            placeholder="Paste or type a URL"
            onChange={(event) => {
              setLinkValue(event.target.value);
              setLinkError("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyLink(false);
              }
              if (event.key === "Escape") {
                setLinkOpen(false);
                editorRef.current?.view.focus();
              }
            }}
          />
          {normalizeLinkHref(linkValue) === null ? null : (
            <button type="button" className="doc-secondary-button" onClick={openCurrentLink}>
              Open link
            </button>
          )}
          <button type="button" className="doc-primary-button" onClick={() => applyLink(false)}>
            Apply link
          </button>
          <button type="button" className="doc-secondary-button" onClick={() => applyLink(true)}>
            Remove link
          </button>
          <button
            type="button"
            className="doc-secondary-button"
            onClick={() => {
              setLinkOpen(false);
              editorRef.current?.view.focus();
            }}
          >
            Cancel
          </button>
          {linkError === "" ? null : (
            <span role="alert" className="w-full text-[12px] text-danger-text">
              {linkError}
            </span>
          )}
        </div>
      ) : null}
      {!readOnlyView && selectedBlocks.length > 0 ? (
        <DocSelectionBar
          selectedCount={selectedBlocks.length}
          canEdit={canEdit}
          allProtected={targetIds.length > 0 && targetIds.every((id) => protectedNodes.includes(id))}
          onMove={(direction) => moveSelected(direction)}
          onDuplicate={() => duplicateSelected()}
          onBold={() => formatSelected({ type: "bold" })}
          onClearFormat={() => formatSelected("clear")}
          onConvert={(kind) => convertSelected(kind)}
          onToggleProtection={() => toggleProtectionForTarget()}
          onCopy={copySelectedPlainText}
          onDelete={() => deleteSelected()}
          onClear={() => {
            setSelectedBlocks([]);
            setSelectionAnchor(null);
          }}
          returnFocus={editorFocusRef}
        />
      ) : null}
      {activeConflict !== null ? (
        <div role="alert" className="doc-conflict-bar">
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[13px] font-medium text-fg">{conflictTitleOf(activeConflict)}</p>
            <p className="mt-0.5 mb-0 text-[12px] text-fg-muted">{conflictDetailOf(activeConflict)}</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <div className="rounded-lg border border-line-strong bg-bg-raised px-3 py-2">
                <p className="m-0 text-[10.5px] font-semibold tracking-[0.06em] text-fg-subtle uppercase">
                  Incoming version
                </p>
                <p data-testid="doc-conflict-remote" className="mt-1 mb-0 text-[12.5px] whitespace-pre-wrap text-fg">
                  {activeConflict.remoteText || "(removed remotely)"}
                </p>
              </div>
              <div className="rounded-lg border border-line-strong bg-bg-raised px-3 py-2">
                <p className="m-0 text-[10.5px] font-semibold tracking-[0.06em] text-fg-subtle uppercase">Your draft</p>
                <p data-testid="doc-conflict-local" className="mt-1 mb-0 text-[12.5px] whitespace-pre-wrap text-fg">
                  {activeConflict.localText || "(deleted locally)"}
                </p>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="doc-primary-button"
              onClick={() => {
                coordinatorRef.current?.resolveKeepBoth();
              }}
            >
              Keep both
            </button>
            {coordinatorSnapshot.conflicts.length > 1 ? (
              <span className="text-[12px] text-fg-subtle">
                +{coordinatorSnapshot.conflicts.length - 1} more conflicts
              </span>
            ) : null}
          </div>
        </div>
      ) : coordinatorSnapshot.preparationError !== null ? (
        <div role="alert" className="doc-conflict-bar">
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[13px] font-medium text-fg">The last change could not be saved</p>
            <p className="mt-0.5 mb-0 text-[12px] text-fg-muted">
              Pending changes could not be prepared ({coordinatorSnapshot.preparationError}). Your draft stays in the
              editor; undo the last change or reload after fixing it.
            </p>
          </div>
          <button type="button" className="doc-primary-button" onClick={() => coordinatorRef.current?.flushNow(true)}>
            Retry
          </button>
        </div>
      ) : coordinatorSnapshot.rejected ? (
        <div role="alert" className="doc-conflict-bar">
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[13px] font-medium text-fg">The last change was not saved</p>
            <p className="mt-0.5 mb-0 text-[12px] text-fg-muted">
              {coordinatorSnapshot.rejectedReason ?? "The server refused the change."} Your draft stays in the editor
              until you retry.
            </p>
          </div>
          <button type="button" className="doc-primary-button" onClick={() => coordinatorRef.current?.retryRejected()}>
            Retry
          </button>
        </div>
      ) : null}
      {notice !== "" ? (
        <div role="status" aria-live="polite" className="doc-notice">
          {notice}
        </div>
      ) : null}
      <div className="doc-editor-body relative flex min-h-0 flex-1 overflow-hidden">
        <div className="doc-editor-workspace relative min-w-0 flex-1 overflow-hidden">
          <div
            ref={scrollerRef}
            className="doc-editor-scroller h-full min-w-0 overflow-y-auto overflow-x-hidden"
            onPointerMove={onEditorPointerMove}
          >
            <div ref={stageRef} className="doc-stage relative mx-auto my-8 w-full max-w-[840px] px-4 sm:px-[72px]">
              {dropIndicator !== null ? (
                <div
                  className="doc-drop-indicator"
                  data-testid="doc-drop-indicator"
                  aria-hidden="true"
                  style={{ top: dropIndicator.top } as CSSProperties}
                />
              ) : null}
              {!readOnlyView && gutterTop !== null && gutterBlockId !== null ? (
                <div className="doc-gutter" style={{ top: gutterTop } as CSSProperties}>
                  <div className="doc-gutter-insert">
                    <DropdownMenu
                      label="Insert block below"
                      side="bottom"
                      align="start"
                      className="doc-scroll-menu"
                      returnFocus={touchInput ? editorFocusRef : undefined}
                      trigger={
                        <button
                          type="button"
                          aria-label="Insert block below"
                          className="doc-gutter-button"
                          disabled={disabledReason !== undefined}
                        >
                          <Icon name="plus" className="size-4" />
                        </button>
                      }
                    >
                      {BLOCK_INSERT_ITEMS.map((item) => (
                        <DropdownMenuItem
                          key={item.id}
                          icon={item.icon}
                          onSelect={() => {
                            if (disabledReason !== undefined) return;
                            insertAfterBlock(gutterBlockId, item.id);
                          }}
                        >
                          {item.label}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenu>
                  </div>
                  <DropdownMenu
                    label="Block actions"
                    side="bottom"
                    align="start"
                    className="doc-scroll-menu"
                    returnFocus={touchInput ? editorFocusRef : undefined}
                    open={handleMenuOpen}
                    onOpenChange={setHandleMenuOpen}
                    keepFocusOnPointerOpen={touchInput}
                    trigger={
                      <button
                        type="button"
                        aria-label={`Block actions: ${gutterLabel}`}
                        className="doc-gutter-button doc-gutter-handle"
                        data-dragging={dragBlockId === gutterBlockId ? "true" : undefined}
                        onPointerDown={onHandlePointerDown}
                        onPointerMove={onHandlePointerMove}
                        onPointerUp={(event) => onHandlePointerEnd(event, false)}
                        onPointerCancel={(event) => onHandlePointerEnd(event, true)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setHandleMenuOpen(true);
                          }
                        }}
                      >
                        <span aria-hidden="true" className="doc-grip">
                          ⋮⋮
                        </span>
                      </button>
                    }
                  >
                    <DropdownMenuItem
                      icon="check"
                      onSelect={() => {
                        if (gutterBlockId !== null) selectBlock(gutterBlockId, false, true);
                      }}
                    >
                      {selectedBlocks.includes(gutterBlockId ?? "") ? "Deselect block" : "Select block"}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem icon="chev-up" onSelect={() => moveSelected(-1, gutterTargetIds)}>
                      Move block up
                    </DropdownMenuItem>
                    <DropdownMenuItem icon="chev" onSelect={() => moveSelected(1, gutterTargetIds)}>
                      Move block down
                    </DropdownMenuItem>
                    {gutterHeading && gutterBlockId !== null ? (
                      <>
                        <DropdownMenuItem
                          icon="chev-up"
                          disabledReason={
                            docSectionOrderAfterMove(localState, gutterBlockId, "up") === null
                              ? "This section cannot move further up"
                              : undefined
                          }
                          onSelect={() => moveSection(gutterBlockId, "up")}
                        >
                          Move section up
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          icon="chev"
                          disabledReason={
                            docSectionOrderAfterMove(localState, gutterBlockId, "down") === null
                              ? "This section cannot move further down"
                              : undefined
                          }
                          onSelect={() => moveSection(gutterBlockId, "down")}
                        >
                          Move section down
                        </DropdownMenuItem>
                      </>
                    ) : null}
                    <DropdownMenuItem icon="copy" onSelect={() => duplicateSelected(gutterTargetIds)}>
                      Duplicate block
                    </DropdownMenuItem>
                    {gutterHeading ? (
                      <DropdownMenuItem
                        icon="link"
                        onSelect={() => setReferenceDialog({ mode: "block", afterId: gutterBlockId })}
                      >
                        Reference to section
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    {STYLE_ITEMS.map((item) => (
                      <DropdownMenuItem
                        key={item.id}
                        icon={item.icon}
                        onSelect={() => convertSelected(item.id, gutterTargetIds)}
                      >
                        Turn into {item.label}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem icon="lock" onSelect={() => toggleProtectionForTarget(gutterTargetIds)}>
                      {gutterProtected ? "Unprotect" : "Protect from MCP edits"}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      icon="trash"
                      danger
                      onSelect={() => {
                        if (gutterBlockId !== null) deleteSelected(gutterTargetIds);
                      }}
                    >
                      Delete block
                    </DropdownMenuItem>
                  </DropdownMenu>
                </div>
              ) : null}
              {editor === null ? (
                <p className="text-[14px] text-fg-muted">Loading editor…</p>
              ) : (
                <>
                  <BubbleMenu
                    editor={editor}
                    options={{
                      placement: "top",
                      offset: 8,
                      flip: { fallbackPlacements: ["bottom"], boundary: scrollerRef.current ?? undefined, padding: 8 },
                      shift: { boundary: scrollerRef.current ?? undefined, padding: 8 },
                      scrollTarget: scrollerRef.current ?? undefined,
                    }}
                    shouldShow={({ from, to, view, state }) =>
                      editableNow && view.hasFocus() && from < to && state.doc.textBetween(from, to).trim() !== ""
                    }
                  >
                    <Toolbar
                      label="Selection actions"
                      floating
                      className="gap-0.5 bg-bg-raised p-1"
                      onMouseDown={(event) => event.preventDefault()}
                    >
                      <ToolbarButton
                        label="Bold"
                        icon="bold"
                        pressed={activeTools?.bold === true}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => runCommand((current) => current.chain().focus().toggleMark("bold").run())}
                      />
                      <ToolbarButton
                        label="Italic"
                        icon="italic"
                        pressed={activeTools?.italic === true}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => runCommand((current) => current.chain().focus().toggleMark("italic").run())}
                      />
                      <ToolbarButton
                        label="Strikethrough"
                        icon="strike"
                        pressed={activeTools?.strike === true}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => runCommand((current) => current.chain().focus().toggleMark("strike").run())}
                      />
                      <ToolbarButton
                        label="Inline code"
                        icon="code"
                        pressed={activeTools?.code === true}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => runCommand((current) => current.chain().focus().toggleMark("code").run())}
                      />
                      <ToolbarButton
                        label="Link"
                        icon="link"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={openLinkInEditorState}
                      />
                      <ToolbarButton
                        label="Comment"
                        icon="chat"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => commentsRef.current?.startDraft()}
                      />
                    </Toolbar>
                  </BubbleMenu>
                  <EditorContent editor={editor} />
                </>
              )}
              {slashState !== null && !readOnlyView ? (
                <DocSlashMenu
                  items={slashItems}
                  activeIndex={slashActiveIndex}
                  top={slashState.top}
                  left={slashState.left}
                  onSelect={insertSlashItem}
                  onHover={(index) => {
                    if (slashStateRef.current !== null) setSlashState({ ...slashStateRef.current, index });
                  }}
                />
              ) : null}
              {mentionState !== null && !readOnlyView ? (
                <DocMentionMenu
                  people={filteredPeople}
                  activeIndex={Math.min(mentionState.index, Math.max(0, filteredPeople.length - 1))}
                  top={mentionState.top}
                  left={mentionState.left}
                  query={mentionState.query}
                  onSelect={insertMentionPerson}
                  onHover={(index) => {
                    if (mentionStateRef.current !== null) setMentionState({ ...mentionStateRef.current, index });
                  }}
                />
              ) : null}
            </div>
          </div>
          {!readOnlyView && outlineOpen ? (
            <DocOutlinePanel
              entries={currentOutline}
              tabs={outlineTabs}
              activeNodeId={activeHeadingId}
              onSelect={selectHeading}
              onSelectInTab={jumpToTabNode}
              onCollapse={closeOutline}
            />
          ) : null}
          {!readOnlyView && !outlineOpen ? (
            <button type="button" className="doc-outline-open" aria-label="Show outline" onClick={openOutline}>
              <Icon name="list" className="size-4" />
            </button>
          ) : null}
          {!embed ? <DocTabsDock artifactId={artifactId} activeTabId={tabId} canEdit={editableNow} /> : null}
          <div className="doc-zoom-dock" role="group" aria-label="Page zoom">
            <button
              type="button"
              className="doc-zoom-button"
              aria-label="Zoom out"
              disabled={zoom <= 0.8}
              onClick={() => changeZoom(nextPageZoom(zoom, -1))}
            >
              <Icon name="minus" className="size-4" />
            </button>
            <button
              type="button"
              className="doc-zoom-value"
              aria-label="Back to 100%"
              onClick={() => changeZoom(PAGE_ZOOM_DEFAULT)}
            >
              {pageZoomLabel(zoom)}
            </button>
            <button
              type="button"
              className="doc-zoom-button"
              aria-label="Zoom in"
              disabled={zoom >= 1.6}
              onClick={() => changeZoom(nextPageZoom(zoom, 1))}
            >
              <Icon name="plus" className="size-4" />
            </button>
            <span aria-hidden="true" className="doc-zoom-sep" />
            <button
              type="button"
              className="doc-zoom-button"
              aria-label="Fit to screen"
              onClick={() => changeZoom(PAGE_ZOOM_DEFAULT)}
            >
              <Icon name="min" className="size-4" />
            </button>
          </div>
          {findOpen ? (
            <DocFindBar
              state={localState}
              protectedNodes={protectedNodes}
              canEdit={editableNow}
              tabLabel={
                listedTabs.find((tab) => tab.tabId === tabId) === undefined
                  ? "this tab"
                  : tabLabel(listedTabs.find((tab) => tab.tabId === tabId) ?? { tabId, name: "" })
              }
              onReplaceAll={replaceGlobally}
              onReplaceMatch={replaceSingleMatch}
              onSearchStateChange={setSearchState}
              onClose={closeFind}
              focusSignal={searchFocusSignal}
              returnFocus={editorFocusRef}
            />
          ) : null}
          {selectedIndex !== null && !readOnlyView && closedIndexSettingsId !== selectedIndex.nodeId ? (
            <DocIndexSettings
              config={selectedIndex.config}
              canEdit={editableNow}
              hasHeadings={currentOutline.length > 0}
              onChange={applyIndexConfig}
              onClose={() => setClosedIndexSettingsId(selectedIndex.nodeId)}
            />
          ) : null}
        </div>
      </div>
      {richDialog !== null && !readOnlyView ? (
        <DocRichInsertDialog
          kind={richDialog.kind}
          onInsert={submitRichDialog}
          onCancel={() => {
            setRichDialog(null);
            const currentEditor = editorRef.current;
            if (currentEditor !== null && !currentEditor.isDestroyed) currentEditor.view.focus();
          }}
        />
      ) : null}
      {tablePanelOpen && !readOnlyView && activeTableCell !== null && panelTable !== null ? (
        <DocTableDataPanel
          table={panelTable}
          activeCellId={activeTableCell.cellId}
          disabledReason={disabledReason}
          onUpdateColumn={panelUpdateColumn}
          onUpdateCell={panelUpdateCell}
          onPaste={panelPaste}
          onClose={closeTablePanel}
        />
      ) : null}
      {imageDialog !== null && !readOnlyView ? (
        <DocImageDialog
          artifactId={artifactId}
          mode={imageDialog.mode}
          initial={
            imageDialog.mode === "replace" && imageDialogNode !== null
              ? {
                  alt: imageDialogNode.attrs.alt,
                  caption: imageDialogNode.attrs.caption,
                  link: imageDialogNode.attrs.link ?? null,
                }
              : {}
          }
          onCancel={() => {
            setImageDialog(null);
            const currentEditor = editorRef.current;
            if (currentEditor !== null && !currentEditor.isDestroyed) currentEditor.view.focus();
          }}
          onInsert={({ asset, alt, caption, link }) => {
            if (imageDialog.mode !== "insert") return "invalid_state";
            const result = runAction(
              (state) =>
                insertImageBlockAfter(
                  state,
                  imageDialog.afterId,
                  { sha256: asset.sha256, alt, caption, link },
                  { replaceEmpty: true },
                ),
              { focusNew: true },
            );
            if (result === null || !result.ok) return result?.reason ?? "insert_failed";
            setImageDialog(null);
            return null;
          }}
          onReplace={({ asset, alt, caption, link }) => {
            if (imageDialog.mode !== "replace") return "invalid_state";
            const result = runAction((state) => {
              const replaced = replaceImageBlockAsset(state, imageDialog.nodeId, asset.sha256);
              if (!replaced.ok) return replaced;
              return updateImageBlock(replaced.value, imageDialog.nodeId, { alt, caption, link });
            });
            if (result === null || !result.ok) return result?.reason ?? "replace_failed";
            setImageDialog(null);
            return null;
          }}
        />
      ) : null}
      {tableDialog !== null && !readOnlyView ? (
        <DocInsertTableDialog
          onInsert={submitTableDialog}
          onCancel={() => {
            setTableDialog(null);
            const currentEditor = editorRef.current;
            if (currentEditor !== null && !currentEditor.isDestroyed) currentEditor.view.focus();
          }}
        />
      ) : null}
      {tableMenu !== null && !readOnlyView ? (
        <DocTableMenu
          x={tableMenu.x}
          y={tableMenu.y}
          disabledReasons={tableMenu.disabled}
          onAction={(id) => executeTableAction(id, tableMenu.cellId)}
          onClose={() => {
            setTableMenu(null);
            const currentEditor = editorRef.current;
            if (currentEditor !== null && !currentEditor.isDestroyed) currentEditor.view.focus();
          }}
        />
      ) : null}
      {referenceDialog !== null && !readOnlyView ? (
        <DocReferencePicker
          entries={referenceEntries}
          canEdit={editableNow}
          onSelect={(entry) => {
            const pending = referenceDialog;
            setReferenceDialog(null);
            if (pending === null) return;
            if (pending.mode === "inline") insertReference(entry);
            else insertReference(entry, pending.afterId);
            window.requestAnimationFrame(() => {
              const currentEditor = editorRef.current;
              if (currentEditor !== null && !currentEditor.isDestroyed) currentEditor.view.focus();
            });
          }}
          onClose={() => {
            setReferenceDialog(null);
            window.requestAnimationFrame(() => {
              const currentEditor = editorRef.current;
              if (currentEditor !== null && !currentEditor.isDestroyed) currentEditor.view.focus();
            });
          }}
        />
      ) : null}
      <ArtifactShortcutsWindow
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        shortcuts={docShortcuts}
        returnFocus={editorFocusRef}
      />
      {historyOpen && !embed ? (
        <DocHistoryPanel
          artifactId={artifactId}
          tabId={tabId}
          canEdit={canEdit && !localPermissionLost && !readOnlyView}
          selectedBlockId={selectedBlocks[0] ?? activeBlockId}
          selectedHeadingId={headingNodeIdOf(localState, selectedBlocks[0] ?? activeBlockId)}
          selectedCellId={activeTableCell?.cellId ?? null}
          onNotice={setNotice}
          onClose={closeHistory}
        />
      ) : null}
    </div>
  );

  function copySelectedPlainText(): void {
    const text = blockPlainText(localStateRef.current, targetBlockIds());
    if (text === "") return;
    if (navigator.clipboard?.writeText !== undefined) {
      void navigator.clipboard.writeText(text).then(
        () => setNotice("Copied selected block text."),
        () => setNotice("Could not copy selected block text."),
      );
    }
  }
}

export function docFallbackDocumentState(title: string): DocState {
  return createInitialDocState({ title });
}
