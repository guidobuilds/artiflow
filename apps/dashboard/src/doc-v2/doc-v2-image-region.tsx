import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import type { DocV2CommentAnchor } from "@artiflow/domain/doc-v2-comments";

export type DocV2ImageRegionPickerProps = {
  imageSrc: string | null;
  initialRegion?: DocV2CommentAnchor["region"];
  onPick: (region: NonNullable<DocV2CommentAnchor["region"]>) => void;
  onCancel: () => void;
};

type Point = { x: number; y: number };

const clamp = (value: number): number => Math.min(1, Math.max(0, value));
const round = (value: number): number => Math.round(value * 10_000) / 10_000;

const regionBetween = (start: Point, end: Point) => {
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  return {
    x: round(x),
    y: round(y),
    width: round(Math.abs(end.x - start.x)),
    height: round(Math.abs(end.y - start.y)),
  };
};

export function DocV2ImageRegionPicker({ imageSrc, initialRegion, onPick, onCancel }: DocV2ImageRegionPickerProps) {
  const [region, setRegion] = useState<NonNullable<DocV2CommentAnchor["region"]> | null>(initialRegion ?? null);
  const boxRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<Point | null>(null);
  const pointOf = (event: ReactPointerEvent<HTMLDivElement>): Point | null => {
    const box = boxRef.current;
    if (box === null) return null;
    const rect = box.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    };
  };
  const update = (start: Point, end: Point): void => setRegion(regionBetween(start, end));
  const valid = region !== null && region.width >= 0.01 && region.height >= 0.01;
  return (
    <div className="docv2-table-dialog-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pick image region"
        className="docv2-table-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <p className="docv2-table-dialog-title">Pick image region</p>
        <div
          ref={boxRef}
          data-docv2-region-box=""
          className="docv2-image-region-box"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            const point = pointOf(event);
            if (point === null) return;
            dragStartRef.current = point;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            update(point, point);
          }}
          onPointerMove={(event) => {
            if (dragStartRef.current === null) return;
            const point = pointOf(event);
            if (point !== null) update(dragStartRef.current, point);
          }}
          onPointerUp={(event) => {
            if (dragStartRef.current === null) return;
            const point = pointOf(event);
            if (point !== null) update(dragStartRef.current, point);
            dragStartRef.current = null;
          }}
          onPointerCancel={() => {
            dragStartRef.current = null;
          }}
        >
          {imageSrc === null ? (
            <span className="docv2-image-alt">Image region</span>
          ) : (
            <img src={imageSrc} alt="" className="docv2-image-region-preview" draggable={false} />
          )}
          {region === null ? null : (
            <span
              data-docv2-region-selection=""
              className="docv2-image-region-selection"
              style={{
                left: `${region.x * 100}%`,
                top: `${region.y * 100}%`,
                width: `${region.width * 100}%`,
                height: `${region.height * 100}%`,
              }}
            />
          )}
        </div>
        <div className="docv2-table-dialog-actions">
          <button type="button" className="docv2-secondary-button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="docv2-primary-button"
            disabled={!valid}
            onClick={() => {
              if (region === null || region.width < 0.01 || region.height < 0.01) return;
              onPick({
                x: region.x,
                y: region.y,
                width: region.width,
                height: region.height,
              });
            }}
          >
            Use region
          </button>
        </div>
      </div>
    </div>
  );
}
