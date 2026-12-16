import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { accessFailureKeepsOpenView } from "@artiflow/domain/artifact-access";
import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import { AccessFailureScreen } from "@/access/access-failure-screen.tsx";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import {
  narrowPanelViewport,
  useArtifactPanel,
  type ArtifactPanelController,
} from "@/components/chrome/use-artifact-panel.ts";
import { browserCommentStorage } from "@/comment-visibility.ts";
import { TextLink } from "@/components/ui/text-link.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { designSystemSignatureOf } from "../canvas/artboard-preview.ts";
import { presentScaleOf, type PresentBox } from "../canvas/canvas-present.ts";
import { getPublishedScene, type PublishedScene } from "../canvas/scene-api.ts";
import { artifactRoleOf, getArtifactDetail } from "../editor-api.ts";
import { useLastGood } from "../query/use-last-good.ts";
import { viewStatus } from "../artifact-status.ts";
import { queryKeys } from "../query/keys.ts";
import { deckSearch } from "../route-search.ts";
import { compareActive } from "../revisions/version-compare-model.ts";
import { VersionCompare } from "../revisions/version-compare.tsx";
import { VersionHistoryPanel } from "../revisions/version-history-panel.tsx";
import { useRestoreVersion } from "../revisions/use-restore-version.ts";
import { useVersionHistory } from "../revisions/use-version-history.ts";
import { useOnline } from "../lib/use-online.ts";
import { sceneHandoffOf } from "../canvas/scene-surface.ts";
import {
  SceneCommentChrome,
  SceneCommentDock,
  SceneComments,
  SceneCommentsPanel,
  useSceneComments,
} from "../canvas/scene-comments.tsx";
import { DeckSlide } from "./DeckStage.tsx";
import { deckSlideIndex, deckSlideOf, deckStepOf } from "./deck-slides.ts";

const NO_BOX: PresentBox = { w: 0, h: 0 };

type PublishedAnswer =
  { readonly ok: true; readonly value: PublishedScene } | { readonly ok: false; readonly code: string };

export default function DeckPage({
  artifactId,
  frame,
  revision = null,
  compare = null,
}: {
  artifactId: string;
  frame: string | null;
  revision?: string | null;
  compare?: string | null;
}) {
  const commentStorage = useRef(browserCommentStorage());
  const panel = useArtifactPanel({ commentStorage: commentStorage.current });
  const published = useQuery({
    queryKey: queryKeys.artifact.published(artifactId, revision),
    queryFn: () => getPublishedScene(artifactId, revision),
  });
  const retry = useCallback(() => {
    void published.refetch();
  }, [published]);
  const lastPublished = useLastGood(published.data?.ok ? published.data.value : null);
  if (published.data === undefined) return <DeckNotice text="Loading deck…" busy />;
  const answer: PublishedAnswer =
    !published.data.ok && accessFailureKeepsOpenView(published.data.code) && lastPublished !== null
      ? { ok: true, value: lastPublished }
      : published.data;
  return (
    <OpenedDeck
      artifactId={artifactId}
      frame={frame}
      revision={revision}
      compare={compare}
      answer={answer}
      retry={retry}
      panel={panel}
    />
  );
}

function OpenedDeck({
  artifactId,
  frame,
  revision,
  compare,
  answer,
  retry,
  panel,
}: {
  artifactId: string;
  frame: string | null;
  revision: string | null;
  compare: string | null;
  answer: PublishedAnswer;
  retry: () => void;
  panel: ArtifactPanelController;
}) {
  if (!answer.ok) {
    if (answer.code === "wrong_kind")
      return <DeckNotice text="This artifact is not a deck, so it has no deck presentation." />;
    if (answer.code === "no_current_revision") return <DeckNotice text="This deck has not been published yet." />;
    return <AccessFailureScreen code={answer.code} version={revision !== null} onRetry={retry} />;
  }
  return (
    <DeckPresentation
      artifactId={artifactId}
      frame={frame}
      revision={revision}
      compare={compare}
      published={answer.value}
      panel={panel}
    />
  );
}

function DeckPresentation({
  artifactId,
  frame,
  revision,
  compare,
  published,
  panel,
}: {
  artifactId: string;
  frame: string | null;
  revision: string | null;
  compare: string | null;
  published: PublishedScene;
  panel: ArtifactPanelController;
}) {
  const navigate = useNavigate();
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const detailValue = useLastGood(detail.data?.ok ? detail.data.value : null);
  const kind = detailValue === null ? null : (detailValue.kind ?? "");
  const handoff = kind === null ? null : sceneHandoffOf("deck", kind, artifactId);
  useEffect(() => {
    if (handoff === null) return;
    void navigate({
      to: "/canvas/$artifactId",
      params: { artifactId },
      search: { frame: frame ?? undefined, revision: revision ?? undefined, compare: compare ?? undefined },
      replace: true,
      resetScroll: false,
    });
  }, [artifactId, compare, frame, handoff, navigate, revision]);
  const scene = published.scene;
  const slides = scene.frames;
  const slide = deckSlideOf(slides, frame);
  const index = deckSlideIndex(slides, frame);
  const capabilities = detailValue?.capabilities ?? null;
  const canDelete = capabilities?.delete === true;
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const browserOnline = useOnline();
  const title = titleOverride ?? detailValue?.title ?? "Untitled deck";
  const systemSignature = useMemo(() => designSystemSignatureOf(scene.system), [scene.system]);
  const stage = useRef<HTMLDivElement | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [box, setBox] = useState<PresentBox>(NO_BOX);
  const [presented, setPresented] = useState(false);
  const comparing = compareActive(revision, compare);
  const show = useCallback(
    (next: string | null, nextRevision: string | null = revision, nextCompare: string | null = compare) => {
      void navigate({
        to: "/deck/$artifactId",
        params: { artifactId },
        search: deckSearch({
          frame: next,
          revision: nextRevision,
          compare: nextRevision === null ? null : nextCompare,
        }),
        replace: true,
        resetScroll: false,
      });
    },
    [artifactId, compare, navigate, revision],
  );
  const history = useVersionHistory(artifactId);
  const currentVersionId = history.versions[0]?.id ?? null;
  const restoreVersion = useRestoreVersion({
    artifactId,
    currentId: currentVersionId,
    onRestored: () => show(frame, null),
  });
  useDismissLayer(revision !== null, () => show(frame, null), DISMISS_LEVEL.oldVersion);
  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const measure = () => setBox({ w: element.clientWidth, h: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [slide?.id, detailValue === null, compare]);
  useEffect(() => {
    const sync = () => setPresented(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const exitPresent = useCallback(() => {
    if (document.fullscreenElement !== null) {
      void document.exitFullscreen();
      return;
    }
    setPresented(false);
  }, []);
  useDismissLayer(presented && document.fullscreenElement !== stage.current, exitPresent, DISMISS_LEVEL.dialog);
  const step = useCallback(
    (delta: 1 | -1) => {
      const next = deckStepOf(slides, frame, delta);
      if (next !== null) show(next);
    },
    [frame, show, slides],
  );
  useEffect(() => {
    if (comparing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (delta === 0) return;
      event.preventDefault();
      step(delta);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [comparing, step]);
  const enterPresent = () => {
    const node = stage.current;
    if (node !== null && typeof node.requestFullscreen === "function") {
      void node.requestFullscreen().catch(() => setPresented(true));
      return;
    }
    setPresented(true);
  };
  const total = slides.length;
  const scale = slide === null ? 1 : presentScaleOf(box, slide);
  const role =
    detailValue !== null
      ? artifactRoleOf(detailValue)
      : artifactRoleOf({ id: artifactId, revision: null, capabilities, canEdit: false });
  const controls = artifactControlsOf({
    access: role,
    artifact: "deck",
    entry: "app",
    phase:
      compare !== null && revision !== null
        ? "compare"
        : revision !== null
          ? "old-version"
          : total === 0
            ? "empty"
            : "ready",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  const sceneComments = useSceneComments({
    artifactId,
    revisionId: published.revisionId,
    scene,
    kind: "deck",
    layoutKey: `${scale}:${slide?.id ?? ""}`,
    panel,
    showResolved,
    onShowResolvedChange: setShowResolved,
    canCreate: controls.comment.kind === "enabled",
    stageRef: stage,
  });
  if (detailValue === null) return <DeckNotice text="Loading deck…" busy />;
  if (handoff !== null) return <DeckNotice text="Opening canvas…" busy />;
  const status = viewStatus({
    role,
    loading: false,
    offline: !browserOnline,
    offlineRetry: false,
    liveEditingOff: null,
    newerText: null,
    oldVersion: revision !== null ? published.revisionNumber : null,
    agent: null,
  });
  const compareTarget = comparing ? { revisionId: revision!, compareId: compare! } : null;
  const panelNode =
    panel.panel === "comments" ? (
      <SceneCommentsPanel />
    ) : panel.panel === "history" ? (
      <VersionHistoryPanel
        versions={history.versions}
        status={history.status}
        currentId={currentVersionId}
        viewingId={revision}
        controls={controls}
        notice={restoreVersion.notice}
        restoringId={restoreVersion.restoringId}
        comparing={comparing}
        onView={(id) => {
          show(frame, id, null);
          if (narrowPanelViewport()) panel.close();
        }}
        onCompare={(id) => {
          if (currentVersionId === null) return;
          void navigate({
            to: "/deck/$artifactId",
            params: { artifactId },
            search: deckSearch({ frame, revision: id, compare: currentVersionId }),
            resetScroll: false,
          });
          if (narrowPanelViewport()) panel.close();
        }}
        onRestore={(version) => void restoreVersion.restore(version)}
        onRetry={history.refresh}
        onClose={() => panel.close()}
      />
    ) : null;
  return (
    <SceneComments value={sceneComments}>
      <TooltipProvider>
        <ArtifactFrame
          labelledBy="deck-title"
          panel={panelNode}
          bar={
            <ArtifactTopBar
              artifactId={artifactId}
              kind="deck"
              title={title}
              titleId="deck-title"
              controls={controls}
              canDelete={canDelete}
              status={status}
              statusActions={{ reload: () => window.location.reload() }}
              version={{
                number: published.revisionNumber > 0 ? published.revisionNumber : null,
                old: revision !== null,
                open: panel.panel === "history",
                onToggle: () => panel.toggle("history"),
                onReturn: () => show(frame, null),
              }}
              comments={{
                open: panel.panel === "comments",
                count: sceneComments.commentCount,
                controls: "document-comments",
                onToggle: sceneComments.toggleComments,
              }}
              onPlay={enterPresent}
              onReload={() => window.location.reload()}
              onRenamed={setTitleOverride}
            />
          }
        >
          {compareTarget !== null ? (
            <VersionCompare
              artifactId={artifactId}
              kind="deck"
              revisionId={compareTarget.revisionId}
              compareId={compareTarget.compareId}
              frame={frame ?? slide?.id ?? null}
              onExit={() => show(frame, null)}
            />
          ) : (
            <div className="flex h-full min-h-0 flex-col">
              <div ref={stage} className={presented ? "deck-stage deck-stage-presented" : "deck-stage"}>
                {slide === null ? (
                  <p className="deck-empty" role="status">
                    This deck has no slides yet.
                  </p>
                ) : (
                  <div
                    className="deck-fit"
                    style={{ width: slide.w, height: slide.h, transform: `translate(-50%, -50%) scale(${scale})` }}
                  >
                    <DeckSlide
                      scene={scene}
                      frame={slide}
                      designId={artifactId}
                      systemSignature={systemSignature}
                      publishedRevision={revision}
                    />
                  </div>
                )}
                {total === 0 ? null : (
                  <div className="canvas-present-actions">
                    <button
                      type="button"
                      className="canvas-present-button"
                      disabled={index <= 0}
                      onClick={() => step(-1)}
                    >
                      Previous
                    </button>
                    <p className="deck-counter" aria-live="polite">
                      {index + 1} / {total}
                    </p>
                    <button
                      type="button"
                      className="canvas-present-button"
                      disabled={index < 0 || index >= total - 1}
                      onClick={() => step(1)}
                    >
                      Next
                    </button>
                    {presented ? (
                      <button type="button" className="canvas-present-button canvas-present-exit" onClick={exitPresent}>
                        Exit presentation
                      </button>
                    ) : null}
                  </div>
                )}
                <SceneCommentChrome />
              </div>
            </div>
          )}
        </ArtifactFrame>
        {compareTarget === null ? <SceneCommentDock /> : null}
      </TooltipProvider>
    </SceneComments>
  );
}

function DeckNotice({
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
