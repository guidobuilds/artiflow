import type { CSSProperties } from "react";

import type { InteriorInsertKind } from "@artiflow/domain/interior-insert";

import { Icon } from "@/components/ui/icon.tsx";

import { INTERIOR_INSERT_ACTIONS, type InteriorTextToolbarGeometry } from "./interior-selection.ts";

export function InteriorInsertToolbar({
  geometry,
  busy,
  onInsert,
}: {
  geometry: InteriorTextToolbarGeometry;
  busy: boolean;
  onInsert: (kind: InteriorInsertKind) => void;
}) {
  return (
    <div
      role="toolbar"
      aria-label="Insert into the artboard"
      aria-busy={busy}
      className="canvas-interior-quickbar canvas-insert-toolbar"
      data-anchor={geometry.anchor}
      style={
        {
          left: geometry.left,
          top: geometry.top,
          "--canvas-interior-inverse": String(geometry.inverse),
        } as CSSProperties
      }
      onPointerDown={(event) => event.stopPropagation()}
    >
      {INTERIOR_INSERT_ACTIONS.map((action) => (
        <button
          key={action.id}
          type="button"
          className="canvas-interior-action canvas-insert-action"
          aria-label={action.label}
          title={action.label}
          data-insert-kind={action.id}
          disabled={busy}
          onClick={() => onInsert(action.id)}
        >
          <Icon name={action.icon} className="size-3.5" />
        </button>
      ))}
    </div>
  );
}
