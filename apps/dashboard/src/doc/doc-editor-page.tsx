import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { liftListItem, sinkListItem } from "@tiptap/pm/schema-list";
import type { Transaction } from "@tiptap/pm/state";
import { type Editor, EditorContent, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { DocState } from "@artiflow/domain/doc";
import type { DocCollabConflict } from "@artiflow/domain/doc-collab";
import { createInitialDocState } from "@artiflow/domain/doc-editor";
import { renderDocPlainText } from "@artiflow/domain/doc-export";
import { docSectionOrderAfterMove, indexConfigOf } from "@artiflow/domain/doc-navigation";

import { artifactShortcuts } from "../lib/artifact-shortcuts.ts";
import {
  browserPageZoomStorage,
  clampPageZoom,
  nextPageZoom,
  PAGE_ZOOM_DEFAULT,
  pageZoomLabel,
  readPageZoom,
  writePageZoom,
} from "../lib/document-page.ts";
import type { Document } from "../lib/editor-api.ts";
import { useOnline } from "../lib/use-online.ts";
import { tabLabel } from "../lib/viewer-tabs.ts";
import { useSession } from "../query/session.ts";
import { blockPlainText, deleteBlocks, setBlockPlainText } from "./doc-actions.ts";
import { DOC_ANNOUNCEMENT_REFRESH_META } from "./doc-announcement.ts";
import { DocComments, type DocCommentsHandle } from "./doc-comments.tsx";
import {
  BLOCK_INSERT_ITEMS,
  blockLabelOf,
  editorAriaAttributes,
  normalizeLinkHref,
  STYLE_ITEMS,
} from "./doc-controls.ts";
import { docEscapeIntent } from "./doc-escape.ts";
import { DocHeader } from "./doc-header.tsx";
import { DOC_TOAST_KEYS, type DocFeedback, type DocHintState, type DocSuggestionStatus } from "./doc-feedback.ts";
import { DocHistoryPanel } from "./doc-history-panel.tsx";
import {
  findDocNode,
  insertImageBlockAfter,
  replaceImageBlockAsset,
  setTextAlignment,
  updateImageBlock,
} from "./doc-image-actions.ts";
import { DocImageBar } from "./doc-image-bar.tsx";
import { DocImageDialog } from "./doc-image-ui.tsx";
import { DocInsertTableDialog } from "./doc-insert-dialogs.tsx";
import { DocMentionMenu } from "./doc-mention-menu.tsx";
import { DocModeSelector, type DocModeValue } from "./doc-mode-selector.tsx";
import { DocPresenceBar } from "./doc-presence-ui.tsx";
import { DOC_RESERVATION_REFRESH_META } from "./doc-reservations.ts";
import { DocRichInsertDialog } from "./doc-rich.tsx";
import { DocSelectionBar } from "./doc-selection-bar.tsx";
import { DocFindBar, DocIndexSettings, DocOutlinePanel, DocReferencePicker, DocTabsDock } from "./doc-side-panel.tsx";
import { DocSlashMenu } from "./doc-slash-menu.tsx";
import { redirectSourceBlockKey } from "./doc-source-focus.ts";
import { DocSuggestions, type DocSuggestionsHandle } from "./doc-suggestions.tsx";
import type { DocSyncClient } from "./doc-sync-client.ts";
import type { DocCoordinatorSnapshot, DocSyncCoordinator } from "./doc-sync-coordinator.ts";
import { deriveDocSyncView } from "./doc-sync-state.ts";
import { DocTableDataPanel } from "./doc-table-data-panel.tsx";
import { DocTableMenu } from "./doc-table-menu.tsx";
import { firstHeadingTitle } from "./doc-title-link.ts";
import { DocToolbar } from "./doc-toolbar.tsx";
import { useNarrowViewport, useTouchInput } from "./doc-viewport-hooks.ts";
import { useDocAgentActivity } from "./use-doc-agent-activity.ts";
import { useDocBlockActions } from "./use-doc-block-actions.ts";
import { useDocBlockHandle, useDocHandleMenu } from "./use-doc-block-handle.ts";
import { useClearBlockSelectionOnEscape, useDocBlockSelection } from "./use-doc-block-selection.ts";
import { useDocEditorChanges } from "./use-doc-editor-changes.ts";
import { protectionKey, useDocEditorInstance } from "./use-doc-editor-instance.ts";
import { useDocImages } from "./use-doc-images.ts";
import { useDocInsertMenus, useDocInsertMenuState } from "./use-doc-insert-menus.ts";
import { useDocInsertions } from "./use-doc-insertions.ts";
import { useDocLinkEditor } from "./use-doc-link-editor.ts";
import { useDocLocalEdits } from "./use-doc-local-edits.ts";
import { useDocActiveHeading, useDocOutlinePanel } from "./use-doc-outline.ts";
import { useDocPresenceSession } from "./use-doc-presence-session.ts";
import { useDocProtection } from "./use-doc-protection.ts";
import { useDocPublish } from "./use-doc-publish.ts";
import { useDocReaderRefresh } from "./use-doc-reader-refresh.ts";
import { useDocReferences } from "./use-doc-references.ts";
import { useDocSearch } from "./use-doc-search.ts";
import { useDocSuggesting, useDocSuggestionMarks } from "./use-doc-suggesting.ts";
import { useDocFlushOnLeave, useDocSyncSession } from "./use-doc-sync-session.ts";
import { useDocTableEditing } from "./use-doc-table-editing.ts";
import { useDocTabs } from "./use-doc-tabs.ts";
import { useDocTitle } from "./use-doc-title.ts";
import { useDocUndo } from "./use-doc-undo.ts";
import { useDocKeyboardInset } from "./use-doc-keyboard-inset.ts";
import { ArtifactShortcutsWindow } from "@/components/chrome/artifact-shortcuts-window.tsx";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";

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

const conflictTitleOf = (conflict: DocCollabConflict): string =>
  conflict.kind === "text" ? "Two edits landed in the same block" : "Two edits changed the same block";

const conflictDetailOf = (conflict: DocCollabConflict): string =>
  `Keep both to place the incoming version and your draft together at this ${conflict.blockType ?? "block"}.`;

const adjustToolbarReveal = (selector: string): boolean => {
  const control = document.querySelector<HTMLElement>(selector);
  const strip = control?.closest<HTMLElement>(".doc-toolbar-scroll");
  if (control === null || control === undefined || strip === null || strip === undefined) return false;
  const controlRect = control.getBoundingClientRect();
  const stripRect = strip.getBoundingClientRect();
  if (controlRect.left < stripRect.left) {
    strip.scrollLeft -= stripRect.left - controlRect.left + 12;
    return true;
  }
  if (controlRect.right > stripRect.right) {
    strip.scrollLeft += controlRect.right - stripRect.right + 12;
    return true;
  }
  return false;
};

const revealToolbarControl = (selector: string): void => {
  let attempts = 0;
  const step = (): void => {
    const changed = adjustToolbarReveal(selector);
    attempts += 1;
    if (attempts >= 6 || (!changed && attempts > 1)) return;
    window.requestAnimationFrame(step);
  };
  step();
};

const defaultCoordinatorSnapshot = (state: DocState): DocCoordinatorSnapshot => ({
  connection: "connecting",
  conflicts: [],
  hasConflict: false,
  localPending: false,
  queuedPending: false,
  quietPending: false,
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
  const [initialDocument] = useState<Document>(initial);
  const editorRef = useRef<Editor | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const clientRef = useRef<DocSyncClient | null>(null);
  const coordinatorRef = useRef<DocSyncCoordinator | null>(null);
  const localStateRef = useRef<DocState>(initialDocument.doc);

  const {
    activeBlockIdRef,
    selectedBlocksRef,
    activeBlockId,
    setActiveBlockId,
    hoverBlockId,
    setHoverBlockId,
    activeBlockLabel,
    setActiveBlockLabel,
    selectedBlocks,
    setSelectedBlocks,
    setSelectionAnchor,
    activeTableCell,
    syncActiveTable,
    syncActiveBlockFromEditor,
    targetBlockIds,
    blockIdsFor,
    selectBlock,
  } = useDocBlockSelection({ localStateRef });
  const lastAnnouncementRef = useRef<string | null>(null);
  const editableNowRef = useRef(false);

  const {
    slashStateRef,
    slashState,
    setSlashState,
    mentionStateRef,
    mentionState,
    setMentionStateState,
    setMentionState,
  } = useDocInsertMenuState();

  const [localState, setLocalState] = useState<DocState>(initialDocument.doc);
  const [syncTick, setSyncTick] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const [hint, setHint] = useState<DocHintState | null>(null);
  const [suggestionStatus, setSuggestionStatusState] = useState<DocSuggestionStatus>("");
  const announceTimerRef = useRef<number | null>(null);
  const sessionLiveRef = useRef(true);
  const { toast: notify, dismissToast, clearToasts } = useToast();
  useEffect(() => {
    sessionLiveRef.current = true;
    return () => {
      sessionLiveRef.current = false;
    };
  }, []);
  const announce = useCallback((message: string) => {
    if (announceTimerRef.current !== null) window.clearTimeout(announceTimerRef.current);
    setAnnouncement("");
    if (message === "") {
      announceTimerRef.current = null;
      return;
    }
    announceTimerRef.current = window.setTimeout(() => {
      announceTimerRef.current = null;
      setAnnouncement(message);
    }, 30);
  }, []);
  const showHint = useCallback(
    (target: DocHintState["target"], message: string) => {
      if (target === "link") revealToolbarControl("[data-doc-link-control]");
      if (target === "lists") revealToolbarControl("[data-doc-lists-control]");
      setHint({ target, message });
      announce(message);
    },
    [announce],
  );
  const dismissHint = useCallback(() => setHint(null), []);
  const feedback = useMemo<DocFeedback>(
    () => ({
      notify: (message, options) => {
        if (sessionLiveRef.current) notify(message, options);
      },
      dismiss: (key) => {
        if (sessionLiveRef.current) dismissToast(key);
      },
      hint: showHint,
      dismissHint,
      setSuggestionStatus: setSuggestionStatusState,
    }),
    [notify, dismissToast, showHint, dismissHint],
  );
  useEffect(
    () => () => {
      if (announceTimerRef.current !== null) window.clearTimeout(announceTimerRef.current);
    },
    [],
  );
  useEffect(
    () => () => {
      clearToasts();
    },
    [artifactId, tabId, clearToasts],
  );

  const { displayTitle, displayTitleRef, setDocTitle, scheduleTitleRename, cancelTitleRename, focusEditorFromTitle } =
    useDocTitle({ title, role, artifactId, queryClient, editorRef, localStateRef, feedback });

  const { protectedNodesRef, protectedNodes, toggleProtectionForTarget } = useDocProtection({
    canEdit,
    artifactId,
    tabId,
    initialDocument,
    editorRef,
    feedback,
    targetBlockIds,
  });
  const [agentPillVisible, setAgentPillVisible] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [zoom, setZoom] = useState(() => readPageZoom(browserPageZoomStorage()));
  const navigate = useNavigate();
  const [localPermissionLost, setLocalPermissionLost] = useState(false);

  const {
    liveSnapshot,
    pendingReservations,
    docAnnouncementRef,
    reservationInfoRef,
    presenceTargetId,
    reservationSignature,
    docAnnouncementKey,
  } = useDocAgentActivity({ artifactId, tabId, canEdit, embed, localPermissionLost });

  const { publishing, publishDocument } = useDocPublish({
    canEdit,
    artifactId,
    tabId,
    queryClient,
    coordinatorRef,
    feedback,
    localPermissionLost,
  });
  const commentsRef = useRef<DocCommentsHandle | null>(null);
  const suggestionsRef = useRef<DocSuggestionsHandle | null>(null);
  const [commentsCanWrite, setCommentsCanWrite] = useState(false);
  const onCommentsStateChange = useCallback(
    (state: { visible: boolean; openCount: number; canWrite: boolean }): void => {
      setCommentsCanWrite(state.canWrite);
    },
    [],
  );
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const changeZoom = useCallback((next: number): void => {
    const clamped = clampPageZoom(next);
    setZoom(clamped);
    writePageZoom(browserPageZoomStorage(), clamped);
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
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

  const { outlineOpen, closeOutline, openOutline } = useDocOutlinePanel({ focusVisibleToggle });

  const { listedTabs, tabsWithStateRef, currentOutline, outlineTabs, referenceEntries, referenceEntriesRef } =
    useDocTabs({ artifactId, embed, tabId, pendingReservations, localState });

  const {
    historyRef,
    pendingHistorySelectionRef,
    pendingFocusNodeRef,
    applyingEditorRef,
    historyApplyingRef,
    historyTick,
    setHistoryTick,
    patchEditorToState,
    commitLocalState,
    applyTargetState,
  } = useDocLocalEdits({
    tabId,
    editorRef,
    coordinatorRef,
    localStateRef,
    activeBlockIdRef,
    setLocalState,
    setActiveBlockId,
    setActiveBlockLabel,
    tabsWithStateRef,
    syncActiveTable,
  });
  const closeHistory = useCallback((): void => {
    setHistoryOpen(false);
  }, []);

  const { dragRef, handleMenuOpen, setHandleMenuOpen } = useDocHandleMenu({ touchInput, editorRef });
  const sessionUser = session.data ?? null;

  const { editorFocusRef, callbacksRef, editor } = useDocEditorInstance({
    artifactId,
    canEdit,
    reading,
    initialDocument,
    editorRef,
    applyingEditorRef,
    docAnnouncementRef,
    protectedNodesRef,
    reservationInfoRef,
    selectedBlocksRef,
    editableNowRef,
  });

  const { suggestionEntries, setSuggestionEntries } = useDocSuggestionMarks({ editor });

  void syncTick;
  const coordinatorSnapshot = coordinatorRef.current?.snapshot() ?? defaultCoordinatorSnapshot(localState);
  const canSuggest = (role === "owner" || role === "editor" || role === "commenter") && !localPermissionLost && !embed;
  const editableNow =
    canEdit && !localPermissionLost && !reading && !suggesting && editor !== null && coordinatorRef.current !== null;

  const {
    closeLinkEditor,
    linkOpen,
    setLinkOpen,
    linkValue,
    setLinkValue,
    linkError,
    setLinkError,
    applyLink,
    openLinkInEditorState,
    openCurrentLink,
  } = useDocLinkEditor({
    editorRef,
    callbacksRef,
    hint: (message) => showHint("link", message),
    unavailableReason: suggesting ? "Suggesting mode: write in the document to propose a change" : undefined,
    focusVisibleToggle,
    editableNow,
  });

  const { findOpen, setSearchState, searchFocusSignal, closeFind, openFind, replaceGlobally, replaceSingleMatch } =
    useDocSearch({
      role,
      artifactId,
      queryClient,
      displayTitleRef,
      setDocTitle,
      editorRef,
      localStateRef,
      protectedNodesRef,
      feedback,
      editor,
      editableNow,
      applyTargetState,
    });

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

  const { presenceFollow, headerPeople, syncLocalPresence } = useDocPresenceSession({
    artifactId,
    tabId,
    canEdit,
    embed,
    liveSnapshot,
    scrollerRef,
    clientRef,
    localPermissionLost,
    presenceTargetId,
    editor,
  });
  const suggestEditableNow = suggesting && canSuggest && !localPermissionLost && !reading && editor !== null;
  const editorEditableNow = editableNow || suggestEditableNow;
  const readOnlySession = !canEdit || localPermissionLost;
  const readOnlyView = reading || (readOnlySession && !suggesting);
  const modeValue: DocModeValue = readOnlyView ? "viewing" : suggesting && canSuggest ? "suggesting" : "editing";

  useEffect(() => {
    if (editor === null) return;
    const onSelectionUpdate = ({ editor: updated }: { editor: Editor }): void => {
      if (updated.state.selection.from !== updated.state.selection.to) setHint(null);
    };
    const onUpdate = ({ transaction }: { transaction: Transaction }): void => {
      if (transaction.getMeta("docSyncPatch") === true) return;
      setHint(null);
    };
    editor.on("selectionUpdate", onSelectionUpdate);
    editor.on("update", onUpdate);
    return () => {
      editor.off("selectionUpdate", onSelectionUpdate);
      editor.off("update", onUpdate);
    };
  }, [editor]);

  useEffect(() => {
    setHint(null);
  }, [modeValue, linkOpen]);

  useEffect(() => {
    if (suggesting && suggestionStatus !== "Suggestion sent") return;
    if (!suggesting && suggestionStatus !== "") setSuggestionStatusState("");
  }, [suggesting, suggestionStatus]);

  useEffect(() => {
    if (suggesting && suggestionStatus === "Suggestion sent") announce("Suggestion sent");
  }, [suggesting, suggestionStatus, announce]);

  useEffect(() => {
    setHint(null);
    setSuggestionStatusState("");
  }, [artifactId, tabId]);

  useDocKeyboardInset();

  const { activeHeadingId } = useDocActiveHeading({ editorRef, scrollerRef, localState, currentOutline, editor });

  callbacksRef.current.canEditNow = () => editableNow;
  callbacksRef.current.indexEditBlocked = () => {
    feedback.notify("The table of contents is generated and cannot be edited. Change the headings instead.", {
      tone: "error",
      key: DOC_TOAST_KEYS.toc,
    });
  };
  callbacksRef.current.sourceKey = (event) => {
    const current = editorRef.current;
    return current !== null && !current.isDestroyed && redirectSourceBlockKey(current, event);
  };
  editableNowRef.current = editableNow;

  const { runAction, moveSelected, duplicateSelected, deleteSelected, formatSelected, convertSelected } =
    useDocBlockActions({
      editorRef,
      localStateRef,
      pendingFocusNodeRef,
      setSelectedBlocks,
      feedback,
      editableNow,
      applyTargetState,
      targetBlockIds,
    });

  const { imageDialog, setImageDialog, activeImageNode, activeImageUrl, downloadActiveImage, imageDialogNode } =
    useDocImages({ artifactId, editableNowRef, callbacksRef, localState, activeBlockId, feedback, runAction });

  const {
    referenceDialog,
    setReferenceDialog,
    tableDialog,
    setTableDialog,
    richDialog,
    setRichDialog,
    requestInsert,
    insertAfterActive,
    insertAfterBlock,
    submitTableDialog,
    submitRichDialog,
  } = useDocInsertions({ tabId, editorRef, activeBlockId, tabsWithStateRef, setImageDialog, editableNow, runAction });

  const {
    closedIndexSettingsId,
    setClosedIndexSettingsId,
    jumpToTabNode,
    selectHeading,
    moveSection,
    insertReference,
    applyIndexConfig,
  } = useDocReferences({
    tabId,
    artifactId,
    editorRef,
    scrollerRef,
    localStateRef,
    callbacksRef,
    activeBlockId,
    feedback,
    navigate,
    tabsWithStateRef,
    referenceEntriesRef,
    editor,
    editableNow,
    applyTargetState,
    runAction,
  });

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

  const activeConflict = coordinatorSnapshot.conflicts[0] ?? null;

  const onPermissionCheckRef = useRef(onPermissionCheck);
  onPermissionCheckRef.current = onPermissionCheck;

  const historyWasOpenRef = useRef(false);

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

  const {
    tableMenu,
    setTableMenu,
    tablePanelOpen,
    setTablePanelOpen,
    closeTablePanel,
    executeTableAction,
    tableActionDisabledFor,
    runToolbarTableAction,
    panelTable,
    panelUpdateColumn,
    panelUpdateCell,
    panelPaste,
  } = useDocTableEditing({
    editorRef,
    localStateRef,
    editableNowRef,
    callbacksRef,
    localState,
    feedback,
    activeTableCell,
    focusVisibleToggle,
    editableNow,
    runAction,
    disabledReason,
  });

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

  useClearBlockSelectionOnEscape({ editorRef, slashStateRef, selectedBlocks, setSelectedBlocks, setSelectionAnchor });

  useDocFlushOnLeave({ coordinatorRef });

  const { undoTarget, redoTarget, canUndo, canRedo } = useDocUndo({
    tabId,
    role,
    artifactId,
    queryClient,
    displayTitleRef,
    setDocTitle,
    cancelTitleRename,
    editorRef,
    localStateRef,
    historyRef,
    pendingHistorySelectionRef,
    historyApplyingRef,
    reservationInfoRef,
    callbacksRef,
    setHistoryTick,
    historyTick,
    feedback,
    editableNow,
    commitLocalState,
    disabledReason,
  });

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    syncLocalPresence(editor);
  }, [editor, localState, syncLocalPresence]);

  const { recordSuggestionEdit } = useDocSuggesting({
    activeBlockIdRef,
    artifactId,
    tabId,
    queryClient,
    editorRef,
    coordinatorRef,
    callbacksRef,
    feedback,
    suggestionEntries,
    suggesting,
    patchEditorToState,
  });

  useDocEditorChanges({
    tabId,
    role,
    artifactId,
    queryClient,
    displayTitleRef,
    coordinatorRef,
    localStateRef,
    pendingFocusNodeRef,
    activeBlockIdRef,
    applyingEditorRef,
    reservationInfoRef,
    callbacksRef,
    feedback,
    tabsWithStateRef,
    suggesting,
    recordSuggestionEdit,
    editableNow,
    suggestEditableNow,
    patchEditorToState,
    commitLocalState,
    scheduleTitleRename,
    syncActiveBlockFromEditor,
    syncLocalPresence,
  });

  const { insertSlashItem, filteredPeople, insertMentionPerson, slashItems, slashActiveIndex } = useDocInsertMenus({
    artifactId,
    editorRef,
    slashStateRef,
    callbacksRef,
    activeBlockId,
    slashState,
    setSlashState,
    mentionStateRef,
    setMentionStateState,
    mentionState,
    setMentionState,
    editableNow,
    requestInsert,
  });

  const {
    gutterTop,
    dragBlockId,
    dropIndicator,
    gutterBlockId,
    onEditorPointerMove,
    onHandlePointerDown,
    onHandlePointerMove,
    onHandlePointerEnd,
  } = useDocBlockHandle({
    reading,
    touchInput,
    editorRef,
    scrollerRef,
    stageRef,
    localStateRef,
    dragRef,
    localState,
    protectedNodes,
    activeBlockId,
    hoverBlockId,
    setHoverBlockId,
    selectedBlocks,
    setHandleMenuOpen,
    runAction,
    selectBlock,
    disabledReason,
  });

  useDocSyncSession({
    artifactId,
    tabId,
    canEdit,
    role,
    setDocTitle,
    initialDocument,
    editorRef,
    clientRef,
    coordinatorRef,
    localStateRef,
    setLocalState,
    setSyncTick,
    feedback,
    setLocalPermissionLost,
    sessionUser,
    patchEditorToState,
    onPermissionCheckRef,
  });

  useDocReaderRefresh({
    artifactId,
    canEdit,
    embed,
    tabId,
    readerRefresh,
    browserOnline,
    setDocTitle,
    editorRef,
    scrollerRef,
    localStateRef,
    setLocalState,
    localPermissionLost,
    setLocalPermissionLost,
    patchEditorToState,
    onPermissionCheckRef,
  });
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
  const applyAlignment = (alignment: "left" | "center" | "right", restoreFocus = true): void => {
    if (!editableNow) return;
    if (activeImageNode !== null) {
      runAction(
        (state) =>
          updateImageBlock(state, activeImageNode.attrs.nodeId, {
            alignment: alignment === "left" ? null : alignment,
          }),
        { restoreFocus },
      );
      return;
    }
    if (activeTextBlock !== null) {
      runAction((state) => setTextAlignment(state, [activeTextBlock.attrs.nodeId], alignment), {
        restoreFocus: true,
      });
    }
  };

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
      showHint(
        "lists",
        direction === 1
          ? "Place the cursor in a list item to indent it."
          : "Place the cursor in a list item to outdent it.",
      );
    });
  };

  const syncView = deriveDocSyncView({
    readOnly: readOnlySession,
    browserOnline,
    connection: coordinatorSnapshot.connection,
    localPending: coordinatorSnapshot.localPending,
    queuedPending: coordinatorSnapshot.queuedPending,
    quietPending: coordinatorSnapshot.quietPending,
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
    if (next === null) {
      if (announceTimerRef.current !== null) window.clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
      setAnnouncement("");
      return;
    }
    announce(next);
  }, [syncView.announcement, announce]);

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

  const copyLocalChanges = (): void => {
    let text = "";
    try {
      text = renderDocPlainText(localStateRef.current, { tabId });
    } catch {
      feedback.notify("The changes could not be copied.", { tone: "error", key: DOC_TOAST_KEYS.copy });
      return;
    }
    if (navigator.clipboard?.writeText === undefined) {
      feedback.notify("The changes could not be copied.", { tone: "error", key: DOC_TOAST_KEYS.copy });
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => feedback.notify("Changes copied.", { tone: "success", key: DOC_TOAST_KEYS.copy }),
      () => feedback.notify("The changes could not be copied.", { tone: "error", key: DOC_TOAST_KEYS.copy }),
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

  function copySelectedPlainText(): void {
    const text = blockPlainText(localStateRef.current, targetBlockIds());
    if (text === "") return;
    if (navigator.clipboard?.writeText !== undefined) {
      void navigator.clipboard.writeText(text).then(
        () => feedback.notify("Copied selected block text.", { tone: "success", key: DOC_TOAST_KEYS.copy }),
        () => feedback.notify("Could not copy selected block text.", { tone: "error", key: DOC_TOAST_KEYS.copy }),
      );
    }
  }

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
        suggestionStatus={suggestionStatus}
        onReconnect={clientRef.current === null ? undefined : () => clientRef.current?.reconnect()}
        autoFocusTitle={autoFocusTitle}
        onNotice={feedback.notify}
        onDismiss={feedback.dismiss}
        currentTabId={tabId}
        onTitleEnter={focusEditorFromTitle}
        onTitleRenamed={(nextTitle) => {
          if (role !== "owner") return;
          feedback.dismiss(DOC_TOAST_KEYS.title);
          setDocTitle(nextTitle);
          const headingNow = firstHeadingTitle(localStateRef.current);
          if (headingNow !== null && headingNow.titleLink) {
            runAction((state) => setBlockPlainText(state, headingNow.nodeId, nextTitle), {
              focusNew: false,
            });
          } else {
            feedback.notify("The document name changed. The heading is independent and keeps its own text.", {
              tone: "info",
              key: DOC_TOAST_KEYS.title,
            });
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
              onNotice={feedback.notify}
              hint={hint}
              onHintRequest={showHint}
              onHintDismiss={dismissHint}
              onStateChange={onCommentsStateChange}
              layout="inline"
            />
            <DocSuggestions
              artifactId={artifactId}
              tabId={tabId}
              role={role}
              locked={localPermissionLost || embed}
              currentUserId={sessionUser?.id ?? null}
              documentSeq={coordinatorSnapshot.serverSeq}
              onNotice={feedback.notify}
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
            linkHint={hint?.target === "link" ? { message: hint.message, onDismiss: dismissHint } : undefined}
            listsHint={hint?.target === "lists" ? { message: hint.message, onDismiss: dismissHint } : undefined}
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
      {linkOpen && !readOnlyView ? (
        <div role="dialog" aria-label="Link editor" className="doc-link-bar">
          <div className="doc-link-field">
            <label className="text-[12px] font-medium text-fg-muted" htmlFor="doc-link-url">
              Link URL
            </label>
            <div className="doc-link-input-wrap">
              <input
                id="doc-link-url"
                aria-label="Link URL"
                autoFocus
                aria-invalid={linkError === "" ? undefined : true}
                aria-describedby={linkError === "" ? undefined : "doc-link-error"}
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
              {linkError === "" ? null : (
                <span id="doc-link-error" role="alert" className="doc-link-error">
                  <Icon name="alert" aria-hidden="true" className="size-4 shrink-0 text-danger-text" />
                  {linkError}
                </span>
              )}
            </div>
          </div>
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
              {activeImageNode !== null ? (
                <DocImageBar
                  key={activeImageNode.attrs.nodeId}
                  image={{
                    nodeId: activeImageNode.attrs.nodeId,
                    sha256: activeImageNode.attrs.sha256,
                    alt: activeImageNode.attrs.alt,
                    caption: activeImageNode.attrs.caption,
                    width: activeImageNode.attrs.width,
                    alignment: activeImageNode.attrs.alignment,
                    link: activeImageNode.attrs.link ?? null,
                  }}
                  scrollerRef={scrollerRef}
                  stageRef={stageRef}
                  layoutSignal={localState}
                  zoom={zoom}
                  touch={touchInput}
                  disabledReason={disabledReason}
                  commentDisabledReason={commentsCanWrite ? undefined : "You cannot comment on this document"}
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
                  onAlign={(alignment) => applyAlignment(alignment, false)}
                  onReplace={() => setImageDialog({ mode: "replace", nodeId: activeImageNode.attrs.nodeId })}
                  onComment={() => commentsRef.current?.startDraft()}
                  onRemove={() => {
                    runAction((state) => deleteBlocks(state, [activeImageNode.attrs.nodeId]), { restoreFocus: true });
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
                      feedback.notify("The image link could not be copied.", {
                        tone: "error",
                        key: DOC_TOAST_KEYS.copy,
                      });
                      return;
                    }
                    void navigator.clipboard.writeText(absolute).then(
                      () => feedback.notify("Image link copied.", { tone: "success", key: DOC_TOAST_KEYS.copy }),
                      () =>
                        feedback.notify("The image link could not be copied.", {
                          tone: "error",
                          key: DOC_TOAST_KEYS.copy,
                        }),
                    );
                  }}
                  onDownload={downloadActiveImage}
                  focusDocument={() => {
                    const currentEditor = editorRef.current;
                    if (currentEditor !== null && !currentEditor.isDestroyed) currentEditor.view.focus();
                  }}
                />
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
          onClose={closeHistory}
        />
      ) : null}
    </div>
  );
}

export function docFallbackDocumentState(title: string): DocState {
  return createInitialDocState({ title });
}
