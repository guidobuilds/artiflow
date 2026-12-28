import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

import {
  artboardViewportWidth,
  frameArtboardModeOf,
  type ArtboardViewportWidth,
  type SceneFrame,
} from "@artiflow/domain/scene";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { ArtboardCard } from "../artboard-frame.tsx";
import { PRESENT_PADDING, presentScaleOf, type PresentBox } from "../canvas-present.ts";
import { FrameScenePins } from "../scene-frame-pins.tsx";
import { SceneCommentChrome } from "../scene-comment-chrome.tsx";
import { useScenePins } from "../scene-comments.tsx";

const NO_BOX: PresentBox = { w: 0, h: 0 };
const TOOLS_RESERVE = 64;
const CENTRE = "50%";

const sameBox = (current: PresentBox, next: PresentBox): boolean => current.w === next.w && current.h === next.h;

export type PlayFixedLayout = { readonly scale: number; readonly top: string };

export function playFixedLayoutOf(stage: PresentBox, frame: PresentBox, full: boolean): PlayFixedLayout {
  if (full) return { scale: presentScaleOf(stage, frame), top: CENTRE };
  const scale = presentScaleOf({ w: stage.w, h: stage.h - (TOOLS_RESERVE - PRESENT_PADDING) }, frame);
  const offset = (PRESENT_PADDING - TOOLS_RESERVE) / 2;
  return { scale, top: `calc(50% - ${Math.abs(offset)}px)` };
}

export type PlayModeProps = {
  readonly frame: SceneFrame;
  readonly designId: string;
  readonly systemSignature: string;
  readonly width: ArtboardViewportWidth;
  readonly onWidth: (width: ArtboardViewportWidth) => void;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  readonly onStep: (delta: 1 | -1) => void;
  readonly onRestart: () => void;
  readonly full: boolean;
  readonly onFullToggle: () => void;
  readonly published?: boolean;
  readonly publishedRevision?: string | null;
  readonly onExit: () => void;
  readonly stageRef?: RefObject<HTMLDivElement | null>;
};

export function PlayMode({
  frame,
  designId,
  systemSignature,
  width,
  full,
  published = false,
  publishedRevision = null,
  onExit,
  stageRef,
}: PlayModeProps) {
  const localStage = useRef<HTMLDivElement | null>(null);
  const stage = stageRef ?? localStage;
  const wrapper = useRef<HTMLDivElement | null>(null);
  const [stageBox, setStageBox] = useState<PresentBox>(NO_BOX);
  const [wrapBox, setWrapBox] = useState<PresentBox>(NO_BOX);
  const pins = useScenePins();
  const frozen = pins !== null && (pins.selecting || pins.draft !== null || pins.interiorComposing);
  const mode = frameArtboardModeOf(frame);
  const fluid = mode === "fluid";
  const boxWidth = mode === null ? frame.w : artboardViewportWidth({ mode }, width, frame.w);
  useDismissLayer(true, onExit, DISMISS_LEVEL.play);
  useEffect(() => {
    const measure = () => {
      const stageElement = stage.current;
      const wrapperElement = wrapper.current;
      const nextStage = stageElement === null ? NO_BOX : { w: stageElement.clientWidth, h: stageElement.clientHeight };
      const nextWrap =
        wrapperElement === null ? NO_BOX : { w: wrapperElement.clientWidth, h: wrapperElement.clientHeight };
      setStageBox((current) => (sameBox(current, nextStage) ? current : nextStage));
      setWrapBox((current) => (sameBox(current, nextWrap) ? current : nextWrap));
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (stage.current !== null && stage.current !== undefined) observer?.observe(stage.current);
    if (wrapper.current !== null) observer?.observe(wrapper.current);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [boxWidth, fluid, frame.id, full, stage]);
  const fixedLayout = playFixedLayoutOf(stageBox, { w: boxWidth, h: frame.h }, full);
  const fluidScale =
    boxWidth > 0 && frame.h > 0 && wrapBox.w > 0 && wrapBox.h > 0
      ? Math.min(wrapBox.w / boxWidth, wrapBox.h / frame.h)
      : 1;
  const scale = fluid ? fluidScale : fixedLayout.scale;
  const inverse = String(1 / (scale > 0 && Number.isFinite(scale) ? scale : 1));
  const fixedStyle: CSSProperties | undefined = fluid
    ? undefined
    : ({
        position: "absolute",
        top: fixedLayout.top,
        left: "50%",
        width: boxWidth,
        height: frame.h,
        transform: `translate(-50%, -50%) scale(${scale})`,
        "--canvas-interior-inverse": inverse,
      } as CSSProperties);
  const sceneStyle: CSSProperties = {
    width: boxWidth,
    height: frame.h,
    transform: `translate(-50%, -50%) scale(${scale})`,
    "--canvas-interior-inverse": inverse,
  } as CSSProperties;
  const scene = (
    <>
      <ArtboardCard
        designId={designId}
        frame={frame}
        systemSignature={systemSignature}
        interactive
        textEditing={false}
        viewportWidth={boxWidth}
        published={published}
        publishedRevision={publishedRevision}
      />
      <FrameScenePins frame={frame} />
    </>
  );
  return (
    <div
      ref={stage}
      className="canvas-play-stage"
      data-play-stage=""
      data-full={full ? "true" : "false"}
      role="region"
      aria-label={`Playing ${frame.name}`}
    >
      <div
        ref={wrapper}
        className={frozen ? "canvas-play-artboard frozen" : "canvas-play-artboard"}
        data-fluid={fluid ? "true" : "false"}
        data-width={width}
        data-frozen={frozen ? "true" : undefined}
        style={fixedStyle}
      >
        {fluid ? (
          <div className="canvas-play-scene" style={sceneStyle}>
            {scene}
          </div>
        ) : (
          scene
        )}
      </div>
      <SceneCommentChrome />
    </div>
  );
}
