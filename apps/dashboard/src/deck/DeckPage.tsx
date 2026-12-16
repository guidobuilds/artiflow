import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { accessFailureKeepsOpenView } from "@artiflow/domain/artifact-access";
import { artifactControlsOf, type ArtifactPhase } from "@artiflow/domain/artifact-controls";
import { AccessFailureScreen } from "@/access/access-failure-screen.tsx";
import { ArtifactEmpty } from "@/components/chrome/artifact-empty.tsx";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import { StagePill } from "@/components/chrome/stage-pill.tsx";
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
import { getPublishedScene, type PublishedScene } from "../canvas/scene-api.ts";
import { sceneHandoffOf } from "../canvas/scene-surface.ts";
import {
  SceneCommentChrome,
  SceneCommentDock,
  SceneComments,
  SceneCommentsPanel,
  toggleSceneCommenting,
  useSceneComments,
} from "../canvas/scene-comments.tsx";
import { artifactRoleOf, getArtifactDetail } from "../editor-api.ts";
import type { DetailWire } from "../lib/editor-freshness.ts";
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
import { DeckSlide } from "./DeckStage.tsx";
import { deckSlideIndex, deckSlideOf, deckStepOf } from "./deck-slides.ts";
import { DeckBar, DeckPresentBar, DeckSlidesDock, DeckZoomBar } from "./deck-bar.tsx";
import { DECK_EMPTY_TITLE, deckCommentControl, deckEmptyText, deckSlideControls } from "./deck-bar-items.ts";
import { deckKeyAction } from "./deck-keys.ts";
import {
  DECK_LOADING_SLIDE,
  DECK_ZOOM_DEFAULT,
  DECK_ZOOM_MAX,
  DECK_ZOOM_MIN,
  deckStageLayout,
  nextDeckZoom,
  roundDisplay,
} from "./deck-fit.ts";

type PublishedAnswer =
  { readonly ok: true; readonly value: PublishedScene } | { readonly ok: false; readonly code: string };

type DeckStageBounds = { readonly w: number; readonly h: number; readonly frameW: number };

const NO_STAGE: DeckStageBounds = { w: 0, h: 0, frameW: 0 };

const fullscreenElement = (): Element | null => (typeof document === "undefined" ? null : document.fullscreenElement);

function useDeckStageBounds() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [bounds, setBounds] = useState<DeckStageBounds>(NO_STAGE);
  const setStage = useCallback((next: HTMLDivElement | null) => {
    stageRef.current = next;
    setNode(next);
  }, []);
  useLayoutEffect(() => {
    if (node === null) {
      setBounds(NO_STAGE);
      return;
    }
    const frameNode = node.closest<HTMLElement>("[data-artifact-frame]");
    const measure = () => {
      const w = node.clientWidth;
      const h = node.clientHeight;
      const frameW = frameNode?.clientWidth ?? (typeof window === "undefined" ? 0 : window.innerWidth);
      setBounds((previous) =>
        previous.w === w && previous.h === h && previous.frameW === frameW ? previous : { w, h, frameW },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (frameNode !== null) observer.observe(frameNode);
    return () => observer.disconnect();
  }, [node]);
  return { stageRef, setStage, bounds };
}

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
  const navigate = useNavigate();
  const commentStorage = useRef(browserCommentStorage());
  const panel = useArtifactPanel({ commentStorage: commentStorage.current });
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const published = useQuery({
    queryKey: queryKeys.artifact.published(artifactId, revision),
    queryFn: () => getPublishedScene(artifactId, revision),
  });
  const retry = useCallback(() => {
    void published.refetch();
  }, [published]);
  const retryAll = useCallback(() => {
    void published.refetch();
    void detail.refetch();
  }, [detail, published]);
  const lastPublished = useLastGood(published.data?.ok ? published.data.value : null);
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
  const answer: PublishedAnswer | undefined =
    published.data === undefined
      ? undefined
      : !published.data.ok && accessFailureKeepsOpenView(published.data.code) && lastPublished !== null
        ? { ok: true, value: lastPublished }
        : published.data;
  if (answer !== undefined && !answer.ok) {
    if (answer.code === "wrong_kind")
      return <DeckNotice text="This artifact is not a deck, so it has no deck presentation." />;
    if (answer.code === "no_current_revision") return <DeckNotice text="This deck has not been published yet." />;
    return <AccessFailureScreen code={answer.code} version={revision !== null} onRetry={retry} />;
  }
  if (handoff !== null) return <DeckNotice text="Opening canvas…" busy />;
  if (detailValue === null && detail.data !== undefined && !detail.data.ok) {
    return <AccessFailureScreen code={detail.data.code} version={revision !== null} onRetry={retryAll} />;
  }
  if (answer === undefined || detailValue === null) {
    return <DeckLoadingView artifactId={artifactId} detailValue={detailValue} revision={revision} />;
  }
  return (
    <DeckPresentation
      artifactId={artifactId}
      frame={frame}
      revision={revision}
      compare={compare}
      published={answer.value}
      detailValue={detailValue}
      panel={panel}
    />
  );
}

export function DeckLoadingView({
  artifactId,
  detailValue,
  revision,
}: {
  artifactId: string;
  detailValue: DetailWire | null;
  revision: string | null;
}) {
  const browserOnline = useOnline();
  const { setStage, bounds } = useDeckStageBounds();
  const role = detailValue === null ? "reader" : artifactRoleOf(detailValue);
  const capabilities = detailValue?.capabilities ?? null;
  const controls = artifactControlsOf({
    access: role,
    artifact: "deck",
    entry: "app",
    phase: "loading",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });
  const status = viewStatus({
    role,
    loading: true,
    offline: !browserOnline,
    offlineRetry: false,
    liveEditingOff: null,
    newerText: null,
    oldVersion: null,
    agent: null,
  });
  const layout = deckStageLayout({
    stage: { w: bounds.w, h: bounds.h },
    slide: DECK_LOADING_SLIDE,
    frameWidth: bounds.frameW,
    zoom: DECK_ZOOM_DEFAULT,
  });
  return (
    <TooltipProvider>
      <ArtifactFrame
        labelledBy="deck-title"
        fewTools
        bar={
          <ArtifactTopBar
            artifactId={artifactId}
            kind="deck"
            title="Deck"
            titleId="deck-title"
            controls={controls}
            canDelete={capabilities?.delete === true}
            status={status}
            statusActions={{ reload: () => window.location.reload() }}
            version={{
              number: null,
              old: revision !== null,
              open: false,
              onToggle: () => {},
              onReturn: () => {},
            }}
            comments={{ open: false, count: 0, controls: "document-comments", onToggle: () => {} }}
            onPlay={() => {}}
            onReload={() => window.location.reload()}
            onRenamed={() => {}}
          />
        }
        tools={<DeckBar controls={controls} index={-1} total={0} onStep={() => {}} />}
      >
        <div ref={setStage} className="deck-stage" aria-busy="true">
          <p role="status" className="sr-only">
            Loading deck…
          </p>
          {layout === null ? null : (
            <div className="deck-scroll">
              <div
                className="deck-canvas"
                style={{ width: roundDisplay(layout.canvasW), height: roundDisplay(layout.canvasH) }}
              >
                <div
                  className="deck-frame deck-frame-loading"
                  style={{
                    left: roundDisplay(layout.centerX),
                    top: roundDisplay(layout.centerY),
                    width: roundDisplay(layout.frameW),
                    height: roundDisplay(layout.frameH),
                    transform: "translate(-50%, -50%)",
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </ArtifactFrame>
    </TooltipProvider>
  );
}

function DeckPresentation({
  artifactId,
  frame,
  revision,
  compare,
  published,
  detailValue,
  panel,
}: {
  artifactId: string;
  frame: string | null;
  revision: string | null;
  compare: string | null;
  published: PublishedScene;
  detailValue: DetailWire;
  panel: ArtifactPanelController;
}) {
  const navigate = useNavigate();
  const browserOnline = useOnline();
  const { stageRef, setStage, bounds } = useDeckStageBounds();
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [slidesOpen, setSlidesOpen] = useState(false);
  const [zoom, setZoom] = useState(DECK_ZOOM_DEFAULT);
  const [presented, setPresented] = useState(false);
  const scene = published.scene;
  const slides = scene.frames;
  const slide = deckSlideOf(slides, frame);
  const index = deckSlideIndex(slides, frame);
  const total = slides.length;
  const comparing = compareActive(revision, compare);
  const empty = total === 0;
  const phase: ArtifactPhase = comparing ? "compare" : revision !== null ? "old-version" : empty ? "empty" : "ready";
  const canDelete = detailValue.capabilities?.delete === true;
  const title = titleOverride ?? detailValue.title ?? "Untitled deck";
  const systemSignature = useMemo(() => designSystemSignatureOf(scene.system), [scene.system]);
  const role = artifactRoleOf(detailValue);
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
  const closeSlides = useCallback(() => setSlidesOpen(false), []);
  const restoreVersion = useRestoreVersion({
    artifactId,
    currentId: currentVersionId,
    onRestored: () => {
      closeSlides();
      show(frame, null);
    },
  });
  useEffect(() => {
    setZoom(DECK_ZOOM_DEFAULT);
    setSlidesOpen(false);
  }, [artifactId]);
  useDismissLayer(revision !== null, () => show(frame, null), DISMISS_LEVEL.oldVersion);
  const stepArg = !comparing && slide !== null && total > 0 ? { index, total } : null;
  const domainControls = artifactControlsOf({
    access: role,
    artifact: "deck",
    entry: "app",
    phase,
    playing: false,
    agentWorking: false,
    step: stepArg,
    fixedWidth: false,
  });
  const displayControls = (() => {
    let controls = domainControls;
    if (comparing) {
      controls = {
        ...controls,
        play: { kind: "absent" },
        zoom: { kind: "absent" },
      };
    } else if (total === 0 && controls.play.kind === "enabled") {
      controls = { ...controls, play: { kind: "blocked", reason: "Nothing to show yet" } };
    }
    return controls;
  })();
  const layout =
    slide === null
      ? null
      : deckStageLayout({
          stage: { w: bounds.w, h: bounds.h },
          slide: { w: slide.w, h: slide.h },
          frameWidth: bounds.frameW,
          zoom,
        });
  const layoutKey = `${slide?.id ?? ""}:${layout?.scale ?? 0}:${bounds.w}:${bounds.h}`;
  const sceneComments = useSceneComments({
    artifactId,
    revisionId: published.revisionId,
    scene,
    kind: "deck",
    layoutKey,
    panel,
    showResolved,
    onShowResolvedChange: setShowResolved,
    canCreate: domainControls.comment.kind === "enabled",
    stageRef,
  });
  const composing = sceneComments.draft !== null;
  const slideControls = deckSlideControls(displayControls, composing);
  const commentControl = deckCommentControl(
    displayControls.comment,
    sceneComments.permission.create,
    sceneComments.status === "loading",
  );
  const controls = {
    ...displayControls,
    previous: slideControls.previous,
    next: slideControls.next,
    comment: commentControl,
  };
  const commentEnabled = controls.comment.kind === "enabled";
  const previousSlide = useRef<string | null>(slide?.id ?? null);
  useEffect(() => {
    const current = slide?.id ?? null;
    if (previousSlide.current === current) return;
    previousSlide.current = current;
    if (sceneComments.selecting) sceneComments.setSelecting(false);
    if (sceneComments.openId !== null) sceneComments.closeThread();
  }, [sceneComments, slide?.id]);
  useEffect(() => {
    const sync = () => setPresented(fullscreenElement() === stageRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [stageRef]);
  const exitPresent = useCallback(() => {
    if (fullscreenElement() !== null) {
      void document.exitFullscreen();
      return;
    }
    setPresented(false);
  }, []);
  useDismissLayer(presented && fullscreenElement() !== stageRef.current, exitPresent, DISMISS_LEVEL.dialog);
  const stepSlide = useCallback(
    (delta: -1 | 1) => {
      if (comparing || composing) return;
      if (delta === -1 && controls.previous.kind !== "enabled") return;
      if (delta === 1 && controls.next.kind !== "enabled") return;
      const next = deckStepOf(slides, frame, delta);
      if (next !== null) show(next);
    },
    [comparing, composing, controls.next.kind, controls.previous.kind, frame, show, slides],
  );
  const enterPresent = useCallback(() => {
    if (comparing || slide === null || total === 0) return;
    const node = stageRef.current;
    if (node === null) return;
    setSlidesOpen(false);
    if (sceneComments.selecting) sceneComments.setSelecting(false);
    if (sceneComments.openId !== null) sceneComments.closeThread();
    if (typeof node.requestFullscreen === "function") {
      void node.requestFullscreen().catch(() => setPresented(true));
      return;
    }
    setPresented(true);
  }, [comparing, sceneComments, slide, stageRef, total]);
  const picking = sceneComments.selecting;
  const pickingNotice = picking && sceneComments.draft === null && sceneComments.openId === null;
  const zoomEnabled = !presented && !comparing && controls.zoom.kind === "enabled";
  const playEnabled = !presented && !comparing && controls.play.kind === "enabled" && bounds.w > 0 && bounds.h > 0;
  useEffect(() => {
    if (comparing) return;
    const onKey = (event: KeyboardEvent) => {
      const action = deckKeyAction(event, {
        previous: controls.previous.kind === "enabled",
        next: controls.next.kind === "enabled",
        comment: commentEnabled,
        play: playEnabled,
        zoom: zoomEnabled,
        zoomIn: zoom < DECK_ZOOM_MAX,
        zoomOut: zoom > DECK_ZOOM_MIN,
      });
      if (action === "ignore") return;
      event.preventDefault();
      if (action === "previous") stepSlide(-1);
      else if (action === "next") stepSlide(1);
      else if (action === "comment") {
        if (commentEnabled) toggleSceneCommenting(sceneComments);
      } else if (action === "play") enterPresent();
      else if (action === "zoom-in") setZoom(nextDeckZoom(zoom, 1));
      else if (action === "zoom-out") setZoom(nextDeckZoom(zoom, -1));
      else if (action === "zoom-fit") setZoom(DECK_ZOOM_DEFAULT);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    commentEnabled,
    comparing,
    controls.next.kind,
    controls.previous.kind,
    enterPresent,
    playEnabled,
    sceneComments,
    stepSlide,
    zoom,
    zoomEnabled,
  ]);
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
  const sheetCovered = panel.panel !== null && narrowPanelViewport();
  const cover = (node: ReactNode) => <div inert={sheetCovered ? true : undefined}>{node}</div>;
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
          closeSlides();
          show(frame, id, null);
          if (narrowPanelViewport()) panel.close();
        }}
        onCompare={(id) => {
          if (currentVersionId === null) return;
          closeSlides();
          void navigate({
            to: "/deck/$artifactId",
            params: { artifactId },
            search: deckSearch({ frame, revision: id, compare: currentVersionId }),
            resetScroll: false,
          });
          if (narrowPanelViewport()) panel.close();
        }}
        onRestore={(version) => {
          closeSlides();
          void restoreVersion.restore(version);
        }}
        onRetry={history.refresh}
        onClose={() => panel.close()}
      />
    ) : null;
  const tools =
    presented || comparing
      ? undefined
      : cover(<DeckBar controls={controls} index={index} total={total} onStep={stepSlide} />);
  const dockLeft =
    presented || comparing || controls.navigator.kind === "absent"
      ? undefined
      : cover(
          <DeckSlidesDock
            navigator={controls.navigator}
            frames={slides}
            activeId={slide?.id ?? null}
            open={slidesOpen}
            onOpenChange={setSlidesOpen}
            composing={composing}
            onSelect={(id) => {
              if (composing) return;
              show(id);
            }}
            onAfterSelect={() => {
              if (!composing) setSlidesOpen(false);
            }}
          />,
        );
  const dockRight =
    presented || comparing || controls.zoom.kind === "absent"
      ? undefined
      : cover(
          <DeckZoomBar
            zoom={zoom}
            control={controls.zoom}
            onlyPercentage={panel.panel !== null}
            onChange={setZoom}
            onFit={() => setZoom(DECK_ZOOM_DEFAULT)}
          />,
        );
  const notice = !presented && pickingNotice ? <StagePill label="Click where you want to comment" /> : null;
  return (
    <SceneComments value={sceneComments}>
      <TooltipProvider>
        <ArtifactFrame
          labelledBy="deck-title"
          fewTools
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
                onToggle: () => {
                  closeSlides();
                  panel.toggle("history");
                },
                onReturn: () => {
                  closeSlides();
                  show(frame, null);
                },
              }}
              comments={{
                open: panel.panel === "comments",
                count: sceneComments.commentCount,
                controls: "document-comments",
                onToggle: sceneComments.toggleComments,
              }}
              onPlay={enterPresent}
              playing={presented}
              onExit={exitPresent}
              onReload={() => window.location.reload()}
              onRenamed={setTitleOverride}
            />
          }
          tools={tools}
          dockLeft={dockLeft}
          dockRight={dockRight}
          notice={notice}
        >
          {compareTarget !== null ? (
            <VersionCompare
              artifactId={artifactId}
              kind="deck"
              revisionId={compareTarget.revisionId}
              compareId={compareTarget.compareId}
              frame={frame ?? slide?.id ?? null}
              onExit={() => {
                closeSlides();
                show(frame, null);
              }}
            />
          ) : (
            <div
              ref={setStage}
              className={presented ? "deck-stage deck-stage-presented" : "deck-stage"}
              data-empty={empty ? "true" : undefined}
            >
              {empty ? (
                <ArtifactEmpty title={DECK_EMPTY_TITLE} text={deckEmptyText(detailValue.canEdit === true)} />
              ) : (
                <>
                  <span role="status" aria-live="polite" className="sr-only">
                    {slide === null ? "" : `${index + 1} / ${total}`}
                  </span>
                  {slide !== null && layout !== null ? (
                    <div className="deck-scroll">
                      <div
                        className="deck-canvas"
                        style={{
                          width: roundDisplay(layout.canvasW),
                          height: roundDisplay(layout.canvasH),
                        }}
                      >
                        <div
                          className="deck-frame"
                          style={{
                            left: roundDisplay(layout.centerX),
                            top: roundDisplay(layout.centerY),
                            width: roundDisplay(layout.frameW),
                            height: roundDisplay(layout.frameH),
                            transform: "translate(-50%, -50%)",
                          }}
                        >
                          <div
                            className="deck-slide-scale"
                            style={{
                              width: slide.w,
                              height: slide.h,
                              transform: `scale(${layout.scale})`,
                              transformOrigin: "top left",
                            }}
                          >
                            <DeckSlide
                              scene={scene}
                              frame={slide}
                              designId={artifactId}
                              systemSignature={systemSignature}
                              publishedRevision={revision}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}
                  {presented ? (
                    <DeckPresentBar
                      controls={controls}
                      index={index}
                      total={total}
                      onStep={stepSlide}
                      onExit={exitPresent}
                    />
                  ) : null}
                  {presented && pickingNotice ? (
                    <div className="deck-present-notice">
                      <StagePill label="Click where you want to comment" />
                    </div>
                  ) : null}
                </>
              )}
              <SceneCommentChrome />
            </div>
          )}
        </ArtifactFrame>
        {compareTarget === null ? <SceneCommentDock /> : null}
      </TooltipProvider>
    </SceneComments>
  );
}

function DeckNotice({ text, busy = false }: { text: string; busy?: boolean }) {
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        <section className="p-7" aria-busy={busy}>
          <TextLink href="/library">Back to library</TextLink>
          <p role={busy ? "status" : "alert"} className="mt-6">
            {text}
          </p>
        </section>
      </div>
    </TooltipProvider>
  );
}
