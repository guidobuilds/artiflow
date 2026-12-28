import type { UseNavigateResult } from "@tanstack/react-router";
import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useEffect, useState } from "react";

import type { DocIndexConfig, DocState } from "@artiflow/domain/doc";
import { moveDocSection, setDocIndexConfig } from "@artiflow/domain/doc-navigation";

import { editorTabSearch } from "../lib/route-search.ts";
import { DOC_TOAST_KEYS, type DocFeedback } from "./doc-feedback.ts";
import { type BlockActionResult, createDocNodeMint, insertReferenceAfter } from "./doc-actions.ts";
import { captureSelection, focusBlockById, positionOfNodeId, type SavedSelection } from "./doc-selection.ts";
import type { DocReferenceEntry } from "./doc-side-panel.tsx";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";

export type DocReferencesInput = {
  tabId: string;
  artifactId: string;
  editorRef: RefObject<Editor | null>;
  scrollerRef: RefObject<HTMLDivElement | null>;
  localStateRef: RefObject<DocState>;
  callbacksRef: RefObject<EditorCallbacks>;
  activeBlockId: string | null;
  feedback: DocFeedback;
  navigate: UseNavigateResult<string>;
  tabsWithStateRef: RefObject<(current: DocState) => { tabId: string; state: DocState }[]>;
  referenceEntriesRef: RefObject<DocReferenceEntry[]>;
  editor: Editor;
  editableNow: boolean;
  applyTargetState: (target: DocState, selectionBefore?: SavedSelection | null) => boolean;
  runAction: (
    action: (state: DocState) => BlockActionResult,
    options?: { focusNew?: boolean; restoreFocus?: boolean; silentError?: boolean },
  ) => BlockActionResult | null;
};

export function useDocReferences({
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
}: DocReferencesInput) {
  const [closedIndexSettingsId, setClosedIndexSettingsId] = useState<string | null>(null);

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
          feedback.dismiss(DOC_TOAST_KEYS.reference);
          jumpToTabNode(elsewhere.tabId, targetNodeId);
          return;
        }
        feedback.notify("That section no longer exists.", { tone: "error", key: DOC_TOAST_KEYS.reference });
        return;
      }
      feedback.dismiss(DOC_TOAST_KEYS.reference);
      const element = current.view.dom.querySelector<HTMLElement>(`[data-node-id="${targetNodeId}"]`);
      element?.scrollIntoView({ block: "center" });
      focusBlockById(current, targetNodeId);
    },
    [feedback, jumpToTabNode, tabId],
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
      feedback.notify("The section could not be moved.", { tone: "error", key: DOC_TOAST_KEYS.section });
      return;
    }
    if (applyTargetState(result.value, captureSelection(editorRef.current))) {
      feedback.dismiss(DOC_TOAST_KEYS.section);
    }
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
        const inserted = runAction((state) =>
          insertReferenceAfter(state, headingId ?? activeBlockId, entry.nodeId, label),
        );
        if (inserted !== null && inserted.ok) feedback.dismiss(DOC_TOAST_KEYS.reference);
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
        if (!inserted) {
          feedback.notify("The reference could not be inserted here.", {
            tone: "error",
            key: DOC_TOAST_KEYS.reference,
          });
          return;
        }
        feedback.dismiss(DOC_TOAST_KEYS.reference);
        return;
      }
    }
    const inserted = runAction((state) =>
      insertReferenceAfter(state, afterId === undefined ? activeBlockId : afterId, entry.nodeId, label),
    );
    if (inserted !== null && inserted.ok) feedback.dismiss(DOC_TOAST_KEYS.reference);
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
      { focusNew: false, silentError: true },
    );
    if (result !== null && !result.ok) {
      feedback.notify("The table of contents could not be updated.", { tone: "error", key: DOC_TOAST_KEYS.toc });
      return;
    }
    if (result !== null) feedback.dismiss(DOC_TOAST_KEYS.toc);
  };

  return {
    closedIndexSettingsId,
    setClosedIndexSettingsId,
    jumpToTabNode,
    selectHeading,
    moveSection,
    insertReference,
    applyIndexConfig,
  };
}
