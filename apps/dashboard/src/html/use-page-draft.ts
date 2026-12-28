import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";

import type { useHtmlFrameComments } from "@/html/html-frame-comments.tsx";
import type { HtmlRevisionIdentity } from "@/html/html-refresh.ts";
import type { PageConflict } from "@/html/page-conflict.ts";
import type { usePageDocument } from "@/html/use-page-document.ts";

type FrameComments = ReturnType<typeof useHtmlFrameComments>;

export type DraftSnapshot = {
  draft: NonNullable<FrameComments["draft"]>;
  revisionId: string;
  identity: HtmlRevisionIdentity | null;
} | null;

export function usePageDraftState({ conflictRef }: { conflictRef: RefObject<PageConflict | null> }) {
  const [draftHasText, setDraftHasText] = useState(false);
  const [draftBody, setDraftBody] = useState("");
  const draftBodyRef = useRef(draftBody);
  draftBodyRef.current = draftBody;
  const [focusDraftEnd, setFocusDraftEnd] = useState(false);
  const focusAddComment = useCallback(() => {
    const move = () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Add comment"]')?.focus({ preventScroll: true });
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(move);
    else move();
  }, []);
  const currentDraftText = useCallback(() => draftBodyRef.current, []);
  const [commenting, setCommenting] = useState(false);
  const onDraftTyped = useCallback((typed: boolean) => {
    if (conflictRef.current !== null) return;
    setDraftHasText(typed);
  }, []);

  return {
    draftHasText,
    setDraftHasText,
    draftBody,
    setDraftBody,
    draftBodyRef,
    focusDraftEnd,
    setFocusDraftEnd,
    commenting,
    setCommenting,
    focusAddComment,
    currentDraftText,
    onDraftTyped,
  };
}

export function usePageDraftTracking({
  frameComments,
  frameCancelDraft,
  conflictRef,
  updateConflict,
  setConflictPlan,
  loadedRef,
  seenRef,
  draftBodyRef,
  setDraftBody,
  setDraftHasText,
  setFocusDraftEnd,
  focusAddComment,
}: {
  frameComments: FrameComments;
  frameCancelDraft: FrameComments["onCancelDraft"];
  conflictRef: RefObject<PageConflict | null>;
  updateConflict: (next: PageConflict | null) => void;
  setConflictPlan: Dispatch<SetStateAction<{ attempt: number; revisionId: string } | null>>;
  loadedRef: RefObject<ReturnType<typeof usePageDocument>["loaded"]>;
  seenRef: RefObject<HtmlRevisionIdentity | null>;
  draftBodyRef: RefObject<string>;
  setDraftBody: Dispatch<SetStateAction<string>>;
  setDraftHasText: Dispatch<SetStateAction<boolean>>;
  setFocusDraftEnd: Dispatch<SetStateAction<boolean>>;
  focusAddComment: () => void;
}) {
  const lastDraftRef = useRef<{ x: number; y: number } | null>(null);
  const hadDraftRef = useRef(false);
  const draftSnapshotRef = useRef<{
    draft: NonNullable<typeof frameComments.draft>;
    revisionId: string;
    identity: HtmlRevisionIdentity | null;
  } | null>(null);
  const restoringDraftRef = useRef(false);
  useEffect(() => {
    if (frameComments.draft !== null) lastDraftRef.current = { x: frameComments.draft.x, y: frameComments.draft.y };
  }, [frameComments.draft]);
  useEffect(() => {
    const hasDraft = frameComments.draft !== null;
    if (hasDraft && !hadDraftRef.current) {
      const draftNow = frameComments.draft;
      if (restoringDraftRef.current) {
        restoringDraftRef.current = false;
        setFocusDraftEnd(false);
        setDraftHasText(draftBodyRef.current.trim() !== "");
        if (draftNow !== null)
          draftSnapshotRef.current = {
            draft: draftNow,
            revisionId: loadedRef.current?.revisionId ?? "",
            identity: seenRef.current,
          };
      } else if (conflictRef.current?.stage === "pick") {
        updateConflict(null);
        setConflictPlan(null);
        setFocusDraftEnd(true);
        setDraftHasText(draftBodyRef.current.trim() !== "");
        if (draftNow !== null)
          draftSnapshotRef.current = {
            draft: draftNow,
            revisionId: loadedRef.current?.revisionId ?? "",
            identity: seenRef.current,
          };
      } else {
        setDraftBody("");
        setFocusDraftEnd(false);
        if (draftNow !== null)
          draftSnapshotRef.current = {
            draft: draftNow,
            revisionId: loadedRef.current?.revisionId ?? "",
            identity: seenRef.current,
          };
      }
    } else if (!hasDraft && hadDraftRef.current) {
      setFocusDraftEnd(false);
      if (conflictRef.current === null) {
        setDraftBody("");
        draftSnapshotRef.current = null;
      }
    }
    hadDraftRef.current = hasDraft;
  }, [frameComments.draft, updateConflict]);
  const cancelDraft = useCallback(() => {
    frameCancelDraft();
    focusAddComment();
  }, [focusAddComment, frameCancelDraft]);

  return { lastDraftRef, draftSnapshotRef, restoringDraftRef, cancelDraft };
}
