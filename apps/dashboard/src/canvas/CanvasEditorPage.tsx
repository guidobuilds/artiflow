import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { accessFailureKeepsOpenView } from "@artiflow/domain/artifact-access";
import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { AccessFailureScreen } from "@/access/access-failure-screen.tsx";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";
import { useArtifactPanel, type ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";
import { browserCommentStorage } from "@/components/comments/comment-visibility.ts";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { designStatus } from "../lib/artifact-status.ts";
import { artifactRoleOf, getArtifactDetail } from "../lib/editor-api.ts";
import { useLastGood } from "../query/use-last-good.ts";
import { sceneHandoffOf } from "./scene-surface.ts";
import { queryKeys } from "../query/keys.ts";
import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";

import type { CanvasRoute } from "../lib/route-search.ts";
import { CANVAS_STILL_LOADING_REASON, narrowEnabled } from "./canvas-access.ts";
import { canvasBarFew, canvasBarItems } from "./canvas-tools.ts";
import { CanvasBar } from "./chrome/CanvasBar.tsx";
import { EditingCanvas } from "./canvas-editing.tsx";
import { nextCanvasOpening, type CanvasOpening, type PublishedAnswer } from "./canvas-opening.ts";
import { ReadingCanvas } from "./canvas-reading.tsx";
import { retainedWriter } from "./canvas-retention.ts";
import { getPublishedScene, getScene, type PublishedScene, type SceneDraft } from "./scene-api.ts";
import type { SceneRefetchAnswer } from "./scene-reconcile.ts";

export { ReadingCanvas } from "./canvas-reading.tsx";

const SCENE_POLL_MS = 2_500;

const EMPTY_ROUTE: CanvasRoute = {
  view: "canvas",
  frame: null,
  page: null,
  width: DEFAULT_ARTBOARD_VIEWPORT,
  revision: null,
  compare: null,
  embed: null,
};

export default function CanvasEditorPage({
  artifactId,
  route = EMPTY_ROUTE,
}: {
  artifactId: string;
  route?: CanvasRoute;
}) {
  const commentStorage = useRef(browserCommentStorage());
  const panel = useArtifactPanel({ commentStorage: commentStorage.current });
  const { panel: shownPanel, close: closePanel } = panel;
  const shownArtifact = useRef(artifactId);
  useLayoutEffect(() => {
    if (shownArtifact.current === artifactId) return;
    shownArtifact.current = artifactId;
    if (shownPanel === "inspector") closePanel();
  }, [artifactId, closePanel, shownPanel]);
  return (
    <OpenedCanvas
      key={`${artifactId}:${route.revision ?? ""}:${route.compare ?? ""}`}
      artifactId={artifactId}
      route={route}
      panel={panel}
    />
  );
}

const decidedOpening = (opening: CanvasOpening | null): boolean =>
  opening !== null && (opening.kind === "edit" || opening.kind === "read");

const embeddedOpening = (opening: CanvasOpening | null, answer: PublishedAnswer | undefined): CanvasOpening | null => {
  if (opening === null) return null;
  if (opening.kind === "read") return { kind: "read", access: "view", published: opening.published };
  if (opening.kind !== "edit") return opening;
  if (answer !== undefined && answer.ok) return { kind: "read", access: "view", published: answer.value };
  return { kind: "failed", code: "no_current_revision" };
};

function OpenedCanvas({
  artifactId,
  route,
  panel,
}: {
  artifactId: string;
  route: CanvasRoute;
  panel: ArtifactPanelController;
}) {
  const navigate = useNavigate();
  const embed = route.embed === "1";
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const detailValue = useLastGood(detail.data?.ok ? detail.data.value : null);
  const kind = detailValue === null ? null : (detailValue.kind ?? "");
  const handoff = kind === null ? null : sceneHandoffOf("canvas", kind, artifactId);
  useEffect(() => {
    if (handoff === null) return;
    void navigate({
      to: "/deck/$artifactId",
      params: { artifactId },
      search: {
        frame: route.frame ?? undefined,
        revision: route.revision ?? undefined,
        compare: route.compare ?? undefined,
        ...(embed ? { embed: "1" as const } : {}),
      },
      replace: true,
      resetScroll: false,
    });
  }, [artifactId, embed, handoff, navigate, route.compare, route.frame, route.revision]);
  const decided = useRef<CanvasOpening | null>(null);
  const editorDecided = decided.current?.kind === "edit";
  const pinned = route.revision !== null;
  const published = useQuery({
    queryKey: queryKeys.artifact.published(artifactId, route.revision),
    queryFn: () => getPublishedScene(artifactId, route.revision),
    refetchOnReconnect: !editorDecided,
    refetchOnWindowFocus: !editorDecided,
    refetchInterval: route.revision === null && !editorDecided ? SCENE_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
  const retryPublished = useCallback(() => {
    void published.refetch();
  }, [published]);
  const lastPublished = useLastGood(published.data?.ok ? published.data.value : null);
  const pinnedAnswer: PublishedAnswer | undefined =
    published.data === undefined
      ? undefined
      : !published.data.ok && accessFailureKeepsOpenView(published.data.code) && lastPublished !== null
        ? { ok: true, value: lastPublished }
        : published.data;
  const opening = published.data === undefined ? decided.current : nextCanvasOpening(decided.current, published.data);
  if (decidedOpening(opening)) decided.current = opening;
  const shownOpening = embed ? embeddedOpening(opening, published.data) : opening;
  const detailTitle = detailValue?.title ?? "Design";
  const detailRole: ArtifactAccess = embed || detailValue === null ? "reader" : artifactRoleOf(detailValue);
  if (detailValue === null || (!pinned && shownOpening === null) || pinnedAnswer === undefined)
    return <CanvasLoading artifactId={artifactId} title={detailTitle} role={detailRole} embed={embed} />;
  if (handoff !== null) return <CanvasNotice text="Opening deck…" busy />;
  if (pinned) {
    if (!pinnedAnswer.ok) {
      if (pinnedAnswer.code === "wrong_kind")
        return <CanvasNotice text="This artifact is not a canvas, so it has no canvas editor." />;
      return <AccessFailureScreen code={pinnedAnswer.code} version onRetry={retryPublished} />;
    }
    return (
      <PublishedCanvas
        key={`${artifactId}:${route.revision}`}
        artifactId={artifactId}
        published={pinnedAnswer.value}
        publishedAt={published.dataUpdatedAt}
        refreshPublished={retryPublished}
        access="view"
        route={route}
        panel={panel}
      />
    );
  }
  if (shownOpening === null)
    return <CanvasLoading artifactId={artifactId} title={detailTitle} role={detailRole} embed={embed} />;
  if (shownOpening.kind === "edit")
    return (
      <DraftCanvas
        key={artifactId}
        artifactId={artifactId}
        title={detailTitle}
        role={detailRole}
        route={route}
        panel={panel}
      />
    );
  if (shownOpening.kind === "read")
    return (
      <PublishedCanvas
        key={artifactId}
        artifactId={artifactId}
        published={shownOpening.published}
        publishedAt={published.dataUpdatedAt}
        refreshPublished={retryPublished}
        access={shownOpening.access}
        route={route}
        panel={panel}
        embed={embed}
      />
    );
  if (shownOpening.kind === "missing") return <AccessFailureScreen code="not_found" onRetry={retryPublished} />;
  if (shownOpening.kind === "wrong_kind")
    return <CanvasNotice text="This artifact is not a canvas, so it has no canvas editor." />;
  if (shownOpening.kind === "failed") return <AccessFailureScreen code={shownOpening.code} onRetry={retryPublished} />;
  return <AccessFailureScreen code="http_500" onRetry={retryPublished} />;
}

function DraftCanvas({
  artifactId,
  title,
  role,
  route,
  panel,
}: {
  artifactId: string;
  title: string;
  role: ArtifactAccess;
  route: CanvasRoute;
  panel: ArtifactPanelController;
}) {
  const scene = useQuery({
    queryKey: queryKeys.artifact.scene(artifactId),
    queryFn: () => getScene(artifactId),
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
    refetchInterval: SCENE_POLL_MS,
    refetchIntervalInBackground: false,
  });
  const [opened, setOpened] = useState<SceneDraft | null>(() => retainedDraftOf(artifactId));
  const loaded = scene.data?.ok === true ? scene.data.value : null;
  const openedDraft = opened ?? loaded;
  if (opened === null && loaded !== null) setOpened(loaded);
  const answer = useMemo<SceneRefetchAnswer>(() => {
    if (scene.data === undefined) return { kind: "pending" };
    return scene.data.ok ? { kind: "scene", draft: scene.data.value } : { kind: "failed", code: scene.data.code };
  }, [scene.data]);
  const retryRemote = useCallback(() => {
    void scene.refetch();
  }, [scene]);
  if (openedDraft !== null) {
    return (
      <TooltipProvider>
        <div className="min-w-0 flex-1">
          <EditingCanvas
            key={artifactId}
            access="edit"
            initial={openedDraft}
            answer={answer}
            retryRemote={retryRemote}
            route={route}
            panel={panel}
          />
        </div>
      </TooltipProvider>
    );
  }
  const failed = scene.data !== undefined && !scene.data.ok ? scene.data : null;
  if (failed === null) return <CanvasLoading artifactId={artifactId} title={title} role={role} />;
  if (failed.code === "wrong_kind")
    return <CanvasNotice text="This artifact is not a canvas, so it has no canvas editor." />;
  if (failed.code === "forbidden") return <CanvasNotice text="Read-only: this canvas is not available for editing." />;
  return <AccessFailureScreen code={failed.code} onRetry={retryRemote} />;
}

function PublishedCanvas({
  artifactId,
  published,
  publishedAt,
  refreshPublished,
  access,
  route,
  panel,
  embed = false,
}: {
  artifactId: string;
  published: PublishedScene;
  publishedAt: number;
  refreshPublished: () => void;
  access: "comment" | "view";
  route: CanvasRoute;
  panel: ArtifactPanelController;
  embed?: boolean;
}) {
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const detailValue = useLastGood(detail.data?.ok ? detail.data.value : null);
  const documentTitle = detailValue?.title ?? "Untitled design";
  const capabilities = embed ? { share: false, delete: false } : (detailValue?.capabilities ?? null);
  return (
    <ReadingCanvas
      artifactId={artifactId}
      scene={published.scene}
      publishedAt={publishedAt}
      refreshPublished={refreshPublished}
      documentTitle={documentTitle}
      revisionNumber={published.revisionNumber}
      revisionId={published.revisionId}
      capabilities={capabilities}
      access={embed ? "view" : access}
      route={route}
      panel={panel}
    />
  );
}

export function CanvasLoading({
  artifactId,
  title,
  role,
  embed = false,
}: {
  artifactId: string;
  title: string;
  role: ArtifactAccess;
  embed?: boolean;
}) {
  const base = artifactControlsOf({
    access: embed ? "reader" : role,
    artifact: "canvas",
    entry: "app",
    phase: "loading",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  const controls = {
    ...base,
    comments: narrowEnabled(base.comments, true, CANVAS_STILL_LOADING_REASON),
    history: narrowEnabled(base.history, true, CANVAS_STILL_LOADING_REASON),
    share: narrowEnabled(base.share, true, CANVAS_STILL_LOADING_REASON),
  };
  const status = designStatus({
    role,
    loading: true,
    withdrawn: false,
    unsavedEdits: false,
    conflict: false,
    artboardConflict: false,
    failure: null,
    artboardFailure: null,
    offline: false,
    offlineRetry: true,
    liveEditingOff: null,
    saving: false,
    oldVersion: null,
    agent: null,
    decide: false,
    paused: false,
    publishFailed: false,
    publishPending: false,
  });
  const items = canvasBarItems({
    controls,
    tool: "select",
    frame: null,
    canUndo: false,
    canRedo: false,
    picking: false,
    composing: false,
    lock: null,
    stageReady: false,
  });
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        <ArtifactFrame
          labelledBy="editor-title"
          bar={
            <ArtifactTopBar
              artifactId={artifactId}
              kind="canvas"
              title={title}
              titleId="editor-title"
              controls={controls}
              canDelete={false}
              status={status}
              version={{ number: null, old: false, open: false, onToggle: () => {}, onReturn: () => {} }}
              comments={{ open: false, count: 0, controls: "document-comments", onToggle: () => {} }}
              onPlay={() => {}}
              onReload={() => {}}
              onRenamed={() => {}}
              embed={embed}
            />
          }
          tools={
            <CanvasBar
              controls={controls}
              tool="select"
              onTool={() => {}}
              canUndo={false}
              canRedo={false}
              undo={() => {}}
              redo={() => {}}
              add={() => {}}
              frame={null}
              stageReady={false}
            />
          }
          fewTools={canvasBarFew(items)}
        >
          <div className="canvas-stage" aria-busy="true">
            <p role="status" className="sr-only">
              Loading design…
            </p>
            <div aria-hidden="true" className="canvas-loading">
              {[0, 1, 2].map((index) => (
                <div key={index} className="canvas-loading-frame" data-loading-frame={index}>
                  <div className="canvas-loading-label" style={{ width: 70 + index * 10 }} />
                  <div className="canvas-loading-body" />
                </div>
              ))}
            </div>
          </div>
        </ArtifactFrame>
      </div>
    </TooltipProvider>
  );
}

function CanvasNotice({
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

const retainedDraftOf = (artifactId: string): SceneDraft | null => {
  const writer = retainedWriter(artifactId);
  if (writer === null) return null;
  return {
    artifactId,
    seq: writer.state.seq,
    publishedSeq: writer.state.publishedSeq,
    revisionId: writer.state.revisionId,
    scene: writer.state.scene,
  };
};
