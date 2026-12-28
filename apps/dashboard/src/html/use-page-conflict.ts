import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import { getHtmlDocument, type HtmlDocument } from "@/html/html-document-api.ts";
import { pageIsEmpty } from "@/html/html-empty-page.ts";
import type { useHtmlFrameComments } from "@/html/html-frame-comments.tsx";
import { identityOf, sameIdentity, type HtmlRevisionIdentity } from "@/html/html-refresh.ts";
import { effectiveCommentControl } from "@/html/page-comment-control.ts";
import {
  CONFLICT_EMPTY_REASON,
  CONFLICT_OLD_VERSION_REASON,
  CONFLICT_READONLY_REASON,
  type PageConflict,
} from "@/html/page-conflict.ts";
import type { DraftSnapshot } from "@/html/use-page-draft.ts";
import type { usePageDocument } from "@/html/use-page-document.ts";
import type { ManageResult } from "@/lib/auth-client.ts";
import { listComments, type CommentList } from "@/lib/comments-api.ts";
import { artifactRoleOf } from "@/lib/editor-api.ts";
import { queryKeys } from "@/query/keys.ts";

type PageDocument = ReturnType<typeof usePageDocument>;
type FrameComments = ReturnType<typeof useHtmlFrameComments>;
type ConflictPlan = { attempt: number; revisionId: string } | null;

export function usePageConflictState() {
  const [conflict, setConflict] = useState<PageConflict | null>(null);
  const conflictRef = useRef<PageConflict | null>(null);
  const conflictAttemptRef = useRef(0);
  const conflictOldRevisionRef = useRef("");
  const conflictOldIdentityRef = useRef<HtmlRevisionIdentity | null>(null);
  const [conflictPlan, setConflictPlan] = useState<{ attempt: number; revisionId: string } | null>(null);
  const updateConflict = useCallback((next: PageConflict | null) => {
    conflictRef.current = next;
    setConflict(next);
  }, []);

  return {
    conflict,
    conflictRef,
    conflictAttemptRef,
    conflictOldRevisionRef,
    conflictOldIdentityRef,
    conflictPlan,
    setConflictPlan,
    updateConflict,
  };
}

export function usePageConflictLoad({
  artifactId,
  client,
  detail,
  liveKey,
  playing,
  conflictRef,
  conflictAttemptRef,
  conflictOldRevisionRef,
  conflictOldIdentityRef,
  setConflictPlan,
  updateConflict,
  revisionRef,
  loadedRef,
  seenRef,
  latestRef,
  setFocusDraftEnd,
  setDraftHasText,
  setCommenting,
}: {
  artifactId: string;
  client: QueryClient;
  detail: PageDocument["detail"];
  liveKey: string;
  playing: boolean;
  conflictRef: RefObject<PageConflict | null>;
  conflictAttemptRef: RefObject<number>;
  conflictOldRevisionRef: RefObject<string>;
  conflictOldIdentityRef: RefObject<HtmlRevisionIdentity | null>;
  setConflictPlan: Dispatch<SetStateAction<ConflictPlan>>;
  updateConflict: (next: PageConflict | null) => void;
  revisionRef: RefObject<string | null>;
  loadedRef: RefObject<PageDocument["loaded"]>;
  seenRef: RefObject<HtmlRevisionIdentity | null>;
  latestRef: RefObject<HtmlRevisionIdentity | null>;
  setFocusDraftEnd: Dispatch<SetStateAction<boolean>>;
  setDraftHasText: Dispatch<SetStateAction<boolean>>;
  setCommenting: Dispatch<SetStateAction<boolean>>;
}) {
  const startConflictLoad = useCallback(async () => {
    const attempt = ++conflictAttemptRef.current;
    setConflictPlan(null);
    if (revisionRef.current !== null) {
      updateConflict({ stage: "blocked", reason: CONFLICT_OLD_VERSION_REASON });
      return;
    }
    updateConflict({ stage: "loading" });
    const originalId = conflictOldRevisionRef.current;
    const originalIdentity = conflictOldIdentityRef.current;
    const chosenLoaded = loadedRef.current;
    const chosenIdentity = chosenLoaded === null ? null : identityOf(chosenLoaded);
    const loadedIsPast =
      chosenLoaded !== null &&
      chosenLoaded.revisionId !== "" &&
      chosenLoaded.revisionId !== originalId &&
      (originalIdentity === null || (chosenIdentity !== null && !sameIdentity(chosenIdentity, originalIdentity)));
    const cachedTarget = latestRef.current;
    const loadedMatchesCachedTarget =
      loadedIsPast && chosenIdentity !== null && cachedTarget !== null && sameIdentity(chosenIdentity, cachedTarget);
    const detailPromise = detail.refetch().catch(() => null);
    const prefetchPromise: Promise<ManageResult<HtmlDocument> | null> = loadedMatchesCachedTarget
      ? Promise.resolve(null)
      : getHtmlDocument(artifactId, null).catch(() => null);
    const refreshed = await detailPromise;
    if (attempt !== conflictAttemptRef.current) return;
    if (revisionRef.current !== null) {
      updateConflict({ stage: "blocked", reason: CONFLICT_OLD_VERSION_REASON });
      return;
    }
    if (refreshed === null || refreshed.isError || refreshed.data === undefined || !refreshed.data.ok) {
      updateConflict({ stage: "failed" });
      return;
    }
    const freshDetail = refreshed.data.value;
    const targetRevision = freshDetail.revision;
    const targetIdentity = identityOf(targetRevision);
    const targetRevisionId = targetRevision?.id ?? "";
    if (
      targetIdentity === null ||
      targetRevisionId === "" ||
      targetRevisionId === originalId ||
      (originalIdentity !== null && sameIdentity(targetIdentity, originalIdentity))
    ) {
      updateConflict({ stage: "failed" });
      return;
    }
    const prefetched = await prefetchPromise;
    if (attempt !== conflictAttemptRef.current) return;
    if (revisionRef.current !== null) {
      updateConflict({ stage: "blocked", reason: CONFLICT_OLD_VERSION_REASON });
      return;
    }
    const matchesTarget = (doc: HtmlDocument | null): doc is HtmlDocument => {
      if (doc === null || doc.revisionId !== targetRevisionId) return false;
      const docIdentity = identityOf(doc);
      return docIdentity !== null && sameIdentity(docIdentity, targetIdentity);
    };
    let doc: HtmlDocument | null = null;
    if (loadedMatchesCachedTarget && matchesTarget(chosenLoaded)) doc = chosenLoaded;
    else if (prefetched !== null && prefetched.ok && matchesTarget(prefetched.value)) doc = prefetched.value;
    if (doc === null) {
      let targetResult: ManageResult<HtmlDocument> | null = null;
      try {
        targetResult = await getHtmlDocument(artifactId, targetRevisionId);
      } catch {
        targetResult = null;
      }
      if (attempt !== conflictAttemptRef.current) return;
      if (revisionRef.current !== null) {
        updateConflict({ stage: "blocked", reason: CONFLICT_OLD_VERSION_REASON });
        return;
      }
      if (targetResult === null || !targetResult.ok || !matchesTarget(targetResult.value)) {
        updateConflict({ stage: "failed" });
        return;
      }
      doc = targetResult.value;
    }
    if (attempt !== conflictAttemptRef.current) return;
    if (revisionRef.current !== null) {
      updateConflict({ stage: "blocked", reason: CONFLICT_OLD_VERSION_REASON });
      return;
    }
    const documentKey = queryKeys.artifact.htmlDocument(artifactId, liveKey);
    if (pageIsEmpty(doc.html, doc.nonce)) {
      client.setQueryData(documentKey, { ok: true, value: doc });
      updateConflict({ stage: "blocked", reason: CONFLICT_EMPTY_REASON });
      return;
    }
    let commentsResult: ManageResult<CommentList> | null = null;
    try {
      commentsResult = await listComments(artifactId);
    } catch {
      commentsResult = null;
    }
    if (attempt !== conflictAttemptRef.current) return;
    if (revisionRef.current !== null) {
      updateConflict({ stage: "blocked", reason: CONFLICT_OLD_VERSION_REASON });
      return;
    }
    if (commentsResult === null || !commentsResult.ok) {
      client.setQueryData(documentKey, { ok: true, value: doc });
      updateConflict({ stage: "failed" });
      return;
    }
    const allowedCanComment = doc.canComment === true && commentsResult.value.canComment;
    const freshRole = artifactRoleOf(freshDetail);
    const freshDomainComment = artifactControlsOf({
      access: freshRole,
      artifact: "html",
      entry: "app",
      phase: "ready",
      playing,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }).comment;
    const effective = effectiveCommentControl(freshDomainComment, allowedCanComment, "ready");
    client.setQueryData(documentKey, { ok: true, value: doc });
    client.setQueryData(queryKeys.artifact.comments(artifactId, doc.revisionId), commentsResult);
    if (effective.kind !== "enabled") {
      updateConflict({ stage: "blocked", reason: CONFLICT_READONLY_REASON });
      return;
    }
    setConflictPlan({ attempt, revisionId: doc.revisionId });
  }, [artifactId, client, detail, liveKey, playing, updateConflict]);

  const onDraftConflict = useCallback(() => {
    if (revisionRef.current !== null) {
      setFocusDraftEnd(false);
      setDraftHasText(false);
      setCommenting(false);
      updateConflict({ stage: "blocked", reason: CONFLICT_OLD_VERSION_REASON });
      return;
    }
    setFocusDraftEnd(false);
    conflictOldRevisionRef.current = loadedRef.current?.revisionId ?? "";
    conflictOldIdentityRef.current = seenRef.current;
    setDraftHasText(false);
    void startConflictLoad();
  }, [startConflictLoad, updateConflict]);
  const submitConflict = useCallback(async (): Promise<string | null> => {
    if (conflictRef.current?.stage === "failed") await startConflictLoad();
    return null;
  }, [startConflictLoad]);

  return { startConflictLoad, onDraftConflict, submitConflict };
}

export function usePageConflictRecovery({
  revision,
  pinned,
  detail,
  loaded,
  empty,
  commentEnabled,
  commenting,
  frameComments,
  frameCancelDraft,
  restoreDraft,
  conflict,
  conflictRef,
  conflictAttemptRef,
  conflictOldRevisionRef,
  conflictOldIdentityRef,
  conflictPlan,
  setConflictPlan,
  updateConflict,
  startConflictLoad,
  revisionRef,
  loadedRef,
  seenRef,
  draftBodyRef,
  draftSnapshotRef,
  restoringDraftRef,
  setDraftBody,
  setDraftHasText,
  setFocusDraftEnd,
  setCommenting,
  focusAddComment,
}: {
  revision: string | null;
  pinned: boolean;
  detail: PageDocument["detail"];
  loaded: PageDocument["loaded"];
  empty: boolean;
  commentEnabled: boolean;
  commenting: boolean;
  frameComments: FrameComments;
  frameCancelDraft: FrameComments["onCancelDraft"];
  restoreDraft: FrameComments["restoreDraft"];
  conflict: PageConflict | null;
  conflictRef: RefObject<PageConflict | null>;
  conflictAttemptRef: RefObject<number>;
  conflictOldRevisionRef: RefObject<string>;
  conflictOldIdentityRef: RefObject<HtmlRevisionIdentity | null>;
  conflictPlan: ConflictPlan;
  setConflictPlan: Dispatch<SetStateAction<ConflictPlan>>;
  updateConflict: (next: PageConflict | null) => void;
  startConflictLoad: () => Promise<void>;
  revisionRef: RefObject<string | null>;
  loadedRef: RefObject<PageDocument["loaded"]>;
  seenRef: RefObject<HtmlRevisionIdentity | null>;
  draftBodyRef: RefObject<string>;
  draftSnapshotRef: RefObject<DraftSnapshot>;
  restoringDraftRef: RefObject<boolean>;
  setDraftBody: Dispatch<SetStateAction<string>>;
  setDraftHasText: Dispatch<SetStateAction<boolean>>;
  setFocusDraftEnd: Dispatch<SetStateAction<boolean>>;
  setCommenting: Dispatch<SetStateAction<boolean>>;
  focusAddComment: () => void;
}) {
  const historyHoldRef = useRef<{
    draft: NonNullable<typeof frameComments.draft>;
    revisionId: string;
    identity: HtmlRevisionIdentity | null;
  } | null>(null);
  useEffect(() => {
    if (revision === null) return;
    const hasDraft = frameComments.draft !== null;
    if (conflictRef.current === null && !hasDraft) return;
    if (historyHoldRef.current === null) {
      const snapshot = draftSnapshotRef.current;
      const snapshotDraft = frameComments.draft ?? snapshot?.draft ?? null;
      if (snapshotDraft !== null) {
        const fromConflict = conflictRef.current !== null;
        historyHoldRef.current = {
          draft: snapshotDraft,
          revisionId: fromConflict
            ? conflictOldRevisionRef.current || snapshot?.revisionId || loadedRef.current?.revisionId || ""
            : snapshot?.revisionId || loadedRef.current?.revisionId || "",
          identity: fromConflict
            ? (conflictOldIdentityRef.current ?? snapshot?.identity ?? seenRef.current)
            : (snapshot?.identity ?? seenRef.current),
        };
      }
    }
    conflictAttemptRef.current += 1;
    setConflictPlan(null);
    setCommenting(false);
    setDraftHasText(false);
    setFocusDraftEnd(false);
    if (hasDraft) frameCancelDraft();
    updateConflict({ stage: "blocked", reason: CONFLICT_OLD_VERSION_REASON });
  }, [frameCancelDraft, frameComments.draft, revision, updateConflict]);
  useEffect(() => {
    if (revision !== null) return;
    const hold = historyHoldRef.current;
    if (hold === null) return;
    historyHoldRef.current = null;
    if (conflictRef.current?.stage !== "blocked" || conflictRef.current.reason !== CONFLICT_OLD_VERSION_REASON) return;
    const attempt = ++conflictAttemptRef.current;
    setConflictPlan(null);
    updateConflict({ stage: "loading" });
    const decide = async () => {
      let refreshed = null;
      try {
        refreshed = await detail.refetch();
      } catch {
        refreshed = null;
      }
      if (attempt !== conflictAttemptRef.current) return;
      if (revisionRef.current !== null) {
        updateConflict({ stage: "blocked", reason: CONFLICT_OLD_VERSION_REASON });
        return;
      }
      const freshDetail = refreshed !== null && !refreshed.isError && refreshed.data?.ok ? refreshed.data.value : null;
      const freshIdentity = freshDetail === null ? null : identityOf(freshDetail.revision);
      const displayedIdentity = loadedRef.current === null ? null : identityOf(loadedRef.current);
      const currentIdentity = freshIdentity ?? displayedIdentity;
      const newer = currentIdentity !== null && hold.identity !== null && !sameIdentity(currentIdentity, hold.identity);
      if (newer) {
        conflictOldRevisionRef.current = hold.revisionId;
        conflictOldIdentityRef.current = hold.identity;
        setDraftHasText(false);
        void startConflictLoad();
        return;
      }
      restoringDraftRef.current = true;
      updateConflict(null);
      restoreDraft(hold.draft);
      setDraftHasText(draftBodyRef.current.trim() !== "");
      setFocusDraftEnd(false);
    };
    void decide();
  }, [detail, restoreDraft, revision, startConflictLoad, updateConflict]);
  useEffect(() => {
    if (pinned || conflict?.stage !== "loading" || conflictPlan === null) return;
    if (conflictPlan.attempt !== conflictAttemptRef.current) return;
    if (loaded?.revisionId !== conflictPlan.revisionId) return;
    setConflictPlan(null);
    updateConflict({ stage: "pick" });
    setCommenting(true);
  }, [conflict?.stage, conflictPlan, loaded?.revisionId, pinned, updateConflict]);
  useEffect(() => {
    if (conflict?.stage !== "pick") return;
    if (commenting || frameComments.draft !== null) return;
    if (!commentEnabled) {
      setConflictPlan(null);
      updateConflict({ stage: "blocked", reason: empty ? CONFLICT_EMPTY_REASON : CONFLICT_READONLY_REASON });
      return;
    }
    conflictAttemptRef.current += 1;
    setConflictPlan(null);
    updateConflict(null);
    setDraftBody("");
    setDraftHasText(false);
  }, [commenting, commentEnabled, conflict?.stage, empty, frameComments.draft, updateConflict]);

  const discardConflict = useCallback(() => {
    conflictAttemptRef.current += 1;
    setConflictPlan(null);
    historyHoldRef.current = null;
    draftSnapshotRef.current = null;
    updateConflict(null);
    setDraftBody("");
    setDraftHasText(false);
    setFocusDraftEnd(false);
    focusAddComment();
  }, [focusAddComment, updateConflict]);

  return { discardConflict };
}
