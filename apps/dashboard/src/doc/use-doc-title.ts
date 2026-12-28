import type { QueryClient } from "@tanstack/react-query";
import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { ARTIFACT_TITLE_LIMIT } from "@artiflow/contracts/artifacts";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { DocState } from "@artiflow/domain/doc";

import { renameArtifact } from "../lib/artifact-api.ts";
import { DOC_TOAST_KEYS, type DocFeedback } from "./doc-feedback.ts";
import { firstHeadingTitle } from "./doc-title-link.ts";
import { queryKeys } from "@/query/keys.ts";

export type DocTitleInput = {
  title: string;
  role: ArtifactAccess;
  artifactId: string;
  queryClient: QueryClient;
  editorRef: RefObject<Editor | null>;
  localStateRef: RefObject<DocState>;
  feedback: DocFeedback;
};

export function useDocTitle({
  title,
  role,
  artifactId,
  queryClient,
  editorRef,
  localStateRef,
  feedback,
}: DocTitleInput) {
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
  useEffect(
    () => () => {
      if (titleRenameTimerRef.current !== null) window.clearTimeout(titleRenameTimerRef.current);
    },
    [],
  );

  const cancelTitleRename = useCallback((): void => {
    if (titleRenameTimerRef.current !== null) {
      window.clearTimeout(titleRenameTimerRef.current);
      titleRenameTimerRef.current = null;
    }
    titleRenamePendingRef.current = null;
    titleRenameSeqRef.current += 1;
  }, []);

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
            feedback.notify(result.error, { tone: "error", key: DOC_TOAST_KEYS.title });
            return;
          }
          feedback.dismiss(DOC_TOAST_KEYS.title);
          setDocTitle(result.value.title);
          void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
        });
      }, 400);
    },
    [artifactId, feedback, queryClient, role, setDocTitle],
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

  return {
    displayTitle,
    displayTitleRef,
    setDocTitle,
    scheduleTitleRename,
    cancelTitleRename,
    focusEditorFromTitle,
  };
}
