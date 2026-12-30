import { useEffect } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import type { InteriorStructureOp } from "@artiflow/domain/interior-insert";
import { interiorSiblingMoveOf, type InteriorMoveRequest } from "@artiflow/domain/interior-move";
import type { Scene } from "@artiflow/domain/scene";

import { canvasKeyActionOf, type CanvasBarItem, type CanvasTool } from "../canvas-tools.ts";
import {
  interiorElementHasTextOf,
  interiorMoveRefusalOf,
  interiorSnapshotNodeAt,
  type InteriorSelection,
} from "../interior-selection.ts";
import type { SceneAutosave } from "../scene-autosave.ts";
import { frameIsLocked, lockedArtboardHolds, nudgeSelection, removeNode } from "../scene-api.ts";
import { canvasFocused, chromeTarget, shortcutBlocked } from "./useCanvasNavigationShortcuts.ts";

const enterTargetBlocked = (target: EventTarget | null): boolean =>
  typeof HTMLElement !== "undefined" &&
  target instanceof HTMLElement &&
  target.closest(
    'button, a, [role="button"], [role="link"], [role="toolbar"], [role="menu"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="dialog"], [role="alertdialog"], [role="textbox"], [role="searchbox"], input, textarea, select, [contenteditable], iframe',
  ) !== null;

export const withoutNodes = (scene: Scene, ids: string[]): Scene =>
  ids.reduce((next, id) => removeNode(next, id), scene);

export function useCanvasToolShortcuts({
  enabled,
  items,
  playEnabled,
  tool,
  onTool,
  add,
  toggleComment,
  play,
  toggleProperties,
  textEditing,
}: {
  enabled: boolean;
  items: readonly CanvasBarItem[];
  playEnabled: boolean;
  tool: CanvasTool;
  onTool: (tool: CanvasTool) => void;
  add: (node: "text" | "rect") => void;
  toggleComment: () => void;
  play: () => void;
  toggleProperties: () => void;
  textEditing: boolean;
}) {
  useDismissLayer(enabled && tool !== "select", () => onTool("select"), DISMISS_LEVEL.tool);
  useEffect(() => {
    if (!enabled) return;
    const onToolKey = (event: KeyboardEvent) => {
      if (textEditing) return;
      if (shortcutBlocked(event.target)) return;
      const action = canvasKeyActionOf(event, items, playEnabled);
      if (action === null) return;
      if (action.kind === "properties" && !canvasFocused(event.target)) return;
      event.preventDefault();
      if (action.kind === "tool") onTool(action.tool);
      else if (action.kind === "add") add(action.node);
      else if (action.kind === "comment") toggleComment();
      else if (action.kind === "properties") toggleProperties();
      else play();
    };
    window.addEventListener("keydown", onToolKey);
    return () => window.removeEventListener("keydown", onToolKey);
  }, [enabled, items, playEnabled, onTool, add, toggleComment, play, toggleProperties, textEditing]);
}

export function useCanvasShortcuts({
  enabled = true,
  selected,
  readOnly,
  sceneWrites,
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
  onLockedAttempt,
  beginTextEdit,
}: {
  enabled?: boolean;
  selected: string[];
  readOnly: boolean;
  sceneWrites: boolean;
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
  onLockedAttempt?: () => void;
  beginTextEdit: (hit: InteriorSelection["hit"]) => void;
}) {
  useEffect(() => {
    if (!enabled) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (shortcutBlocked(event.target)) return;
      const current = session.current?.state.scene ?? scene;
      const selectionLocked = selected.some((id) => lockedArtboardHolds(current, id));
      const interiorLocked =
        interiorSelection !== null &&
        frameIsLocked(current.frames.find((entry) => entry.id === interiorSelection.frameId) ?? null);
      if (event.metaKey || event.ctrlKey) {
        if ((event.key === "z" || event.key === "Z") && !event.altKey && !readOnly && sceneWrites) {
          event.preventDefault();
          if (event.shiftKey) redo();
          else undo();
        } else if (
          event.key.toLowerCase() === "d" &&
          !event.altKey &&
          !event.shiftKey &&
          interiorSelection !== null &&
          !readOnly &&
          sceneWrites
        ) {
          event.preventDefault();
          if (interiorLocked) {
            onLockedAttempt?.();
            return;
          }
          interiorStructureRef.current("duplicate");
        }
        return;
      }
      if (event.altKey) {
        const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (direction !== 0 && interiorSelection !== null && !readOnly && sceneWrites) {
          event.preventDefault();
          if (interiorLocked) {
            onLockedAttempt?.();
            return;
          }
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
        if (step === 0 || selected.length === 0 || readOnly || !sceneWrites) return;
        event.preventDefault();
        if (selectionLocked) {
          onLockedAttempt?.();
          return;
        }
        editScene(nudgeSelection(current, selected, step));
        return;
      }
      if (
        event.key === "Enter" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.repeat &&
        !enterTargetBlocked(event.target) &&
        canvasFocused(event.target) &&
        !readOnly &&
        sceneWrites &&
        interiorSelection !== null
      ) {
        if (interiorElementHasTextOf(interiorSnapshotNodeAt(interiorSnapshotRef.current, interiorSelection.hit.id))) {
          event.preventDefault();
          beginTextEdit(interiorSelection.hit);
          return;
        }
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        if (selected.length === 0 && interiorSelection !== null && !readOnly && sceneWrites) {
          event.preventDefault();
          if (interiorLocked) {
            onLockedAttempt?.();
            return;
          }
          interiorStructureRef.current("remove");
          return;
        }
        if (selected.length === 0 || readOnly || !sceneWrites) return;
        event.preventDefault();
        if (selectionLocked) {
          onLockedAttempt?.();
          return;
        }
        editScene(withoutNodes(current, selected));
        setSelected([]);
        return;
      }
      const delta =
        event.key === "ArrowRight" || event.key === "PageDown"
          ? 1
          : event.key === "ArrowLeft" || event.key === "PageUp"
            ? -1
            : 0;
      if (delta === 0) return;
      if (chromeTarget(event.target)) return;
      event.preventDefault();
      stepFrame(delta);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [
    enabled,
    selected,
    readOnly,
    sceneWrites,
    scene,
    session,
    stepFrame,
    editScene,
    endTextEdit,
    redo,
    undo,
    interiorSelection,
    requestInteriorMove,
    requestInteriorSnapshot,
    setInteriorMoveRefusal,
    setSelected,
    onLockedAttempt,
    interiorSnapshotRef,
    interiorStructureRef,
    beginTextEdit,
  ]);
}
