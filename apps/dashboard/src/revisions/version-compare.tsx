import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import type { Scene, SceneFrame } from "@artiflow/domain/scene";

import { designSystemSignatureOf } from "@/canvas/artboard-preview.ts";
import { getPublishedScene, type PublishedScene } from "@/canvas/scene-api.ts";
import { DeckSlide } from "@/deck/DeckStage.tsx";
import { ScenePinsSuppressed } from "@/canvas/scene-comments.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";
import { ToolbarButton, Toolbar } from "@/components/ui/toolbar.tsx";
import { queryKeys } from "@/query/keys.ts";
import { UNKNOWN_REVISION_NOTICE } from "./revision-access.ts";
import type { Version } from "./revisions-api.ts";
import { useVersionHistory } from "./use-version-history.ts";
import { chooseCompareFrame, compareFrameOrder, compareStepOf } from "./version-compare-model.ts";
import { versionTimeLabel } from "./version-groups.ts";

export type CompareKind = "canvas" | "deck";

export type CompareSideState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly retry: () => void }
  | { readonly kind: "unknown" }
  | { readonly kind: "ready"; readonly scene: PublishedScene };

type CompareStageSide = Exclude<CompareSideState, { readonly kind: "unknown" }>;

export type VersionCompareStageProps = {
  artifactId: string;
  kind: CompareKind;
  revisionId: string;
  compareId: string;
  frame: string | null;
  oldSide: CompareStageSide;
  currentSide: CompareStageSide;
  versions?: readonly Version[];
  currentVersionId?: string | null;
  selectedFrame?: string | null;
  onSelectFrame?: (id: string) => void;
};

const nounOf = (kind: CompareKind): string => (kind === "deck" ? "slide" : "artboard");

function compareTitle(version: Version | undefined, scene: PublishedScene | undefined, isCurrent: boolean): string {
  const number = version?.number ?? scene?.revisionNumber;
  if (number === undefined) return "";
  if (isCurrent) return `v${number}, current`;
  if (version === undefined) return `v${number}`;
  return `v${number}, ${versionTimeLabel(version.createdAt)}`;
}

function FramePreview({
  scene,
  frame,
  artifactId,
  revisionId,
}: {
  scene: Scene;
  frame: SceneFrame;
  artifactId: string;
  revisionId: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const systemSignature = useMemo(() => designSystemSignatureOf(scene.system), [scene.system]);
  useEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    const measure = () => {
      if (box.clientWidth === 0 || box.clientHeight === 0) return;
      setScale(Math.min(box.clientWidth / frame.w, box.clientHeight / frame.h));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [frame.h, frame.w]);
  return (
    <div ref={boxRef} className="absolute inset-0 overflow-hidden">
      <div
        className="pointer-events-none absolute top-1/2 left-1/2 select-none"
        style={{
          width: frame.w,
          height: frame.h,
          transform: `translate(-50%, -50%) scale(${scale})`,
        }}
        inert
      >
        <DeckSlide
          scene={scene}
          frame={frame}
          designId={artifactId}
          systemSignature={systemSignature}
          publishedRevision={revisionId}
        />
      </div>
    </div>
  );
}

function CompareBox({
  side,
  waiting,
  kind,
  artifactId,
  revisionId,
  frameId,
  version,
}: {
  side: CompareStageSide;
  waiting: boolean;
  kind: CompareKind;
  artifactId: string;
  revisionId: string;
  frameId: string | null;
  version: Version | undefined;
}) {
  if (waiting || side.kind === "loading")
    return <div className="size-full bg-surface-2" aria-hidden="true" data-compare-skeleton="" />;
  if (side.kind === "error")
    return (
      <div className="grid size-full place-content-center justify-items-center gap-2 p-4 text-center">
        <p className="m-0 text-[14px] text-fg-muted">Could not load this version.</p>
        <Button size="sm" onClick={side.retry}>
          Retry
        </Button>
      </div>
    );
  const frame = frameId === null ? undefined : side.scene.scene.frames.find((entry) => entry.id === frameId);
  if (frame === undefined)
    return (
      <p className="m-0 grid size-full place-content-center p-4 text-center text-[14px] text-fg-muted">
        {`This ${nounOf(kind)} isn't in v${version?.number ?? side.scene.revisionNumber}`}
      </p>
    );
  return <FramePreview scene={side.scene.scene} frame={frame} artifactId={artifactId} revisionId={revisionId} />;
}

export function VersionCompareStage({
  artifactId,
  kind,
  revisionId,
  compareId,
  frame,
  oldSide,
  currentSide,
  versions = [],
  currentVersionId = null,
  selectedFrame = null,
  onSelectFrame,
}: VersionCompareStageProps) {
  const oldScene = oldSide.kind === "ready" ? oldSide.scene : undefined;
  const currentScene = currentSide.kind === "ready" ? currentSide.scene : undefined;
  const oldFrames = useMemo(() => oldScene?.scene.frames ?? [], [oldScene]);
  const currentFrames = useMemo(() => currentScene?.scene.frames ?? [], [currentScene]);
  const requested = selectedFrame ?? frame;
  const choice = chooseCompareFrame({ requested, oldFrames, currentFrames });
  const order = useMemo(() => compareFrameOrder({ oldFrames, currentFrames }), [oldFrames, currentFrames]);
  const index = choice.id === null ? -1 : order.indexOf(choice.id);
  const oldVersion = versions.find((version) => version.id === revisionId);
  const currentVersion = versions.find((version) => version.id === compareId);
  const rightIsCurrent = currentVersionId !== null && compareId === currentVersionId;
  const waiting = choice.id === null && (oldSide.kind === "loading" || currentSide.kind === "loading");
  const previous = index <= 0 ? null : compareStepOf(order, choice.id, -1);
  const next = index < 0 || index >= order.length - 1 ? null : compareStepOf(order, choice.id, 1);
  const step = (delta: 1 | -1) => {
    const target = compareStepOf(order, choice.id, delta);
    if (target !== null) onSelectFrame?.(target);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (delta === 0) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("input, textarea, select, [role='combobox'], [contenteditable='true']") !== null
      )
        return;
      event.preventDefault();
      step(delta);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choice.id, order, onSelectFrame]);
  const titleLeft = compareTitle(oldVersion, oldScene, false);
  const titleRight = compareTitle(currentVersion, currentScene, rightIsCurrent);
  return (
    <div className="relative h-full overflow-y-auto bg-surface">
      <div className="grid min-h-full grid-cols-2 content-center gap-6 px-7 pt-[26px] pb-[90px] @max-[681px]:grid-cols-1 @max-[681px]:gap-6 @max-[681px]:px-5 @max-[681px]:pt-5 @max-[681px]:pb-[90px]">
        <article>
          <h3 className="mt-0 mb-2 text-[14px] leading-[1.45] font-semibold">{titleLeft}</h3>
          <div className="relative aspect-[16/11] w-full overflow-hidden rounded-[4px] border border-line bg-bg">
            <CompareBox
              side={oldSide}
              waiting={waiting}
              kind={kind}
              artifactId={artifactId}
              revisionId={revisionId}
              frameId={choice.id}
              version={oldVersion}
            />
          </div>
        </article>
        <article>
          <h3 className="mt-0 mb-2 text-[14px] leading-[1.45] font-semibold">{titleRight}</h3>
          <div className="relative aspect-[16/11] w-full overflow-hidden rounded-[4px] border border-line bg-bg">
            <CompareBox
              side={currentSide}
              waiting={waiting}
              kind={kind}
              artifactId={artifactId}
              revisionId={compareId}
              frameId={choice.id}
              version={currentVersion}
            />
          </div>
        </article>
      </div>
      {order.length > 1 ? (
        <Toolbar
          label="Compare versions"
          floating
          className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 border-line-strong bg-bg-raised shadow-bar"
        >
          <ToolbarButton
            label="Previous"
            icon="left"
            size="sm"
            disabledReason={previous === null ? "This is the first one" : undefined}
            onClick={() => step(-1)}
            className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
          />
          <span className="px-2 text-[13px] text-fg-muted tabular-nums">
            {index + 1} of {order.length}
          </span>
          <ToolbarButton
            label="Next"
            icon="right"
            size="sm"
            disabledReason={next === null ? "This is the last one" : undefined}
            onClick={() => step(1)}
            className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
          />
        </Toolbar>
      ) : null}
    </div>
  );
}

export function VersionCompare({
  artifactId,
  kind,
  revisionId,
  compareId,
  frame,
  onExit,
}: {
  artifactId: string;
  kind: CompareKind;
  revisionId: string;
  compareId: string;
  frame: string | null;
  onExit: () => void;
}) {
  const history = useVersionHistory(artifactId);
  const oldQuery = useQuery({
    queryKey: queryKeys.artifact.published(artifactId, revisionId),
    queryFn: () => getPublishedScene(artifactId, revisionId),
  });
  const currentQuery = useQuery({
    queryKey: queryKeys.artifact.published(artifactId, compareId),
    queryFn: () => getPublishedScene(artifactId, compareId),
  });
  const [selectedFrame, setSelectedFrame] = useState<string | null>(null);
  const oldSide: CompareSideState =
    oldQuery.data === undefined
      ? { kind: "loading" }
      : !oldQuery.data.ok
        ? oldQuery.data.code === "not_found" || oldQuery.data.code === "revision_not_found"
          ? { kind: "unknown" }
          : { kind: "error", retry: () => void oldQuery.refetch() }
        : { kind: "ready", scene: oldQuery.data.value };
  const currentSide: CompareSideState =
    currentQuery.data === undefined
      ? { kind: "loading" }
      : !currentQuery.data.ok
        ? currentQuery.data.code === "not_found" || currentQuery.data.code === "revision_not_found"
          ? { kind: "unknown" }
          : { kind: "error", retry: () => void currentQuery.refetch() }
        : { kind: "ready", scene: currentQuery.data.value };
  if (oldSide.kind === "unknown" || currentSide.kind === "unknown") {
    return (
      <div className="grid h-full place-content-center justify-items-center gap-3 bg-bg p-7 text-center">
        <p role="alert" className="m-0 text-[14px] text-fg">
          {UNKNOWN_REVISION_NOTICE}
        </p>
        <TextLink onClick={onExit}>Back to current</TextLink>
      </div>
    );
  }
  const currentVersionId = history.versions[0]?.id ?? null;
  return (
    <ScenePinsSuppressed>
      <VersionCompareStage
        artifactId={artifactId}
        kind={kind}
        revisionId={revisionId}
        compareId={compareId}
        frame={frame}
        oldSide={oldSide}
        currentSide={currentSide}
        versions={history.versions}
        currentVersionId={currentVersionId}
        selectedFrame={selectedFrame}
        onSelectFrame={setSelectedFrame}
      />
    </ScenePinsSuppressed>
  );
}
