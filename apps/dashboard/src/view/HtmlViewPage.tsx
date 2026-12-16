import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import { AccessFailureScreen } from "@/access/access-failure-screen.tsx";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import { narrowPanelViewport, useArtifactPanel } from "@/components/chrome/use-artifact-panel.ts";
import { CommentField } from "@/components/comments/comment-field.tsx";
import { CommentPopover } from "@/components/comments/comment-popover.tsx";
import { CommentsPanel } from "@/components/comments/comments-panel.tsx";
import type { CommentAnchorPosition } from "@/components/comments/comments-order.ts";
import { TextLink } from "@/components/ui/text-link.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { browserCommentStorage, openThreadCount } from "@/comment-visibility.ts";
import { listComments } from "@/comments-api.ts";
import { artifactRoleOf, getArtifactDetail } from "@/editor-api.ts";
import { viewStatus } from "@/artifact-status.ts";
import { useHtmlFrameComments } from "@/html-frame-comments.tsx";
import { getHtmlDocument, htmlFrameProps } from "@/html-document-api.ts";
import { useOnline } from "@/lib/use-online.ts";
import { HTML_REFRESH_MS, htmlRefreshDecision, type HtmlRevisionIdentity } from "@/html-refresh.ts";
import { focusKeyOf, viewHandoffOf, viewsHtmlInApp } from "@/html-surface.ts";
import { commentPanelStatus } from "@/query/comments.ts";
import { queryKeys } from "@/query/keys.ts";
import { useSessionUser } from "@/query/session.ts";
import { useLastGood } from "@/query/use-last-good.ts";
import { viewSearch } from "@/route-search.ts";
import { VersionHistoryPanel } from "@/revisions/version-history-panel.tsx";
import { useVersionHistory } from "@/revisions/use-version-history.ts";
import { frameThread, htmlViewTransport } from "@/view/html-view-transport.ts";

function identityOf(
  revision: { revisionNumber: number; sha256: string } | null | undefined,
): HtmlRevisionIdentity | null {
  if (revision === undefined || revision === null) return null;
  return { revisionNumber: revision.revisionNumber, sha256: revision.sha256 };
}

export default function HtmlViewPage({
  artifactId,
  revision,
  focus,
}: {
  artifactId: string;
  revision: string | null;
  focus: boolean;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const pinned = revision !== null;
  const [visible, setVisible] = useState(() => typeof document === "undefined" || !document.hidden);
  const [draftHasText, setDraftHasText] = useState(false);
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
      search: handoff.search,
      replace: true,
      resetScroll: false,
    });
  }, [artifactId, handoff, navigate]);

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
  const decision = htmlRefreshDecision({ pinned, seen, next: latest, draftHasText });
  const reloadKey =
    decision === "reload" && latest !== null
      ? `${latest.revisionNumber}:${latest.sha256}:${detail.dataUpdatedAt}`
      : liveKey;
  if (decision === "reload" && reloadKey !== liveKey) setLiveKey(reloadKey);

  const comments = useQuery({
    queryKey: queryKeys.artifact.comments(artifactId, loaded?.revisionId),
    queryFn: () => listComments(artifactId),
    enabled: loaded !== null,
  });
  const commentList = comments.data?.ok ? comments.data.value : null;
  const threads = useMemo(() => (commentList?.comments ?? []).map(frameThread), [commentList]);

  const frameTransport = useMemo(
    () => htmlViewTransport(client, artifactId, loaded?.revisionId),
    [artifactId, client, loaded?.revisionId],
  );
  const pageCanComment = loaded?.canComment === true && (commentList === null || commentList.canComment);
  const frameComments = useHtmlFrameComments({
    frame: frameNode,
    nonce: loaded?.nonce ?? "",
    revisionId: loaded?.revisionId ?? "",
    canComment: pageCanComment,
    canCreate: pageCanComment && revision === null,
    threads,
    transport: frameTransport,
    visible: true,
    showResolved,
    onShowResolvedChange: setShowResolved,
    commenting,
    onCommentingChange: setCommenting,
    republished: decision === "defer",
    onDraftTyped: setDraftHasText,
    onThreadOpened: () => panel.open("comments"),
  });

  const setFocus = useCallback(
    (on: boolean) => {
      void navigate({
        to: "/view/$artifactId",
        params: { artifactId },
        search: viewSearch({ revision, view: on ? "focus" : null }),
        replace: true,
        resetScroll: false,
      });
    },
    [artifactId, navigate, revision],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = focusKeyOf(event, focus);
      if (action === "ignore") return;
      event.preventDefault();
      setFocus(action === "enter");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus, setFocus]);

  const openRevision = useCallback(
    (next: string | null) => {
      void navigate({
        to: "/view/$artifactId",
        params: { artifactId },
        search: viewSearch({ revision: next, view: focus ? "focus" : null }),
        replace: true,
        resetScroll: false,
      });
    },
    [artifactId, focus, navigate],
  );
  useDismissLayer(revision !== null, () => openRevision(null), DISMISS_LEVEL.oldVersion);

  const retry = useCallback(() => {
    void detail.refetch();
    void documentQuery.refetch();
  }, [detail, documentQuery]);

  if (detailValue === null) {
    if (detail.data !== undefined && !detail.data.ok)
      return <AccessFailureScreen code={detail.data.code} onRetry={retry} />;
    return <HtmlNotice text="Loading page…" busy />;
  }
  if (kind !== null && handoff !== null) return <HtmlNotice text={openingLabel(handoff.to)} busy />;
  if (kind === null || kind === "" || !viewsHtmlInApp(kind)) return <HtmlNotice text="This artifact is not a page." />;
  if (loaded === null) {
    if (documentQuery.data === undefined) return <HtmlNotice text="Loading page…" busy />;
    if (!documentQuery.data.ok) {
      const code = documentQuery.data.code;
      if (code === "not_html" || code === "wrong_kind") return <HtmlNotice text="This artifact is not a page." />;
      return <AccessFailureScreen code={code} version={pinned} onRetry={retry} />;
    }
    return <HtmlNotice text="Loading page…" busy />;
  }

  const value = loaded;
  const frameProps = htmlFrameProps(value.html);
  const title = titleOverride ?? detailValue.title ?? "Untitled page";
  const capabilities = detailValue.capabilities;
  const role = artifactRoleOf(detailValue);
  const controls = artifactControlsOf({
    access: role,
    artifact: "html",
    entry: "app",
    phase: revision !== null ? "old-version" : "ready",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  const openThreads = openThreadCount(threads);
  const status = viewStatus({
    role,
    loading: false,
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
    const top = stale ? undefined : frameComments.anchors[thread.id];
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
        onResolve={pageCanComment ? frameComments.resolveThread : undefined}
        onReply={pageCanComment ? frameComments.replyToThread : undefined}
        onDelete={pageCanComment ? frameComments.deleteThread : undefined}
        onRetry={() => {
          void comments.refetch();
        }}
        canComment={pageCanComment && frameComments.writer !== null}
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
  const bar = focus ? null : (
    <ArtifactTopBar
      artifactId={artifactId}
      kind="html"
      title={title}
      titleId="editor-title"
      controls={controls}
      canDelete={capabilities?.delete === true}
      status={status}
      statusActions={{ retry, reload: retry }}
      version={{
        number: value.revisionNumber > 0 ? value.revisionNumber : null,
        old: revision !== null,
        open: panel.panel === "history",
        onToggle: () => panel.toggle("history"),
        onReturn: () => openRevision(null),
      }}
      extraActions={
        pageCanComment ? (
          <ToolbarButton
            label="Comment on an element"
            shortcut="C"
            icon="target"
            tooltipAlign="end"
            pressed={commenting}
            disabledReason={controls.comment.kind === "blocked" ? controls.comment.reason : undefined}
            data-control="comment"
            data-comment-mode="true"
            onClick={() => setCommenting(!commenting)}
          />
        ) : null
      }
      comments={{
        open: panel.panel === "comments",
        count: openThreads,
        controls: "document-comments",
        onToggle: toggleComments,
      }}
      onPlay={() => setFocus(true)}
      onReload={retry}
      onRenamed={setTitleOverride}
    />
  );

  return (
    <div ref={frameComments.rootRef} className="h-dvh w-full min-w-0">
      <TooltipProvider>
        <ArtifactFrame labelledBy="editor-title" bar={bar} mode={focus ? "full" : "normal"} panel={panelNode}>
          <div className="flex h-full min-h-0 flex-col">
            <div className="html-view-stage" data-view="html">
              <iframe
                ref={setFrameNode}
                className="html-view-frame"
                title={title}
                sandbox={frameProps.sandbox}
                referrerPolicy={frameProps.referrerPolicy}
                srcDoc={frameProps.srcDoc}
              />
              {frameComments.draft === null ? null : (
                <CommentPopover
                  frame={frameNode}
                  scrollX={frameComments.scroll.x}
                  scrollY={frameComments.scroll.y}
                  anchorX={frameComments.draft.x}
                  anchorY={frameComments.draft.y}
                  className="comment-new-box"
                  autoFocus
                >
                  <CommentField
                    mode="new"
                    bare
                    autoFocus
                    republished={frameComments.republished}
                    onSubmit={frameComments.onSubmitDraft}
                    onCancel={frameComments.onCancelDraft}
                  />
                </CommentPopover>
              )}
            </div>
            {focus ? (
              <button
                type="button"
                className="html-view-exit"
                aria-label="Exit focus mode"
                onClick={() => setFocus(false)}
              >
                Exit focus
              </button>
            ) : null}
          </div>
        </ArtifactFrame>
      </TooltipProvider>
    </div>
  );
}

function openingLabel(to: ViewTarget): string {
  if (to === "/canvas/$artifactId") return "Opening canvas…";
  if (to === "/deck/$artifactId") return "Opening deck…";
  return "Opening document…";
}

type ViewTarget = NonNullable<ReturnType<typeof viewHandoffOf>>["to"];

function HtmlNotice({
  text,
  busy = false,
  retry,
  href,
}: {
  text: string;
  busy?: boolean;
  retry?: () => void;
  href?: string;
}) {
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        <section className="p-7" aria-busy={busy}>
          <TextLink href="/library">Back to library</TextLink>
          {href === undefined ? null : <TextLink href={href}>Back to current</TextLink>}
          <p role={busy ? "status" : "alert"} className="mt-6">
            {text}
          </p>
          {retry === undefined ? null : (
            <button type="button" className="artifact-action-button" onClick={retry}>
              Retry
            </button>
          )}
        </section>
      </div>
    </TooltipProvider>
  );
}
