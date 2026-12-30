import type { StageGestures } from "../hooks/useStageGestures.ts";
import { NO_OFFSET, isNoteNode, nodeLabel, nodeStyle } from "./canvas-model.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import type { Scene, SceneNode } from "@artiflow/domain/scene";
import type { Point } from "../hooks/useViewport.ts";
import type { SceneAutosave } from "../scene-autosave.ts";
import { locateNode, lockedArtboardHolds, updateTextNode } from "../scene-api.ts";
import { type CanvasControls } from "../canvas-access.ts";

export function useNodeRenderers({
  scene,
  isSelected,
  toggle,
  setSelected,
  selectedNode,
  gestures,
  controls,
  layerDrag = false,
  sceneWrites = true,
  update,
  session,
  trackTextEdit,
  endTextEdit,
  onLockedAttempt,
}: {
  scene: Scene;
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  selectedNode: SceneNode | null;
  gestures: StageGestures;
  controls: CanvasControls;
  layerDrag?: boolean;
  sceneWrites?: boolean;
  update?: (next: Scene) => void;
  session?: { readonly current: SceneAutosave | null };
  trackTextEdit?: () => void;
  endTextEdit?: () => void;
  onLockedAttempt?: () => void;
}) {
  const {
    startLayerDrag,
    onLayerDragMove,
    endLayerDrag,
    cancelLayerDrag,
    layerDragged,
    startDrag,
    onPointerMove,
    endDrag,
    nodeDragged,
  } = gestures;
  const baseScene = session?.current?.state.scene ?? scene;
  const nodeLockedOf = (id: string): boolean => lockedArtboardHolds(baseScene, id);
  const nodeTypeOf = (id: string): SceneNode["type"] | null => locateNode(scene, id)?.node.type ?? null;
  const writeNoteText = (id: string, text: string): void => {
    if (update === undefined) return;
    if (nodeLockedOf(id)) {
      onLockedAttempt?.();
      return;
    }
    trackTextEdit?.();
    update(updateTextNode(baseScene, id, { text }));
  };
  const finishNoteText = (): void => {
    endTextEdit?.();
    gestures.endNoteEdit();
  };
  useDismissLayer(gestures.noteEdit !== null, finishNoteText, DISMISS_LEVEL.textEdit);
  const layerRow = (row: { id: string; label: string }) => {
    const type = nodeTypeOf(row.id);
    const reorder = layerDrag;
    return (
      <div
        key={row.id}
        role="button"
        tabIndex={0}
        aria-selected={isSelected(row.id)}
        className={`canvas-layer-row${isSelected(row.id) ? " canvas-layer-row-selected" : ""}`}
        onPointerDown={reorder ? (event) => startLayerDrag(event, row.id) : undefined}
        onPointerMove={reorder ? onLayerDragMove : undefined}
        onPointerUp={reorder ? endLayerDrag : undefined}
        onPointerCancel={reorder ? cancelLayerDrag : undefined}
        onClick={(event) => {
          if (layerDragged.current) return;
          if (event.shiftKey) {
            toggle(row.id);
            return;
          }
          setSelected([row.id]);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          if (event.shiftKey) {
            toggle(row.id);
            return;
          }
          setSelected([row.id]);
        }}
      >
        <Icon
          name={type === "text" ? "text" : type === "image" ? "image" : type === "path" ? "pencil" : "rect"}
          className="size-3.5"
        />
        <span>{row.label}</span>
      </div>
    );
  };
  const handles = (node: SceneNode) =>
    controls.dragResize && !nodeLockedOf(node.id) && selectedNode?.id === node.id ? (
      <>
        <span
          aria-hidden="true"
          data-handle="width"
          className="canvas-handle canvas-handle-width"
          onPointerDown={(event) => startDrag(event, node, "width")}
        />
        <span
          aria-hidden="true"
          data-handle="height"
          className="canvas-handle canvas-handle-height"
          onPointerDown={(event) => startDrag(event, node, "height")}
        />
        <span
          aria-hidden="true"
          data-handle="both"
          className="canvas-handle canvas-handle-corner"
          onPointerDown={(event) => startDrag(event, node, "both")}
        />
      </>
    ) : null;
  const noteEditing = (node: SceneNode): boolean =>
    isNoteNode(node) && !controls.editLocked && sceneWrites && !nodeLockedOf(node.id) && gestures.noteEdit === node.id;
  const nodeMarkup = (node: SceneNode, active: boolean, offset: Point = NO_OFFSET) => (
    <div
      key={node.id}
      role="button"
      tabIndex={active ? 0 : -1}
      data-node-id={node.id}
      aria-label={nodeLabel(node)}
      aria-pressed={isSelected(node.id)}
      className={`canvas-node canvas-node-${node.type}${isNoteNode(node) ? " canvas-note" : ""} ${isSelected(node.id) ? "canvas-node-selected" : ""}`}
      style={nodeStyle(node, offset)}
      onPointerDown={(event) => startDrag(event, node, "move")}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClick={(event) => {
        event.stopPropagation();
        if (nodeDragged.current) return;
        if (event.shiftKey) {
          toggle(node.id);
          return;
        }
        setSelected([node.id]);
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (event.shiftKey) {
          toggle(node.id);
          return;
        }
        setSelected([node.id]);
      }}
      onDoubleClick={
        isNoteNode(node) && !controls.editLocked && sceneWrites
          ? (event) => {
              event.stopPropagation();
              if (nodeLockedOf(node.id)) {
                onLockedAttempt?.();
                return;
              }
              gestures.beginNoteEdit(node.id);
            }
          : undefined
      }
    >
      {noteEditing(node) ? (
        <textarea
          className="canvas-note-input"
          aria-label="Note text"
          value={node.type === "text" ? node.text : ""}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onPointerDown={(event) => event.stopPropagation()}
          onChange={(event) => writeNoteText(node.id, event.target.value)}
          onBlur={finishNoteText}
        />
      ) : node.type === "text" ? (
        node.text
      ) : null}
      {node.type === "image" ? <span className="canvas-image-label">Image · {node.assetId.slice(0, 12)}</span> : null}
      {node.type === "path" ? (
        <svg aria-hidden="true" width="100%" height="100%" viewBox={`0 0 ${node.w} ${node.h}`} fill="none">
          <path
            d={node.d}
            fill={node.fill ?? "none"}
            stroke={node.stroke ?? "none"}
            strokeWidth={node.strokeWidth ?? 0}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
      {handles(node)}
    </div>
  );

  return { layerRow, nodeMarkup };
}
