import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import { useArtifactPanel } from "@/components/chrome/use-artifact-panel.ts";
import { browserCommentStorage } from "@/comment-visibility.ts";
import { TextLink } from "@/components/ui/text-link.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { designSystemSignatureOf } from "../canvas/artboard-preview.ts";
import { presentScaleOf, type PresentBox } from "../canvas/canvas-present.ts";
import { getPublishedScene, type PublishedScene } from "../canvas/scene-api.ts";
import { artifactRoleOf, getArtifactDetail } from "../editor-api.ts";
import { viewStatus } from "../artifact-status.ts";
import { queryKeys } from "../query/keys.ts";
import { deckSearch } from "../route-search.ts";
import { RevisionChrome } from "../revisions/RevisionChrome.tsx";
import { UNKNOWN_REVISION_NOTICE } from "../revisions/revision-access.ts";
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
}: {
  artifactId: string;
  frame: string | null;
  revision?: string | null;
}) {
  const published = useQuery({
    queryKey: queryKeys.artifact.published(artifactId, revision),
    queryFn: () => getPublishedScene(artifactId, revision),
  });
  const retry = useCallback(() => {
    void published.refetch();
  }, [published]);
  if (published.data === undefined) return <DeckNotice text="Loading deck…" busy />;
  return <OpenedDeck artifactId={artifactId} frame={frame} revision={revision} answer={published.data} retry={retry} />;
}

function OpenedDeck({
  artifactId,
  frame,
  revision,
  answer,
  retry,
}: {
  artifactId: string;
  frame: string | null;
  revision: string | null;
  answer: PublishedAnswer;
  retry: () => void;
}) {
  if (!answer.ok) {
    if (revision !== null && answer.code === "not_found")
      return <DeckNotice text={UNKNOWN_REVISION_NOTICE} href={`/deck/${encodeURIComponent(artifactId)}`} />;
    if (answer.code === "not_found" || answer.code === "forbidden")
      return <DeckNotice text="This deck does not exist or is not shared with you." />;
    if (answer.code === "wrong_kind")
      return <DeckNotice text="This artifact is not a deck, so it has no deck presentation." />;
    if (answer.code === "no_current_revision") return <DeckNotice text="This deck has not been published yet." />;
    return <DeckNotice text="Could not load this deck." retry={retry} />;
  }
  return <DeckPresentation artifactId={artifactId} frame={frame} revision={revision} published={answer.value} />;
}

function DeckPresentation({
  artifactId,
  frame,
  revision,
  published,
}: {
  artifactId: string;
  frame: string | null;
  revision: string | null;
  published: PublishedScene;
}) {
  const navigate = useNavigate();
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const kind = detail.data?.ok ? (detail.data.value.kind ?? "") : null;
  const handoff = kind === null ? null : sceneHandoffOf("deck", kind, artifactId);
  useEffect(() => {
    if (handoff === null) return;
    void navigate({
      to: "/canvas/$artifactId",
      params: { artifactId },
      search: deckSearch({ frame, revision }),
      replace: true,
      resetScroll: false,
    });
  }, [artifactId, frame, handoff, navigate, revision]);
  const scene = published.scene;
  const slides = scene.frames;
  const slide = deckSlideOf(slides, frame);
  const index = deckSlideIndex(slides, frame);
  const capabilities = detail.data?.ok ? detail.data.value.capabilities : null;
  const canDelete = capabilities?.delete === true;
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const browserOnline = useOnline();
  const title = titleOverride ?? (detail.data?.ok ? detail.data.value.title : null) ?? "Untitled deck";
  const systemSignature = useMemo(() => designSystemSignatureOf(scene.system), [scene.system]);
  const stage = useRef<HTMLDivElement | null>(null);
  const commentStorage = useRef(browserCommentStorage());
  const panel = useArtifactPanel({ commentStorage: commentStorage.current });
  const [showResolved, setShowResolved] = useState(false);
  const [box, setBox] = useState<PresentBox>(NO_BOX);
  const [presented, setPresented] = useState(false);
  const show = useCallback(
    (next: string | null, nextRevision: string | null = revision) => {
      void navigate({
        to: "/deck/$artifactId",
        params: { artifactId },
        search: deckSearch({ frame: next, revision: nextRevision }),
        replace: true,
        resetScroll: false,
      });
    },
    [artifactId, navigate, revision],
  );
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
  }, [slide?.id, detail.data === undefined]);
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
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (delta === 0) return;
      event.preventDefault();
      step(delta);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);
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
  const role = detail.data?.ok
    ? artifactRoleOf(detail.data.value)
    : artifactRoleOf({ id: artifactId, revision: null, capabilities, canEdit: false });
  const controls = artifactControlsOf({
    access: role,
    artifact: "deck",
    entry: "app",
    phase: revision !== null ? "old-version" : total === 0 ? "empty" : "ready",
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
  if (detail.data === undefined) return <DeckNotice text="Loading deck…" busy />;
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
  const panelNode = panel.panel === "comments" ? <SceneCommentsPanel /> : null;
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
                open: panel.panel === "history" || revision !== null,
                onToggle: () => {
                  if (revision !== null) return;
                  panel.toggle("history");
                },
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
          <div className="flex h-full min-h-0 flex-col">
            {revision !== null || panel.panel === "history" ? (
              <RevisionChrome
                artifactId={artifactId}
                pinnedId={revision}
                currentHref={deckCurrentHref(artifactId, frame)}
                onOpen={(next) => show(frame, next)}
              />
            ) : null}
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
        </ArtifactFrame>
        <SceneCommentDock />
      </TooltipProvider>
    </SceneComments>
  );
}

function deckCurrentHref(artifactId: string, frame: string | null): string {
  const search = deckSearch({ frame, revision: null });
  const query = new URLSearchParams();
  if (search.frame !== undefined) query.set("frame", search.frame);
  const path = `/deck/${encodeURIComponent(artifactId)}`;
  const suffix = query.toString();
  return suffix === "" ? path : `${path}?${suffix}`;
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
