import { useEffect, useRef, useState } from "react";

import {
  ARTBOARD_VIEWPORT_WIDTHS,
  artboardViewportWidth,
  frameArtboardModeOf,
  frameHtmlOf,
  type ArtboardViewportWidth,
  type SceneFrame,
} from "@artiflow/domain/scene";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { ArtboardCard } from "../artboard-frame.tsx";
import { presentScaleOf, type PresentBox } from "../canvas-present.ts";

const NO_BOX: PresentBox = { w: 0, h: 0 };

export function FocusMode({
  open,
  frame,
  designId,
  systemSignature,
  width,
  onWidth,
  onExit,
  published = false,
  publishedRevision = null,
}: {
  open: boolean;
  frame: SceneFrame;
  designId: string;
  systemSignature: string;
  width: ArtboardViewportWidth;
  onWidth: (width: ArtboardViewportWidth) => void;
  onExit: () => void;
  published?: boolean;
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
  if (!open) return null;
  const mode = frameArtboardModeOf(frame);
  const boxWidth = mode === null ? frame.w : artboardViewportWidth({ mode }, width, frame.w);
  const scale = presentScaleOf(box, { w: boxWidth, h: frame.h });
  const fluid = mode === "fluid";
  return (
    <div
      ref={stage}
      className="canvas-present canvas-focus"
      role="dialog"
      aria-modal="true"
      aria-label={`Focus ${frame.name}`}
    >
      <div
        className="canvas-present-artboard"
        style={{ width: boxWidth, height: frame.h, transform: `translate(-50%, -50%) scale(${scale})` }}
      >
        {frameHtmlOf(frame) === null ? null : (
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
        )}
      </div>
      <div className="canvas-present-actions">
        {fluid ? (
          <span className="canvas-focus-widths" role="group" aria-label={`Viewport width for ${frame.name}`}>
            {ARTBOARD_VIEWPORT_WIDTHS.map((entry) => (
              <button
                key={entry}
                type="button"
                className="canvas-present-button"
                aria-pressed={entry === width}
                onClick={() => onWidth(entry)}
              >
                {entry}
              </button>
            ))}
          </span>
        ) : (
          <span className="canvas-focus-fixed">Fixed {frame.w}</span>
        )}
        <button ref={exit} type="button" className="canvas-present-button canvas-present-exit" onClick={onExit}>
          Back to canvas
        </button>
      </div>
    </div>
  );
}
