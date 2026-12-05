import { useEffect, useRef, useState } from "react";

import {
  artboardViewportWidth,
  frameArtboardModeOf,
  type ArtboardViewportWidth,
  type SceneFrame,
} from "@artiflow/domain/scene";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { ArtboardCard } from "../artboard-frame.tsx";
import { presentScaleOf, type PresentBox } from "../canvas-present.ts";

const NO_BOX: PresentBox = { w: 0, h: 0 };

export function PresentMode({
  open,
  frame,
  designId,
  systemSignature,
  hasPrevious,
  hasNext,
  onStep,
  onExit,
  published = false,
  width,
  publishedRevision = null,
}: {
  open: boolean;
  frame: SceneFrame;
  designId: string;
  systemSignature: string;
  hasPrevious: boolean;
  hasNext: boolean;
  onStep: (delta: 1 | -1) => void;
  onExit: () => void;
  published?: boolean;
  width?: ArtboardViewportWidth;
  publishedRevision?: string | null;
}) {
  const stage = useRef<HTMLDivElement | null>(null);
  const exit = useRef<HTMLButtonElement | null>(null);
  const [box, setBox] = useState<PresentBox>(NO_BOX);
  useDismissLayer(open, onExit, DISMISS_LEVEL.dialog);
  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const element = stage.current;
      if (element === null) return;
      setBox({ w: element.clientWidth, h: element.clientHeight });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const element = stage.current;
    const swallow = (event: KeyboardEvent) => {
      event.stopPropagation();
    };
    element?.addEventListener("keydown", swallow, { capture: true });
    exit.current?.focus();
    return () => element?.removeEventListener("keydown", swallow, { capture: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (delta === 0) return;
      event.preventDefault();
      event.stopPropagation();
      onStep(delta < 0 ? -1 : 1);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [open, onStep]);
  if (!open) return null;
  const mode = frameArtboardModeOf(frame);
  const boxWidth = width === undefined || mode === null ? frame.w : artboardViewportWidth({ mode }, width, frame.w);
  const scale = presentScaleOf(box, { w: boxWidth, h: frame.h });
  return (
    <div ref={stage} className="canvas-present" role="dialog" aria-modal="true" aria-label={`Presenting ${frame.name}`}>
      <div
        className="canvas-present-artboard"
        style={{ width: boxWidth, height: frame.h, transform: `translate(-50%, -50%) scale(${scale})` }}
      >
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
      </div>
      <div className="canvas-present-actions">
        <button type="button" className="canvas-present-button" disabled={!hasPrevious} onClick={() => onStep(-1)}>
          Previous artboard
        </button>
        <button type="button" className="canvas-present-button" disabled={!hasNext} onClick={() => onStep(1)}>
          Next artboard
        </button>
        <button ref={exit} type="button" className="canvas-present-button canvas-present-exit" onClick={onExit}>
          Exit presentation
        </button>
      </div>
    </div>
  );
}
