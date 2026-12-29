import type { CSSProperties, ReactNode } from "react";

import type { InteriorTextFormat } from "@artiflow/domain/interior-text";

import type {
  InteriorOverlay,
  InteriorPoint,
  InteriorSelection,
  InteriorTextEdit,
  InteriorTextToolbarGeometry,
} from "../interior-selection.ts";
import { InteriorTextToolbar } from "../interior-text-toolbar.tsx";
import type { CanvasControls } from "../canvas-access.ts";

export const interiorRectStyle = (rect: { x: number; y: number; width: number; height: number }): CSSProperties => ({
  left: rect.x,
  top: rect.y,
  width: rect.width,
  height: rect.height,
});

export function TextEditOverlay({
  frameId,
  edit,
  geometry,
  outline,
  onFormat,
  onStop,
}: {
  frameId: string | undefined;
  edit: InteriorTextEdit;
  geometry: InteriorTextToolbarGeometry;
  outline: { x: number; y: number; width: number; height: number };
  onFormat: (format: InteriorTextFormat) => void;
  onStop: () => void;
}) {
  return (
    <div
      className="canvas-interior"
      data-kind="text"
      data-interior-frame={frameId}
      style={{ "--canvas-interior-inverse": String(geometry.inverse) } as CSSProperties}
    >
      <div
        className="canvas-interior-outline"
        aria-hidden="true"
        data-interior-element={edit.hit.id}
        style={interiorRectStyle(outline)}
      />
      <InteriorTextToolbar edit={edit} geometry={geometry} onFormat={onFormat} onStop={onStop} />
    </div>
  );
}

export function SelectionOverlay({
  controls,
  frameId,
  geometry,
  inverse,
  selectedBox,
  focusBox,
  moveOffset,
  showHandles,
  children,
}: {
  controls: CanvasControls;
  frameId: string | undefined;
  geometry: InteriorOverlay;
  inverse: number;
  selectedBox: InteriorSelection | null;
  focusBox: InteriorSelection | null;
  moveOffset: InteriorPoint | null;
  showHandles: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className="canvas-interior"
      data-kind={selectedBox === null ? "hover" : "selected"}
      data-interior-frame={frameId}
      style={{ "--canvas-interior-inverse": String(inverse) } as CSSProperties}
    >
      <div
        className={selectedBox === null ? "canvas-interior-hover" : "canvas-interior-outline"}
        aria-hidden="true"
        data-interior-element={focusBox?.hit.id}
        data-interior-tag={focusBox?.hit.tag}
        data-moving={moveOffset === null ? undefined : "true"}
        style={interiorRectStyle(
          moveOffset === null
            ? geometry.outline
            : {
                x: geometry.outline.x + moveOffset.x,
                y: geometry.outline.y + moveOffset.y,
                width: geometry.outline.width,
                height: geometry.outline.height,
              },
        )}
      />
      {showHandles && controls.dragResize ? (
        <>
          {geometry.handles.map((handle) => (
            <span
              key={handle.corner}
              className="canvas-interior-handle"
              data-corner={handle.corner}
              aria-hidden="true"
              style={interiorRectStyle(handle.rect)}
            />
          ))}
          {children}
        </>
      ) : null}
    </div>
  );
}
