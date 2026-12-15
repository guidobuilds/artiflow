import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch, useNavigate } from "@tanstack/react-router";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { Extension, type Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ArtifactRenameDialog } from "@/components/artifact-rename-dialog.tsx";
import { ArtifactTopBar, TopBarStatus } from "@/components/chrome/artifact-top-bar.tsx";
import { IconAction } from "@/components/ui/icon.tsx";
import { MenuItem } from "@/components/ui/menu.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import {
  commentDecorations,
  commentThreadAtPosition,
  selectionMenuVisible,
  sourceBlockSpan,
} from "@artiflow/domain/comment-anchors";
import { MARKDOWN_DOC_FIELD } from "@artiflow/domain/markdown-doc";
import type { CommentList } from "./comments-api.ts";
import { placeableThreadsOf } from "./comment-anchor-ranges.ts";
import { TextLink } from "@/components/ui/text-link.tsx";
import type { PollerVisibility } from "@artiflow/sdk/poll";
import {
  getArtifactDetail,
  getDocument,
  listRevisions,
  restoreRevision,
  saveDocument,
  type Document,
  type Revision,
} from "./editor-api.ts";
import { RevisionBanner } from "@/revisions/RevisionBanner.tsx";
import { editorRevisionMode, REVISION_NOT_FOUND_CODE } from "@/revisions/editor-revisions.ts";
import { getRevisionDocument } from "@/revisions/revision-document-api.ts";
import { restoreRevisionAllowed, UNKNOWN_REVISION_NOTICE, viewingRevisionLabel } from "@/revisions/revision-access.ts";
import { editorSearch } from "./route-search.ts";
import {
  createEditorFreshness,
  loadRemoteText,
  metadataFromDetail,
  type EditorFreshness,
} from "./lib/editor-freshness.ts";
import { Autosave, type SaveState } from "./editor-autosave.ts";
import {
  COLLAB_UNAVAILABLE_MESSAGE,
  openCollabSession,
  presenceCursor,
  presenceSelection,
  type CollabFallback,
  type CollabOutcome,
  type CollabSession,
  type CursorMarkup,
} from "./collab.ts";
import { useHeldQuery } from "./query/held.ts";
import { queryKeys } from "./query/keys.ts";
import { useSession } from "./query/session.ts";
import { currentBlockType, toolbarGroups, markdownExtensions } from "./editor-markdown.ts";
import { listTabs, type TabSummary } from "./tabs-api.ts";
import { DEFAULT_TAB_ID, tabRevisionIdOf } from "./viewer-tabs.ts";
import { DocumentTabSwitcher, ExportMenu } from "./components/editor/document-tabs.tsx";
import { DocumentFormattingToolbar } from "./components/editor/formatting-toolbar.tsx";
import ShareModal from "./ShareModal.tsx";
import { PENDING_PRESENCE_META, PendingBlocks, type PendingAgentPresence } from "./components/editor/pending-blocks.ts";
import { AgentStatus, useGenerationLive } from "./components/editor/agent-presence.tsx";
import { REVEAL_META, RevealBlocks, type RevealRequest } from "./components/editor/reveal-blocks.ts";
import {
  agentTargetOf,
  followKeep,
  followManual,
  followResume,
  followTarget,
  generationPhaseOf,
  initialFollow,
  isPhaseLive,
  MANUAL_KEYS_IGNORED,
  OWN_SCROLL_TAIL_MS,
  createScrollGuard,
  planReveal,
  readerBlocksOf,
  revealBlocksOf,
  revealTargetsOf,
  shareableOwnsReader,
  topLevelGroupsOf,
  type FollowState,
  type ReaderBlock,
} from "./generation-presence.ts";
import { SUGGESTION_META, SuggestionMarks } from "./components/editor/suggestion-marks.ts";
import { suggestionWidget } from "./components/editor/suggestion-widget.ts";
import { documentView, type DocumentViewBlock } from "./suggestions-api.ts";
import DocumentSuggestions, { SuggestionToggle } from "./components/editor/document-suggestions.tsx";
import { SELECTION_MENU_KEY } from "./components/editor/selection-menu-key.ts";
import { SelectionMenu, selectionCommentShortcut } from "./components/editor/selection-menu.tsx";
import { DISMISS_LEVEL } from "./components/ui/dismiss-stack.ts";
import { useDismissLayer } from "./components/ui/use-dismiss-layer.ts";
import MarkdownComments, { type CommentSelection } from "./components/comments/markdown-comments.tsx";
import CommentMarginRail from "./components/comments/comment-margin-rail.tsx";
import { useArtifactComments } from "./components/comments/use-artifact-comments.ts";
import { revealCommentsForHash } from "./comment-thread-navigation.ts";
import {
  browserCommentStorage,
  openThreadCount,
  readCommentsVisible,
  writeCommentsVisible,
} from "./comment-visibility.ts";
import { browserPageZoomStorage, clampPageZoom, readPageZoom, writePageZoom } from "./document-page.ts";

const labels = {
  saved: "Saved",
  saving: "Saving",
  unsaved: "Unsaved",
  conflict: "Conflict",
  readonly: "Read-only",
  error: "Unsaved",
  restoring: "Loading",
  live: "Live",
};
const markerKey = new PluginKey("commentMarkers");

const presenceOf = (user: Record<string, unknown>): { name: string; color: string } => ({
  name: typeof user.name === "string" && user.name !== "" ? user.name : "Someone",
  color: typeof user.color === "string" && /^#[0-9a-fA-F]{6}$/.test(user.color) ? user.color : "#2f6fd0",
});

const renderCursorMarkup = (markup: CursorMarkup): HTMLElement => {
  const element = window.document.createElement(markup.tag);
  element.className = markup.className;
  Object.assign(element.style, markup.style);
  if (markup.text !== undefined) element.textContent = markup.text;
  for (const child of markup.children) element.appendChild(renderCursorMarkup(child));
  return element;
};

const collabExtensions = (session: CollabSession) => [
  Collaboration.configure({ document: session.doc, field: MARKDOWN_DOC_FIELD }),
  CollaborationCaret.configure({
    provider: { awareness: session.awareness },
    user: session.user,
    render: (user: Record<string, unknown>) => renderCursorMarkup(presenceCursor(presenceOf(user))),
    selectionRender: (user: Record<string, unknown>) => presenceSelection(presenceOf(user)),
  }),
];

const documentVisibility = (): PollerVisibility => ({
  hidden: () => document.hidden === true,
  subscribe: (listener) => {
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  },
});

const EMPTY_SUGGESTION_BLOCKS: readonly DocumentViewBlock[] = [];

const requireMetadata = async (artifactId: string, kind: Document["kind"]) => {
  const result = await getArtifactDetail(artifactId);
  const metadata = result.ok ? metadataFromDetail(result.value, kind) : null;
  if (metadata === null) throw new Error("Artifact metadata is unavailable.");
  return metadata;
};

const metadataReader = (kind: Document["kind"]) => (query: { artifactId: string }) =>
  requireMetadata(query.artifactId, kind);

const documentReader = (artifactId: string, kind: Document["kind"], tabId: string) => () =>
  readRemoteText(artifactId, kind, tabId);

const documentSaver =
  (artifactId: string, tabId: string) => (text: string, revision: string | null, expectedSeq: number | undefined) =>
    saveDocument(artifactId, text, revision, expectedSeq, tabId);

const readRemoteText = (artifactId: string, kind: Document["kind"], tabId: string) =>
  loadRemoteText({
    document: async () => {
      const result = await getDocument(artifactId, tabId);
      return result.ok
        ? {
            text: result.value.text,
            revisionId: result.value.revisionId,
            revisionNumber: result.value.revisionNumber,
            seq: result.value.seq,
          }
        : null;
    },
    detail: () => requireMetadata(artifactId, kind).catch(() => null),
  }).then((remote) => {
    if (remote === null) throw new Error("The remote document could not be read.");
    return remote;
  });

export default function EditorPage({ artifactId }: { artifactId: string }) {
  const { tab, revision } = useSearch({ from: "/edit/$artifactId" });
  const tabId = tab ?? DEFAULT_TAB_ID;
  const pinnedRevision = revision ?? null;
  const navigate = useNavigate();
  const documentQuery = useQuery({
    queryKey:
      pinnedRevision === null
        ? queryKeys.artifact.document(artifactId, tabId)
        : queryKeys.artifact.revisionDocument(artifactId, pinnedRevision),
    queryFn: () =>
      pinnedRevision === null ? getDocument(artifactId, tabId) : getRevisionDocument(artifactId, pinnedRevision),
    placeholderData: keepPreviousData,
  });
  const tabsQuery = useQuery({
    queryKey: queryKeys.artifact.tabs(artifactId),
    queryFn: () => listTabs(artifactId),
  });
  const detailQuery = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const detail = detailQuery.data?.ok ? detailQuery.data.value : null;
  const canEdit = detail?.canEdit === true;
  const result = documentQuery.data;
  const document = result?.ok ? result.value : null;
  const mode = editorRevisionMode({ kind: document?.kind ?? "", canEdit, pinnedRevision });
  const editable = !mode.readOnly;
  const currentRevisionId = detail?.revision?.id ?? null;
  const tabs = tabsQuery.data?.ok ? tabsQuery.data.value.tabs : [];
  const switched = documentQuery.isPlaceholderData;
  const unknownRevision = result !== undefined && !result.ok && result.code === REVISION_NOT_FOUND_CODE;
  const error =
    result && !result.ok
      ? unknownRevision
        ? UNKNOWN_REVISION_NOTICE
        : result.code === "wrong_kind"
          ? "HTML artifacts use the viewer, not the markdown editor."
          : result.code === "forbidden"
            ? "Read-only: this document is not available for editing."
            : "Could not load this document."
      : "";
  const [collab, setCollab] = useState<{ tabId: string; outcome: CollabOutcome } | null>(null);
  const session = useSession();
  const readOnlyViewer = detail !== null && mode.readOnly;
  const collabTarget = document === null || switched || !mode.collab ? null : tabId;
  useEffect(() => {
    if (collabTarget === null || session.isPending) return;
    let cancelled = false;
    let opened: CollabSession | null = null;
    const unavailable: CollabOutcome = {
      ok: false,
      fallback: { reason: "unavailable", message: COLLAB_UNAVAILABLE_MESSAGE },
    };
    const user = session.data ?? null;
    const openedSession =
      user === null
        ? Promise.resolve(unavailable)
        : openCollabSession({ artifactId, tabId: collabTarget, origin: window.location.origin, user });
    const resolved = (outcome: CollabOutcome) => ({ tabId: collabTarget, outcome });
    void openedSession
      .then((outcome) => {
        if (!outcome.ok) {
          setCollab(resolved(outcome));
          return;
        }
        if (cancelled) {
          outcome.session.destroy();
          return;
        }
        opened = outcome.session;
        setCollab(resolved(outcome));
      })
      .catch(() => {
        if (!cancelled) setCollab(resolved(unavailable));
      });
    return () => {
      cancelled = true;
      opened?.destroy();
    };
  }, [artifactId, collabTarget, session.isPending, session.data]);
  const ready =
    document !== null &&
    !switched &&
    detail !== null &&
    (readOnlyViewer || (collab !== null && collab.tabId === tabId));
  const openRevision = (next: string | null) => {
    void navigate({
      to: "/edit/$artifactId",
      params: { artifactId },
      search: editorSearch({ tab: tabId, revision: next }),
      replace: true,
      resetScroll: false,
    });
  };
  const currentHref =
    tabId === DEFAULT_TAB_ID
      ? `/edit/${encodeURIComponent(artifactId)}`
      : `/edit/${encodeURIComponent(artifactId)}?tab=${encodeURIComponent(tabId)}`;
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        {document === null || detail === null ? (
          <section className="p-7" aria-busy={!error}>
            <TextLink href="/library">Back to library</TextLink>
            <p role={error ? "alert" : "status"} className="mt-6">
              {error || "Loading document…"}
            </p>
            {error && !unknownRevision ? (
              <TextLink href={`/artifact/${encodeURIComponent(artifactId)}`}>Open viewer</TextLink>
            ) : null}
            {pinnedRevision === null ? null : (
              <p className="mt-6">
                <TextLink onClick={() => openRevision(null)}>Back to current</TextLink>
              </p>
            )}
          </section>
        ) : (
          <DocumentShell
            key={artifactId}
            initial={document}
            tabId={tabId}
            tabs={tabs}
            canEdit={editable}
            canShare={detail.capabilities?.share === true}
            currentRevisionId={currentRevisionId}
            canRestore={mode.restore}
            pinnedRevision={pinnedRevision}
            currentHref={currentHref}
            onOpenRevision={openRevision}
            collab={collab !== null && collab.outcome.ok ? collab.outcome.session : null}
            fallback={collab !== null && !collab.outcome.ok ? collab.outcome.fallback : null}
            ready={ready}
          />
        )}
      </div>
    </TooltipProvider>
  );
}

type EditorChrome = { status: SaveState["status"]; code?: string; openThreads: number; revisionNumber: number };
type EditorLive = { editor: Editor | null; readOnly: boolean };
const NO_EDITOR: EditorLive = { editor: null, readOnly: false };

function DocumentShell({
  initial,
  tabId,
  tabs,
  canEdit,
  canShare,
  currentRevisionId,
  canRestore,
  pinnedRevision,
  currentHref,
  onOpenRevision,
  collab,
  fallback,
  ready,
}: {
  initial: Document;
  tabId: string;
  tabs: readonly TabSummary[];
  canEdit: boolean;
  canShare: boolean;
  currentRevisionId: string | null;
  canRestore: boolean;
  pinnedRevision: string | null;
  currentHref: string;
  onOpenRevision: (revisionId: string | null) => void;
  collab: CollabSession | null;
  fallback: CollabFallback | null;
  ready: boolean;
}) {
  const commentStorage = useRef(browserCommentStorage());
  const pageZoomStorage = useRef(browserPageZoomStorage());
  const [pageZoom, setPageZoom] = useState(() => readPageZoom(pageZoomStorage.current));
  const [commentsVisible, setCommentsVisible] = useState(() =>
    revealCommentsForHash(readCommentsVisible(commentStorage.current, false), window.location.hash),
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [title, setTitle] = useState(initial.title);
  const client = useQueryClient();
  const [reported, setReported] = useState<EditorChrome | null>(null);
  const [live, setLive] = useState<EditorLive>(NO_EDITOR);
  const revealComments = useCallback((next: boolean) => {
    setCommentsVisible(next);
    writeCommentsVisible(commentStorage.current, next);
  }, []);
  const changePageZoom = useCallback((next: number) => {
    const clamped = clampPageZoom(next);
    setPageZoom(clamped);
    writePageZoom(pageZoomStorage.current, clamped);
  }, []);
  useEffect(() => {
    const reveal = () => {
      if (revealCommentsForHash(false, window.location.hash)) setCommentsVisible(true);
    };
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);
  const status = reported?.status ?? (collab === null ? "saved" : "live");
  const revisionNumber = reported?.revisionNumber ?? initial.revisionNumber;
  const versionLabel = revisionNumber > 0 ? `Version ${revisionNumber}` : "Unpublished";
  const panelOpen = historyOpen || suggestionsOpen;
  const frame = `editor-chrome ${panelOpen ? "editor-panel-open" : ""} ${commentsVisible ? "editor-margin-open" : ""}`;
  return (
    <section
      aria-labelledby="editor-title"
      className="document-editor"
      style={{ "--doc-page-zoom": String(pageZoom) } as CSSProperties}
    >
      <ArtifactTopBar
        title={title}
        titleId="editor-title"
        actionsLabel="Document actions"
        menu={{
          head: versionLabel,
          children: (
            <>
              {canShare ? (
                <MenuItem icon="link" onClick={() => setShareOpen(true)}>
                  Share…
                </MenuItem>
              ) : null}
              {canShare ? (
                <MenuItem icon="pencil" onClick={() => setRenameOpen(true)}>
                  Rename…
                </MenuItem>
              ) : null}
            </>
          ),
        }}
        status={
          canEdit ? (
            <TopBarStatus state={status} tone={status === "conflict" || status === "error" ? "danger" : undefined}>
              {labels[status]}
            </TopBarStatus>
          ) : (
            <span className="artifact-status">View only</span>
          )
        }
        actions={
          <>
            <ExportMenu artifactId={initial.artifactId} tabId={tabId} />
            <SuggestionToggle
              artifactId={initial.artifactId}
              tabId={tabId}
              open={suggestionsOpen}
              onOpenChange={(next) => {
                setSuggestionsOpen(next);
                if (next) setHistoryOpen(false);
              }}
            />
            <IconAction
              icon="history"
              label="Version history"
              aria-expanded={historyOpen}
              aria-controls="version-history"
              onClick={() => {
                setHistoryOpen(!historyOpen);
                if (!historyOpen) setSuggestionsOpen(false);
              }}
            />
          </>
        }
        comments={{
          openCount: reported?.openThreads ?? 0,
          visible: commentsVisible,
          onVisibleChange: revealComments,
          showResolved,
          onShowResolvedChange: setShowResolved,
          controls: "document-comments",
        }}
      />
      <DocumentFormattingToolbar
        editor={live.editor}
        readOnly={!ready || !canEdit || live.readOnly}
        pageZoom={pageZoom}
        onPageZoomChange={changePageZoom}
      />
      <div className={frame}>
        <div className="editor-chrome-page">
          {pinnedRevision === null ? (
            <DocumentTabSwitcher
              artifactId={initial.artifactId}
              tabs={tabs}
              activeTabId={tabId}
              readOnly={!canEdit || live.readOnly}
            />
          ) : null}
        </div>
      </div>
      {ready ? (
        <DocumentEditor
          key={`${initial.artifactId}:${tabId}:${pinnedRevision ?? "live"}`}
          initial={initial}
          tabId={tabId}
          canEdit={canEdit}
          currentRevisionId={currentRevisionId}
          canRestore={canRestore}
          pinnedRevision={pinnedRevision}
          collab={collab}
          fallback={fallback}
          commentsVisible={commentsVisible}
          revealComments={revealComments}
          showResolved={showResolved}
          pageZoom={pageZoom}
          historyOpen={historyOpen}
          onHistoryOpen={setHistoryOpen}
          suggestionsOpen={suggestionsOpen}
          onSuggestionsOpen={setSuggestionsOpen}
          currentHref={currentHref}
          onOpenRevision={onOpenRevision}
          tabRevisionId={tabRevisionIdOf(tabs, tabId)}
          multipleTabs={tabs.length > 1}
          onState={setReported}
          onLive={setLive}
        />
      ) : (
        <div className="p-7" aria-busy="true">
          <p role="status">Loading document…</p>
        </div>
      )}
      {renameOpen ? (
        <ArtifactRenameDialog
          id={initial.artifactId}
          title={title}
          onClose={() => setRenameOpen(false)}
          onSaved={(next) => {
            setTitle(next);
            setRenameOpen(false);
            void client.invalidateQueries({ queryKey: queryKeys.artifact.detail(initial.artifactId) });
          }}
        />
      ) : null}
      {shareOpen ? (
        <ShareModal
          artifactId={initial.artifactId}
          title={initial.title}
          kind="markdown"
          onClose={() => setShareOpen(false)}
        />
      ) : null}
    </section>
  );
}

const LIVE_HOLD_MS = 4_000;

function DocumentEditor({
  initial,
  tabId,
  canEdit,
  currentRevisionId,
  canRestore,
  pinnedRevision,
  collab,
  fallback,
  commentsVisible,
  revealComments,
  showResolved,
  pageZoom,
  historyOpen,
  onHistoryOpen: setHistoryOpen,
  suggestionsOpen,
  onSuggestionsOpen: setSuggestionsOpen,
  currentHref,
  onOpenRevision,
  tabRevisionId,
  multipleTabs,
  onState,
  onLive,
}: {
  initial: Document;
  tabId: string;
  canEdit: boolean;
  currentRevisionId: string | null;
  canRestore: boolean;
  pinnedRevision: string | null;
  collab: CollabSession | null;
  fallback: CollabFallback | null;
  commentsVisible: boolean;
  revealComments: (next: boolean) => void;
  showResolved: boolean;
  pageZoom: number;
  historyOpen: boolean;
  onHistoryOpen: (next: boolean) => void;
  suggestionsOpen: boolean;
  onSuggestionsOpen: (next: boolean) => void;
  currentHref: string;
  onOpenRevision: (revisionId: string | null) => void;
  tabRevisionId: string | null;
  multipleTabs: boolean;
  onState: (next: EditorChrome) => void;
  onLive: (next: EditorLive) => void;
}) {
  const session = useRef<Autosave | null>(null);
  const [state, setState] = useState<SaveState>({
    ...initial,
    status: collab === null ? "saved" : "live",
    dirty: false,
  });
  const [notice, setNotice] = useState<CollabFallback | null>(fallback);
  const client = useQueryClient();
  const knownRevisionId = state.revisionId ?? tabRevisionId;
  const awaitingRevision = collab !== null && state.text !== initial.text && knownRevisionId === null;
  useEffect(() => {
    if (!awaitingRevision) return;
    const timer = window.setInterval(() => {
      void client.invalidateQueries({ queryKey: queryKeys.artifact.tabs(initial.artifactId) });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [awaitingRevision, client, initial.artifactId]);
  const suggestionView = useQuery({
    queryKey: queryKeys.artifact.documentView(initial.artifactId, tabId),
    queryFn: () => documentView(initial.artifactId, tabId),
  });
  const suggestionBlocks = suggestionView.data?.ok ? suggestionView.data.value.blocks : EMPTY_SUGGESTION_BLOCKS;
  const commentBlocks = suggestionBlocks.map((block) => ({
    blockId: block.id,
    line: block.line,
    endLine: block.endLine,
  }));
  const suggestionMarkers = useRef<readonly DocumentViewBlock[]>(suggestionBlocks);
  suggestionMarkers.current = suggestionBlocks;
  const readerBlocks = useRef<readonly ReaderBlock[] | null>(null);
  const pendingViewBlocks = useRef<readonly DocumentViewBlock[] | null>(
    suggestionView.data?.ok ? suggestionBlocks : null,
  );
  pendingViewBlocks.current = readerBlocks.current ?? (suggestionView.data?.ok ? suggestionBlocks : null);
  const liveState = useGenerationLive({
    artifactId: initial.artifactId,
    tabId,
    enabled: pinnedRevision === null,
    probe: suggestionView.dataUpdatedAt,
  });
  const liveSnapshot = liveState?.snapshot ?? null;
  const phase = generationPhaseOf(liveSnapshot);
  const agentTarget = agentTargetOf(liveSnapshot);
  const agentPresence = useRef<PendingAgentPresence | null>(agentTarget);
  agentPresence.current = agentTarget;
  const liveOwnsContent = useRef(false);
  const heldRemote = useRef<string | null>(null);
  const [scrollGuard] = useState(() => createScrollGuard(() => performance.now()));
  const historyQuery = useQuery({
    queryKey: queryKeys.artifact.revisions(initial.artifactId),
    queryFn: () => listRevisions(initial.artifactId),
  });
  const historyHeld = useHeldQuery({
    queryKey: queryKeys.artifact.revisions(initial.artifactId),
    queryFn: () => listRevisions(initial.artifactId),
    initial: [] as Revision[],
    apply: (current, next) => (next.ok ? next.value : current),
  });
  const history = historyHeld.read;
  const pinned = pinnedRevision === null ? null : (history.find((row) => row.id === pinnedRevision) ?? null);
  const [restoringPinned, setRestoringPinned] = useState(false);
  const [pinnedNotice, setPinnedNotice] = useState("");
  const [historyNotice, setHistoryError] = useState("");
  const historyError =
    historyNotice || (historyQuery.data && !historyQuery.data.ok ? "Could not load version history." : "");
  const historyLoading = historyQuery.isFetching;
  const [pendingVersion, setPendingVersion] = useState<number | null>(null);
  const freshness = useRef<EditorFreshness | null>(null);
  const editRefused =
    state.status === "readonly" ||
    state.status === "conflict" ||
    state.status === "restoring" ||
    state.code === "reload_required";
  const readOnly = !canEdit || editRefused;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const comments = useArtifactComments({
    artifactId: initial.artifactId,
    revisionId: knownRevisionId,
    tabId,
    commentLocked: editRefused || pinnedRevision !== null,
  });
  const [activeThreadState, setActiveThread] = useState<string | null>(null);
  const [previousCommentsVisible, setPreviousCommentsVisible] = useState(commentsVisible);
  if (previousCommentsVisible !== commentsVisible) {
    setPreviousCommentsVisible(commentsVisible);
    if (!commentsVisible) setActiveThread(null);
  }
  const activeThread = commentsVisible ? activeThreadState : null;
  const [anchorTops, setAnchorTops] = useState<Record<string, number>>({});
  const canvasRef = useRef<HTMLDivElement>(null);
  const markers = useRef<{
    source: string;
    data: CommentList;
    blocks: readonly { blockId: string; line: number; endLine: number }[];
  }>({
    source: initial.text,
    data: comments.list,
    blocks: [],
  });
  markers.current = { source: state.text, data: comments.list, blocks: commentBlocks };
  const dismissed = useRef(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const commentShortcut = useRef<() => boolean>(() => false);
  const commentSerial = useRef(0);
  const [commentSelection, setCommentSelection] = useState<CommentSelection | null>(null);
  const refreshDocument = useCallback(() => {
    setHistoryError("");
    void client.invalidateQueries({ queryKey: queryKeys.artifact.revisions(initial.artifactId) });
    void client.invalidateQueries({ queryKey: queryKeys.artifact.documentView(initial.artifactId, tabId) });
  }, [client, initial.artifactId, tabId]);
  const selectThread = (id: string) => {
    setActiveThread(id);
    setHistoryOpen(false);
  };
  const live = useRef({ visible: commentsVisible, showResolved, active: activeThread });
  live.current = { visible: commentsVisible, showResolved, active: activeThread };
  const resolvedIds = useRef(new Set<string>());
  resolvedIds.current = new Set(comments.list.comments.filter((thread) => thread.resolvedAt !== null).map((t) => t.id));
  const markerRanges = (editorState: EditorState) => {
    const runs: { text: string; from: number }[] = [];
    editorState.doc.descendants((node, from) => {
      if (node.isText) runs.push({ text: node.text!, from });
    });
    if (!live.current.visible) return [];
    const threads = placeableThreadsOf(markers.current.source, markers.current.blocks, markers.current.data.comments)
      .filter((thread) => live.current.showResolved || thread.resolvedAt === null)
      .map((thread) => ({ id: thread.id, anchor: thread.anchor, quotedText: thread.quotedText }));
    return commentDecorations(markers.current.source, threads, runs);
  };
  const editor = useEditor({
    extensions: [
      ...(collab === null
        ? markdownExtensions
        : [...markdownExtensions.filter((extension) => extension.name !== "undoRedo"), ...collabExtensions(collab)]),
      PendingBlocks.configure({
        blocks: () => pendingViewBlocks.current,
        fragment: () => collab?.doc.getXmlFragment(MARKDOWN_DOC_FIELD) ?? null,
        onRemove: () => refreshDocument(),
        agent: () => agentPresence.current,
        readOnly: () => readOnlyRef.current,
      }),
      RevealBlocks,
      SuggestionMarks.configure({ blocks: () => suggestionMarkers.current, widget: suggestionWidget }),
      selectionCommentShortcut(() => commentShortcut.current()),
      Extension.create({
        name: "commentMarkers",
        addProseMirrorPlugins: () => [
          new Plugin({
            key: markerKey,
            props: {
              decorations: (editorState) =>
                DecorationSet.create(
                  editorState.doc,
                  (commentsVisible ? markerRanges(editorState) : []).map((range) =>
                    Decoration.inline(range.from, range.to, {
                      class: [
                        range.className,
                        range.id === activeThread ? "comment-marker-active" : "",
                        resolvedIds.current.has(range.id) ? "comment-marker-resolved" : "",
                      ]
                        .filter(Boolean)
                        .join(" "),
                      "data-comment-id": range.id,
                      title: `${range.stale ? "Outdated comment" : "Comment"} — click or press Enter inside to open thread`,
                    }),
                  ),
                ),
              handleClick: (view, position, event) => {
                const ranges = markerRanges(view.state);
                const threads = placeableThreadsOf(
                  markers.current.source,
                  markers.current.blocks,
                  markers.current.data.comments,
                );
                let id = commentThreadAtPosition(position, ranges, threads);
                if (!id && event.target instanceof Element && event.target.closest("[data-comment-id]"))
                  id = commentThreadAtPosition(position - 1, ranges, threads);
                if (id) selectThread(id);
                return false;
              },
              handleKeyDown: (view, event) => {
                if (
                  event.key !== "Enter" ||
                  event.isComposing ||
                  event.shiftKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey ||
                  !view.state.selection.empty
                )
                  return false;
                const id = commentThreadAtPosition(
                  view.state.selection.from,
                  markerRanges(view.state),
                  placeableThreadsOf(markers.current.source, markers.current.blocks, markers.current.data.comments),
                );
                if (!id) return false;
                selectThread(id);
                return true;
              },
            },
          }),
        ],
      }),
    ],
    ...(collab === null ? { content: initial.text, contentType: "markdown" as const } : {}),
    editorProps: {
      attributes: {
        class: "markdown-editor",
        "aria-label": "Document content",
        role: "textbox",
        "aria-multiline": "true",
      },
    },
    onUpdate: ({ editor }) => {
      const text = editor.getMarkdown();
      if (collab !== null) setState((previous) => (previous.text === text ? previous : { ...previous, text }));
      else session.current?.change(text);
    },
    onSelectionUpdate: () => {
      dismissed.current = false;
    },
  });
  const active = useEditorState({
    editor,
    selector: ({ editor }): ({ blockType: string } & Record<string, boolean | string>) | null =>
      editor
        ? {
            ...Object.fromEntries(
              toolbarGroups
                .flatMap((group) => group.entries)
                .map((entry) => [entry.command, entry.active?.(editor) ?? false]),
            ),
            blockType: currentBlockType(editor),
          }
        : null,
  });
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(SUGGESTION_META, true));
  }, [editor, suggestionBlocks]);
  const agentKey = agentTarget === null ? "" : `${agentTarget.reservationId}\u0000${agentTarget.label}`;
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(PENDING_PRESENCE_META, true).setMeta("addToHistory", false));
  }, [editor, agentKey, readOnly]);
  const revealTimer = useRef<number | null>(null);
  const revealQueue = useRef(0);
  const finishReveal = useCallback(() => {
    if (revealTimer.current !== null) window.clearTimeout(revealTimer.current);
    revealTimer.current = null;
    revealQueue.current = 0;
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(REVEAL_META, []).setMeta("addToHistory", false));
  }, [editor]);
  useEffect(
    () => () => {
      if (revealTimer.current !== null) window.clearTimeout(revealTimer.current);
    },
    [],
  );
  const readerApplies = readOnly && collab === null && pinnedRevision === null;
  const liveShareableSeq = liveSnapshot?.shareableSeq ?? null;
  const liveStatus = liveSnapshot?.generation.status ?? null;
  useEffect(() => {
    if (!editor || editor.isDestroyed || !readerApplies || liveSnapshot === null) return;
    const shareable = liveSnapshot.shareable;
    if (shareable.kind !== "markdown") return;
    const owns = shareableOwnsReader(liveSnapshot, history);
    const released = liveOwnsContent.current && !owns;
    liveOwnsContent.current = owns;
    if (released) {
      readerBlocks.current = null;
      const held = heldRemote.current;
      heldRemote.current = null;
      if (held !== null) editor.commands.setContent(held, { contentType: "markdown", emitUpdate: false });
    }
    if (!owns) return;
    const previous = readerBlocks.current;
    const next = readerBlocksOf(shareable);
    const unchanged =
      previous !== null &&
      previous.length === next.length &&
      previous.every((block, index) => block.id === next[index]?.id && block.hash === next[index]?.hash);
    if (unchanged) return;
    readerBlocks.current = next;
    pendingViewBlocks.current = next;
    const top = window.scrollY;
    scrollGuard.own();
    editor.commands.setContent(shareable.text, { contentType: "markdown", emitUpdate: false });
    window.requestAnimationFrame(() => window.scrollTo({ top }));
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const plan = planReveal(revealBlocksOf(previous, next), {
      initial: previous === null,
      reducedMotion,
      queued: revealQueue.current,
    });
    if (plan.length === 0) return;
    const groups = topLevelGroupsOf(next);
    const groupCount = (groups[groups.length - 1] ?? -1) + 1;
    const doc = editor.state.doc;
    const last = doc.lastChild;
    const trailing = last !== null && last.type.name === "paragraph" && last.content.size === 0 ? 1 : 0;
    if (doc.childCount - trailing !== groupCount) return;
    let delay = 0;
    const requests: RevealRequest[] = [];
    for (const target of revealTargetsOf(next, plan)) {
      requests.push({ index: target.group, durationMs: target.durationMs, delayMs: delay });
      delay += Math.round(target.durationMs * 0.6);
    }
    if (requests.length === 0) return;
    revealQueue.current += 1;
    editor.view.dispatch(editor.state.tr.setMeta(REVEAL_META, requests).setMeta("addToHistory", false));
    if (revealTimer.current !== null) window.clearTimeout(revealTimer.current);
    const total = Math.max(...requests.map((request) => request.delayMs + request.durationMs));
    revealTimer.current = window.setTimeout(finishReveal, total + 120);
  }, [editor, readerApplies, liveShareableSeq, liveStatus, finishReveal, history]);
  const liveSettled = liveState !== null;
  const [holdExpired, setHoldExpired] = useState(false);
  useEffect(() => {
    if (!readerApplies || liveSettled) return;
    const timer = window.setTimeout(() => setHoldExpired(true), LIVE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [readerApplies, liveSettled]);
  const holdReader = readerApplies && !liveSettled && !holdExpired;
  const follow = useRef<FollowState>(initialFollow());
  const [following, setFollowing] = useState(true);
  const scrollToReservation = useCallback(
    (id: string): void => {
      const dom = editor?.view.dom;
      if (!dom) return;
      const element = Array.from(dom.querySelectorAll<HTMLElement>("[data-pending-id]")).find(
        (node) => node.dataset.pendingId === id,
      );
      if (!element) return;
      const box = element.getBoundingClientRect();
      if (box.top >= 96 && box.bottom <= window.innerHeight - 96) return;
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      scrollGuard.own();
      element.scrollIntoView({ block: "center", behavior: reducedMotion ? "instant" : "smooth" });
    },
    [editor, scrollGuard],
  );
  const targetId = agentTarget?.reservationId ?? null;
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (!readOnly && editor.view.hasFocus() && follow.current.mode === "following") {
      follow.current = followTarget(followManual(follow.current).state, targetId).state;
      setFollowing(false);
      return;
    }
    const moved = followTarget(follow.current, targetId);
    const decision = moved.scrollTo === null ? followKeep(moved.state) : moved;
    follow.current = decision.state;
    const scrollTo = decision.scrollTo;
    if (scrollTo !== null) window.requestAnimationFrame(() => scrollToReservation(scrollTo));
  }, [editor, targetId, readOnly, scrollToReservation, liveShareableSeq]);
  const resumeFollow = useCallback(() => {
    const decision = followResume(follow.current);
    follow.current = decision.state;
    setFollowing(true);
    if (decision.scrollTo !== null) scrollToReservation(decision.scrollTo);
  }, [scrollToReservation]);
  const liveNow = isPhaseLive(phase);
  useEffect(() => {
    if (!liveNow) return;
    const pause = (): void => {
      finishReveal();
      if (follow.current.mode === "paused") return;
      follow.current = followManual(follow.current).state;
      setFollowing(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (MANUAL_KEYS_IGNORED.has(event.key)) return;
      if (event.target instanceof Element && event.target.closest(".agent-status")) return;
      pause();
    };
    const onPointer = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest(".agent-status")) return;
      pause();
    };
    const onScroll = (): void => {
      if (scrollGuard.isManual()) pause();
    };
    const onChange = ({ transaction }: { transaction: { docChanged: boolean } }): void => {
      if (transaction.docChanged) scrollGuard.own(OWN_SCROLL_TAIL_MS * 2);
    };
    editor?.on("transaction", onChange);
    window.addEventListener("wheel", pause, { passive: true });
    window.addEventListener("touchmove", pause, { passive: true });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      editor?.off("transaction", onChange);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", pause);
      window.removeEventListener("touchmove", pause);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, [liveNow, finishReveal, editor, scrollGuard]);
  const zoomSeen = useRef(pageZoom);
  useEffect(() => {
    if (zoomSeen.current === pageZoom) return;
    zoomSeen.current = pageZoom;
    if (follow.current.mode === "paused") return;
    follow.current = followManual(follow.current).state;
    setFollowing(false);
  }, [pageZoom]);
  useEffect(() => {
    if (!editor || collab !== null || !canEdit) return;
    const controller = new Autosave(
      initial,
      documentSaver(initial.artifactId, tabId),
      setState,
      refreshDocument,
      editor.getMarkdown(),
    );
    session.current = controller;
    setState(controller.state);
    return () => {
      controller.dispose();
      session.current = null;
    };
  }, [canEdit, collab, editor, initial, tabId, refreshDocument]);
  useEffect(() => {
    if (collab !== null || !editor || pinnedRevision !== null || initial.revisionId === null) return;
    const revisionId = initial.revisionId;
    let cancelled = false;
    let handle: EditorFreshness | null = null;
    void createEditorFreshness({
      artifactId: initial.artifactId,
      kind: initial.kind,
      initial: { revisionId, revisionNumber: initial.revisionNumber },
      readMetadata: metadataReader(initial.kind),
      readDocument: documentReader(initial.artifactId, initial.kind, tabId),
      isDirty: () => session.current?.state.dirty === true,
      writeRemote: (remote) => {
        if (liveOwnsContent.current) {
          heldRemote.current = remote.text;
          void client.invalidateQueries({ queryKey: queryKeys.artifact.revisions(initial.artifactId) });
          return;
        }
        readerBlocks.current = null;
        const top = window.scrollY;
        editor.commands.setContent(remote.text, { contentType: "markdown", emitUpdate: false });
        session.current?.replace(
          {
            ...initial,
            revisionId: remote.metadata.revisionId,
            revisionNumber: remote.metadata.revisionNumber,
            text: remote.text,
            seq: remote.seq,
          },
          editor.getMarkdown(),
        );
        requestAnimationFrame(() => window.scrollTo({ top }));
        refreshDocument();
      },
      onPending: (pending) => {
        if (!cancelled) setPendingVersion(pending?.revisionNumber ?? null);
      },
      visibility: documentVisibility(),
    })
      .then((created) => {
        if (cancelled) {
          created.stop();
          return;
        }
        handle = created;
        freshness.current = created;
        created.start();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      handle?.stop();
      freshness.current = null;
    };
  }, [collab, editor, initial, tabId, pinnedRevision, refreshDocument, client]);
  useEffect(() => {
    if (collab === null) return;
    return collab.subscribe((refused) => {
      setNotice(refused);
      setState((previous) => ({ ...previous, status: "readonly", code: "forbidden" }));
    });
  }, [collab]);
  useEffect(() => {
    if (collab === null) return;
    const fragment = collab.doc.getXmlFragment(MARKDOWN_DOC_FIELD);
    let timer: number | null = null;
    const schedule = (): void => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void client.invalidateQueries({ queryKey: queryKeys.artifact.documentView(initial.artifactId, tabId) });
      }, 2_000);
    };
    fragment.observeDeep(schedule);
    return () => {
      fragment.unobserveDeep(schedule);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [collab, client, initial.artifactId, tabId]);
  const adoptApplied = async (): Promise<void> => {
    const current = freshness.current;
    if (current === null) return;
    const metadata = await requireMetadata(initial.artifactId, initial.kind).catch(() => null);
    if (metadata === null) return;
    current.adopt(metadata);
  };
  const busy = state.status === "saving" || state.status === "restoring";
  useEffect(() => {
    onState({
      status: state.status,
      code: state.code,
      openThreads: openThreadCount(comments.list.comments),
      revisionNumber: state.revisionNumber,
    });
  }, [onState, state.status, state.code, comments.list.comments, state.revisionNumber]);
  useEffect(() => {
    editor?.setEditable(!readOnly, false);
  }, [editor, readOnly]);
  useEffect(() => {
    onLive({ editor, readOnly });
  }, [editor, onLive, readOnly]);
  useEffect(() => () => onLive(NO_EDITOR), [onLive]);
  useEffect(() => {
    if (readOnly) editor?.commands.setMeta(SELECTION_MENU_KEY, "hide");
  }, [editor, readOnly]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!session.current?.state.dirty && session.current?.state.status !== "restoring") return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const reload = async () => {
    const controller = session.current;
    if (!controller || busy) return;
    if (controller.state.dirty && !window.confirm("Reload from server and discard your unsaved local edits?")) return;
    if (!controller.beginReload()) return;
    const result = await getDocument(initial.artifactId, tabId);
    if (session.current !== controller) return;
    if (!result.ok) {
      controller.reject(result.code);
      return;
    }
    editor?.commands.setContent(result.value.text, { contentType: "markdown", emitUpdate: false });
    controller.replace(result.value, editor?.getMarkdown());
    refreshDocument();
    void adoptApplied();
  };
  const restoreRefusal = (code: string) =>
    code === "concurrent_edit"
      ? "This document changed since you opened it. Reload the page, then restore again."
      : code === "restore_pending_changes"
        ? "This document has edits that are not published yet. Restoring now would discard them, so nothing changed. Publish the document, then restore."
        : "Could not restore that version.";
  const restore = async (revision: Revision) => {
    if (collab !== null) {
      if (
        !window.confirm(
          `Restore version ${revision.revisionNumber} as a new version? Everyone editing this document sees it immediately.`,
        )
      )
        return;
      const restored = await restoreRevision(initial.artifactId, revision.id, knownRevisionId, tabId);
      if (!restored.ok) {
        setHistoryError(restoreRefusal(restored.code));
        return;
      }
      refreshDocument();
      return;
    }
    const controller = session.current;
    if (controller === null) {
      if (!window.confirm(`Restore version ${revision.revisionNumber} as a new version?`)) return;
      setRestoringPinned(true);
      setPinnedNotice("");
      const restored = await restoreRevision(
        initial.artifactId,
        revision.id,
        currentRevisionId ?? knownRevisionId,
        tabId,
      );
      setRestoringPinned(false);
      if (!restored.ok) {
        setPinnedNotice(restoreRefusal(restored.code));
        return;
      }
      refreshDocument();
      onOpenRevision(null);
      return;
    }
    if (
      !window.confirm(
        `Restore version ${revision.revisionNumber} as a new version?${controller.state.dirty ? " This discards your unsaved local edits." : ""}`,
      ) ||
      !controller.beginRestore()
    )
      return;
    const result = await restoreRevision(initial.artifactId, revision.id, knownRevisionId, tabId);
    if (session.current !== controller) return;
    if (!result.ok) {
      controller.reject(result.code);
      return;
    }
    const document = await getDocument(initial.artifactId, tabId);
    if (session.current !== controller) return;
    if (!document.ok) {
      controller.reject("reload_required");
      refreshDocument();
      return;
    }
    editor?.commands.setContent(document.value.text, { contentType: "markdown", emitUpdate: false });
    controller.replace(document.value, editor?.getMarkdown());
    refreshDocument();
    void adoptApplied();
  };
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(markerKey, true));
  }, [editor, comments, state.text, commentsVisible, showResolved, activeThread]);
  const hideSelectionMenu = useCallback(() => {
    dismissed.current = true;
    editor?.commands.setMeta(SELECTION_MENU_KEY, "hide");
  }, [editor]);
  useDismissLayer(menuOpen, hideSelectionMenu, DISMISS_LEVEL.selection);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(".selection-bubble, .markdown-editor, .editor-formatting")) return;
      hideSelectionMenu();
    };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [hideSelectionMenu]);
  const markAnchor = (id: string) => {
    const nodes = editor?.view.dom.querySelectorAll<HTMLElement>("[data-comment-id]");
    const matches = Array.from(nodes ?? []).filter((node) => node.dataset.commentId === id);
    const first = matches[0];
    if (first) {
      const box = first.getBoundingClientRect();
      if (box.top < 0 || box.bottom > window.innerHeight)
        first.scrollIntoView({
          block: "center",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
        });
    }
    matches.forEach((node) => {
      node.classList.remove("comment-marker-flash");
      void node.offsetWidth;
      node.classList.add("comment-marker-flash");
    });
  };
  const commentShelfTop = () => {
    const canvas = canvasRef.current;
    const shelf = canvas?.parentElement?.querySelector<HTMLElement>(".comment-thread-margin") ?? canvas;
    return shelf?.getBoundingClientRect().top ?? 0;
  };
  const startComment = (): boolean => {
    if (!editor || readOnly || !comments.canComment) return false;
    const { from, to } = editor.state.selection;
    if (editor.state.doc.textBetween(from, to).trim() === "") return false;
    const position = editor.view.coordsAtPos(to);
    const startBlock = editor.state.doc.resolve(from).index(0);
    const endBlock = editor.state.doc.resolve(Math.max(from, to - 1)).index(0);
    const span = sourceBlockSpan(state.text, startBlock, endBlock);
    commentSerial.current += 1;
    setCommentSelection({
      text: editor.state.doc.textBetween(from, to, "\n"),
      span,
      serial: commentSerial.current,
      top: Math.max(0, position.top - commentShelfTop()),
    });
    revealComments(true);
    hideSelectionMenu();
    return true;
  };
  commentShortcut.current = startComment;
  const measureAnchors = useCallback(() => {
    const view = editor?.view;
    const canvas = canvasRef.current;
    if (!view || !canvas || editor?.isDestroyed) return;
    const shelf = canvas.parentElement?.querySelector<HTMLElement>(".comment-thread-margin");
    const base = (shelf ?? canvas).getBoundingClientRect().top + window.scrollY;
    const next: Record<string, number> = {};
    for (const range of markerRanges(view.state)) {
      const top = Math.max(0, view.coordsAtPos(range.from).top + window.scrollY - base);
      next[range.id] = next[range.id] === undefined ? top : Math.min(next[range.id]!, top);
    }
    setAnchorTops((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
  }, [editor]);
  useEffect(() => {
    measureAnchors();
  }, [measureAnchors, comments.list, state.text, commentsVisible, showResolved, pageZoom]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const frame = () => window.requestAnimationFrame(measureAnchors);
    const observer = new ResizeObserver(frame);
    observer.observe(canvas);
    canvas.addEventListener("scroll", frame);
    window.addEventListener("resize", frame);
    window.addEventListener("scroll", frame, true);
    void document.fonts?.ready.then(frame);
    return () => {
      observer.disconnect();
      canvas.removeEventListener("scroll", frame);
      window.removeEventListener("resize", frame);
      window.removeEventListener("scroll", frame, true);
    };
  }, [measureAnchors]);
  return (
    <>
      {pinned === null ? null : (
        <RevisionBanner
          label={viewingRevisionLabel(pinned.revisionNumber)}
          detail={multipleTabs ? "A version holds the whole document, so its tabs are not shown." : null}
          currentHref={currentHref}
          onBack={() => onOpenRevision(null)}
          restore={
            restoreRevisionAllowed({ canEdit: canRestore, viewingId: pinned.id, currentId: currentRevisionId })
              ? { onRestore: () => void restore(pinned), restoring: restoringPinned }
              : null
          }
        />
      )}
      {pinnedNotice === "" ? null : (
        <div role="alert" className="editor-notice">
          <p>{pinnedNotice}</p>
        </div>
      )}
      {notice !== null ? (
        <div role={notice.reason === "refused" ? "alert" : "status"} className="editor-notice">
          <p className={notice.reason === "refused" ? undefined : "text-fg-muted"}>{notice.message}</p>
        </div>
      ) : null}
      {state.status === "conflict" ? (
        <div role="alert" className="editor-notice">
          <p>
            Someone saved a newer version. Your local edits are kept here. Copy them before reloading; neither version
            will be overwritten.
          </p>
          <IconAction
            icon="refresh"
            label="Reload from server (discard local edits)"
            onClick={() => {
              void reload();
            }}
          />
        </div>
      ) : null}
      {pendingVersion !== null ? (
        <div role="status" className="editor-notice">
          <p>
            Version {pendingVersion} is available on the server. Your unsaved edits are kept here; loading that version
            would discard them.{" "}
            <TextLink
              onClick={() => {
                void freshness.current?.resolve("accept-remote");
              }}
            >
              Load version {pendingVersion}
            </TextLink>
          </p>
        </div>
      ) : null}
      {state.status === "readonly" ? (
        <div role="status" className="editor-notice">
          Read-only: you do not have editing permission. Autosave is stopped.{" "}
          {state.dirty ? "Your unsaved local edits remain here; copy them before leaving." : ""} You can still view
          version history.
        </div>
      ) : null}
      {state.status === "error" ? (
        <div role="alert" className="border-b border-line p-4">
          <p>
            {state.code === "too_large"
              ? "This document is too large to save (maximum 16 MiB). Shorten it, then retry."
              : state.code === "reload_required"
                ? "Restore succeeded, but the document could not be reloaded. Reload before editing again."
                : state.code === "restore_pending_changes"
                  ? "This document has edits that are not published yet. Restoring now would discard them, so nothing changed. Publish the document, then restore."
                  : "The save was not confirmed. Your local edits remain here. Retry, or reload to check the server version."}
          </p>
          {state.code !== "reload_required" && state.code !== "restore_pending_changes" ? (
            <IconAction icon="refresh" label="Retry save" onClick={() => session.current?.retry()} />
          ) : null}
          <IconAction
            icon="down"
            label="Reload from server"
            onClick={() => {
              void reload();
            }}
          />
        </div>
      ) : null}
      <div className="agent-status-row">
        <AgentStatus phase={phase} following={following} canFollow={targetId !== null} onFollow={resumeFollow} />
      </div>
      <div
        className={`editor-workspace ${historyOpen || suggestionsOpen ? "editor-panel-open" : ""} ${commentsVisible ? "editor-margin-open" : ""}`}
        data-live-hold={holdReader ? "true" : undefined}
      >
        <div className="editor-canvas" ref={canvasRef}>
          {editor ? (
            <BubbleMenu
              editor={editor}
              pluginKey={SELECTION_MENU_KEY}
              shouldShow={({ from, to, view, state }) =>
                selectionMenuVisible(
                  editor.isEditable && !readOnly && view.hasFocus() && !!state.doc.textBetween(from, to).trim(),
                  from,
                  to,
                  dismissed.current,
                )
              }
              options={{
                placement: "top",
                offset: 10,
                onShow: () => setMenuOpen(true),
                onHide: () => setMenuOpen(false),
              }}
            >
              <SelectionMenu
                editor={editor}
                active={active}
                canComment={comments.canComment}
                onComment={startComment}
              />
            </BubbleMenu>
          ) : null}
          <EditorContent editor={editor} />
          <CommentMarginRail visible={commentsVisible} onVisibleChange={revealComments} className="editor-docs-rail">
            {commentsVisible ? (
              <div className="editor-comments-column">
                <MarkdownComments
                  artifactId={initial.artifactId}
                  source={state.text}
                  tabId={tabId}
                  revisionId={knownRevisionId}
                  saved={
                    collab !== null || (!state.dirty && state.status !== "restoring" && state.status !== "conflict")
                  }
                  selection={commentSelection}
                  readOnly={readOnly}
                  visible={commentsVisible}
                  onVisibleChange={revealComments}
                  showResolved={showResolved}
                  blocks={commentBlocks}
                  anchorTops={anchorTops}
                  activeId={activeThread}
                  onActivate={setActiveThread}
                  onFocusAnchor={markAnchor}
                  onSelectionConsumed={() => setCommentSelection(null)}
                />
              </div>
            ) : null}
          </CommentMarginRail>
        </div>
        {historyOpen ? (
          <aside
            id="version-history"
            aria-label="Version history"
            aria-busy={historyLoading}
            className="editor-side-panel"
          >
            <h2 className="caps mb-4">Version history</h2>
            <p className="mb-4 text-xs text-fg-muted">
              Restoring creates a new version. Previous versions stay in history.
            </p>
            {historyError ? (
              <div role="alert">
                <p>{historyError}</p>
                <IconAction icon="refresh" label="Retry history" onClick={refreshDocument} />
              </div>
            ) : null}
            {historyLoading ? <p role="status">Loading history…</p> : null}
            <ol className="space-y-4">
              {history.map((revision) => (
                <li key={revision.id} className="border-t border-line pt-3">
                  <p className="font-mono text-xs">
                    Version {revision.revisionNumber}
                    {revision.id === (currentRevisionId ?? knownRevisionId) ? " · current" : ""}
                  </p>
                  <time dateTime={revision.createdAt} className="mt-1 block text-xs text-fg-muted">
                    {new Date(revision.createdAt).toLocaleString()}
                  </time>
                  {revision.id === pinnedRevision ? null : (
                    <TextLink className="mt-2" onClick={() => onOpenRevision(revision.id)}>
                      {`View version ${revision.revisionNumber}`}
                    </TextLink>
                  )}
                  {readOnly ? null : (
                    <IconAction
                      icon="history"
                      label={`Restore version ${revision.revisionNumber}`}
                      disabled={busy || readOnly || state.code === "reload_required" || revision.id === knownRevisionId}
                      onClick={() => {
                        void restore(revision);
                      }}
                    />
                  )}
                </li>
              ))}
            </ol>
          </aside>
        ) : null}
        {suggestionsOpen ? (
          <DocumentSuggestions
            artifactId={initial.artifactId}
            tabId={tabId}
            readOnly={readOnly}
            onClose={() => setSuggestionsOpen(false)}
          />
        ) : null}
      </div>
    </>
  );
}
