import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useRef, useState } from "react";

import { normalizeLinkHref } from "./doc-controls.ts";
import { followDocumentLink } from "./link-navigation.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";

export type DocLinkEditorInput = {
  editorRef: RefObject<Editor | null>;
  callbacksRef: RefObject<EditorCallbacks>;
  hint: (message: string) => void;
  unavailableReason?: string;
  focusVisibleToggle: (label: string) => void;
  editableNow: boolean;
};

export function useDocLinkEditor({
  editorRef,
  callbacksRef,
  hint,
  unavailableReason,
  focusVisibleToggle,
  editableNow,
}: DocLinkEditorInput) {
  const closeLinkEditor = useCallback((): void => {
    setLinkOpen(false);
    focusVisibleToggle("Link");
  }, [focusVisibleToggle]);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const [linkError, setLinkError] = useState("");
  const linkRangeRef = useRef<{ from: number; to: number } | null>(null);

  const openLinkEditor = useCallback(() => {
    if (!editableNow) {
      if (unavailableReason !== undefined) hint(unavailableReason);
      return;
    }
    const ed = editorRef.current;
    if (ed === null || ed.isDestroyed) return;
    const { from, to } = ed.state.selection;
    if (from === to) {
      hint("Select some text before adding a link.");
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
  }, [editableNow, hint, unavailableReason]);

  callbacksRef.current.openLink = openLinkEditor;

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

  return {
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
  };
}
