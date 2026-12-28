import { useQuery } from "@tanstack/react-query";
import type { Editor } from "@tiptap/react";
import { type Dispatch, type RefObject, type SetStateAction, useEffect, useRef } from "react";

import type { DocState } from "@artiflow/domain/doc";
import { docStatesSemanticallyEqual } from "@artiflow/domain/doc-editor";

import { getArtifactDetail, getDocument, isDocDocument } from "../lib/editor-api.ts";
import { stateNodeIds } from "./doc-actions.ts";
import { captureReaderScroll, restoreReaderScroll } from "./doc-reader-scroll.ts";
import { captureSelection, type SavedSelection } from "./doc-selection.ts";
import { queryKeys } from "@/query/keys.ts";

export type DocReaderRefreshInput = {
  artifactId: string;
  canEdit: boolean;
  embed: boolean;
  tabId: string;
  readerRefresh: boolean;
  browserOnline: boolean;
  setDocTitle: (next: string) => void;
  editorRef: RefObject<Editor | null>;
  scrollerRef: RefObject<HTMLDivElement | null>;
  localStateRef: RefObject<DocState>;
  setLocalState: Dispatch<SetStateAction<DocState>>;
  localPermissionLost: boolean;
  setLocalPermissionLost: Dispatch<SetStateAction<boolean>>;
  patchEditorToState: (
    next: DocState,
    options?: {
      selectionBefore?: SavedSelection | null;
      focusNodeId?: string | null;
      preserveMappedSelection?: boolean;
    },
  ) => void;
  onPermissionCheckRef: RefObject<(() => void) | undefined>;
};

export function useDocReaderRefresh({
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
}: DocReaderRefreshInput) {
  const readerAppliedSeqRef = useRef<number | null>(null);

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
}
