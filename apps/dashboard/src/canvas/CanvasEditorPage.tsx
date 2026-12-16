import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { TextLink } from "@/components/ui/text-link.tsx";
import { useArtifactPanel, type ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";
import { browserCommentStorage } from "@/comment-visibility.ts";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { getArtifactDetail } from "../editor-api.ts";
import { sceneHandoffOf } from "./scene-surface.ts";
import { queryKeys } from "../query/keys.ts";
import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";

import type { CanvasRoute } from "../route-search.ts";
import { EditingCanvas } from "./canvas-editing.tsx";
import { nextCanvasOpening, type CanvasOpening } from "./canvas-opening.ts";
import { ReadingCanvas } from "./canvas-reading.tsx";
import { retainedWriter } from "./canvas-retention.ts";
import { getPublishedScene, getScene, type PublishedScene, type SceneDraft } from "./scene-api.ts";
import type { SceneRefetchAnswer } from "./scene-reconcile.ts";

export { ReadingCanvas } from "./canvas-reading.tsx";

const EMPTY_ROUTE: CanvasRoute = {
  view: "canvas",
  frame: null,
  page: null,
  width: DEFAULT_ARTBOARD_VIEWPORT,
  revision: null,
  compare: null,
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
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const kind = detail.data?.ok ? (detail.data.value.kind ?? "") : null;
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
      },
      replace: true,
      resetScroll: false,
    });
  }, [artifactId, handoff, navigate, route.compare, route.frame, route.revision]);
  const decided = useRef<CanvasOpening | null>(null);
  const editorDecided = decided.current?.kind === "edit";
  const pinned = route.revision !== null;
  const published = useQuery({
    queryKey: queryKeys.artifact.published(artifactId, route.revision),
    queryFn: () => getPublishedScene(artifactId, route.revision),
    refetchOnReconnect: !editorDecided,
    refetchOnWindowFocus: !editorDecided,
  });
  const retryPublished = useCallback(() => {
    void published.refetch();
  }, [published]);
  const opening = published.data === undefined ? decided.current : nextCanvasOpening(decided.current, published.data);
  if (decidedOpening(opening)) decided.current = opening;
  if (detail.data === undefined || (!pinned && opening === null) || published.data === undefined)
    return <CanvasNotice text="Loading canvas…" busy />;
  if (handoff !== null) return <CanvasNotice text="Opening deck…" busy />;
  if (pinned) {
    if (!published.data.ok) {
      if (published.data.code === "wrong_kind")
        return <CanvasNotice text="This artifact is not a canvas, so it has no canvas editor." />;
      if (!detail.data.ok && (detail.data.code === "not_found" || detail.data.code === "forbidden"))
        return <CanvasNotice text="This canvas does not exist or is not shared with you." />;
      if (published.data.code === "not_found")
        return <CanvasNotice text="This revision does not exist." href={`/canvas/${encodeURIComponent(artifactId)}`} />;
      return <CanvasNotice text="Could not load this canvas." retry={retryPublished} />;
    }
    return (
      <PublishedCanvas
        key={`${artifactId}:${route.revision}`}
        artifactId={artifactId}
        published={published.data.value}
        publishedAt={published.dataUpdatedAt}
        refreshPublished={retryPublished}
        access="view"
        route={route}
        panel={panel}
      />
    );
  }
  if (opening === null) return <CanvasNotice text="Loading canvas…" busy />;
  if (opening.kind === "edit")
    return <DraftCanvas key={artifactId} artifactId={artifactId} route={route} panel={panel} />;
  if (opening.kind === "read")
    return (
      <PublishedCanvas
        key={artifactId}
        artifactId={artifactId}
        published={opening.published}
        publishedAt={published.dataUpdatedAt}
        refreshPublished={retryPublished}
        access={opening.access}
        route={route}
        panel={panel}
      />
    );
  if (opening.kind === "missing") return <CanvasNotice text="This canvas does not exist or is not shared with you." />;
  if (opening.kind === "wrong_kind")
    return <CanvasNotice text="This artifact is not a canvas, so it has no canvas editor." />;
  return <CanvasNotice text="Could not load this canvas." retry={retryPublished} />;
}

function DraftCanvas({
  artifactId,
  route,
  panel,
}: {
  artifactId: string;
  route: CanvasRoute;
  panel: ArtifactPanelController;
}) {
  const scene = useQuery({
    queryKey: queryKeys.artifact.scene(artifactId),
    queryFn: () => getScene(artifactId),
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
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
  const error =
    failed === null
      ? ""
      : failed.code === "wrong_kind"
        ? "This artifact is not a canvas, so it has no canvas editor."
        : failed.code === "forbidden"
          ? "Read-only: this canvas is not available for editing."
          : "Could not load this canvas.";
  return (
    <CanvasNotice
      text={error || "Loading canvas…"}
      busy={failed === null}
      {...(error === "" ? {} : { retry: retryRemote })}
    />
  );
}

function PublishedCanvas({
  artifactId,
  published,
  publishedAt,
  refreshPublished,
  access,
  route,
  panel,
}: {
  artifactId: string;
  published: PublishedScene;
  publishedAt: number;
  refreshPublished: () => void;
  access: "comment" | "view";
  route: CanvasRoute;
  panel: ArtifactPanelController;
}) {
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const documentTitle = (detail.data?.ok ? detail.data.value.title : null) ?? "Untitled design";
  const capabilities = detail.data?.ok === true ? (detail.data.value.capabilities ?? null) : null;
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
      access={access}
      route={route}
      panel={panel}
    />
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
