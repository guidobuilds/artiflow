import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { type Editor, useEditor } from "@tiptap/react";
import { type RefObject, useMemo, useRef } from "react";

import { docStateToEditorJson } from "@artiflow/domain/doc-editor";

import type { Document } from "../lib/editor-api.ts";
import { docAnnouncementExtension, type DocEditAnnouncement } from "./doc-announcement.ts";
import { docClipboard } from "./doc-clipboard.ts";
import { CodeBlockToolbar } from "./doc-code-toolbar.ts";
import { docEditorExtensions } from "./doc-extensions.ts";
import { registerCodeBlockToolbar } from "./doc-specialized-ui.ts";
import { docAssetUrl } from "./doc-image-api.ts";
import { docImageInput } from "./doc-image-input.ts";
import { docLinkNavigation } from "./doc-link-navigation.ts";
import { docReservationExtension, type DocReservationInfo } from "./doc-reservations.ts";

registerCodeBlockToolbar(CodeBlockToolbar);

export const protectionKey = new PluginKey("docProtection");

export type EditorCallbacks = {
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

export type DocEditorInstanceInput = {
  artifactId: string;
  canEdit: boolean;
  reading: boolean;
  initialDocument: Document;
  editorRef: RefObject<Editor | null>;
  applyingEditorRef: RefObject<boolean>;
  docAnnouncementRef: RefObject<DocEditAnnouncement | null>;
  protectedNodesRef: RefObject<string[]>;
  reservationInfoRef: RefObject<{
    pending: readonly DocReservationInfo[];
    all: readonly DocReservationInfo[];
    activeReservationId: string | null;
    generationActive: boolean;
  }>;
  selectedBlocksRef: RefObject<string[]>;
  editableNowRef: RefObject<boolean>;
};

export function useDocEditorInstance({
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
}: DocEditorInstanceInput) {
  const editorFocusRef = useRef<HTMLElement | null>(null);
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

  return { editorFocusRef, callbacksRef, editor };
}
