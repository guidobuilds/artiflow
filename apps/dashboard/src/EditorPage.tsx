import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch, useNavigate } from "@tanstack/react-router";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { Extension } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { artifactControlsOf, type ArtifactControls } from "@artiflow/domain/artifact-controls";
import { AccessFailureScreen } from "@/access/access-failure-screen.tsx";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import { useIdleBars } from "@/components/chrome/use-idle-bars.ts";
import {
  narrowPanelViewport,
  useArtifactPanel,
  type ArtifactPanelController,
} from "@/components/chrome/use-artifact-panel.ts";
import type { ArtifactPerson } from "@/components/chrome/artifact-people.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { commentThreadAtPosition, selectionMenuVisible, sourceBlockSpan } from "@artiflow/domain/comment-anchors";
import { MARKDOWN_DOC_FIELD } from "@artiflow/domain/markdown-doc";
import type { CommentList } from "./comments-api.ts";
import { placeableThreadsOf } from "./comment-anchor-ranges.ts";
import { mapMarkers, selectionOffset, syncMarkers, type EditorMarker } from "./editor-comment-markers.ts";
import { TextLink } from "@/components/ui/text-link.tsx";
import type { PollerVisibility } from "@artiflow/sdk/poll";
import {
  artifactRoleOf,
  getArtifactDetail,
  getDocument,
  isDocV2Document,
  saveDocument,
  type Document,
} from "./editor-api.ts";
import { DocV2EditorPage } from "./doc-v2/doc-v2-editor-page.tsx";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

import { useOnline } from "./lib/use-online.ts";

import { documentStatus, type AgentStatusInput, type ArtifactStatusAction } from "./artifact-status.ts";
import {
  activeDocumentCollab,
  documentRestoreBlockedReason,
  documentRevisionNumberOf,
  editRefusedOf,
  editorRevisionMode,
  permissionRefusedOf,
  permissionRereadOnce,
  REVISION_NOT_FOUND_CODE,
  restoreExpectedRevisionOf,
  restoredDocumentState,
} from "@/revisions/editor-revisions.ts";
import { getRevisionDocument } from "@/revisions/revision-document-api.ts";
import { restoreErrorMessage, restoreRevision, type RestoredVersion, type Version } from "@/revisions/revisions-api.ts";
import { useVersionHistory } from "@/revisions/use-version-history.ts";
import { VersionHistoryPanel } from "@/revisions/version-history-panel.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { editorSearch } from "./route-search.ts";
import {
  createEditorFreshness,
  loadRemoteText,
  metadataFromDetail,
  type EditorFreshness,
} from "./lib/editor-freshness.ts";
import { useLastGood } from "./query/use-last-good.ts";
import { Autosave, type SaveState } from "./editor-autosave.ts";
import {
  awarenessPeople,
  COLLAB_UNAVAILABLE_MESSAGE,
  openCollabSession,
  presenceCursor,
  presenceSelection,
  type CollabFallback,
  type CollabOutcome,
  type CollabSession,
  type CursorMarkup,
} from "./collab.ts";
import { queryKeys } from "./query/keys.ts";
import { useSession } from "./query/session.ts";
import { currentBlockType, documentIsEmpty, editorCommands, markdownExtensions } from "./editor-markdown.ts";
import { listTabs, type TabSummary } from "./tabs-api.ts";
import { DEFAULT_TAB_ID, tabRevisionIdOf } from "./viewer-tabs.ts";
import { DocumentTabSwitcher } from "./components/editor/document-tabs.tsx";
import { DocumentBar } from "./components/editor/document-bar.tsx";
import { PageZoomBar } from "./components/chrome/page-zoom-bar.tsx";
import { ArtifactEmpty } from "./components/chrome/artifact-empty.tsx";
import { readingKeyAction, writingTarget } from "./components/editor/document-keys.ts";
import {
  documentEditorPhase,
  documentEffectiveEditing,
  documentIdleActive,
  documentPanelShown,
  readingNavigation,
} from "./components/editor/document-reading.ts";
import { DocumentEmptyPlaceholder, DocumentLoadingColumn } from "./components/editor/document-states.tsx";
import { linkShortcut } from "./components/editor/editor-actions.ts";
import { documentLinkNavigation } from "./components/editor/document-link-navigation.ts";
import { markdownClipboard } from "./components/editor/markdown-clipboard.ts";
import {
  PENDING_PRESENCE_META,
  PendingBlocks,
  type PendingAgentPresence,
  type PendingEditAnnouncement,
} from "./components/editor/pending-blocks.ts";
import { useActiveAnnouncement, useAgentStatusPhase, useGenerationLive } from "./components/editor/agent-presence.tsx";
import { REVEAL_META, RevealBlocks, type RevealRequest } from "./components/editor/reveal-blocks.ts";
import {
  agentTargetOf,
  followKeep,
  followManual,
  followResume,
  followTarget,
  generationPhaseLabel,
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
import DocumentSuggestions, { useOpenSuggestions } from "./components/editor/document-suggestions.tsx";
import { SELECTION_MENU_KEY } from "./components/editor/selection-menu-key.ts";
import { SelectionMenu, selectionCommentShortcut } from "./components/editor/selection-menu.tsx";
import { DISMISS_LEVEL } from "./components/ui/dismiss-stack.ts";
import { useDismissLayer } from "./components/ui/use-dismiss-layer.ts";
import MarkdownComments, { type CommentSelection } from "./components/comments/markdown-comments.tsx";
import { useArtifactComments } from "./components/comments/use-artifact-comments.ts";
import { browserCommentStorage, openThreadCount } from "./comment-visibility.ts";
import {
  browserPageZoomStorage,
  clampPageZoom,
  fitPageZoom,
  nextPageZoom,
  readPageZoom,
  writePageZoom,
} from "./document-page.ts";

const markerKey = new PluginKey<EditorMarker[]>("commentMarkers");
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
      return result.ok && !isDocV2Document(result.value)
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
  const reading = useSearch({ from: "/edit/$artifactId", select: (search) => search.view === "read" });
  const embed = useSearch({ from: "/edit/$artifactId", select: (search) => search.embed === "1" });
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
  const detail = useLastGood(detailQuery.data?.ok ? detailQuery.data.value : null);
  const canEdit = embed ? false : detail?.canEdit === true;
  const result = documentQuery.data;
  const retainedDocument = useLastGood(result?.ok ? result.value : null);
  const keepRetained =
    result === undefined || result.ok || (result.code !== REVISION_NOT_FOUND_CODE && result.code !== "wrong_kind");
  const document = keepRetained ? retainedDocument : null;
  const switched = documentQuery.isPlaceholderData;
  const docV2 =
    document !== null && !switched && pinnedRevision === null && isDocV2Document(document) ? document : null;
  const legacyDocument = document !== null && !isDocV2Document(document) ? document : null;
  const mode = editorRevisionMode({ kind: document?.kind ?? "", canEdit, pinnedRevision });
  if (document !== null && isDocV2Document(document)) {
    mode.collab = false;
    mode.autosave = false;
    mode.readOnly = true;
  }
  const editable = !mode.readOnly;
  const currentRevisionId = detail?.revision?.id ?? null;
  const currentRevisionNumber = detail?.revision?.revisionNumber ?? null;
  const tabs = tabsQuery.data?.ok ? tabsQuery.data.value.tabs : [];
  const failure = result !== undefined && !result.ok ? result : null;
  const particular =
    failure !== null &&
    (failure.code === "wrong_kind" ||
      failure.code === "forbidden" ||
      failure.code === "version_mismatch" ||
      failure.code === "unsupported_document_version");
  const error =
    failure === null || !particular
      ? ""
      : failure.code === "wrong_kind"
        ? "HTML artifacts use the viewer, not the markdown editor."
        : failure.code === "unsupported_document_version"
          ? "This document uses a newer format that this editor cannot read safely."
          : failure.code === "version_mismatch"
            ? "This document version is not compatible with this editor."
            : "Read-only: this document is not available for editing.";
  const [collab, setCollab] = useState<{ tabId: string; outcome: CollabOutcome } | null>(null);
  const session = useSession();
  const readOnlyViewer = detail !== null && mode.readOnly;
  const collabTarget = document === null || switched || !mode.collab ? null : tabId;
  useEffect(() => {
    if (collabTarget !== null) return;
    setCollab(null);
  }, [collabTarget]);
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
  const liveCollab = activeDocumentCollab({ collaborative: mode.collab, collab, tabId });
  const ready = document !== null && !switched && detail !== null && (readOnlyViewer || liveCollab !== null);
  const openRevision = (next: string | null) => {
    void navigate({
      to: "/edit/$artifactId",
      params: { artifactId },
      search: editorSearch({ tab: tabId, revision: next, view: reading ? "read" : null, embed: embed ? "1" : null }),
      replace: true,
      resetScroll: false,
    });
  };
  const changeReading = useCallback(
    (next: boolean) => {
      const nextRoute = readingNavigation({ tabId, revision: pinnedRevision, next });
      void navigate({
        to: "/edit/$artifactId",
        params: { artifactId },
        search: embed ? { ...nextRoute.search, embed: "1" as const } : nextRoute.search,
        replace: nextRoute.replace,
        resetScroll: nextRoute.resetScroll,
      });
    },
    [artifactId, embed, navigate, pinnedRevision, tabId],
  );
  useDismissLayer(reading, () => changeReading(false), DISMISS_LEVEL.play);
  useDismissLayer(pinnedRevision !== null, () => openRevision(null), DISMISS_LEVEL.oldVersion);
  const role: ArtifactAccess = embed || detail === null ? "reader" : artifactRoleOf(detail);
  const loadingControls = artifactControlsOf({
    access: role,
    artifact: "markdown",
    entry: "app",
    phase: "loading",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        {detail !== null && docV2 !== null ? (
          <DocV2EditorPage
            key={`${artifactId}:${tabId}`}
            artifactId={artifactId}
            tabId={tabId}
            initial={docV2}
            canEdit={embed ? false : detail.canEdit === true}
            role={role}
            title={detail.title ?? docV2.title}
            reading={reading}
            onReadingChange={changeReading}
            onPermissionCheck={() => {
              void detailQuery.refetch();
              void documentQuery.refetch();
            }}
            embed={embed}
            readerRefresh={!embed && pinnedRevision === null && !canEdit}
          />
        ) : legacyDocument === null || detail === null ? (
          <EditorFallback
            artifactId={artifactId}
            tabId={tabId}
            title={detail?.title ?? "Document"}
            role={role}
            controls={loadingControls}
            pinnedRevision={pinnedRevision}
            failure={failure}
            particular={particular}
            error={error}
            onOpenRevision={openRevision}
            onRetry={() => {
              void documentQuery.refetch();
            }}
            reading={reading}
            onReadingChange={changeReading}
            embed={embed}
          />
        ) : (
          <DocumentShell
            key={artifactId}
            initial={legacyDocument}
            tabId={tabId}
            tabs={tabs}
            canEdit={editable}
            role={role}
            canDelete={embed ? false : detail.capabilities?.delete === true}
            currentRevisionId={currentRevisionId}
            currentRevisionNumber={currentRevisionNumber}
            pinnedRevision={pinnedRevision}
            onOpenRevision={openRevision}
            collab={liveCollab !== null && liveCollab.outcome.ok ? liveCollab.outcome.session : null}
            fallback={liveCollab !== null && !liveCollab.outcome.ok ? liveCollab.outcome.fallback : null}
            ready={ready}
            reading={reading}
            onReadingChange={changeReading}
            embed={embed}
          />
        )}
      </div>
    </TooltipProvider>
  );
}

type EditorChrome = {
  status: SaveState["status"];
  code?: string;
  dirty: boolean;
  empty: boolean;
  openThreads: number;
  revisionNumber: number;
  pendingVersion: number | null;
  notice: CollabFallback | null;
  agent: AgentStatusInput | null;
};
type EditorStatusActions = {
  retry: () => void;
  reload: () => void;
  load: () => void;
  follow: () => void;
};
export function EditorFallback({
  artifactId,
  tabId,
  title,
  role,
  controls,
  pinnedRevision,
  failure,
  particular,
  error,
  onOpenRevision,
  onRetry,
  reading = false,
  onReadingChange,
  embed = false,
}: {
  artifactId: string;
  tabId: string;
  title: string;
  role: ArtifactAccess;
  controls: ArtifactControls;
  pinnedRevision: string | null;
  failure: { readonly code: string } | null;
  particular: boolean;
  error: string;
  onOpenRevision: (next: string | null) => void;
  onRetry: () => void;
  reading?: boolean;
  onReadingChange?: (next: boolean) => void;
  embed?: boolean;
}) {
  if (failure !== null && !particular)
    return <AccessFailureScreen code={failure.code} version={pinnedRevision !== null} onRetry={onRetry} />;
  if (error !== "") {
    return (
      <section className="p-7">
        <TextLink href="/library">Back to library</TextLink>
        <p role="alert" className="mt-6">
          {error}
        </p>
        <TextLink href={`/artifact/${encodeURIComponent(artifactId)}`}>Open viewer</TextLink>
        {pinnedRevision === null ? null : (
          <p className="mt-6">
            <TextLink onClick={() => onOpenRevision(null)}>Back to current</TextLink>
          </p>
        )}
      </section>
    );
  }
  return (
    <DocumentLoadingFrame
      artifactId={artifactId}
      title={title}
      tabId={tabId}
      role={role}
      controls={controls}
      canDelete={false}
      onReload={() => {}}
      onRenamed={() => {}}
      reading={reading}
      onReadingChange={onReadingChange}
      embed={embed}
    />
  );
}
function DocumentLoadingFrame({
  artifactId,
  title,
  tabId,
  role,
  controls,
  canDelete,
  onReload,
  onRenamed,
  reading = false,
  onReadingChange,
  embed = false,
}: {
  artifactId: string;
  title: string;
  tabId: string;
  role: ArtifactAccess;
  controls: ArtifactControls;
  canDelete: boolean;
  onReload: () => void;
  onRenamed: (title: string) => void;
  reading?: boolean;
  onReadingChange?: (next: boolean) => void;
  embed?: boolean;
}) {
  const status = documentStatus({
    role,
    loading: true,
    withdrawn: false,
    unsavedEdits: false,
    conflict: false,
    failure: null,
    offline: false,
    newerVersion: null,
    liveEditingOff: null,
    saving: false,
    oldVersion: null,
    agent: null,
  });
  return (
    <ArtifactFrame
      labelledBy="editor-title"
      mode={reading ? "full" : "normal"}
      bar={
        <ArtifactTopBar
          artifactId={artifactId}
          kind="markdown"
          title={title}
          titleId="editor-title"
          controls={controls}
          canDelete={canDelete}
          status={status}
          version={{
            number: null,
            old: false,
            open: false,
            onToggle: () => {},
            onReturn: () => {},
          }}
          people={[]}
          comments={{ open: false, count: 0, controls: "document-comments", onToggle: () => {} }}
          onPlay={onReadingChange === undefined ? () => {} : () => onReadingChange(true)}
          playing={reading}
          onExit={onReadingChange === undefined ? undefined : () => onReadingChange(false)}
          onReload={onReload}
          onRenamed={onRenamed}
          exportTab={tabId}
          embed={embed}
        />
      }
      tools={
        <DocumentBar
          editor={null}
          controls={controls}
          blockLabel="Text"
          active={{}}
          suggestionsOpen={false}
          suggestionCount={0}
          hasSelection={false}
          editRefused={false}
          onToggleSuggestions={() => {}}
          onComment={() => {}}
        />
      }
    >
      <DocumentLoadingColumn />
    </ArtifactFrame>
  );
}

function DocumentShell({
  initial,
  tabId,
  tabs,
  canEdit,
  role,
  canDelete,
  currentRevisionId,
  currentRevisionNumber,
  pinnedRevision,
  onOpenRevision,
  collab,
  fallback,
  ready,
  reading,
  onReadingChange,
  embed = false,
}: {
  initial: Document;
  tabId: string;
  tabs: readonly TabSummary[];
  canEdit: boolean;
  role: ArtifactAccess;
  canDelete: boolean;
  currentRevisionId: string | null;
  currentRevisionNumber: number | null;
  pinnedRevision: string | null;
  onOpenRevision: (revisionId: string | null) => void;
  collab: CollabSession | null;
  fallback: CollabFallback | null;
  ready: boolean;
  reading: boolean;
  onReadingChange: (next: boolean) => void;
  embed?: boolean;
}) {
  const commentStorage = useRef(browserCommentStorage());
  const pageZoomStorage = useRef(browserPageZoomStorage());
  const [pageZoom, setPageZoom] = useState(() => readPageZoom(pageZoomStorage.current));
  const panel = useArtifactPanel({ commentStorage: commentStorage.current });
  const [showResolved, setShowResolved] = useState(false);
  const [title, setTitle] = useState(initial.title);
  const [reported, setReported] = useState<EditorChrome | null>(null);
  const [barOverlayOpen, setBarOverlayOpen] = useState(false);
  const browserOnline = useOnline();
  const [collabOnline, setCollabOnline] = useState(true);
  const [people, setPeople] = useState<ArtifactPerson[]>(() =>
    collab === null ? [] : awarenessPeople(collab.awareness),
  );
  const statusActions = useRef<EditorStatusActions>({
    retry: () => {},
    reload: () => {},
    load: () => {},
    follow: () => {},
  });
  const changePageZoom = useCallback((next: number) => {
    const clamped = clampPageZoom(next);
    setPageZoom(clamped);
    writePageZoom(pageZoomStorage.current, clamped);
  }, []);
  useEffect(() => {
    if (collab === null) {
      setPeople([]);
      setCollabOnline(true);
      return;
    }
    const awareness = collab.awareness;
    const updatePeople = () => setPeople(awarenessPeople(awareness));
    updatePeople();
    awareness.on("change", updatePeople);
    const connection = collab.connection;
    let stopConnection: (() => void) | undefined;
    if (connection === undefined) setCollabOnline(true);
    else {
      setCollabOnline(connection.online());
      stopConnection = connection.subscribe(setCollabOnline);
    }
    return () => {
      awareness.off("change", updatePeople);
      stopConnection?.();
    };
  }, [collab]);
  const rawStatus = reported?.status ?? (collab === null ? "saved" : "live");
  const revisionNumber = documentRevisionNumberOf({
    pinned: pinnedRevision !== null,
    initial: initial.revisionNumber,
    reported: reported?.revisionNumber,
    current: currentRevisionNumber,
  });
  const failure =
    rawStatus !== "error"
      ? null
      : reported?.code === "too_large"
        ? ("too_large" as const)
        : reported?.code === "reload_required"
          ? ("reload_required" as const)
          : reported?.code === "restore_pending_changes"
            ? ("restore_pending_changes" as const)
            : ("default" as const);
  const status = documentStatus({
    role,
    loading: !ready || rawStatus === "restoring",
    withdrawn: rawStatus === "readonly",
    unsavedEdits: reported?.dirty === true || rawStatus === "unsaved",
    conflict: rawStatus === "conflict",
    failure,
    offline: !browserOnline || !collabOnline,
    newerVersion: reported?.pendingVersion ?? null,
    liveEditingOff: reported?.notice?.message ?? null,
    saving: rawStatus === "saving" || rawStatus === "unsaved",
    oldVersion: pinnedRevision === null ? null : revisionNumber,
    agent: reported?.agent ?? null,
  });
  const versionActions = (): Partial<Record<ArtifactStatusAction, () => void>> => ({
    retry: () => statusActions.current.retry(),
    reload: () => statusActions.current.reload(),
    load: () => statusActions.current.load(),
    follow: () => statusActions.current.follow(),
  });
  const controls = artifactControlsOf({
    access: role,
    artifact: "markdown",
    entry: "app",
    phase: documentEditorPhase({
      loading: !ready,
      pinned: pinnedRevision !== null,
      empty: reported?.empty === true,
    }),
    playing: reading,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  const bar = (
    <ArtifactTopBar
      artifactId={initial.artifactId}
      kind="markdown"
      title={title}
      titleId="editor-title"
      controls={controls}
      canDelete={canDelete}
      status={status}
      statusActions={versionActions()}
      version={{
        number: revisionNumber > 0 ? revisionNumber : null,
        old: pinnedRevision !== null,
        open: panel.panel === "history",
        onToggle: () => panel.toggle("history"),
        onReturn: () => onOpenRevision(null),
      }}
      people={people}
      comments={{
        open: panel.panel === "comments",
        count: reported?.openThreads ?? 0,
        controls: "document-comments",
        onToggle: () => {
          if (panel.panel === "comments") panel.close();
          else panel.open("comments");
        },
      }}
      onPlay={() => onReadingChange(true)}
      playing={reading}
      onExit={() => onReadingChange(false)}
      onOverlayChange={setBarOverlayOpen}
      onReload={() => statusActions.current.reload()}
      onRenamed={setTitle}
      exportTab={tabId}
      embed={embed}
    />
  );
  return ready ? (
    <DocumentEditor
      key={`${initial.artifactId}:${tabId}:${pinnedRevision ?? "live"}`}
      initial={initial}
      tabId={tabId}
      tabs={tabs}
      canEdit={canEdit}
      currentRevisionId={currentRevisionId}
      pinnedRevision={pinnedRevision}
      collab={collab}
      fallback={fallback}
      panel={panel}
      bar={bar}
      role={role}
      showResolved={showResolved}
      onShowResolvedChange={setShowResolved}
      pageZoom={pageZoom}
      onPageZoomChange={changePageZoom}
      onOpenRevision={onOpenRevision}
      tabRevisionId={tabRevisionIdOf(tabs, tabId)}
      multipleTabs={tabs.length > 1}
      onState={setReported}
      onStatusActions={(next) => {
        statusActions.current = next;
      }}
      reading={reading}
      onReadingChange={onReadingChange}
      barOverlayOpen={barOverlayOpen}
    />
  ) : (
    <DocumentLoadingFrame
      artifactId={initial.artifactId}
      title={title}
      tabId={tabId}
      role={role}
      controls={controls}
      canDelete={canDelete}
      onReload={() => statusActions.current.reload()}
      onRenamed={setTitle}
      reading={reading}
      onReadingChange={onReadingChange}
      embed={embed}
    />
  );
}

const LIVE_HOLD_MS = 4_000;

function DocumentEditor({
  initial,
  tabId,
  canEdit,
  currentRevisionId,
  pinnedRevision,
  collab,
  fallback,
  tabs,
  panel,
  bar,
  role,
  showResolved,
  onShowResolvedChange,
  pageZoom,
  onPageZoomChange,
  onOpenRevision,
  tabRevisionId,
  multipleTabs,
  onState,
  onStatusActions,
  reading,
  onReadingChange,
  barOverlayOpen,
}: {
  initial: Document;
  tabId: string;
  tabs: readonly TabSummary[];
  canEdit: boolean;
  currentRevisionId: string | null;
  pinnedRevision: string | null;
  collab: CollabSession | null;
  fallback: CollabFallback | null;
  panel: ArtifactPanelController;
  bar: React.ReactNode;
  role: ArtifactAccess;
  showResolved: boolean;
  onShowResolvedChange: (next: boolean) => void;
  pageZoom: number;
  onPageZoomChange: (next: number) => void;
  onOpenRevision: (revisionId: string | null) => void;
  tabRevisionId: string | null;
  multipleTabs: boolean;
  onState: (next: EditorChrome) => void;
  onStatusActions: (next: EditorStatusActions) => void;
  reading: boolean;
  onReadingChange: (next: boolean) => void;
  barOverlayOpen: boolean;
}) {
  const session = useRef<Autosave | null>(null);
  const initialRef = useRef(initial);
  initialRef.current = initial;
  const [state, setState] = useState<SaveState>({
    ...initial,
    status: collab === null ? "saved" : "live",
    dirty: false,
  });
  const [notice, setNotice] = useState<CollabFallback | null>(fallback);
  const client = useQueryClient();
  const permissionRefused = permissionRefusedOf(state, notice);
  const permissionLost = state.status === "readonly" || (notice?.reason === "refused" && !canEdit);
  const permissionLostRef = useRef(permissionLost);
  permissionLostRef.current = permissionLost;
  const requestPermissionReread = useMemo(
    () =>
      permissionRereadOnce(() => {
        void client.refetchQueries({ queryKey: queryKeys.artifact.detail(initial.artifactId), exact: true });
      }),
    [client, initial.artifactId],
  );
  useEffect(() => {
    if (!permissionRefused) return;
    requestPermissionReread();
  }, [permissionRefused, requestPermissionReread]);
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
  const suggestionsQuery = useOpenSuggestions(initial.artifactId, tabId);
  const suggestionCount = suggestionsQuery.data?.ok ? suggestionsQuery.data.value.suggestions.length : 0;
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
  const sourceText = useRef(state.text);
  sourceText.current = state.text;
  const liveState = useGenerationLive({
    artifactId: initial.artifactId,
    tabId,
    enabled: pinnedRevision === null,
    probe: suggestionView.dataUpdatedAt,
  });
  const liveSnapshot = liveState?.snapshot ?? null;
  const phase = generationPhaseOf(liveSnapshot);
  const statusPhase = useAgentStatusPhase(phase);
  const statusAgentDetail = statusPhase.kind === "none" ? "" : generationPhaseLabel(statusPhase, "markdown");
  const agentTarget = agentTargetOf(liveSnapshot);
  const agentPresence = useRef<PendingAgentPresence | null>(agentTarget);
  agentPresence.current = agentTarget;
  const liveAnnouncement = useActiveAnnouncement(liveSnapshot, "markdown", tabId);
  const editAnnouncement: PendingEditAnnouncement | null =
    liveAnnouncement !== null &&
    (liveAnnouncement.target.kind === "insert-block" || liveAnnouncement.target.kind === "replace-block")
      ? liveAnnouncement.target
      : null;
  const editAnnouncementRef = useRef<PendingEditAnnouncement | null>(editAnnouncement);
  editAnnouncementRef.current = editAnnouncement;
  const liveOwnsContent = useRef(false);
  const heldRemote = useRef<string | null>(null);
  const [scrollGuard] = useState(() => createScrollGuard(() => performance.now()));
  const history = useVersionHistory(initial.artifactId);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [restoreNotice, setRestoreNotice] = useState("");
  const toast = useToast();
  const [pendingVersion, setPendingVersion] = useState<number | null>(null);
  const freshness = useRef<EditorFreshness | null>(null);
  const editRefused = editRefusedOf(state, role);
  const readOnly = !canEdit || editRefused;
  const editing = documentEffectiveEditing({ readOnly, reading });
  const readOnlyRef = useRef(!editing);
  readOnlyRef.current = !editing;
  const comments = useArtifactComments({
    artifactId: initial.artifactId,
    revisionId: knownRevisionId,
    tabId,
    commentLocked: editRefused,
  });
  const [activeThreadState, setActiveThread] = useState<string | null>(null);
  const previousPanel = useRef(panel.panel);
  useEffect(() => {
    if (previousPanel.current === "comments" && panel.panel !== "comments") setActiveThread(null);
    previousPanel.current = panel.panel;
  }, [panel.panel]);
  const activeThread = activeThreadState;
  const [locations, setLocations] = useState<{ tops: Record<string, number>; stale: Record<string, boolean> }>({
    tops: {},
    stale: {},
  });
  const canvasRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollerNode, setScrollerNode] = useState<HTMLDivElement | null>(null);
  const attachScroller = useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node;
    setScrollerNode(node);
  }, []);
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
    setRestoreNotice("");
    void client.invalidateQueries({ queryKey: queryKeys.artifact.revisions(initial.artifactId) });
    void client.invalidateQueries({ queryKey: queryKeys.artifact.documentView(initial.artifactId, tabId) });
  }, [client, initial.artifactId, tabId]);
  const selectThread = (id: string) => {
    setActiveThread(id);
    panel.open("comments");
  };
  const live = useRef({ showResolved, active: activeThread });
  live.current = { showResolved, active: activeThread };
  const resolvedIds = useRef(new Set<string>());
  resolvedIds.current = new Set(comments.list.comments.filter((thread) => thread.resolvedAt !== null).map((t) => t.id));
  const markerRanges = (editorState: EditorState) => {
    const visible = new Set(
      markers.current.data.comments
        .filter((thread) => live.current.showResolved || thread.resolvedAt === null)
        .map((thread) => thread.id),
    );
    return (markerKey.getState(editorState) ?? []).filter((range) => range.from < range.to && visible.has(range.id));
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
        announcement: () => editAnnouncementRef.current,
        source: () => sourceText.current,
        readOnly: () => readOnlyRef.current,
      }),
      RevealBlocks,
      SuggestionMarks.configure({ blocks: () => suggestionMarkers.current, widget: suggestionWidget }),
      linkShortcut(),
      documentLinkNavigation({
        editable: () => !readOnlyRef.current,
        onCommentMarkerClick: selectThread,
      }),
      markdownClipboard({ editable: () => !readOnlyRef.current }),
      selectionCommentShortcut(() => commentShortcut.current()),
      Extension.create({
        name: "commentMarkers",
        addProseMirrorPlugins: () => [
          new Plugin<EditorMarker[]>({
            key: markerKey,
            state: {
              init: () => [],
              apply: (transaction, previous) => {
                if (!transaction.getMeta(markerKey)) return mapMarkers(transaction, previous);
                const { source, blocks, data } = markers.current;
                const ids = new Set(data.comments.map((thread) => thread.id));
                const retained = previous.filter((range) => ids.has(range.id));
                return syncMarkers(
                  transaction.doc,
                  source,
                  placeableThreadsOf(source, blocks, data.comments),
                  retained,
                );
              },
            },
            props: {
              decorations: (editorState) =>
                DecorationSet.create(
                  editorState.doc,
                  markerRanges(editorState).map((range) =>
                    Decoration.inline(range.from, range.to, {
                      class: [
                        range.className,
                        range.id === live.current.active ? "comment-marker-active" : "",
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
                let id = commentThreadAtPosition(position, ranges, ranges);
                if (!id && event.target instanceof Element && event.target.closest("[data-comment-id]"))
                  id = commentThreadAtPosition(position - 1, ranges, ranges);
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
                const ranges = markerRanges(view.state);
                const id = commentThreadAtPosition(view.state.selection.from, ranges, ranges);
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
    selector: ({
      editor,
    }): ({ blockLabel: string; empty: boolean; hasSelection: boolean } & Record<string, boolean | string>) | null =>
      editor
        ? {
            ...Object.fromEntries(
              editorCommands
                .filter((entry) => entry.active !== undefined)
                .map((entry) => [entry.id, entry.active!(editor)]),
            ),
            blockLabel: currentBlockType(editor),
            empty: documentIsEmpty(editor.state.doc),
            hasSelection:
              editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to).trim() !== "",
          }
        : null,
  });
  const empty = active === null ? false : active.empty;
  const blockLabel = typeof active?.blockLabel === "string" ? active.blockLabel : "Text";
  const hasSelection = active?.hasSelection === true;
  const phaseName = documentEditorPhase({ loading: false, pinned: pinnedRevision !== null, empty });
  const controls = artifactControlsOf({
    access: role,
    artifact: "markdown",
    entry: "app",
    phase: phaseName,
    playing: reading,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  const canCreateComment = controls.comment.kind === "enabled";
  const emptyReadOnly = empty && !editing;
  const emptyEditable = empty && editing;
  const idleBars = useIdleBars({
    active: documentIdleActive({
      reading,
      panelOpen: panel.panel !== null,
      menuOpen,
      hasSelection,
      commentSelection: commentSelection !== null,
      overlayOpen: barOverlayOpen,
    }),
  });
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(SUGGESTION_META, true));
  }, [editor, suggestionBlocks]);
  const agentKey = agentTarget === null ? "" : `${agentTarget.reservationId}\u0000${agentTarget.label}`;
  const announcementKey =
    editAnnouncement === null
      ? ""
      : editAnnouncement.kind === "replace-block"
        ? `replace:${editAnnouncement.blockId}`
        : `insert:${editAnnouncement.afterBlockId ?? ""}`;
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(PENDING_PRESENCE_META, true).setMeta("addToHistory", false));
  }, [editor, agentKey, announcementKey, readOnly, reading]);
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
  const readerApplies = readOnly && !permissionLost && collab === null && pinnedRevision === null;
  const liveShareableSeq = liveSnapshot?.shareableSeq ?? null;
  const liveStatus = liveSnapshot?.generation?.status ?? null;
  useEffect(() => {
    if (!editor || editor.isDestroyed || !readerApplies || liveSnapshot === null) return;
    const shareable = liveSnapshot.shareable;
    if (shareable === null || shareable.kind !== "markdown") return;
    const owns = shareableOwnsReader(liveSnapshot, history.versions);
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
    const top = scrollerRef.current?.scrollTop ?? 0;
    scrollGuard.own();
    editor.commands.setContent(shareable.text, { contentType: "markdown", emitUpdate: false });
    window.requestAnimationFrame(() => scrollerRef.current?.scrollTo({ top }));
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
  }, [editor, readerApplies, liveShareableSeq, liveStatus, finishReveal, history.versions]);
  const liveSettled = liveState !== null;
  const [holdExpired, setHoldExpired] = useState(false);
  useEffect(() => {
    if (!readerApplies || liveSettled) return;
    const timer = window.setTimeout(() => setHoldExpired(true), LIVE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [readerApplies, liveSettled]);
  const holdReader = readerApplies && !liveSettled && !holdExpired;
  const follow = useRef<FollowState>(initialFollow());
  const [following, setFollowing] = useState(false);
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
      pause();
    };
    const onPointer = (): void => {
      pause();
    };
    const onScroll = (): void => {
      if (scrollGuard.isManual()) pause();
    };
    const onChange = ({ transaction }: { transaction: { docChanged: boolean } }): void => {
      if (transaction.docChanged) scrollGuard.own(OWN_SCROLL_TAIL_MS * 2);
    };
    const scroller = scrollerRef.current;
    editor?.on("transaction", onChange);
    window.addEventListener("wheel", pause, { passive: true });
    window.addEventListener("touchmove", pause, { passive: true });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      editor?.off("transaction", onChange);
      scroller?.removeEventListener("scroll", onScroll);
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
    const opening = initialRef.current;
    const controller = new Autosave(
      opening,
      documentSaver(opening.artifactId, tabId),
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
  }, [canEdit, collab, editor, initialRef, tabId, refreshDocument]);
  useEffect(() => {
    if (collab !== null || !editor || pinnedRevision !== null || initial.revisionId === null) return;
    if (permissionLost) return;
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
        if (permissionLostRef.current) return;
        if (liveOwnsContent.current) {
          heldRemote.current = remote.text;
          void client.invalidateQueries({ queryKey: queryKeys.artifact.revisions(initial.artifactId) });
          return;
        }
        readerBlocks.current = null;
        const top = scrollerRef.current?.scrollTop ?? 0;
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
        requestAnimationFrame(() => scrollerRef.current?.scrollTo({ top }));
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
  }, [collab, editor, initial, tabId, pinnedRevision, refreshDocument, client, permissionLost]);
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
      dirty: state.dirty,
      empty,
      openThreads: openThreadCount(comments.list.comments),
      revisionNumber: state.revisionNumber,
      pendingVersion,
      notice,
      agent:
        statusPhase.kind === "none"
          ? null
          : { phase: statusPhase, following, canFollow: targetId !== null, medium: "markdown" as const },
    });
  }, [
    onState,
    state.status,
    state.code,
    state.dirty,
    empty,
    comments.list.comments,
    state.revisionNumber,
    pendingVersion,
    notice,
    liveNow,
    statusPhase.kind,
    statusAgentDetail,
    following,
    targetId,
  ]);
  useEffect(() => {
    onStatusActions({
      retry: () => session.current?.retry(),
      reload: () => {
        void reload();
      },
      load: () => {
        void freshness.current?.resolve("accept-remote");
      },
      follow: resumeFollow,
    });
  });
  useEffect(() => {
    editor?.setEditable(editing, false);
  }, [editor, editing]);
  useEffect(() => {
    if (!reading) return;
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const top = scroller.scrollTop;
    scroller.focus({ preventScroll: true });
    if (scroller.scrollTop !== top) scroller.scrollTop = top;
  }, [reading]);
  useEffect(() => {
    if (!canCreateComment) editor?.commands.setMeta(SELECTION_MENU_KEY, "hide");
  }, [canCreateComment, editor]);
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
    if (!result.ok || isDocV2Document(result.value)) {
      controller.reject(result.ok ? "version_mismatch" : result.code);
      return;
    }
    editor?.commands.setContent(result.value.text, { contentType: "markdown", emitUpdate: false });
    controller.replace(result.value, editor?.getMarkdown());
    refreshDocument();
    void adoptApplied();
  };
  const finishRestore = async (version: Version, restored: RestoredVersion, apply: () => void) => {
    await client.invalidateQueries({ queryKey: queryKeys.artifact.byId(initial.artifactId) });
    if (pinnedRevision !== null) {
      await client.refetchQueries({
        queryKey: queryKeys.artifact.document(initial.artifactId, tabId),
        exact: true,
      });
    }
    apply();
    setRestoringId(null);
    toast.toast(`Version ${version.number} restored as v${restored.revisionNumber}`);
    onOpenRevision(null);
  };
  const restore = async (version: Version) => {
    if (collab !== null) {
      if (
        !window.confirm(
          `Restore version ${version.number} as a new version? Everyone editing this document sees it immediately.`,
        )
      )
        return;
      setRestoringId(version.id);
      setRestoreNotice("");
      const restored = await restoreRevision({
        artifactId: initial.artifactId,
        revisionId: version.id,
        expectedRevisionId: restoreExpectedRevisionOf({
          pinned: pinnedRevision !== null,
          collaborative: true,
          hasLocalSession: true,
          currentRevisionId,
          knownRevisionId,
        }),
        tabId,
      });
      if (!restored.ok) {
        setRestoringId(null);
        setRestoreNotice(restoreErrorMessage(restored.code, "document"));
        return;
      }
      await finishRestore(version, restored.value, () => {
        setState((previous) => restoredDocumentState(previous, restored.value));
      });
      return;
    }
    const controller = session.current;
    if (controller === null) {
      if (!window.confirm(`Restore version ${version.number} as a new version?`)) return;
      setRestoringId(version.id);
      setRestoreNotice("");
      const restored = await restoreRevision({
        artifactId: initial.artifactId,
        revisionId: version.id,
        expectedRevisionId: restoreExpectedRevisionOf({
          pinned: pinnedRevision !== null,
          collaborative: false,
          hasLocalSession: false,
          currentRevisionId,
          knownRevisionId,
        }),
        tabId,
      });
      if (!restored.ok) {
        setRestoringId(null);
        setRestoreNotice(restoreErrorMessage(restored.code, "document"));
        return;
      }
      await finishRestore(version, restored.value, () => {
        if (pinnedRevision === null) {
          setState((previous) => restoredDocumentState(previous, restored.value));
        }
      });
      return;
    }
    if (
      !window.confirm(
        `Restore version ${version.number} as a new version?${controller.state.dirty ? " This discards your unsaved local edits." : ""}`,
      ) ||
      !controller.beginRestore()
    )
      return;
    setRestoringId(version.id);
    setRestoreNotice("");
    const result = await restoreRevision({
      artifactId: initial.artifactId,
      revisionId: version.id,
      expectedRevisionId: restoreExpectedRevisionOf({
        pinned: pinnedRevision !== null,
        collaborative: false,
        hasLocalSession: true,
        currentRevisionId,
        knownRevisionId,
      }),
      tabId,
    });
    if (session.current !== controller) {
      setRestoringId(null);
      return;
    }
    if (!result.ok) {
      setRestoringId(null);
      setRestoreNotice(restoreErrorMessage(result.code, "document"));
      controller.reject(result.code);
      return;
    }
    const document = await getDocument(initial.artifactId, tabId);
    if (session.current !== controller) {
      setRestoringId(null);
      return;
    }
    if (!document.ok) {
      setRestoringId(null);
      controller.reject("reload_required");
      refreshDocument();
      return;
    }
    if (isDocV2Document(document.value)) {
      setRestoringId(null);
      controller.reject("version_mismatch");
      refreshDocument();
      return;
    }
    await finishRestore(version, result.value, () => {
      if (!document.ok || isDocV2Document(document.value)) return;
      editor?.commands.setContent(document.value.text, { contentType: "markdown", emitUpdate: false });
      controller.replace(document.value, editor?.getMarkdown());
      void adoptApplied();
    });
  };
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(markerKey, true));
  }, [editor, comments, state.text, showResolved, activeThread, suggestionBlocks]);
  const hideSelectionMenu = useCallback(() => {
    dismissed.current = true;
    editor?.commands.setMeta(SELECTION_MENU_KEY, "hide");
  }, [editor]);
  useDismissLayer(menuOpen, hideSelectionMenu, DISMISS_LEVEL.selection);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(".markdown-editor, [role='toolbar']")) return;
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
  useEffect(() => {
    if (activeThread === null) return;
    markAnchor(activeThread);
  }, [activeThread, comments.list]);
  const commentShelfTop = () => {
    const canvas = canvasRef.current;
    const shelf = canvas?.parentElement?.querySelector<HTMLElement>(".comment-thread-margin") ?? canvas;
    return shelf?.getBoundingClientRect().top ?? 0;
  };
  const startComment = (): boolean => {
    if (!editor || !canCreateComment || !comments.canComment || editRefused) return false;
    const { from, to } = editor.state.selection;
    if (editor.state.doc.textBetween(from, to).trim() === "") return false;
    const position = editor.view.coordsAtPos(to);
    const startBlock = editor.state.doc.resolve(from).index(0);
    const endBlock = editor.state.doc.resolve(Math.max(from, to - 1)).index(0);
    const span = sourceBlockSpan(state.text, startBlock, endBlock);
    commentSerial.current += 1;
    setCommentSelection({
      text: editor.state.doc.textBetween(from, to, "\n"),
      span: { ...span, renderedOffset: selectionOffset(editor.state.doc, from, to) },
      serial: commentSerial.current,
      top: Math.max(0, position.top - commentShelfTop()),
    });
    panel.open("comments");
    hideSelectionMenu();
    return true;
  };
  commentShortcut.current = startComment;
  useEffect(() => {
    if (editor === null || editing || !canCreateComment || editRefused) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !event.altKey) return;
      if (!event.metaKey && !event.ctrlKey) return;
      if (event.code !== "KeyM") return;
      if (writingTarget(event.target)) return;
      if (commentShortcut.current()) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canCreateComment, editRefused, editor, editing]);
  const fitZoom = useCallback(() => {
    const width = scrollerRef.current?.clientWidth ?? 0;
    if (width > 0) onPageZoomChange(fitPageZoom(width));
  }, [onPageZoomChange]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const typing = writingTarget(event.target);
      const mod = event.metaKey || event.ctrlKey;
      if (!reading && mod && !event.altKey && event.key === "-") {
        event.preventDefault();
        onPageZoomChange(nextPageZoom(pageZoom, -1));
        return;
      }
      if (!reading && mod && !event.altKey && (event.key === "+" || event.key === "=")) {
        event.preventDefault();
        onPageZoomChange(nextPageZoom(pageZoom, 1));
        return;
      }
      const readingAction = readingKeyAction(event, {
        writing: typing,
        reading,
        canPlay: controls.play.kind === "enabled",
      });
      if (readingAction !== null) {
        event.preventDefault();
        onReadingChange(readingAction === "enter");
        return;
      }
      if (mod || event.altKey || event.shiftKey || typing) return;
      if (!reading && event.key === "1") {
        event.preventDefault();
        fitZoom();
        return;
      }
      if (event.key.toLowerCase() === "c" && commentShortcut.current()) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pageZoom, onPageZoomChange, fitZoom, reading, onReadingChange, controls.play.kind]);
  const measureAnchors = useCallback(() => {
    const view = editor?.view;
    const canvas = canvasRef.current;
    const scroller = scrollerRef.current;
    if (!view || !canvas || !scroller || editor?.isDestroyed) return;
    const base = canvas.getBoundingClientRect().top + scroller.scrollTop;
    const tops: Record<string, number> = {};
    const stale: Record<string, boolean> = {};
    for (const range of markerRanges(view.state)) {
      const top = Math.max(0, view.coordsAtPos(range.from).top + scroller.scrollTop - base);
      tops[range.id] = tops[range.id] === undefined ? top : Math.min(tops[range.id]!, top);
      stale[range.id] = range.stale;
    }
    const next = { tops, stale };
    setLocations((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
  }, [editor]);
  useEffect(() => {
    measureAnchors();
  }, [measureAnchors, comments.list, state.text, showResolved, pageZoom]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scroller = scrollerRef.current;
    const frame = () => window.requestAnimationFrame(measureAnchors);
    const observer = new ResizeObserver(frame);
    observer.observe(canvas);
    scroller?.addEventListener("scroll", frame);
    window.addEventListener("resize", frame);
    void document.fonts?.ready.then(frame);
    return () => {
      observer.disconnect();
      scroller?.removeEventListener("scroll", frame);
      window.removeEventListener("resize", frame);
    };
  }, [measureAnchors]);
  useEffect(() => {
    if (reading && panel.panel === "suggestions") panel.close();
  }, [panel, reading]);
  const shownPanel = documentPanelShown(panel.panel, reading) ? panel.panel : null;
  const panelNode =
    shownPanel === "comments" ? (
      <MarkdownComments
        artifactId={initial.artifactId}
        source={state.text}
        tabId={tabId}
        revisionId={knownRevisionId}
        saved={collab !== null || (!state.dirty && state.status !== "restoring" && state.status !== "conflict")}
        selection={commentSelection}
        readOnly={readOnly}
        commentLocked={editRefused}
        canCreate={canCreateComment}
        showResolved={showResolved}
        onShowResolvedChange={onShowResolvedChange}
        blocks={commentBlocks}
        anchorTops={locations.tops}
        markerStale={locations.stale}
        activeId={activeThread}
        onActivate={(id) => {
          setActiveThread(id);
          if (id !== null) markAnchor(id);
        }}
        onClose={() => panel.close()}
        onSelectionConsumed={() => setCommentSelection(null)}
      />
    ) : shownPanel === "history" ? (
      <VersionHistoryPanel
        versions={history.versions}
        status={history.status}
        currentId={currentRevisionId ?? knownRevisionId}
        viewingId={pinnedRevision}
        controls={controls}
        note={
          multipleTabs && pinnedRevision !== null
            ? "A version holds the whole document, so its tabs are not shown."
            : null
        }
        notice={restoreNotice || null}
        restoringId={restoringId}
        restoreBlockedReason={documentRestoreBlockedReason({
          busy,
          reloadRequired: state.code === "reload_required",
        })}
        onView={(id) => {
          onOpenRevision(id);
          if (narrowPanelViewport()) panel.close();
        }}
        onCompare={() => {}}
        onRestore={(version) => void restore(version)}
        onRetry={refreshDocument}
        onClose={() => panel.close()}
      />
    ) : shownPanel === "suggestions" ? (
      <DocumentSuggestions
        artifactId={initial.artifactId}
        tabId={tabId}
        controls={controls}
        editRefused={editRefused}
        onClose={() => panel.close()}
      />
    ) : null;
  const menuCanFormat = editor !== null && !editor.isDestroyed && editing;
  const menuCanComment = canCreateComment && comments.canComment;
  const tabsDock =
    pinnedRevision === null ? (
      <DocumentTabSwitcher
        artifactId={initial.artifactId}
        tabs={tabs}
        activeTabId={tabId}
        readOnly={!canEdit || readOnly}
        canAddTab={controls.addPage.kind === "enabled"}
      />
    ) : null;
  const zoomDock =
    controls.zoom.kind === "absent" ? null : (
      <PageZoomBar
        zoom={pageZoom}
        control={controls.zoom}
        onlyPercentage={panel.panel !== null}
        onChange={onPageZoomChange}
        onFit={fitZoom}
      />
    );
  return (
    <ArtifactFrame
      labelledBy="editor-title"
      bar={bar}
      mode={reading ? "full" : "normal"}
      idle={reading && idleBars.idle}
      tools={
        <DocumentBar
          editor={editor}
          controls={controls}
          blockLabel={blockLabel}
          active={active ?? {}}
          suggestionsOpen={panel.panel === "suggestions"}
          suggestionCount={suggestionCount}
          hasSelection={hasSelection}
          editRefused={editRefused}
          onToggleSuggestions={() => {
            if (panel.panel === "suggestions") panel.close();
            else panel.open("suggestions");
          }}
          onComment={() => {
            startComment();
          }}
        />
      }
      dockLeft={tabsDock}
      dockRight={zoomDock}
      notice={null}
      panel={panelNode}
    >
      <div
        className="document-editor"
        style={{ "--doc-page-zoom": String(pageZoom) } as CSSProperties}
        data-readonly={!editing ? "true" : undefined}
        data-empty={emptyReadOnly ? "true" : undefined}
        tabIndex={reading ? -1 : undefined}
        aria-label={reading ? "Document content" : undefined}
        ref={attachScroller}
      >
        {emptyReadOnly ? (
          <ArtifactEmpty title="Nothing here yet" text="It shows up here as soon as someone adds it." />
        ) : null}
        <div className="editor-workspace" hidden={emptyReadOnly} data-live-hold={holdReader ? "true" : undefined}>
          <div className="editor-canvas" ref={canvasRef}>
            {emptyEditable ? <DocumentEmptyPlaceholder /> : null}
            {editor ? (
              <BubbleMenu
                editor={editor}
                pluginKey={SELECTION_MENU_KEY}
                shouldShow={({ from, to, view, state }) =>
                  selectionMenuVisible(
                    (menuCanFormat || menuCanComment) &&
                      !editRefused &&
                      (menuCanFormat ? view.hasFocus() : true) &&
                      !!state.doc.textBetween(from, to).trim(),
                    from,
                    to,
                    dismissed.current,
                  )
                }
                options={{
                  placement: "top",
                  offset: 10,
                  flip: { fallbackPlacements: ["bottom"], boundary: scrollerNode ?? undefined, padding: 8 },
                  shift: { boundary: scrollerNode ?? undefined, padding: 8 },
                  scrollTarget: scrollerNode ?? undefined,
                  onShow: () => setMenuOpen(true),
                  onHide: () => setMenuOpen(false),
                }}
              >
                <SelectionMenu
                  editor={editor}
                  active={active}
                  canFormat={menuCanFormat}
                  canComment={menuCanComment}
                  onComment={startComment}
                />
              </BubbleMenu>
            ) : null}
            <EditorContent editor={editor} />
          </div>
        </div>
      </div>
    </ArtifactFrame>
  );
}
