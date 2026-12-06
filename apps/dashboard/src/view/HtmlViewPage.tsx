import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { Logo } from "@/components/ui/logo.tsx";
import { Menu, MenuHead, MenuItem, MenuSeparator } from "@/components/ui/menu.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { Button, ButtonGroup } from "@/components/ui/button.tsx";
import { Dialog, DialogContent, DialogFoot, DialogHead, DialogSection, DialogTitle } from "@/components/ui/dialog.tsx";
import { Field, Input } from "@/components/ui/input.tsx";
import { Icon, IconAction } from "@/components/ui/icon.tsx";
import { CommentTopbarControl } from "@/components/comments/comment-topbar-control.tsx";
import { renameArtifact, renameNotice, renameState } from "@/artifact-api.ts";
import {
  browserCommentStorage,
  openThreadCount,
  readCommentsVisible,
  writeCommentsVisible,
} from "@/comment-visibility.ts";
import { revealCommentsForHash } from "@/comment-thread-navigation.ts";
import { listComments } from "@/comments-api.ts";
import DeleteModal from "@/DeleteModal.tsx";
import ShareModal from "@/ShareModal.tsx";
import { getArtifactDetail } from "@/editor-api.ts";
import { HtmlFrameComments } from "@/html-frame-comments.tsx";
import { getHtmlDocument, htmlFrameProps } from "@/html-document-api.ts";
import { HTML_REFRESH_MS, htmlRefreshDecision, type HtmlRevisionIdentity } from "@/html-refresh.ts";
import { focusKeyOf, viewHandoffOf, viewsHtmlInApp } from "@/html-surface.ts";
import { queryKeys } from "@/query/keys.ts";
import { invalidateLibrary } from "@/query/library.ts";
import { viewSearch } from "@/route-search.ts";
import { RevisionChrome } from "@/revisions/RevisionChrome.tsx";
import { frameThread, htmlViewTransport } from "@/view/html-view-transport.ts";
import { UNKNOWN_REVISION_NOTICE } from "@/revisions/revision-access.ts";

type Panel = "none" | "share" | "delete" | "rename";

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
  const [panel, setPanel] = useState<Panel>("none");
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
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
  const canComment = loaded?.canComment === true && (commentList === null || commentList.canComment);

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
  const canShare = capabilities?.share === true;
  const canDelete = capabilities?.delete === true;
  const canRename = canShare;

  return (
    <TooltipProvider>
      <section
        className={focus ? "canvas-editor html-view html-view-focus" : "canvas-editor html-view"}
        aria-label={title}
      >
        <header className="editor-topbar">
          <a className="editor-topbar-back" href="/library" aria-label="Back to library">
            <Icon name="left" />
          </a>
          <div className="editor-topbar-brand">
            <Logo withWordmark={false} aria-hidden="true" />
            <span>artiflow</span>
          </div>
          <div className="editor-topbar-title">
            <h1>
              <Menu
                label="Document"
                width={260}
                trigger={
                  <button type="button" className="html-view-doc">
                    <span id="editor-title">{title}</span>
                    <Icon name="chev" className="size-3.5" />
                  </button>
                }
              >
                <MenuHead>{`Version ${value.revisionNumber}`}</MenuHead>
                {canShare ? (
                  <MenuItem icon="link" onClick={() => setPanel("share")}>
                    Share…
                  </MenuItem>
                ) : null}
                {canRename ? (
                  <MenuItem icon="pencil" onClick={() => setPanel("rename")}>
                    Rename
                  </MenuItem>
                ) : null}
                {canDelete ? (
                  <>
                    <MenuSeparator />
                    <MenuItem icon="trash" danger onClick={() => setPanel("delete")}>
                      Delete…
                    </MenuItem>
                  </>
                ) : null}
              </Menu>
            </h1>
            <span className="editor-topbar-version">{`v${value.revisionNumber}`}</span>
          </div>
          <nav aria-label="Page actions" className="editor-topbar-actions">
            <IconAction icon="max" label="Focus mode (F)" aria-pressed={focus} onClick={() => setFocus(!focus)} />
            {canComment ? (
              <IconAction
                icon="target"
                label="Comment on an element (C)"
                data-control="comment"
                data-comment-mode="true"
                aria-pressed={commenting}
                onClick={() => {
                  if (!commenting && !commentsVisible) revealComments(true);
                  setCommenting(!commenting);
                }}
              />
            ) : null}
            <CommentTopbarControl
              openCount={openThreadCount(threads)}
              visible={commentsVisible}
              onVisibleChange={revealComments}
              showResolved={showResolved}
              onShowResolvedChange={setShowResolved}
              controls="document-comments"
            />
          </nav>
        </header>
        <RevisionChrome
          artifactId={artifactId}
          pinnedId={revision}
          currentHref={`/view/${encodeURIComponent(artifactId)}`}
          onOpen={openRevision}
        />
        {decision === "defer" ? (
          <p className="canvas-revision-banner" role="status">
            A newer version is published. It will load after this comment is sent or cancelled.
          </p>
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
        {panel === "share" ? (
          <ShareModal artifactId={artifactId} title={title} kind="html" onClose={() => setPanel("none")} />
        ) : null}
        {panel === "rename" ? (
          <RenameDialog
            id={artifactId}
            title={title}
            onClose={() => setPanel("none")}
            onSaved={(next) => {
              setTitleOverride(next);
              setPanel("none");
              void client.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
            }}
          />
        ) : null}
        {panel === "delete" ? (
          <DeleteModal
            artifact={{ id: artifactId, title, kind: "html" }}
            onDeleted={() => {
              void invalidateLibrary(client);
              window.location.assign("/library");
            }}
            onClose={() => setPanel("none")}
          />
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

function RenameDialog({
  id,
  title,
  onClose,
  onSaved,
}: {
  id: string;
  title: string;
  onClose: () => void;
  onSaved: (title: string) => void;
}) {
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = renameState(title, value);
  const notice = renameNotice(state);
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (state !== "ready" || busy) return;
    setBusy(true);
    setError(null);
    void renameArtifact(id, value.trim()).then((result) => {
      setBusy(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onSaved(result.value.title);
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="sm" aria-describedby={undefined}>
        <DialogHead />
        <DialogTitle>Rename artifact</DialogTitle>
        <form onSubmit={save}>
          <DialogSection className="border-t-0">
            <Field label="Title" htmlFor="html-view-rename" error={error ?? notice ?? undefined}>
              <Input id="html-view-rename" value={value} autoFocus onChange={(event) => setValue(event.target.value)} />
            </Field>
          </DialogSection>
          <DialogFoot className="justify-end">
            <ButtonGroup>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={state !== "ready" || busy}>
                {busy ? "Saving…" : "Save"}
              </Button>
            </ButtonGroup>
          </DialogFoot>
        </form>
      </DialogContent>
    </Dialog>
  );
}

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
            <button type="button" className="canvas-topbar-share" onClick={retry}>
              Retry
            </button>
          )}
        </section>
      </div>
    </TooltipProvider>
  );
}
