import { useMemo } from "react";
import type { ArtifactControls } from "@artiflow/domain/artifact-controls";
import type { SceneFrame } from "@artiflow/domain/scene";

import { ActionBar, type BarAction } from "@/components/chrome/action-bar.tsx";
import type { BarItem } from "@/components/chrome/action-bar-items.ts";

import { canvasBarItems, type CanvasTool } from "../canvas-tools.ts";
import { toggleSceneCommenting, useScenePins } from "../scene-comments.tsx";

export type CanvasBarProps = {
  controls: ArtifactControls;
  tool: CanvasTool;
  onTool: (tool: CanvasTool) => void;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  add: (node: "text" | "rect") => void;
  frame: SceneFrame | null;
  lock?: string | null;
  stageReady?: boolean;
};

const noop = (): void => {};

export function CanvasBar({
  controls,
  tool,
  onTool,
  canUndo,
  canRedo,
  undo,
  redo,
  add,
  frame,
  lock = null,
  stageReady = true,
}: CanvasBarProps) {
  const pins = useScenePins();
  const picking = pins?.selecting === true;
  const composing = pins !== null && pins.draft !== null;
  const items = useMemo(
    () =>
      canvasBarItems({
        controls,
        tool,
        frame,
        canUndo,
        canRedo,
        picking,
        composing,
        lock,
        stageReady,
      }),
    [canRedo, canUndo, composing, controls, frame, lock, picking, stageReady, tool],
  );
  const onClickOf = (id: string): (() => void) => {
    if (id === "undo") return undo;
    if (id === "redo") return redo;
    if (id === "select") return () => onTool("select");
    if (id === "pan") return () => onTool("hand");
    if (id === "artboard" || id === "note" || id === "pencil") return () => onTool(id);
    if (id === "text" || id === "rect") return () => add(id);
    if (id === "comment") return pins === null ? noop : () => toggleSceneCommenting(pins);
    return noop;
  };
  const mapped: BarItem<BarAction>[] = items.map((item) => {
    if (item.type === "separator") return item;
    const action = {
      label: item.value.label,
      icon: item.value.icon,
      shortcut: item.value.shortcut,
      pressed: item.value.pressed,
      onClick: onClickOf(item.id),
      ...(item.id === "comment" ? { "data-scene-comment-toggle": "" } : {}),
    } as BarAction;
    return { type: "action", id: item.id, control: item.control, value: action };
  });
  return <ActionBar label="Tools" items={mapped} placement="float" />;
}
