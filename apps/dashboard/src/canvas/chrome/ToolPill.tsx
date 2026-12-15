import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";
import type { IconName } from "@/components/ui/icon.tsx";

import type { CanvasControls } from "../canvas-access.ts";
import { VISIBLE_TOOLS, type CanvasTool } from "../canvas-tools.ts";
import { toggleSceneCommenting, useScenePins } from "../scene-comments.tsx";

const TOOL_META: Record<CanvasTool, { label: string; icon: IconName; shortcut: string }> = {
  select: { label: "Select", icon: "pointer", shortcut: "V" },
  hand: { label: "Hand", icon: "hand", shortcut: "H" },
  artboard: { label: "Artboard", icon: "artboard", shortcut: "A" },
  note: { label: "Note", icon: "note", shortcut: "N" },
  pencil: { label: "Pencil", icon: "pencil", shortcut: "P" },
};

export function ToolPill({
  controls,
  readOnly,
  hasFrame,
  tool,
  onTool,
  canUndo,
  canRedo,
  undo,
  redo,
  selected,
  add,
  bringSelectedToFront,
  sendSelectedToBack,
  removeSelected,
}: {
  controls: CanvasControls;
  readOnly: boolean;
  hasFrame: boolean;
  tool: CanvasTool;
  onTool: (tool: CanvasTool) => void;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  selected: readonly string[];
  add: (kind: "text" | "rect") => void;
  bringSelectedToFront: () => void;
  sendSelectedToBack: () => void;
  removeSelected: () => void;
}) {
  if (!controls.toolActions) return null;
  return (
    <Toolbar label="Edit" floating className="canvas-pill">
      {VISIBLE_TOOLS.map((id) => (
        <ToolbarButton
          key={id}
          label={TOOL_META[id].label}
          icon={TOOL_META[id].icon}
          shortcut={TOOL_META[id].shortcut}
          pressed={tool === id}
          onClick={() => onTool(id)}
          size="sm"
        />
      ))}
      <ToolbarSeparator />
      <ToolbarButton
        label="Add text"
        icon="text"
        disabledReason={readOnly ? "This design is read only" : !hasFrame ? "Add a frame first" : undefined}
        onClick={() => add("text")}
        size="sm"
      />
      <ToolbarButton
        label="Add rectangle"
        icon="rect"
        disabledReason={readOnly ? "This design is read only" : !hasFrame ? "Add a frame first" : undefined}
        onClick={() => add("rect")}
        size="sm"
      />
      <CommentButton />
      {selected.length > 1 ? (
        <>
          <ToolbarSeparator />
          <span aria-live="polite" className="canvas-pill-count">
            {selected.length} selected
          </span>
          <ToolbarButton
            label="Bring selection to front"
            icon="front"
            disabledReason={readOnly ? "This design is read only" : undefined}
            onClick={bringSelectedToFront}
            size="sm"
          />
          <ToolbarButton
            label="Send selection to back"
            icon="back"
            disabledReason={readOnly ? "This design is read only" : undefined}
            onClick={sendSelectedToBack}
            size="sm"
          />
          <ToolbarButton
            label="Delete selection"
            icon="trash"
            tone="danger"
            shortcut="Del"
            disabledReason={readOnly ? "This design is read only" : undefined}
            onClick={removeSelected}
            size="sm"
          />
        </>
      ) : null}
      <ToolbarSeparator />
      <ToolbarButton
        label="Undo"
        icon="undo"
        shortcut="Ctrl/⌘ Z"
        disabledReason={readOnly ? "This design is read only" : !canUndo ? "Nothing to undo" : undefined}
        onClick={undo}
        size="sm"
      />
      <ToolbarButton
        label="Redo"
        icon="redo"
        shortcut="Ctrl/⌘ ⇧ Z"
        disabledReason={readOnly ? "This design is read only" : !canRedo ? "Nothing to redo" : undefined}
        onClick={redo}
        size="sm"
      />
    </Toolbar>
  );
}

function CommentButton() {
  const pins = useScenePins();
  if (pins === null || !pins.permission.create) return null;
  return (
    <ToolbarButton
      label={pins.selecting ? "Done" : "Comment"}
      icon="chat"
      pressed={pins.selecting}
      data-scene-comment-toggle=""
      onClick={() => toggleSceneCommenting(pins)}
      size="sm"
    />
  );
}
