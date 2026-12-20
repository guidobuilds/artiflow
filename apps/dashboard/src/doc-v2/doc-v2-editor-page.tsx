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
import { BubbleMenu } from "@tiptap/react/menus";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type Selection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { liftListItem, sinkListItem } from "@tiptap/pm/schema-list";

import { docV2Digest, type DocV2Mark, type DocV2State } from "@artiflow/domain/doc-v2";
import { applyDocV2Operations, type DocV2TabOperation } from "@artiflow/domain/doc-v2-operations";
import {
  buildKeepBothDocV2State,
  createInitialDocV2State,
  diffDocV2States,
  docV2StateToEditorJson,
  docV2StatesSemanticallyEqual,
  editorJsonToDocV2State,
} from "@artiflow/domain/doc-v2-editor";
import type { DocV2SyncOutboxEntry } from "@artiflow/contracts/document-sync";

import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { createDocV2SyncClient, type DocV2SyncClient, type DocV2SyncConnectionStatus } from "../doc-v2-sync-client.ts";
import type { DocumentV2 } from "../editor-api.ts";
import { useSession } from "../query/session.ts";
import { useOnline } from "../lib/use-online.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu.tsx";
import { saveDocV2Protection } from "./doc-v2-api.ts";
import {
  DocV2LocalOutbox,
  browserDocV2LocalStorage,
  browserDocV2SessionStorage,
  loadDocV2SyncIdentity,
} from "./doc-v2-local-storage.ts";
import { docV2EditorExtensions } from "./doc-v2-extensions.ts";
import {
  blockPlainText,
  createDocV2NodeMint,
  deleteBlocks,
  duplicateBlocks,
  formatBlocks,
  insertBlockAfter,
  moveBlocks,
  moveBlocksToIndex,
  setBlockPlainText,
  setBlocksType,
  stateNodeIds,
  type BlockActionKind,
  type BlockActionResult,
} from "./doc-v2-actions.ts";
import {
  blockLabelOf,
  editorAriaAttributes,
  filterSlashItems,
  INSERT_ITEMS,
  moveSlashIndex,
  normalizeLinkHref,
  STYLE_ITEMS,
  type InsertItemId,
} from "./doc-v2-controls.ts";
import { DocV2Header, DocV2SelectionBar, DocV2SlashMenu, DocV2Toolbar } from "./doc-v2-editor-ui.tsx";
import { DocV2LocalHistory } from "./doc-v2-history.ts";
import { applyDocV2NodeIds } from "./doc-v2-editor-identities.ts";

const OFFLINE_MESSAGE = "Offline";

const openDocV2SyncClient = (input: Parameters<typeof createDocV2SyncClient>[0]): DocV2SyncClient =>
  createDocV2SyncClient(input);
const currentSyncSaveStatus = (client: DocV2SyncClient): "saved" | "unconfirmed" | "conflict" => client.saveStatus();

const protectionKey = new PluginKey("docV2Protection");

type SlashState = { top: number; left: number; query: string; index: number };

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

const focusBlockById = (editor: Editor, nodeId: string): boolean => {
  const found = positionOfNodeId(editor, nodeId);
  if (found === null) return false;
  const node = editor.state.doc.nodeAt(found.pos);
  if (node === null) return false;
  let targetPos: number | null = null;
  if (node.isTextblock) targetPos = found.pos + 1;
  else {
    const start = found.pos;
    const end = found.pos + found.node.nodeSize;
    editor.state.doc.descendants((child, pos) => {
      if (targetPos !== null) return false;
      if (pos > start && pos < end && child.isTextblock) {
        targetPos = pos + 1;
        return false;
      }
      return true;
    });
  }
  if (targetPos !== null) editor.commands.setTextSelection(targetPos);
  else editor.commands.setNodeSelection(found.pos);
  editor.view.focus();
  return true;
};

const applyPendingOutbox = (
  base: DocV2State,
  entries: readonly DocV2SyncOutboxEntry[],
  tabId: string,
): { state: DocV2State; applied: number; failedReason: string | null } => {
  let state = base;
  let applied = 0;
  for (const entry of entries) {
    if (entry.request.tabId !== tabId) continue;
    for (const raw of entry.request.operations) {
      if (typeof raw !== "object" || raw === null) continue;
      const operation = raw as { kind?: unknown; tabId?: unknown; operations?: unknown };
      if (operation.kind !== "tab_batch" || operation.tabId !== tabId || !Array.isArray(operation.operations)) continue;
      const replay = applyDocV2Operations(state, operation.operations as DocV2TabOperation[], { tabId });
      if (!replay.ok) return { state, applied, failedReason: replay.error.reason };
      state = replay.value.state;
      applied += 1;
    }
  }
  return { state, applied, failedReason: null };
};

const conflictTitle = (entry: DocV2SyncOutboxEntry): string => {
  const ack = entry.ack;
  if (ack === undefined) return "Save conflict";
  if (ack.status === "conflict") {
    if (ack.reason === "concurrent_edit") return "Someone else changed this document first";
    if (ack.reason === "incarnation_replaced") return "This editing session was replaced";
    if (ack.reason === "session_replaced") return "Another session took over this editor";
    return "Save conflict";
  }
  if (ack.status === "rejected") {
    if (ack.kind === "forbidden") return "You no longer have permission to edit";
    if (ack.kind === "not_found") return "This document is no longer available";
    if (ack.reason === "block_protected") return "A protected block blocked this change";
    return "The server refused this change";
  }
  return "Save conflict";
};

const conflictDetail = (entry: DocV2SyncOutboxEntry): string => {
  const ack = entry.ack;
  if (ack === undefined) return "Your changes are kept locally.";
  if (ack.status === "conflict") {
    return "Your changes remain on screen and in the local queue. Choose how to apply them without losing the other version.";
  }
  if (ack.status === "rejected") {
    if (ack.kind === "forbidden") {
      return "Your changes remain visible locally. Ask the owner for edit access, then retry, or copy your text before discarding.";
    }
    return `The server answered ${ack.reason}. Your changes remain visible locally until you decide what to do.`;
  }
  return "Your changes are kept locally.";
};

export type DocV2EditorPageProps = {
  artifactId: string;
  tabId: string;
  initial: DocumentV2;
  canEdit: boolean;
  role: ArtifactAccess;
  title: string;
  reading: boolean;
  onReadingChange: (next: boolean) => void;
  onPermissionCheck?: () => void;
  embed?: boolean;
};

export function DocV2EditorPage({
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
}: DocV2EditorPageProps) {
  const session = useSession();
  const browserOnline = useOnline();
  const [initialDocument] = useState<DocumentV2>(initial);
  const editorRef = useRef<Editor | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const clientRef = useRef<DocV2SyncClient | null>(null);
  const localStateRef = useRef<DocV2State>(initialDocument.doc);
  const canonicalRef = useRef<DocV2State>(initialDocument.doc);
  const lastQueuedStateRef = useRef<DocV2State>(initialDocument.doc);
  const renderedDigestRef = useRef<string>(docV2Digest(initialDocument.doc));
  const nextSeqRef = useRef<number>(initialDocument.seq ?? 0);
  const pendingMetaRef = useRef(new Map<string, { baseState: DocV2State; targetState?: DocV2State }>());
  const historyRef = useRef(new DocV2LocalHistory());
  const pendingHistorySelectionRef = useRef<SavedSelection | null>(null);
  const pendingFocusNodeRef = useRef<string | null>(null);
  const selectionBeforeEditRef = useRef<SavedSelection | null>(null);
  const activeBlockIdRef = useRef<string | null>(null);
  const applyingEditorRef = useRef(false);
  const historyApplyingRef = useRef(false);
  const skipEditorSyncRef = useRef(false);
  const localDirtyRef = useRef(false);
  const flushTimerRef = useRef<number | null>(null);
  const protectedNodesRef = useRef<string[]>(initialDocument.protectedNodes);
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
    canEditNow: () => boolean;
    openSlash: (position: { top: number; left: number }) => void;
    slashKey: (event: KeyboardEvent) => boolean;
  };
  const callbacksRef = useRef<EditorCallbacks>({
    onUpdate: () => {},
    onSelection: () => {},
    undo: () => {},
    redo: () => {},
    openLink: () => {},
    canEditNow: () => false,
    openSlash: () => {},
    slashKey: () => false,
  });

  const [localState, setLocalState] = useState<DocV2State>(initialDocument.doc);
  const [protectedNodes, setProtectedNodesState] = useState<string[]>(initialDocument.protectedNodes);
  const [connection, setConnection] = useState<DocV2SyncConnectionStatus>("connecting");
  const [saveStatus, setSaveStatus] = useState<"saved" | "unconfirmed" | "conflict">("saved");
  const [outboxTick, setOutboxTick] = useState(0);
  const [historyTick, setHistoryTick] = useState(0);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [hoverBlockId, setHoverBlockId] = useState<string | null>(null);
  const [activeBlockLabel, setActiveBlockLabel] = useState("Text");
  const [selectedBlocks, setSelectedBlocks] = useState<string[]>([]);
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null);
  const [gutterTop, setGutterTop] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [localDirty, setLocalDirty] = useState(false);
  const [localPermissionLost, setLocalPermissionLost] = useState(false);
  const [slashState, setSlashStateState] = useState<SlashState | null>(null);
  const setSlashState = useCallback((next: SlashState | null): void => {
    slashStateRef.current = next;
    setSlashStateState(next);
  }, []);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const [linkError, setLinkError] = useState("");
  const linkRangeRef = useRef<{ from: number; to: number } | null>(null);
  const [dragBlockId, setDragBlockId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ top: number } | null>(null);
  const [handleMenuOpen, setHandleMenuOpenState] = useState(false);
  const setHandleMenuOpen = useCallback((open: boolean): void => {
    if (open && dragRef.current !== null) return;
    handleMenuRef.current = open;
    setHandleMenuOpenState(open);
  }, []);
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
        name: "docV2ProtectionDecorations",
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
                        class: "docv2-protected-block",
                        "data-protected": "true",
                      }),
                    );
                  }
                  if (id !== null && selectedIds.has(id)) {
                    decorations.push(
                      Decoration.node(offset, offset + node.nodeSize, {
                        class: "docv2-block-selected",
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

  const extensions = useMemo(
    () => [
      ...docV2EditorExtensions({
        undo: () => callbacksRef.current.undo(),
        redo: () => callbacksRef.current.redo(),
        link: () => callbacksRef.current.openLink(),
      }),
      protectionExtension,
    ],
    [protectionExtension],
  );

  const initialEditorContent = useMemo(() => docV2StateToEditorJson(initialDocument.doc), [initialDocument.doc]);
  const initialEditable = useMemo(() => (!canEdit ? false : !reading), []);

  const editorOptions = useMemo(
    () => ({
      extensions,
      content: initialEditorContent,
      editable: initialEditable,
      editorProps: {
        attributes: {
          class: "docv2-editor-content markdown-editor",
          "aria-label": "Document content",
          role: "textbox",
          "aria-multiline": "true",
          spellcheck: "true",
        },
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
          if (callbacksRef.current.slashKey(event)) return true;
          if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
            const { $from, empty } = view.state.selection;
            if (!empty) return false;
            const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, "\uFFFC");
            if (textBefore.trim() !== "" || $from.parent.type.name === "codeBlock") return false;
            if (!callbacksRef.current.canEditNow()) return false;
            event.preventDefault();
            const coords = view.coordsAtPos(view.state.selection.from);
            callbacksRef.current.openSlash({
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

  const conflicts = (() => {
    void outboxTick;
    const client = clientRef.current;
    return client === null ? [] : client.outbox().filter((entry) => entry.state === "conflict");
  })();
  const hasConflict = conflicts.length > 0;

  const editableNow = canEdit && !localPermissionLost && !reading && !hasConflict && editor !== null;
  const readOnlySession = !canEdit || localPermissionLost;
  const readOnlyView = reading || readOnlySession;

  callbacksRef.current.canEditNow = () => editableNow;
  selectedBlocksRef.current = selectedBlocks;
  editableNowRef.current = editableNow;

  const adoptState = useCallback((next: DocV2State, options: { history?: boolean } = {}): void => {
    canonicalRef.current = next;
    lastQueuedStateRef.current = next;
    localStateRef.current = next;
    setLocalState(next);
    if (options.history === false) {
      historyRef.current.clear();
      setHistoryTick((tick) => tick + 1);
    }
  }, []);

  const replaceEditorState = useCallback((state: DocV2State, preserveSelection = true): void => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed) return;
    const pendingSelection = pendingHistorySelectionRef.current;
    pendingHistorySelectionRef.current = null;
    const saved = pendingSelection ?? (preserveSelection ? captureSelection(currentEditor) : null);
    applyingEditorRef.current = true;
    try {
      currentEditor.commands.setContent(docV2StateToEditorJson(state), { emitUpdate: false });
      restoreSelection(currentEditor, saved);
      const focusId = pendingFocusNodeRef.current;
      pendingFocusNodeRef.current = null;
      if (focusId !== null) focusBlockById(currentEditor, focusId);
      const active = topNodeAtSelection(currentEditor);
      if (active.nodeId !== null) {
        activeBlockIdRef.current = active.nodeId;
        setActiveBlockId(active.nodeId);
      }
      setActiveBlockLabel(active.label);
    } finally {
      applyingEditorRef.current = false;
    }
    renderedDigestRef.current = docV2Digest(state);
  }, []);

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    const digest = docV2Digest(localState);
    if (digest === renderedDigestRef.current) {
      skipEditorSyncRef.current = false;
      return;
    }
    if (skipEditorSyncRef.current) {
      skipEditorSyncRef.current = false;
      renderedDigestRef.current = digest;
      return;
    }
    replaceEditorState(localState, true);
  }, [editor, localState, replaceEditorState]);

  useEffect(() => {
    if (editor === null) return;
    editor.setEditable(editableNow);
  }, [editor, editableNow]);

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
    if (!readOnlyView) return;
    setLinkOpen(false);
    setSlashState(null);
    setSelectedBlocks([]);
    setSelectionAnchor(null);
  }, [readOnlyView, setSlashState]);

  useEffect(() => {
    if (selectedBlocks.length === 0) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (slashStateRef.current !== null) return;
      setSelectedBlocks([]);
      setSelectionAnchor(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedBlocks.length]);

  const enqueueOperations = useCallback(
    (operations: readonly DocV2TabOperation[], baseState: DocV2State, targetState?: DocV2State): void => {
      const client = clientRef.current;
      if (client === null) throw new Error("sync_unavailable");
      for (let offset = 0; offset < operations.length; offset += 50) {
        const chunk = operations.slice(offset, offset + 50);
        const baseSeq = nextSeqRef.current;
        nextSeqRef.current += 1;
        const key = client.enqueueTabOperations(chunk, { tabId, baseSeq });
        pendingMetaRef.current.set(key, { baseState, ...(targetState === undefined ? {} : { targetState }) });
      }
      setOutboxTick((tick) => tick + 1);
      setSaveStatus(client.saveStatus());
    },
    [tabId],
  );

  const flushLocal = useCallback((): void => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (!localDirtyRef.current) return;
    const client = clientRef.current;
    if (client === null) return;
    const target = localStateRef.current;
    const base = lastQueuedStateRef.current;
    const diff = diffDocV2States(base, target, { tabId });
    if (!diff.ok) {
      setNotice(`The pending edit could not be synchronized (${diff.reason}).`);
      const restored = base;
      localStateRef.current = restored;
      setLocalState(restored);
      localDirtyRef.current = false;
      setLocalDirty(false);
      return;
    }
    if (diff.operations.length > 0) {
      try {
        enqueueOperations(diff.operations, base, diff.state);
      } catch (error) {
        setNotice(`The change could not be queued (${error instanceof Error ? error.name : "sync_error"}).`);
        const restored = base;
        localStateRef.current = restored;
        setLocalState(restored);
        localDirtyRef.current = false;
        setLocalDirty(false);
        return;
      }
      lastQueuedStateRef.current = diff.state;
    } else {
      lastQueuedStateRef.current = base;
    }
    localDirtyRef.current = false;
    setLocalDirty(false);
  }, [enqueueOperations, tabId]);
  const flushLocalRef = useRef(flushLocal);
  flushLocalRef.current = flushLocal;

  const scheduleFlush = useCallback((): void => {
    localDirtyRef.current = true;
    setLocalDirty(true);
    if (flushTimerRef.current !== null) window.clearTimeout(flushTimerRef.current);
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      flushLocalRef.current();
    }, 120);
  }, []);

  useEffect(() => {
    const flush = (): void => flushLocalRef.current();
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, []);

  const commitLocalState = useCallback(
    (
      next: DocV2State,
      options: {
        recordHistoryFrom?: DocV2State;
        fromEditor?: boolean;
        selectionBefore?: SavedSelection | null;
        forceNewHistory?: boolean;
      } = {},
    ): void => {
      if (options.recordHistoryFrom !== undefined && !historyApplyingRef.current) {
        historyRef.current.record(
          { state: options.recordHistoryFrom, selection: options.selectionBefore ?? null },
          next,
          performance.now(),
          { forceNew: options.forceNewHistory === true || options.fromEditor !== true },
        );
      }
      if (options.fromEditor === true) skipEditorSyncRef.current = true;
      localStateRef.current = next;
      setLocalState(next);
      setHistoryTick((tick) => tick + 1);
      scheduleFlush();
    },
    [scheduleFlush],
  );

  const applyTargetState = useCallback(
    (target: DocV2State, selectionBefore: SavedSelection | null = captureSelection(editorRef.current)): boolean => {
      const previous = localStateRef.current;
      if (docV2StatesSemanticallyEqual(previous, target)) return true;
      commitLocalState(target, { recordHistoryFrom: previous, selectionBefore, forceNewHistory: true });
      return true;
    },
    [commitLocalState],
  );

  const applyHistoryEntry = useCallback(
    (entry: { state: DocV2State; selection?: SavedSelection | null }): void => {
      const current = localStateRef.current;
      const selection = entry.selection ?? null;
      pendingHistorySelectionRef.current = selection;
      if (docV2StatesSemanticallyEqual(current, entry.state)) {
        pendingHistorySelectionRef.current = null;
        const currentEditor = editorRef.current;
        if (currentEditor !== null && !currentEditor.isDestroyed) restoreSelection(currentEditor, selection);
        setHistoryTick((tick) => tick + 1);
        return;
      }
      historyApplyingRef.current = true;
      try {
        commitLocalState(entry.state, { selectionBefore: selection });
      } finally {
        historyApplyingRef.current = false;
      }
      setHistoryTick((tick) => tick + 1);
    },
    [commitLocalState],
  );

  const undoTarget = useCallback((): void => {
    if (!editableNow || historyApplyingRef.current) return;
    const entry = historyRef.current.undo({
      state: localStateRef.current,
      selection: captureSelection(editorRef.current),
    });
    if (entry === null) return;
    applyHistoryEntry(entry);
  }, [applyHistoryEntry, editableNow]);

  const redoTarget = useCallback((): void => {
    if (!editableNow || historyApplyingRef.current) return;
    const entry = historyRef.current.redo({
      state: localStateRef.current,
      selection: captureSelection(editorRef.current),
    });
    if (entry === null) return;
    applyHistoryEntry(entry);
  }, [applyHistoryEntry, editableNow]);

  callbacksRef.current.undo = undoTarget;
  callbacksRef.current.redo = redoTarget;

  const syncActiveBlockFromEditor = useCallback((updated: Editor, options: { followHover?: boolean } = {}): void => {
    const active = topNodeAtSelection(updated);
    if (active.nodeId !== null) {
      activeBlockIdRef.current = active.nodeId;
      setActiveBlockId(active.nodeId);
      if (options.followHover === true) setHoverBlockId(active.nodeId);
    }
    setActiveBlockLabel(active.label);
  }, []);

  callbacksRef.current.onSelection = (updated: Editor) => {
    selectionBeforeEditRef.current = captureSelection(updated);
    syncActiveBlockFromEditor(updated, { followHover: true });
  };

  const handleEditorUpdate = useCallback(
    (updated: Editor): void => {
      if (applyingEditorRef.current || !editableNow) return;
      const previous = localStateRef.current;
      const converted = editorJsonToDocV2State(updated.getJSON(), {
        tabId,
        mintNodeId: createDocV2NodeMint(previous),
      });
      if (!converted.ok) {
        setNotice(`This edit cannot be represented in the structured document (${converted.error.reason}).`);
        skipEditorSyncRef.current = false;
        replaceEditorState(previous, true);
        return;
      }
      const next = converted.value;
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
      if (docV2StatesSemanticallyEqual(previous, next)) {
        syncActiveBlockFromEditor(updated, { followHover: true });
        return;
      }
      commitLocalState(next, {
        recordHistoryFrom: previous,
        fromEditor: true,
        selectionBefore,
      });
      let patched = 0;
      applyingEditorRef.current = true;
      try {
        patched = applyDocV2NodeIds(updated, next);
        if (patched > 0) renderedDigestRef.current = docV2Digest(next);
      } finally {
        applyingEditorRef.current = false;
      }
      if (patched > 0) skipEditorSyncRef.current = false;
      syncActiveBlockFromEditor(updated, { followHover: true });
    },
    [commitLocalState, editableNow, replaceEditorState, tabId, syncActiveBlockFromEditor],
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

  useEffect(() => {
    if (slashState === null) return;
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent && event.key === "Escape") {
        setSlashState(null);
        return;
      }
      if (event instanceof PointerEvent && event.target instanceof Element) {
        if (event.target.closest("[data-docv2-slash-menu]") === null) setSlashState(null);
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
    if (notice === "") return;
    const timer = window.setTimeout(() => setNotice(""), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const gutterBlockId = hoverBlockId ?? activeBlockId;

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
    (action: (state: DocV2State) => BlockActionResult, options: { focusNew?: boolean } = {}): void => {
      if (!editableNow) return;
      const selectionBefore = captureSelection(editorRef.current);
      const result = action(localStateRef.current);
      if (!result.ok) {
        setNotice(`The action could not be applied (${result.reason}).`);
        return;
      }
      if (options.focusNew === true && result.newNodeId !== undefined) pendingFocusNodeRef.current = result.newNodeId;
      if (!applyTargetState(result.value, selectionBefore)) {
        pendingFocusNodeRef.current = null;
        return;
      }
      const ids = stateNodeIds(localStateRef.current);
      setSelectedBlocks((current) => current.filter((id) => ids.has(id)));
    },
    [applyTargetState, editableNow],
  );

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
      const result = await saveDocV2Protection(artifactId, { tabId, add, remove });
      if (!result.ok) {
        setNotice(`Protection could not be updated (${result.error}).`);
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

  const formatSelected = (mark: DocV2Mark | "clear", ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => formatBlocks(state, ids, mark));
  };

  const convertSelected = (kind: BlockActionKind, ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => setBlocksType(state, ids, kind));
  };

  const insertWithFocus = useCallback(
    (afterId: string | null, kind: InsertItemId): void => {
      if (!editableNow) return;
      runAction((state) => insertBlockAfter(state, afterId, kind, { replaceEmpty: true }), { focusNew: true });
    },
    [editableNow, runAction],
  );

  const insertAfterActive = (kind: InsertItemId): void => {
    insertWithFocus(activeBlockId, kind);
  };

  const insertAfterBlock = (blockId: string | null, kind: InsertItemId): void => {
    insertWithFocus(blockId, kind);
  };

  const insertSlashItem = (kind: InsertItemId): void => {
    setSlashState(null);
    insertWithFocus(activeBlockId, kind);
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

  callbacksRef.current.slashKey = slashKey;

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
      setLinkError("Use a relative URL or http, https, or mailto without spaces.");
      return;
    }
    currentEditor.chain().focus().setTextSelection(range).setMark("link", { href, title: null }).run();
    setLinkOpen(false);
    setLinkError("");
  };

  const openLinkInEditorState = (): void => {
    openLinkEditor();
  };

  const conflictEntry = conflicts[0] ?? null;

  const resolveConflict = async (
    entry: DocV2SyncOutboxEntry,
    action: "both" | "mine" | "discard" | "retry",
  ): Promise<void> => {
    const client = clientRef.current;
    if (client === null) return;
    const key = entry.request.requestKey;
    const yState = client.yState();
    const remote = yState.ok ? yState.value.state : canonicalRef.current;
    const remoteSeq = yState.ok ? yState.value.seq : nextSeqRef.current;
    setNotice("");
    if (action === "discard") {
      for (const queued of client.outbox()) client.resolveConflict(queued.request.requestKey, { action: "discard" });
      pendingMetaRef.current.clear();
      nextSeqRef.current = remoteSeq;
      adoptState(remote, { history: false });
      setSelectedBlocks([]);
      setOutboxTick((tick) => tick + 1);
      setSaveStatus(client.saveStatus());
      return;
    }
    const local = localStateRef.current;
    const base = pendingMetaRef.current.get(key)?.baseState ?? null;
    let target: DocV2State;
    if (action === "mine" || action === "retry") {
      target = local;
    } else {
      try {
        target = buildKeepBothDocV2State(local, remote, {
          base,
          mintNodeId: createDocV2NodeMint(remote),
        });
      } catch (error) {
        setNotice(`Could not build a merged copy (${error instanceof Error ? error.name : "merge_error"}).`);
        return;
      }
    }
    const diff = diffDocV2States(remote, target, { tabId });
    if (!diff.ok) {
      setNotice(`Could not prepare the conflict resolution (${diff.reason}).`);
      return;
    }
    for (const queued of client.outbox()) client.resolveConflict(queued.request.requestKey, { action: "discard" });
    pendingMetaRef.current.clear();
    if (diff.operations.length === 0) {
      nextSeqRef.current = remoteSeq;
      adoptState(remote, { history: false });
      setOutboxTick((tick) => tick + 1);
      setSaveStatus(client.saveStatus());
      return;
    }
    try {
      const baseSeq = remoteSeq;
      let queuedCount = 0;
      for (let offset = 0; offset < diff.operations.length; offset += 50) {
        const chunk = diff.operations.slice(offset, offset + 50);
        const nextBase = baseSeq + queuedCount;
        const replacement = client.enqueueTabOperations(chunk, { tabId, baseSeq: nextBase });
        queuedCount += 1;
        pendingMetaRef.current.set(replacement, {
          baseState: offset === 0 ? remote : diff.state,
          targetState: diff.state,
        });
      }
      nextSeqRef.current = baseSeq + queuedCount;
      lastQueuedStateRef.current = diff.state;
      localStateRef.current = diff.state;
      if (action === "both") {
        skipEditorSyncRef.current = false;
        setLocalState(diff.state);
      } else {
        skipEditorSyncRef.current = true;
        setLocalState(diff.state);
      }
      localDirtyRef.current = false;
      setLocalDirty(false);
      setSelectedBlocks([]);
      setOutboxTick((tick) => tick + 1);
      setSaveStatus(client.saveStatus());
    } catch (error) {
      setNotice(`Could not apply the conflict resolution (${error instanceof Error ? error.name : "sync_error"}).`);
    }
  };

  const sessionKey = sessionUser === null ? null : `${sessionUser.id}:${artifactId}:${tabId}`;

  useEffect(() => {
    if (sessionUser === null || sessionKey === null || !canEdit) return;
    const local = browserDocV2LocalStorage();
    const sessionStorage = browserDocV2SessionStorage();
    const outboxStorage = new DocV2LocalOutbox({ userId: sessionUser.id, artifactId, tabId, local });
    const storedRaw = outboxStorage.load();
    const identity = loadDocV2SyncIdentity({
      userId: sessionUser.id,
      artifactId,
      tabId,
      outboxRaw: storedRaw,
      session: sessionStorage,
    });
    const client = openDocV2SyncClient({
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
    const initialOutbox = client.outbox();
    if (initialOutbox.length > 0) {
      const replay = applyPendingOutbox(initialDocument.doc, initialOutbox, tabId);
      if (replay.applied > 0) {
        localStateRef.current = replay.state;
        lastQueuedStateRef.current = replay.state;
        setLocalState(replay.state);
        setNotice(
          replay.failedReason === null
            ? "Recovered changes that had not confirmed before closing."
            : `Recovered some local changes; the rest stay in the local queue (${replay.failedReason}).`,
        );
      } else {
        lastQueuedStateRef.current = initialDocument.doc;
      }
    }
    const unsubscribe = client.subscribe((event) => {
      if (event.type === "connection") {
        setConnection(event.status);
        if (event.status === "offline" && onPermissionCheck !== undefined) onPermissionCheck();
        return;
      }
      if (event.type === "status") {
        setSaveStatus(event.status);
        setOutboxTick((tick) => tick + 1);
        return;
      }
      if (event.type === "ack") {
        if (event.ack.status === "applied") {
          pendingMetaRef.current.delete(event.requestKey);
          const seqTab = event.ack.tabs.find((tab) => tab.tabId === tabId);
          if (seqTab !== undefined) {
            nextSeqRef.current = Math.max(nextSeqRef.current, seqTab.seq);
          }
          if (client.outbox().length === 0) {
            const synced = client.yState();
            if (synced.ok) {
              nextSeqRef.current = synced.value.seq;
              lastQueuedStateRef.current = synced.value.state;
              if (!localDirtyRef.current && !docV2StatesSemanticallyEqual(synced.value.state, localStateRef.current)) {
                adoptState(synced.value.state);
              }
            }
          }
        } else {
          if (event.ack.status === "rejected" && event.ack.kind === "forbidden") {
            setLocalPermissionLost(true);
            onPermissionCheck?.();
          }
        }
        setOutboxTick((tick) => tick + 1);
        setSaveStatus(currentSyncSaveStatus(client));
        return;
      }
      if (event.type === "conflict") {
        if (event.ack.status === "rejected" && event.ack.kind === "forbidden") {
          setLocalPermissionLost(true);
          onPermissionCheck?.();
        }
        setOutboxTick((tick) => tick + 1);
        setSaveStatus(currentSyncSaveStatus(client));
        return;
      }
      if (event.type === "state") {
        const read = event.state;
        if (!read.ok) return;
        canonicalRef.current = read.value.state;
        const outboxNow = client.outbox();
        if (outboxNow.length === 0) {
          nextSeqRef.current = read.value.seq;
          lastQueuedStateRef.current = read.value.state;
          if (!localDirtyRef.current && !docV2StatesSemanticallyEqual(read.value.state, localStateRef.current)) {
            localStateRef.current = read.value.state;
            lastQueuedStateRef.current = read.value.state;
            setLocalState(read.value.state);
          }
        }
        setOutboxTick((tick) => tick + 1);
      }
    });
    client.connect();
    setConnection(client.connection());
    setSaveStatus(currentSyncSaveStatus(client));
    return () => {
      flushLocalRef.current();
      unsubscribe();
      if (clientRef.current === client) clientRef.current = null;
      client.close();
    };
  }, [sessionKey, artifactId, tabId, canEdit]);

  const activeTools = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (current === null) {
        return {
          bold: false,
          italic: false,
          strike: false,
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
        strike: current.isActive("strike"),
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
      : hasConflict
        ? "Resolve the conflict first"
        : reading
          ? "Switch to Editing to change the document"
          : editor === null
            ? "Loading editor"
            : undefined;
  const canUndo = historyRef.current.canUndo && disabledReason === undefined;
  const canRedo = historyRef.current.canRedo && disabledReason === undefined;
  void historyTick;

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

  const connectionLabel = readOnlySession
    ? "Read-only"
    : !browserOnline || connection === "offline"
      ? OFFLINE_MESSAGE
      : connection === "connecting"
        ? "Connecting…"
        : "Connected";
  const saveLabel = readOnlySession
    ? "Saved"
    : saveStatus === "conflict" || hasConflict
      ? "Conflict"
      : saveStatus === "unconfirmed" || localDirty
        ? connection === "online"
          ? "Saving…"
          : "Unsaved changes"
        : "Saved";
  const statusTone =
    connectionLabel === "Connected" || connectionLabel === "Read-only"
      ? "ok"
      : connectionLabel === "Offline"
        ? "bad"
        : "warn";

  const targetIds = targetBlockIds();
  const gutterLabel = blockLabelOf(
    localStateRef.current.doc.content.find((node) => node.attrs.nodeId === gutterBlockId),
  );
  const gutterTargetIds = blockIdsFor(gutterBlockId);
  const gutterProtected = gutterBlockId !== null && protectedNodes.includes(gutterBlockId);
  const onlyContent = initialDocument.doc.doc.content[0];
  const autoFocusTitle =
    title === "Untitled document" ||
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

  return (
    <div className="docv2-editor-shell flex h-dvh w-full flex-col overflow-hidden bg-bg text-fg" data-doc-v2-editor="">
      <DocV2Header
        artifactId={artifactId}
        title={title}
        embed={embed}
        role={role}
        canEdit={canEdit}
        reading={reading}
        localPermissionLost={localPermissionLost}
        connectionLabel={connectionLabel}
        saveLabel={saveLabel}
        statusTone={statusTone}
        onReconnect={clientRef.current === null ? undefined : () => clientRef.current?.reconnect()}
        onEditing={() => {
          if (canEdit && !localPermissionLost) onReadingChange(false);
        }}
        onViewing={() => onReadingChange(true)}
        autoFocusTitle={autoFocusTitle}
        onNotice={setNotice}
        onTitleRenamed={(nextTitle) => {
          const first = localStateRef.current.doc.content[0];
          if (
            first?.type === "heading" &&
            first.attrs.level === 1 &&
            typeof first.attrs.nodeId === "string" &&
            blockPlainText(localStateRef.current, [first.attrs.nodeId]) === title
          ) {
            runAction((state) => setBlockPlainText(state, first.attrs.nodeId as string, nextTitle), {
              focusNew: false,
            });
          }
        }}
      />
      {readOnlyView ? null : (
        <div className="docv2-toolbar-row sticky top-0 z-20 flex items-center gap-2 border-b border-line bg-bg px-3 py-1.5">
          <DocV2Toolbar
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
          />
        </div>
      )}
      {linkOpen && !readOnlyView ? (
        <div role="dialog" aria-label="Link editor" className="docv2-link-bar">
          <label className="text-[12px] font-medium text-fg-muted" htmlFor="docv2-link-url">
            Link URL
          </label>
          <input
            id="docv2-link-url"
            aria-label="Link URL"
            autoFocus
            className="docv2-link-input"
            value={linkValue}
            placeholder="https://example.com or /docs/page"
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
          <button type="button" className="docv2-primary-button" onClick={() => applyLink(false)}>
            Apply link
          </button>
          <button type="button" className="docv2-secondary-button" onClick={() => applyLink(true)}>
            Remove link
          </button>
          <button
            type="button"
            className="docv2-secondary-button"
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
        <DocV2SelectionBar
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
        />
      ) : null}
      {conflictEntry !== null ? (
        <div role="alert" className="docv2-conflict-bar">
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[13px] font-medium text-fg">{conflictTitle(conflictEntry)}</p>
            <p className="mt-0.5 mb-0 text-[12px] text-fg-muted">{conflictDetail(conflictEntry)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {conflictEntry.ack?.status === "conflict" ? (
              <>
                <button
                  type="button"
                  className="docv2-primary-button"
                  onClick={() => void resolveConflict(conflictEntry, "both")}
                >
                  Keep both
                </button>
                <button
                  type="button"
                  className="docv2-secondary-button"
                  onClick={() => void resolveConflict(conflictEntry, "mine")}
                >
                  Use my version
                </button>
              </>
            ) : (
              <button
                type="button"
                className="docv2-primary-button"
                onClick={() => void resolveConflict(conflictEntry, "retry")}
              >
                Retry
              </button>
            )}
            <button
              type="button"
              className="docv2-secondary-button"
              onClick={() => void resolveConflict(conflictEntry, "discard")}
            >
              Discard mine
            </button>
            {conflicts.length > 1 ? (
              <span className="text-[12px] text-fg-subtle">+{conflicts.length - 1} more queued</span>
            ) : null}
          </div>
        </div>
      ) : null}
      {notice !== "" ? (
        <div role="status" aria-live="polite" className="docv2-notice">
          {notice}
        </div>
      ) : null}
      <div
        ref={scrollerRef}
        className="docv2-editor-scroller flex-1 overflow-y-auto overflow-x-hidden"
        onPointerMove={onEditorPointerMove}
      >
        <div ref={stageRef} className="docv2-stage relative mx-auto my-8 w-full max-w-[840px] px-4 sm:px-[72px]">
          {dropIndicator !== null ? (
            <div
              className="docv2-drop-indicator"
              data-testid="docv2-drop-indicator"
              aria-hidden="true"
              style={{ top: dropIndicator.top } as CSSProperties}
            />
          ) : null}
          {!readOnlyView && gutterTop !== null && gutterBlockId !== null ? (
            <div className="docv2-gutter" style={{ top: gutterTop } as CSSProperties}>
              <div className="docv2-gutter-insert">
                <DropdownMenu
                  label="Insert block below"
                  side="bottom"
                  align="start"
                  trigger={
                    <button
                      type="button"
                      aria-label="Insert block below"
                      className="docv2-gutter-button"
                      disabled={disabledReason !== undefined}
                    >
                      <Icon name="plus" className="size-4" />
                    </button>
                  }
                >
                  {INSERT_ITEMS.map((item) => (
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
                open={handleMenuOpen}
                onOpenChange={setHandleMenuOpen}
                trigger={
                  <button
                    type="button"
                    aria-label={`Block actions: ${gutterLabel}`}
                    className="docv2-gutter-button docv2-gutter-handle"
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
                    <span aria-hidden="true" className="docv2-grip">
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
                <DropdownMenuItem icon="copy" onSelect={() => duplicateSelected(gutterTargetIds)}>
                  Duplicate block
                </DropdownMenuItem>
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
                  {gutterProtected ? "Unprotect from MCP edits" : "Protect from MCP edits"}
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
                </Toolbar>
              </BubbleMenu>
              <EditorContent editor={editor} />
            </>
          )}
          {slashState !== null && !readOnlyView ? (
            <DocV2SlashMenu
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
        </div>
      </div>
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

export function docV2FallbackDocumentState(title: string): DocV2State {
  return createInitialDocV2State({ title });
}
