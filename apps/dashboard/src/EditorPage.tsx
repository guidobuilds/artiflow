import { useCallback } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearch, useNavigate } from "@tanstack/react-router";
import { artifactControlsOf, type ArtifactControls } from "@artiflow/domain/artifact-controls";
import { AccessFailureScreen } from "@/access/access-failure-screen.tsx";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";
import { DocumentLoadingColumn } from "@/components/editor/document-states.tsx";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import {
  artifactRoleOf,
  getArtifactDetail,
  getDocument,
  getDocumentAtRevision,
  isDocDocument,
} from "./editor-api.ts";
import { DocEditorPage } from "./document/doc-editor-page.tsx";
import { editorSearch } from "./route-search.ts";
import { documentStatus } from "./artifact-status.ts";
import { readingNavigation } from "./components/editor/document-reading.ts";
import { queryKeys } from "./query/keys.ts";
import { useLastGood } from "./query/use-last-good.ts";
import { DEFAULT_TAB_ID } from "./viewer-tabs.ts";

const REVISION_NOT_FOUND_CODE = "revision_not_found";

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
      pinnedRevision === null ? getDocument(artifactId, tabId) : getDocumentAtRevision(artifactId, pinnedRevision),
    placeholderData: keepPreviousData,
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
  const structured = document !== null && !switched && isDocDocument(document) ? document : null;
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
        ? detail?.kind === "html"
          ? "HTML artifacts use the viewer, not the document editor."
          : detail?.kind === "canvas" || detail?.kind === "deck"
            ? "Designs and decks use their own viewer, not the document editor."
            : "This is a legacy Markdown document from an earlier version. It is kept unchanged and cannot be opened in this editor."

        : failure.code === "unsupported_document_version"
          ? "This document uses a format this editor cannot read safely."
          : failure.code === "version_mismatch"
            ? "This document version is not compatible with this editor."
            : "Read-only: this document is not available for editing.";
  const documentError =
    result !== undefined && result.ok && document !== null && !isDocDocument(document)
      ? "This document uses an older format that is no longer supported."
      : "";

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
  const role: ArtifactAccess = embed || detail === null ? "reader" : artifactRoleOf(detail);
  const loadingControls = artifactControlsOf({
    access: role,
    artifact: "doc",
    entry: "app",
    phase: "loading",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  const fallbackFailure =
    failure ?? (documentError !== "" ? ({ code: "version_mismatch" } as const) : null);
  const fallbackError = error !== "" ? error : documentError;
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        {detail !== null && structured !== null ? (
          <DocEditorPage
            key={`${artifactId}:${tabId}`}
            artifactId={artifactId}
            tabId={tabId}
            initial={structured}
            canEdit={embed ? false : detail.canEdit === true && pinnedRevision === null}
            role={role}
            title={detail.title ?? structured.title}
            reading={reading}
            onReadingChange={changeReading}
            onPermissionCheck={() => {
              void detailQuery.refetch();
              void documentQuery.refetch();
            }}
            embed={embed}
            readerRefresh={!embed && pinnedRevision === null && !canEdit}
          />
        ) : (
          <EditorFallback
            artifactId={artifactId}
            tabId={tabId}
            title={detail?.title ?? "Document"}
            role={role}
            controls={loadingControls}
            pinnedRevision={pinnedRevision}
            failure={fallbackFailure}
            particular={particular || documentError !== ""}
            error={fallbackError}
            onOpenRevision={openRevision}
            onRetry={() => {
              void documentQuery.refetch();
            }}
            reading={reading}
            onReadingChange={changeReading}
            embed={embed}
          />
        )}
      </div>
    </TooltipProvider>
  );
}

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
  reading = false,
  onReadingChange,
  embed = false,
}: {
  artifactId: string;
  title: string;
  tabId: string;
  role: ArtifactAccess;
  controls: ArtifactControls;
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
          kind="doc"
          title={title}
          titleId="editor-title"
          controls={controls}
          canDelete={false}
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
          onReload={() => {}}
          onRenamed={() => {}}
          exportTab={tabId}
          embed={embed}
        />
      }
      tools={<div role="toolbar" aria-label="Tools" />}
    >
      <DocumentLoadingColumn />
    </ArtifactFrame>
  );
}
