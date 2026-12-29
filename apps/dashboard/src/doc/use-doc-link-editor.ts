import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { normalizeLinkHref } from "./doc-controls.ts";
import { checkDocLinkDestination, docLinkDestinationMessage } from "./doc-link-destination.ts";
import { resolveDocLinkTarget, type DocLinkTargetMode } from "./doc-link-target.ts";
import {
  clearDocLinkTarget,
  createDocLinkTargetMarksPlugin,
  DOC_LINK_TARGET_MARKS_KEY,
  getDocLinkTarget,
  setDocLinkTarget,
} from "./doc-link-target-marks.ts";
import { classifyDocumentHref, findAnchorTarget, followDocumentLink } from "./link-navigation.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";

export type DocLinkEditorInput = {
  editorRef: RefObject<Editor | null>;
  editor: Editor | null;
  artifactId: string;
  tabId: string;
  callbacksRef: RefObject<EditorCallbacks>;
  hint: (message: string) => void;
  unavailableReason?: string;
  editableNow: boolean;
};

type EndSessionOptions = {
  selectTarget: boolean;
  focus: boolean;
  editor?: Editor | null;
  deferClear?: boolean;
};

export function useDocLinkEditor({
  editorRef,
  editor,
  artifactId,
  tabId,
  callbacksRef,
  hint,
  unavailableReason,
  editableNow,
}: DocLinkEditorInput) {
  const [linkOpen, setLinkOpenState] = useState(false);
  const linkOpenRef = useRef(false);
  const [linkMode, setLinkMode] = useState<DocLinkTargetMode>("create");
  const [linkValue, setLinkValueState] = useState("");
  const linkValueRef = useRef("");
  linkValueRef.current = linkValue;
  const [linkError, setLinkError] = useState("");
  const closingRef = useRef(false);
  const pendingClearRef = useRef<number | null>(null);
  const identityRef = useRef(`${artifactId}:${tabId}`);
  const latestEditorRef = useRef<Editor | null>(editor);

  const updateOpen = useCallback((next: boolean): void => {
    linkOpenRef.current = next;
    setLinkOpenState(next);
  }, []);

  const resetState = useCallback((): void => {
    setLinkValueState("");
    setLinkError("");
  }, []);

  const endLinkSession = useCallback(
    ({ selectTarget, focus, editor: targetEditor, deferClear = false }: EndSessionOptions): void => {
      const current = targetEditor === undefined ? editorRef.current : targetEditor;
      closingRef.current = true;
      if (current !== null && !current.isDestroyed) {
        const range = getDocLinkTarget(current.state);
        if (range !== null) {
          if (deferClear) {
            if (pendingClearRef.current !== null) window.clearTimeout(pendingClearRef.current);
            pendingClearRef.current = window.setTimeout(() => {
              pendingClearRef.current = null;
              if (current.isDestroyed) return;
              if (getDocLinkTarget(current.state) !== null) {
                current.view.dispatch(clearDocLinkTarget(current.state.tr));
              }
            }, 0);
          } else {
            let transaction = current.state.tr;
            if (selectTarget) {
              try {
                transaction = transaction.setSelection(TextSelection.create(current.state.doc, range.from, range.to));
              } catch {
                transaction = current.state.tr;
              }
            }
            current.view.dispatch(clearDocLinkTarget(transaction));
          }
        }
        if (focus) current.view.focus();
      }
      updateOpen(false);
      resetState();
    },
    [editorRef, resetState, updateOpen],
  );

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return;
    editor.registerPlugin(createDocLinkTargetMarksPlugin());
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(DOC_LINK_TARGET_MARKS_KEY);
    };
  }, [editor]);

  const cancelLinkEditor = useCallback((): void => {
    endLinkSession({ selectTarget: true, focus: true });
  }, [endLinkSession]);

  const closeLinkOutside = useCallback((): void => {
    endLinkSession({ selectTarget: false, focus: false, deferClear: true });
  }, [endLinkSession]);

  const openLinkEditor = useCallback((): void => {
    if (linkOpenRef.current) {
      cancelLinkEditor();
      return;
    }
    if (!editableNow) {
      if (unavailableReason !== undefined) hint(unavailableReason);
      return;
    }
    const current = editorRef.current;
    if (current === null || current.isDestroyed) return;
    const target = resolveDocLinkTarget(current.state);
    if (target === null) {
      hint("Select some text before adding a link.");
      return;
    }
    if (pendingClearRef.current !== null) {
      window.clearTimeout(pendingClearRef.current);
      pendingClearRef.current = null;
    }
    closingRef.current = false;
    current.view.dispatch(setDocLinkTarget(current.state.tr, { from: target.from, to: target.to }));
    setLinkMode(target.mode);
    setLinkValueState(target.mode === "edit" ? target.href : "");
    setLinkError("");
    updateOpen(true);
  }, [cancelLinkEditor, editableNow, editorRef, hint, unavailableReason, updateOpen]);

  callbacksRef.current.openLink = openLinkEditor;

  const setLinkValue = useCallback((next: string): void => {
    setLinkValueState(next);
    setLinkError("");
  }, []);

  const applyLink = useCallback((): boolean => {
    const current = editorRef.current;
    if (current === null || current.isDestroyed) {
      updateOpen(false);
      return true;
    }
    const range = getDocLinkTarget(current.state);
    if (range === null) {
      updateOpen(false);
      resetState();
      return true;
    }
    const result = checkDocLinkDestination(current.state.doc, linkValueRef.current);
    if (!result.ok) {
      setLinkError(docLinkDestinationMessage(result.reason));
      return false;
    }
    const linkType = current.schema.marks.link;
    if (linkType === undefined) {
      setLinkError(docLinkDestinationMessage("invalid"));
      return false;
    }
    closingRef.current = true;
    const transaction = current.state.tr;
    transaction.removeMark(range.from, range.to, linkType);
    transaction.addMark(range.from, range.to, linkType.create({ href: result.href, title: null }));
    transaction.setSelection(TextSelection.create(transaction.doc, range.from, range.to));
    transaction.setMeta(DOC_LINK_TARGET_MARKS_KEY, null);
    current.view.dispatch(transaction);
    endLinkSession({ selectTarget: false, focus: true });
    return true;
  }, [editorRef, endLinkSession, resetState, updateOpen]);

  const removeLink = useCallback((): void => {
    const current = editorRef.current;
    if (current === null || current.isDestroyed) {
      updateOpen(false);
      return;
    }
    const range = getDocLinkTarget(current.state);
    if (range === null) {
      updateOpen(false);
      resetState();
      return;
    }
    const linkType = current.schema.marks.link;
    closingRef.current = true;
    const transaction = current.state.tr;
    if (linkType !== undefined) transaction.removeMark(range.from, range.to, linkType);
    transaction.setSelection(TextSelection.create(transaction.doc, range.from, range.to));
    transaction.setMeta(DOC_LINK_TARGET_MARKS_KEY, null);
    current.view.dispatch(transaction);
    endLinkSession({ selectTarget: false, focus: true });
  }, [editorRef, endLinkSession, resetState, updateOpen]);

  const openCurrentLink = useCallback((): boolean => {
    const current = editorRef.current;
    if (current === null || current.isDestroyed) {
      updateOpen(false);
      return true;
    }
    const href = normalizeLinkHref(linkValueRef.current);
    if (href === null) {
      setLinkError(docLinkDestinationMessage("invalid"));
      return false;
    }
    const destination = classifyDocumentHref(href);
    if (href.startsWith("#")) {
      const fragment = destination?.kind === "anchor" ? (destination.fragment ?? "") : href.slice(1);
      if (findAnchorTarget(current.state.doc, fragment) === null) {
        setLinkError(docLinkDestinationMessage("missing-section"));
        return false;
      }
    }
    closingRef.current = true;
    if (href.startsWith("#")) {
      followDocumentLink(current.view, href);
      endLinkSession({ selectTarget: false, focus: false });
      return true;
    }
    followDocumentLink(current.view, href);
    endLinkSession({ selectTarget: true, focus: true });
    return true;
  }, [editorRef, endLinkSession, updateOpen]);

  useEffect(() => {
    const identity = `${artifactId}:${tabId}`;
    const changed = identityRef.current !== identity;
    identityRef.current = identity;
    if (!linkOpen) return;
    if (changed || !editableNow) endLinkSession({ selectTarget: false, focus: false });
  }, [artifactId, editableNow, endLinkSession, linkOpen, tabId]);

  useEffect(() => {
    const previous = latestEditorRef.current;
    latestEditorRef.current = editor;
    if (previous !== editor && linkOpenRef.current) {
      endLinkSession({ selectTarget: false, focus: false, editor: previous });
    }
  }, [editor, endLinkSession]);

  useEffect(() => {
    if (editor === null) return;
    const onDestroy = (): void => {
      if (linkOpenRef.current) endLinkSession({ selectTarget: false, focus: false, editor: null });
    };
    editor.on("destroy", onDestroy);
    return () => {
      editor.off("destroy", onDestroy);
    };
  }, [editor, endLinkSession]);

  useEffect(() => {
    if (!linkOpen) return;
    const current = editorRef.current;
    if (current === null || current.isDestroyed) return;
    const onTransaction = (): void => {
      if (closingRef.current) return;
      if (getDocLinkTarget(current.state) !== null) return;
      const active = document.activeElement;
      const panelHadFocus = active instanceof Element && active.closest("[data-doc-link-panel]") !== null;
      endLinkSession({ selectTarget: false, focus: panelHadFocus });
    };
    current.on("transaction", onTransaction);
    return () => {
      current.off("transaction", onTransaction);
    };
  }, [editorRef, endLinkSession, linkOpen]);

  useEffect(
    () => () => {
      if (pendingClearRef.current !== null) {
        window.clearTimeout(pendingClearRef.current);
        pendingClearRef.current = null;
      }
    },
    [],
  );

  return {
    linkOpen,
    linkMode,
    linkValue,
    linkError,
    setLinkValue,
    applyLink,
    removeLink,
    openLinkInEditorState: openLinkEditor,
    openCurrentLink,
    cancelLinkEditor,
    closeLinkOutside,
  };
}
