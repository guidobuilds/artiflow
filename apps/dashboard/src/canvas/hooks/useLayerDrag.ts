import { frameNodesOf, type SceneCanvasNode, type Scene } from "@artiflow/domain/scene";
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { LAYER_THRESHOLD, type LayerDrag } from "../stage/canvas-model.ts";
import { layerRows, locateNode, lockedArtboardHolds, reorderNodeTo } from "../scene-api.ts";
import { SceneAutosave } from "../scene-autosave.ts";

export function useLayerDrag({
  readOnly,
  scene,
  visibleNotes,
  session,
  commitEdit,
  update,
  onLockedAttempt,
}: {
  readOnly: boolean;
  scene: Scene;
  visibleNotes: SceneCanvasNode[];
  session: React.RefObject<SceneAutosave | null>;
  commitEdit: (before: Scene) => void;
  update: (next: Scene) => void;
  onLockedAttempt?: () => void;
}) {
  const layerDrag = useRef<LayerDrag | null>(null);
  const layerDragged = useRef(false);
  const layerDropIndex = (pending: LayerDrag, clientY: number): number => {
    const steps = Math.round((clientY - pending.startY) / pending.rowHeight);
    const row = Math.min(pending.count - 1, Math.max(0, pending.index + steps));
    return pending.count - 1 - row;
  };
  const startLayerDrag = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    layerDragged.current = false;
    if (readOnly || event.button !== 0) return;
    const current = session.current?.state.scene ?? scene;
    const locked = lockedArtboardHolds(current, id);
    const container = locateNode(current, id)?.frame;
    if (container === undefined) return;
    const rows = layerRows({
      nodes: container === null || container === undefined ? visibleNotes : frameNodesOf(container),
    });
    const index = rows.findIndex((row) => row.id === id);
    if (index < 0) return;
    event.stopPropagation();
    layerDrag.current = {
      id,
      pointerId: event.pointerId,
      startY: event.clientY,
      rowHeight: Math.max(1, event.currentTarget.getBoundingClientRect().height),
      index,
      count: rows.length,
      snapshot: session.current?.state.scene ?? scene,
      ...(locked ? { locked: true } : {}),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onLayerDragMove = (event: ReactPointerEvent<HTMLElement>) => {
    const pending = layerDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return;
    if (Math.abs(event.clientY - pending.startY) < LAYER_THRESHOLD || layerDragged.current) return;
    layerDragged.current = true;
    if (pending.locked === true) onLockedAttempt?.();
  };
  const endLayerDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const pending = layerDrag.current;
    if (pending === null) return;
    layerDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    const dragged = layerDragged.current;
    if (!dragged) return;
    if (pending.locked === true) return;
    const current = session.current?.state.scene ?? scene;
    if (lockedArtboardHolds(current, pending.id)) {
      onLockedAttempt?.();
      return;
    }
    const next = reorderNodeTo(current, pending.id, layerDropIndex(pending, event.clientY));
    if (next === current) return;
    commitEdit(pending.snapshot);
    update(next);
  };
  const cancelLayerDrag = (event: ReactPointerEvent<HTMLElement>) => {
    layerDrag.current = null;
    layerDragged.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return { layerDragged, startLayerDrag, onLayerDragMove, endLayerDrag, cancelLayerDrag };
}
