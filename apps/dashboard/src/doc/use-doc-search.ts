import type { QueryClient } from "@tanstack/react-query";
import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { ARTIFACT_TITLE_LIMIT } from "@artiflow/contracts/artifacts";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { DocState } from "@artiflow/domain/doc";
import { type DocSearchMatch, replaceAllDoc, replaceDocMatch } from "@artiflow/domain/doc-navigation";

import { renameArtifact } from "../lib/artifact-api.ts";
import { DOC_TOAST_KEYS, type DocFeedback } from "./doc-feedback.ts";
import { linkedHeadingTitle } from "./doc-history.ts";
import { createDocSearchMarksPlugin, DOC_SEARCH_MARKS_KEY } from "./doc-search-marks.ts";
import { captureSelection, type SavedSelection } from "./doc-selection.ts";
import type { DocReplaceOutcome } from "./doc-side-panel.tsx";
import { queryKeys } from "@/query/keys.ts";

export type DocSearchInput = {
  role: ArtifactAccess;
  artifactId: string;
  queryClient: QueryClient;
  displayTitleRef: RefObject<string>;
  setDocTitle: (next: string) => void;
  editorRef: RefObject<Editor | null>;
  localStateRef: RefObject<DocState>;
  protectedNodesRef: RefObject<string[]>;
  feedback: DocFeedback;
  editor: Editor;
  editableNow: boolean;
  applyTargetState: (target: DocState, selectionBefore?: SavedSelection | null) => boolean;
};

export function useDocSearch({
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
}: DocSearchInput) {
  const [findOpen, setFindOpen] = useState(false);
  const [searchState, setSearchState] = useState({
    query: "",
    caseSensitive: false,
    activeIndex: 0,
  });
  const searchStateRef = useRef(searchState);
  searchStateRef.current = searchState;
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const closeFind = useCallback((): void => {
    setFindOpen(false);
    setSearchState({ query: "", caseSensitive: false, activeIndex: 0 });
  }, []);
  const openFind = useCallback((): void => {
    setFindOpen(true);
    setSearchFocusSignal((count) => count + 1);
  }, []);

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
            feedback.notify(renamed.error, { tone: "error", key: DOC_TOAST_KEYS.title });
            return;
          }
          feedback.dismiss(DOC_TOAST_KEYS.title);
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

  return { findOpen, setSearchState, searchFocusSignal, closeFind, openFind, replaceGlobally, replaceSingleMatch };
}
