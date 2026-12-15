import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import {
  browserCommentStorage,
  openThreadCount,
  readCommentsVisible,
  writeCommentsVisible,
} from "@/comment-visibility.ts";
import { revealCommentsForHash } from "@/comment-thread-navigation.ts";
import { listComments } from "@/comments-api.ts";
import { artifactRoleOf, getArtifactDetail } from "@/editor-api.ts";
import { viewStatus } from "@/artifact-status.ts";
import { HtmlFrameComments } from "@/html-frame-comments.tsx";
import { getHtmlDocument, htmlFrameProps } from "@/html-document-api.ts";
import { useOnline } from "@/lib/use-online.ts";
import { HTML_REFRESH_MS, htmlRefreshDecision, type HtmlRevisionIdentity } from "@/html-refresh.ts";
import { focusKeyOf, viewHandoffOf, viewsHtmlInApp } from "@/html-surface.ts";
import { queryKeys } from "@/query/keys.ts";
import { viewSearch } from "@/route-search.ts";
import { RevisionChrome } from "@/revisions/RevisionChrome.tsx";
import { frameThread, htmlViewTransport } from "@/view/html-view-transport.ts";
import { UNKNOWN_REVISION_NOTICE } from "@/revisions/revision-access.ts";

const MISSING = "This page does not exist or is not shared with you.";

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
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const browserOnline = useOnline();
  const [frameNode, setFrameNode] = useState<HTMLIFrameElement | null>(null);
  const commentStorage = useRef(browserCommentStorage());
  const [commentsVisible, setCommentsVisible] = useState(() =>
    revealCommentsForHash(readCommentsVisible(commentStorage.current, false), window.location.hash),
  );
  const [showResolved, setShowResolved] = useState(false);
  const wasHidden = useRef(false);

  const revealComments = useCallback((next: boolean) => {
    setCommentsVisible(next);
    writeCommentsVisible(commentStorage.current, next);
  }, []);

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
  const kind = detail.data?.ok ? (detail.data.value.kind ?? "") : null;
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
  const loaded = documentQuery.data?.ok ? documentQuery.data.value : null;
  const latest = detail.data?.ok ? identityOf(detail.data.value.revision) : null;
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
  const threads = (commentList?.comments ?? []).map(frameThread);

  const frameTransport = useMemo(
    () => htmlViewTransport(client, artifactId, loaded?.revisionId),
    [artifactId, client, loaded?.revisionId],
  );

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

  const retry = useCallback(() => {
    void detail.refetch();
    void documentQuery.refetch();
  }, [detail, documentQuery]);

  if (detail.data === undefined || (kind !== null && handoff !== null))
    return <HtmlNotice text={handoff === null ? "Loading page…" : openingLabel(handoff.to)} busy />;
  if (!detail.data.ok) {
    if (detail.data.code === "not_found" || detail.data.code === "forbidden") return <HtmlNotice text={MISSING} />;
    return <HtmlNotice text="Could not load this page." retry={retry} />;
  }
  if (kind === null || kind === "" || !viewsHtmlInApp(kind)) return <HtmlNotice text={MISSING} />;
  if (documentQuery.data === undefined) return <HtmlNotice text="Loading page…" busy />;
  if (!documentQuery.data.ok) {
    if (documentQuery.data.code === "revision_not_found")
      return <HtmlNotice text={UNKNOWN_REVISION_NOTICE} href={`/view/${encodeURIComponent(artifactId)}`} />;
    if (documentQuery.data.code === "not_found" || documentQuery.data.code === "forbidden")
      return <HtmlNotice text={MISSING} />;
    if (documentQuery.data.code === "not_html") return <HtmlNotice text="This artifact is not a page." />;
    return <HtmlNotice text="Could not load this page." retry={retry} />;
  }

  const value = documentQuery.data.value;
  const frameProps = htmlFrameProps(value.html);
  const title = titleOverride ?? detail.data.value.title ?? "Untitled page";
  const capabilities = detail.data.value.capabilities;
  const canComment = loaded?.canComment === true && (commentList === null || commentList.canComment);
  const role = artifactRoleOf(detail.data.value);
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
  const showRevisions = revision !== null || revisionsOpen;

  return (
    <TooltipProvider>
      <section
        className={focus ? "canvas-editor html-view html-view-focus" : "canvas-editor html-view"}
        aria-labelledby="editor-title"
      >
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
            open: revisionsOpen || revision !== null,
            onToggle: () => {
              if (revision !== null) return;
              setRevisionsOpen(!revisionsOpen);
            },
            onReturn: () => openRevision(null),
          }}
          extraActions={
            canComment ? (
              <ToolbarButton
                label="Comment on an element"
                shortcut="C"
                icon="target"
                tooltipAlign="end"
                pressed={commenting}
                data-control="comment"
                data-comment-mode="true"
                onClick={() => {
                  if (!commenting && !commentsVisible) revealComments(true);
                  setCommenting(!commenting);
                }}
              />
            ) : null
          }
          comments={{
            open: commentsVisible,
            count: openThreads,
            controls: "document-comments",
            onToggle: () => revealComments(!commentsVisible),
          }}
          onPlay={() => setFocus(true)}
          onReload={retry}
          onRenamed={setTitleOverride}
          extraMenu={
            <DropdownMenuCheckboxItem
              checked={showResolved}
              disabledReason={commentsVisible ? undefined : "Show comments first"}
              onSelect={() => setShowResolved(!showResolved)}
            >
              Show resolved comments
            </DropdownMenuCheckboxItem>
          }
        />
        {showRevisions ? (
          <RevisionChrome
            artifactId={artifactId}
            pinnedId={revision}
            currentHref={`/view/${encodeURIComponent(artifactId)}`}
            onOpen={openRevision}
          />
        ) : null}
        <div className="html-view-stage">
          <iframe
            ref={setFrameNode}
            className="html-view-frame"
            title={title}
            sandbox={frameProps.sandbox}
            referrerPolicy={frameProps.referrerPolicy}
            srcDoc={frameProps.srcDoc}
          />
          <HtmlFrameComments
            frame={frameNode}
            nonce={value.nonce}
            revisionId={value.revisionId}
            canComment={canComment}
            threads={threads}
            transport={frameTransport}
            visible={commentsVisible}
            onVisibleChange={revealComments}
            showResolved={showResolved}
            onShowResolvedChange={setShowResolved}
            commenting={commenting}
            onCommentingChange={setCommenting}
            republished={decision === "defer"}
            onDraftTyped={setDraftHasText}
          />
        </div>
        {focus ? (
          <button type="button" className="html-view-exit" aria-label="Exit focus mode" onClick={() => setFocus(false)}>
            Exit focus
          </button>
        ) : null}
      </section>
    </TooltipProvider>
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
