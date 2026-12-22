import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";

import { artifactControlsOf, type ArtifactPhase, type ControlState } from "@artiflow/domain/artifact-controls";
import { AccessFailureScreen } from "@/access/access-failure-screen.tsx";
import { ActionBar } from "@/components/chrome/action-bar.tsx";
import { ArtifactEmpty } from "@/components/chrome/artifact-empty.tsx";
import { ArtifactShortcutsWindow } from "@/components/chrome/artifact-shortcuts-window.tsx";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { ArtifactLoadingBlocks } from "@/components/chrome/artifact-loading.tsx";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import { PageZoomBar } from "@/components/chrome/page-zoom-bar.tsx";
import { StagePill } from "@/components/chrome/stage-pill.tsx";
import { useIdleBars } from "@/components/chrome/use-idle-bars.ts";
import { usePlayFullscreen } from "@/components/chrome/use-play-fullscreen.ts";
import { narrowPanelViewport, useArtifactPanel } from "@/components/chrome/use-artifact-panel.ts";
import { CommentPopover } from "@/components/comments/comment-popover.tsx";
import { CommentsPanel } from "@/components/comments/comments-panel.tsx";
import type { CommentAnchorPosition } from "@/components/comments/comments-order.ts";
import { TextLink } from "@/components/ui/text-link.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { browserCommentStorage, openThreadCount } from "@/components/comments/comment-visibility.ts";
import { listComments, type CommentList } from "@/lib/comments-api.ts";
import type { ManageResult } from "@/lib/auth-client.ts";
import {
  PAGE_VIEW_ZOOM_KEY,
  PAGE_ZOOM_DEFAULT,
  browserPageZoomStorage,
  clampPageZoom,
  nextPageZoom,
  readPageZoom,
  writePageZoom,
} from "@/lib/document-page.ts";
import { artifactShortcuts } from "@/lib/artifact-shortcuts.ts";
import { artifactRoleOf, getArtifactDetail } from "@/lib/editor-api.ts";
import { pageIsEmpty } from "@/html/html-empty-page.ts";
import { viewStatus } from "@/lib/artifact-status.ts";
import { DRAFT_PIN_ID } from "@/html/html-frame-pins.ts";
import { useHtmlFrameComments } from "@/html/html-frame-comments.tsx";
import { getHtmlDocument, htmlFrameProps, type HtmlDocument } from "@/html/html-document-api.ts";
import { useOnline } from "@/lib/use-online.ts";
import { HTML_REFRESH_MS, htmlRefreshDecision, type HtmlRevisionIdentity } from "@/html/html-refresh.ts";
import { viewHandoffOf, viewsHtmlInApp } from "@/html/html-surface.ts";
import { commentPanelStatus } from "@/query/comments.ts";
import { queryKeys } from "@/query/keys.ts";
import { useSessionUser } from "@/query/session.ts";
import { useLastGood } from "@/query/use-last-good.ts";
import { viewSearch } from "@/lib/route-search.ts";
import { VersionHistoryPanel } from "@/revisions/version-history-panel.tsx";
import { useVersionHistory } from "@/revisions/use-version-history.ts";
import { frameThread, htmlViewTransport } from "@/html/html-view-transport.ts";
import { PageBar } from "@/html/page-bar.tsx";
import { pageEmptyText, PAGE_EMPTY_TITLE } from "@/html/page-empty.ts";
import { effectiveCommentControl } from "@/html/page-comment-control.ts";
import { frameGeometryTop } from "@/components/comments/page-geometry.ts";
import { pageKeyAction } from "@/html/page-keys.ts";
import { PageDraftBox } from "@/html/page-draft-box.tsx";
import {
  CONFLICT_EMPTY_REASON,
  CONFLICT_OLD_VERSION_REASON,
  CONFLICT_PICK_PILL,
  CONFLICT_READONLY_REASON,
  conflictBoxMessage,
  type PageConflict,
} from "@/html/page-conflict.ts";

const LOADING_DOCUMENT = {
  revisionId: "",
  revisionNumber: 0,
  sha256: "",
  nonce: "",
  html: "",
  canComment: false,
};

function identityOf(
  revision: { revisionNumber: number; sha256: string } | null | undefined,
): HtmlRevisionIdentity | null {
  if (revision === undefined || revision === null) return null;
  return { revisionNumber: revision.revisionNumber, sha256: revision.sha256 };
}

const sameIdentity = (a: HtmlRevisionIdentity, b: HtmlRevisionIdentity): boolean =>
  a.revisionNumber === b.revisionNumber && a.sha256 === b.sha256;

export default function HtmlViewPage({
  artifactId,
  revision,
  initialPlaying = false,
}: {
  artifactId: string;
  revision: string | null;
  initialPlaying?: boolean;
}) {
  const navigate = useNavigate();
  const embed = useSearch({ from: "/view/$artifactId", select: (search) => search.embed === "1" });
  const client = useQueryClient();
  const [playing, setPlaying] = useState(initialPlaying);
  const { full: playFull, toggle: togglePlayFull } = usePlayFullscreen({ active: playing });
  const idleBars = useIdleBars({ active: playing });
  const pinned = revision !== null;
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const [visible, setVisible] = useState(() => typeof document === "undefined" || !document.hidden);
  const [draftHasText, setDraftHasText] = useState(false);
  const [draftBody, setDraftBody] = useState("");
  const [conflict, setConflict] = useState<PageConflict | null>(null);
  const conflictRef = useRef<PageConflict | null>(null);
  const conflictAttemptRef = useRef(0);
  const conflictOldRevisionRef = useRef("");
  const conflictOldIdentityRef = useRef<HtmlRevisionIdentity | null>(null);
  const [conflictPlan, setConflictPlan] = useState<{ attempt: number; revisionId: string } | null>(null);
  const draftBodyRef = useRef(draftBody);
  draftBodyRef.current = draftBody;
  const [focusDraftEnd, setFocusDraftEnd] = useState(false);
  const updateConflict = useCallback((next: PageConflict | null) => {
    conflictRef.current = next;
    setConflict(next);
  }, []);
  const focusAddComment = useCallback(() => {
    const move = () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Add comment"]')?.focus({ preventScroll: true });
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(move);
    else move();
  }, []);
  const currentDraftText = useCallback(() => draftBodyRef.current, []);
  const [liveKey, setLiveKey] = useState("live");
  const [commenting, setCommenting] = useState(false);
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const browserOnline = useOnline();
  const [frameNode, setFrameNode] = useState<HTMLIFrameElement | null>(null);
  const commentStorage = useRef(browserCommentStorage());
  const panel = useArtifactPanel({ commentStorage: commentStorage.current });
  const history = useVersionHistory(artifactId);
  const viewerId = useSessionUser()?.id ?? null;
  const wasHidden = useRef(false);
  const zoomStorage = useRef(browserPageZoomStorage());
  const [pageZoom, setPageZoom] = useState(() => readPageZoom(zoomStorage.current, PAGE_VIEW_ZOOM_KEY));
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcutsOpener, setShortcutsOpener] = useState<"dock" | "title">("title");
  const dockRef = useRef<HTMLButtonElement>(null);
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    const sync = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  useEffect(() => {
    if (!visible) {
      wasHidden.current = true;
      return;
    }
    if (!wasHidden.current || pinned) return;
    wasHidden.current = false;
    void client.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
  }, [artifactId, client, pinned, visible]);

  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
    refetchInterval: pinned || !visible ? false : HTML_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
  const detailValue = useLastGood(detail.data?.ok ? detail.data.value : null);
  const kind = detailValue === null ? null : (detailValue.kind ?? "");
  const handoff = kind === null ? null : viewHandoffOf(kind, revision);
  useEffect(() => {
    if (handoff === null) return;
    void navigate({
      to: handoff.to,
      params: { artifactId },
      search: embed ? { ...handoff.search, embed: "1" as const } : handoff.search,
      replace: true,
      resetScroll: false,
    });
  }, [artifactId, embed, handoff, navigate]);

  const documentQuery = useQuery({
    queryKey: queryKeys.artifact.htmlDocument(artifactId, pinned ? revision : liveKey),
    queryFn: () => getHtmlDocument(artifactId, pinned ? revision : null),
    enabled: kind !== null && viewsHtmlInApp(kind),
    placeholderData: keepPreviousData,
  });
  const retainedLoaded = useLastGood(documentQuery.data?.ok ? documentQuery.data.value : null);
  const documentFailure = documentQuery.data !== undefined && !documentQuery.data.ok ? documentQuery.data : null;
  const loaded = documentFailure !== null && documentFailure.code === "revision_not_found" ? null : retainedLoaded;
  const latest = detailValue === null ? null : identityOf(detailValue.revision);
  const seen = loaded === null ? null : identityOf(loaded);
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const draftHeld = draftHasText || conflict !== null;
  const decision = htmlRefreshDecision({ pinned, seen, next: latest, draftHasText: draftHeld });
  const reloadKey =
    decision === "reload" && latest !== null
      ? `${latest.revisionNumber}:${latest.sha256}:${detail.dataUpdatedAt}`
      : liveKey;
  if (decision === "reload" && reloadKey !== liveKey) setLiveKey(reloadKey);
  const value = loaded ?? LOADING_DOCUMENT;
  const empty = useMemo(
    () => (loaded === null ? false : pageIsEmpty(value.html, value.nonce)),
    [loaded, value.html, value.nonce],
  );

  const comments = useQuery({
    queryKey: queryKeys.artifact.comments(artifactId, loaded?.revisionId),
    queryFn: () => listComments(artifactId),
    enabled: loaded !== null,
  });
  const commentList = comments.data?.ok ? comments.data.value : null;
  const threads = useMemo(() => (commentList?.comments ?? []).map(frameThread), [commentList]);

  const pageCanComment = loaded?.canComment === true && (commentList === null || commentList.canComment);
  const canComment = embed ? false : pageCanComment;
  const phase: ArtifactPhase =
    detailValue === null || loaded === null ? "loading" : revision !== null ? "old-version" : empty ? "empty" : "ready";
  const role = embed || detailValue === null ? "reader" : artifactRoleOf(detailValue);
  const capabilities = detailValue?.capabilities;
  const roleControls = artifactControlsOf({
    access: role,
    artifact: "html",
    entry: "app",
    phase,
    playing,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  const canPlay = roleControls.play.kind === "enabled";
  const baseComment = effectiveCommentControl(roleControls.comment, canComment, phase);
  const blockingConflict = conflict !== null && conflict.stage !== "pick";
  const commentControl: ControlState =
    blockingConflict && baseComment.kind === "enabled" ? { kind: "absent" } : baseComment;
  const controls = { ...roleControls, comment: commentControl };
  const commentEnabled = phase === "ready" && controls.comment.kind === "enabled";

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
  const onDraftTyped = useCallback((typed: boolean) => {
    if (conflictRef.current !== null) return;
    setDraftHasText(typed);
  }, []);

  const frameTransport = useMemo(
    () => htmlViewTransport(client, artifactId, loaded?.revisionId),
    [artifactId, client, loaded?.revisionId],
  );
  const frameComments = useHtmlFrameComments({
    frame: frameNode,
    nonce: loaded?.nonce ?? "",
    revisionId: loaded?.revisionId ?? "",
    canComment,
    canCreate: commentEnabled && revision === null,
    threads,
    transport: frameTransport,
    visible: true,
    showResolved,
    onShowResolvedChange: setShowResolved,
    commenting,
    onCommentingChange: setCommenting,
    republished: decision === "defer",
    onDraftTyped,
    onDraftConflict,
    onDraftCreated: focusAddComment,
    currentDraftText,
    onThreadOpened: () => panel.open("comments"),
  });

  const frameCancelDraft = frameComments.onCancelDraft;
  const restoreDraft = frameComments.restoreDraft;
  const lastDraftRef = useRef<{ x: number; y: number } | null>(null);
  const hadDraftRef = useRef(false);
  const draftSnapshotRef = useRef<{
    draft: NonNullable<typeof frameComments.draft>;
    revisionId: string;
    identity: HtmlRevisionIdentity | null;
  } | null>(null);
  const historyHoldRef = useRef<{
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

  const enterPlay = useCallback(() => setPlaying(true), []);
  const exitPlay = useCallback(() => setPlaying(false), []);
  useDismissLayer(playing, exitPlay, DISMISS_LEVEL.play);

  const openRevision = useCallback(
    (next: string | null) => {
      void navigate({
        to: "/view/$artifactId",
        params: { artifactId },
        search: viewSearch({ revision: next, embed: embed ? "1" : null }),
        replace: true,
        resetScroll: false,
      });
    },
    [artifactId, embed, navigate],
  );
  useDismissLayer(revision !== null, () => openRevision(null), DISMISS_LEVEL.oldVersion);

  const retry = useCallback(() => {
    void detail.refetch();
    if (draftHeld) return;
    void documentQuery.refetch();
  }, [detail, documentQuery, draftHeld]);

  const composing = frameComments.draft !== null;
  const title = phase === "loading" || detailValue === null ? "Page" : pageTitleOf(titleOverride, detailValue);
  const canEditPage = embed ? false : detailValue?.canEdit === true;

  const frameSubmitDraft = frameComments.onSubmitDraft;
  const activateThread = frameComments.activate;
  const changeZoom = useCallback((next: number) => {
    const clamped = clampPageZoom(next);
    setPageZoom(clamped);
    writePageZoom(zoomStorage.current, clamped, PAGE_VIEW_ZOOM_KEY);
  }, []);
  const fitZoom = useCallback(() => changeZoom(PAGE_ZOOM_DEFAULT), [changeZoom]);
  const reloadPage = useCallback(() => {
    activateThread(null);
    setReloadCount((count) => count + 1);
  }, [activateThread]);
  const onMenuReload = useCallback(() => {
    if (decision === "defer" || draftHeld) {
      reloadPage();
      void detail.refetch();
      return;
    }
    retry();
  }, [decision, detail, draftHeld, reloadPage, retry]);

  const cancelDraft = useCallback(() => {
    frameCancelDraft();
    focusAddComment();
  }, [focusAddComment, frameCancelDraft]);
  const submitConflict = useCallback(async (): Promise<string | null> => {
    if (conflictRef.current?.stage === "failed") await startConflictLoad();
    return null;
  }, [startConflictLoad]);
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
  const openShortcutsFromDock = useCallback(() => {
    setShortcutsOpen((open) => {
      if (!open) setShortcutsOpener("dock");
      return !open;
    });
  }, []);
  const onShortcutsOpenChange = useCallback((open: boolean) => {
    if (open) setShortcutsOpener("title");
    setShortcutsOpen(open);
  }, []);
  const toggleShortcuts = useCallback(() => {
    setShortcutsOpen((open) => {
      if (!open) setShortcutsOpener("title");
      return !open;
    });
  }, []);
  useEffect(() => {
    if (!playing) return;
    setShortcutsOpen(false);
  }, [playing]);
  useEffect(() => {
    if (commentEnabled || !commenting) return;
    setCommenting(false);
  }, [commentEnabled, commenting]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = pageKeyAction(event, { playing, canPlay });
      if (action === "ignore") return;
      if (action === "play") {
        event.preventDefault();
        setPlaying(true);
        return;
      }
      if (action === "full") {
        event.preventDefault();
        togglePlayFull();
        return;
      }
      if (action === "comment") {
        if (!commentEnabled) return;
        event.preventDefault();
        setCommenting((on) => !on);
        return;
      }
      if (action === "reload") {
        if (controls.reloadPage.kind !== "enabled") return;
        event.preventDefault();
        reloadPage();
        return;
      }
      if (action === "shortcuts") {
        event.preventDefault();
        toggleShortcuts();
        return;
      }
      if (controls.zoom.kind !== "enabled") return;
      event.preventDefault();
      if (action === "zoom-fit") changeZoom(PAGE_ZOOM_DEFAULT);
      else changeZoom(nextPageZoom(pageZoom, action === "zoom-in" ? 1 : -1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    canPlay,
    changeZoom,
    commentEnabled,
    controls.reloadPage,
    controls.zoom,
    pageZoom,
    playing,
    reloadPage,
    togglePlayFull,
    toggleShortcuts,
  ]);

  if (detailValue === null) {
    if (detail.data !== undefined && !detail.data.ok)
      return <AccessFailureScreen code={detail.data.code} onRetry={retry} />;
  } else {
    if (handoff !== null) return <HtmlNotice text={openingLabel(handoff.to)} busy />;
    if (kind === null || kind === "" || !viewsHtmlInApp(kind))
      return <HtmlNotice text="This artifact is not a page." />;
    if (loaded === null && documentQuery.data !== undefined && !documentQuery.data.ok) {
      const code = documentQuery.data.code;
      if (code === "not_html" || code === "wrong_kind") return <HtmlNotice text="This artifact is not a page." />;
      return <AccessFailureScreen code={code} version={pinned} onRetry={retry} />;
    }
  }

  const frameProps = loaded === null ? null : htmlFrameProps(value.html);
  const openThreads = openThreadCount(threads);
  const status = viewStatus({
    role,
    loading: phase === "loading",
    offline: !browserOnline,
    offlineRetry: true,
    liveEditingOff: null,
    newerText:
      decision === "defer"
        ? "A newer version is published. It will load after this comment is sent or cancelled."
        : null,
    oldVersion: revision !== null ? value.revisionNumber : null,
    agent: null,
  });
  const placements: Record<string, CommentAnchorPosition> = {};
  frameComments.shown.forEach((thread, index) => {
    const stale = frameComments.staleIds.includes(thread.id);
    const geometry = frameComments.geometry[thread.id];
    const top = stale || geometry === undefined ? undefined : frameGeometryTop(geometry.y, pageZoom);
    placements[thread.id] = { top: top === undefined ? null : top, number: index + 1 };
  });
  const closeComments = () => {
    panel.close();
    frameComments.activate(null);
  };
  const toggleComments = () => {
    if (panel.panel === "comments") {
      closeComments();
      return;
    }
    panel.open("comments");
  };
  const panelNode =
    panel.panel === "comments" ? (
      <CommentsPanel
        threads={frameComments.shown}
        placements={placements}
        status={commentPanelStatus(comments)}
        activeId={frameComments.activeId}
        onActivate={frameComments.activate}
        onResolve={canComment ? frameComments.resolveThread : undefined}
        onReply={canComment ? frameComments.replyToThread : undefined}
        onDelete={canComment ? frameComments.deleteThread : undefined}
        onRetry={() => {
          void comments.refetch();
        }}
        canComment={canComment && frameComments.writer !== null}
        showResolved={showResolved}
        onShowResolvedChange={setShowResolved}
        onClose={closeComments}
        viewerId={viewerId}
      />
    ) : panel.panel === "history" ? (
      <VersionHistoryPanel
        versions={history.versions}
        status={history.status}
        currentId={history.versions[0]?.id ?? null}
        viewingId={revision}
        controls={controls}
        onView={(id) => {
          openRevision(id);
          if (narrowPanelViewport()) panel.close();
        }}
        onCompare={() => {}}
        onRestore={() => {}}
        restoringId={null}
        onRetry={history.refresh}
        onClose={() => panel.close()}
      />
    ) : null;
  const bar = (
    <ArtifactTopBar
      artifactId={artifactId}
      kind="html"
      title={title}
      titleId="editor-title"
      controls={controls}
      canDelete={embed ? false : capabilities?.delete === true}
      status={status}
      statusActions={{ retry, reload: onMenuReload }}
      version={{
        number: value.revisionNumber > 0 ? value.revisionNumber : null,
        old: revision !== null,
        open: panel.panel === "history",
        onToggle: () => panel.toggle("history"),
        onReturn: () => openRevision(null),
      }}
      comments={{
        open: panel.panel === "comments",
        count: openThreads,
        controls: "document-comments",
        onToggle: toggleComments,
      }}
      onPlay={enterPlay}
      playing={playing}
      onExit={exitPlay}
      onReload={onMenuReload}
      onRenamed={setTitleOverride}
      shortcutsOpen={shortcutsOpen && shortcutsOpener !== "dock"}
      onShortcutsOpenChange={onShortcutsOpenChange}
      embed={embed}
    />
  );
  const shortcutsDock =
    playing || phase === "loading" ? null : (
      <ActionBar
        label="Shortcuts"
        placement="dock-left"
        items={[
          {
            type: "action",
            id: "shortcuts",
            control: controls.shortcuts,
            value: {
              label: "Shortcuts",
              icon: "keyboard",
              shortcut: "?",
              onClick: openShortcutsFromDock,
              ref: dockRef,
            },
          },
        ]}
      />
    );
  const zoomDock =
    playing || controls.zoom.kind === "absent" ? null : (
      <PageZoomBar
        zoom={pageZoom}
        control={controls.zoom}
        onlyPercentage={panel.panel !== null}
        onChange={changeZoom}
        onFit={fitZoom}
      />
    );
  const tools = (
    <PageBar
      controls={controls}
      commenting={commenting || composing}
      full={playFull}
      onReload={reloadPage}
      onFullToggle={togglePlayFull}
      onComment={() => {
        if (!commentEnabled) return;
        setCommenting((on) => !on);
      }}
    />
  );
  const notice =
    !commentEnabled || !commenting ? null : (
      <StagePill label={conflict?.stage === "pick" ? CONFLICT_PICK_PILL : "Click where you want to comment"} />
    );
  const draftGeometry = frameComments.draft === null ? undefined : frameComments.geometry[DRAFT_PIN_ID];
  const draftAnchorX =
    frameComments.draft === null ? (lastDraftRef.current?.x ?? 0) : (draftGeometry?.x ?? frameComments.draft.x);
  const draftAnchorY =
    frameComments.draft === null ? (lastDraftRef.current?.y ?? 0) : (draftGeometry?.y ?? frameComments.draft.y);
  const conflictBox = frameComments.draft === null && conflict !== null && conflict.stage !== "pick" ? conflict : null;

  return (
    <div ref={frameComments.rootRef} className="h-dvh w-full min-w-0">
      <TooltipProvider>
        <ArtifactFrame
          labelledBy="editor-title"
          bar={bar}
          tools={tools}
          dockLeft={shortcutsDock}
          dockRight={zoomDock}
          notice={notice}
          fewTools
          mode={playing ? (playFull ? "full" : "play") : "normal"}
          idle={playing && playFull && idleBars.idle}
          panel={panelNode}
        >
          <div className="flex h-full min-h-0 flex-col">
            <div className="html-view-stage" data-view="html" data-empty={empty ? "true" : undefined}>
              {phase === "loading" ? (
                <section aria-busy="true" className="document-editor">
                  <p role="status" className="sr-only">
                    Loading page…
                  </p>
                  <div className="editor-workspace">
                    <div className="editor-canvas">
                      <ArtifactLoadingBlocks />
                    </div>
                  </div>
                </section>
              ) : empty ? (
                <ArtifactEmpty title={PAGE_EMPTY_TITLE} text={pageEmptyText(canEditPage)} />
              ) : frameProps === null ? null : (
                <iframe
                  key={reloadCount}
                  ref={setFrameNode}
                  className="html-view-frame"
                  title={title}
                  sandbox={frameProps.sandbox}
                  referrerPolicy={frameProps.referrerPolicy}
                  srcDoc={frameProps.srcDoc}
                  style={{
                    width: `${100 / pageZoom}%`,
                    height: `${100 / pageZoom}%`,
                    transform: `scale(${pageZoom})`,
                    transformOrigin: "top left",
                  }}
                />
              )}
              {frameComments.draft !== null || conflictBox !== null ? (
                <CommentPopover
                  frame={frameNode}
                  zoom={pageZoom}
                  placement="below"
                  reserveBottom={80}
                  scrollX={frameComments.scroll.x}
                  scrollY={frameComments.scroll.y}
                  anchorX={draftAnchorX}
                  anchorY={draftAnchorY}
                  className="comment-new-box comment-new-box-page"
                  autoFocus
                  focusEnd={frameComments.draft !== null && focusDraftEnd}
                >
                  <PageDraftBox
                    value={draftBody}
                    onChange={setDraftBody}
                    onSubmit={frameComments.draft !== null ? frameSubmitDraft : submitConflict}
                    onCancel={frameComments.draft !== null ? cancelDraft : discardConflict}
                    republished={frameComments.draft !== null && frameComments.republished}
                    error={conflictBox === null ? null : conflictBoxMessage(conflictBox)}
                    readOnly={conflictBox?.stage === "blocked" || conflictBox?.stage === "loading"}
                    canSend={frameComments.draft !== null || conflictBox?.stage === "failed"}
                  />
                </CommentPopover>
              ) : null}
            </div>
          </div>
        </ArtifactFrame>
        <ArtifactShortcutsWindow
          open={shortcutsOpen && shortcutsOpener === "dock"}
          onClose={() => setShortcutsOpen(false)}
          shortcuts={artifactShortcuts("html", controls)}
          returnFocus={dockRef}
          shouldReturnFocus={() => shortcutsOpener === "dock" && !playing}
        />
      </TooltipProvider>
    </div>
  );
}

function pageTitleOf(titleOverride: string | null, detailValue: { title?: string | null }): string {
  const title = titleOverride ?? detailValue.title ?? "Untitled page";
  return title;
}

function openingLabel(to: ViewTarget): string {
  if (to === "/canvas/$artifactId") return "Opening canvas…";
  if (to === "/deck/$artifactId") return "Opening deck…";
  return "Opening document…";
}

type ViewTarget = NonNullable<ReturnType<typeof viewHandoffOf>>["to"];

function HtmlNotice({ text, busy = false }: { text: string; busy?: boolean }) {
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        <section className="p-7" aria-busy={busy}>
          <TextLink href="/library">Back to library</TextLink>
          <p role={busy ? "status" : "alert"} className="mt-6">
            {text}
          </p>
        </section>
      </div>
    </TooltipProvider>
  );
}
