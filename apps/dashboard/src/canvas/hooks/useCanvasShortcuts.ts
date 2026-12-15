import { useEffect, type Dispatch, type SetStateAction } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import type { InteriorStructureOp } from "@artiflow/domain/interior-insert";
import { interiorSiblingMoveOf, type InteriorMoveRequest } from "@artiflow/domain/interior-move";
import type { Scene } from "@artiflow/domain/scene";

import type { CanvasUtility } from "../chrome/UtilityDock.tsx";
import { toolShortcut, type CanvasTool } from "../canvas-tools.ts";
import { interiorMoveRefusalOf, type InteriorSelection } from "../interior-selection.ts";
import type { SceneAutosave } from "../scene-autosave.ts";
import { nudgeSelection, removeNode } from "../scene-api.ts";

export const withoutNodes = (scene: Scene, ids: string[]): Scene =>
  ids.reduce((next, id) => removeNode(next, id), scene);

export function useCanvasToolShortcuts({
  enabled,
  tool,
  setTool,
  textEditing,
}: {
  enabled: boolean;
  tool: CanvasTool;
  setTool: (tool: CanvasTool) => void;
  textEditing: boolean;
}) {
  useDismissLayer(enabled && tool !== "select", () => setTool("select"), DISMISS_LEVEL.panel);
  useEffect(() => {
    if (!enabled) return;
    const onToolKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || textEditing) return;
      const next = toolShortcut(event);
      if (next === null) return;
      event.preventDefault();
      setTool(next);
    };
    window.addEventListener("keydown", onToolKey);
    return () => window.removeEventListener("keydown", onToolKey);
  }, [enabled, setTool, textEditing]);
}

export function useCanvasShortcuts({
  selected,
  readOnly,
  scene,
  session,
  interiorSelection,
  interiorSnapshotRef,
  interiorStructureRef,
  stepFrame,
  editScene,
  endTextEdit,
  redo,
  undo,
  requestInteriorMove,
  requestInteriorSnapshot,
  setInteriorMoveRefusal,
  setSelected,
  setUtility,
}: {
  selected: string[];
  readOnly: boolean;
  scene: Scene;
  session: { readonly current: SceneAutosave | null };
  interiorSelection: InteriorSelection | null;
  interiorSnapshotRef: { readonly current: InteriorSnapshot | null };
  interiorStructureRef: { readonly current: (op: InteriorStructureOp) => void };
  stepFrame: (delta: number) => void;
  editScene: (next: Scene) => void;
  endTextEdit: () => void;
  redo: () => void;
  undo: () => void;
  requestInteriorMove: (request: InteriorMoveRequest) => void;
  requestInteriorSnapshot: () => void;
  setInteriorMoveRefusal: (reason: string | null) => void;
  setSelected: (ids: string[]) => void;
  setUtility: Dispatch<SetStateAction<CanvasUtility | null>>;
}) {
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey) {
        if ((event.key === "z" || event.key === "Z") && !event.altKey && !readOnly) {
          event.preventDefault();
          if (event.shiftKey) redo();
          else undo();
        } else if (
          event.key.toLowerCase() === "d" &&
          !event.altKey &&
          !event.shiftKey &&
          interiorSelection !== null &&
          !readOnly &&
          !(event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]"))
        ) {
          event.preventDefault();
          interiorStructureRef.current("duplicate");
        }
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea, select") !== null)
      )
        return;
      if (event.altKey) {
        const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (direction !== 0 && interiorSelection !== null && !readOnly) {
          event.preventDefault();
          const snapshot = interiorSnapshotRef.current;
          if (snapshot === null) {
            requestInteriorSnapshot();
            return;
          }
          const moved = interiorSiblingMoveOf({ snapshot, nodeId: interiorSelection.hit.id, delta: direction });
          if (moved.ok) requestInteriorMove(moved.request);
          else if (moved.failure !== "unchanged") setInteriorMoveRefusal(interiorMoveRefusalOf(moved.failure));
          return;
        }
        const step = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
        if (step === 0 || selected.length === 0 || readOnly) return;
        event.preventDefault();
        editScene(nudgeSelection(session.current?.state.scene ?? scene, selected, step));
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        if (selected.length === 0 && interiorSelection !== null && !readOnly) {
          event.preventDefault();
          interiorStructureRef.current("remove");
          return;
        }
        if (selected.length === 0 || readOnly) return;
        event.preventDefault();
        editScene(withoutNodes(session.current?.state.scene ?? scene, selected));
        setSelected([]);
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setUtility((open) => (open === "shortcuts" ? null : "shortcuts"));
        return;
      }
      const delta =
        event.key === "ArrowRight" || event.key === "PageDown"
          ? 1
          : event.key === "ArrowLeft" || event.key === "PageUp"
            ? -1
            : 0;
      if (delta === 0) return;
      event.preventDefault();
      stepFrame(delta);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [
    selected,
    readOnly,
    scene,
    stepFrame,
    editScene,
    endTextEdit,
    redo,
    undo,
    interiorSelection,
    requestInteriorMove,
    requestInteriorSnapshot,
  ]);
}
