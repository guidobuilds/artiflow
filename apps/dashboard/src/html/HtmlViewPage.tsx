import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { browserCommentStorage, openThreadCount } from "@/components/comments/comment-visibility.ts";
import { listComments } from "@/lib/comments-api.ts";
import { artifactShortcuts } from "@/lib/artifact-shortcuts.ts";
import { artifactRoleOf } from "@/lib/editor-api.ts";
import { viewStatus } from "@/lib/artifact-status.ts";
import { DRAFT_PIN_ID } from "@/html/html-frame-pins.ts";
import { useHtmlFrameComments } from "@/html/html-frame-comments.tsx";
import { htmlFrameProps } from "@/html/html-document-api.ts";
import { useOnline } from "@/lib/use-online.ts";
import { viewsHtmlInApp } from "@/html/html-surface.ts";
import { commentPanelStatus } from "@/query/comments.ts";
import { queryKeys } from "@/query/keys.ts";
import { useSessionUser } from "@/query/session.ts";
import { viewSearch } from "@/lib/route-search.ts";
import { VersionHistoryPanel } from "@/revisions/version-history-panel.tsx";
import { useVersionHistory } from "@/revisions/use-version-history.ts";
import { frameThread, htmlViewTransport } from "@/html/html-view-transport.ts";
import { PageBar } from "@/html/page-bar.tsx";
import { pageEmptyText, PAGE_EMPTY_TITLE } from "@/html/page-empty.ts";
import { effectiveCommentControl } from "@/html/page-comment-control.ts";
import { frameGeometryTop } from "@/components/comments/page-geometry.ts";
import { PageDraftBox } from "@/html/page-draft-box.tsx";
import { CONFLICT_PICK_PILL, conflictBoxMessage } from "@/html/page-conflict.ts";
import { HtmlNotice, openingLabel } from "@/html/html-notice.tsx";
import { usePageConflictLoad, usePageConflictRecovery, usePageConflictState } from "@/html/use-page-conflict.ts";
import { usePageDocument } from "@/html/use-page-document.ts";
import { usePageDraftState, usePageDraftTracking } from "@/html/use-page-draft.ts";
import { usePageKeys } from "@/html/use-page-keys.ts";
import { usePageShortcuts } from "@/html/use-page-shortcuts.ts";
import { usePageZoom } from "@/html/use-page-zoom.ts";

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
  const {
    conflict,
    conflictRef,
    conflictAttemptRef,
    conflictOldRevisionRef,
    conflictOldIdentityRef,
    conflictPlan,
    setConflictPlan,
    updateConflict,
  } = usePageConflictState();
  const {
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
  } = usePageDraftState({ conflictRef });
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const browserOnline = useOnline();
  const [frameNode, setFrameNode] = useState<HTMLIFrameElement | null>(null);
  const commentStorage = useRef(browserCommentStorage());
  const panel = useArtifactPanel({ commentStorage: commentStorage.current });
  const history = useVersionHistory(artifactId);
  const viewerId = useSessionUser()?.id ?? null;
  const [reloadCount, setReloadCount] = useState(0);

  const draftHeld = draftHasText || conflict !== null;
  const {
    revisionRef,
    detail,
    detailValue,
    kind,
    handoff,
    documentQuery,
    loaded,
    loadedRef,
    seenRef,
    latestRef,
    decision,
    liveKey,
    value,
    empty,
  } = usePageDocument({ artifactId, revision, pinned, embed, navigate, client, draftHeld });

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

  const { startConflictLoad, onDraftConflict, submitConflict } = usePageConflictLoad({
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
  });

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
  const { lastDraftRef, draftSnapshotRef, restoringDraftRef, cancelDraft } = usePageDraftTracking({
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
  });
  const { discardConflict } = usePageConflictRecovery({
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
  });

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
  const { pageZoom, changeZoom, fitZoom } = usePageZoom();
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

  const {
    shortcutsOpen,
    setShortcutsOpen,
    shortcutsOpener,
    dockRef,
    openShortcutsFromDock,
    onShortcutsOpenChange,
    toggleShortcuts,
  } = usePageShortcuts({ playing });
  useEffect(() => {
    if (commentEnabled || !commenting) return;
    setCommenting(false);
  }, [commentEnabled, commenting]);
  usePageKeys({
    playing,
    canPlay,
    commentEnabled,
    controls,
    pageZoom,
    changeZoom,
    reloadPage,
    togglePlayFull,
    toggleShortcuts,
    setPlaying,
    setCommenting,
  });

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
