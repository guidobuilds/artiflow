import type { CSSProperties, ReactNode } from "react";

import type { InteriorOverlay, InteriorPoint, InteriorSelection, InteriorTextEdit } from "../interior-selection.ts";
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
  outline,
}: {
  frameId: string | undefined;
  edit: InteriorTextEdit;
  outline: { x: number; y: number; width: number; height: number };
}) {
  return (
    <div className="canvas-interior" data-kind="text" data-interior-frame={frameId}>
      <div
        className="canvas-interior-outline"
        aria-hidden="true"
        data-interior-element={edit.hit.id}
        style={interiorRectStyle(outline)}
      />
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
