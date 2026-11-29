import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";

export function ToolPill({
  readOnly,
  hasFrame,
  selected,
  add,
  bringSelectedToFront,
  sendSelectedToBack,
  removeSelected,
}: {
  readOnly: boolean;
  hasFrame: boolean;
  selected: readonly string[];
  add: (kind: "text" | "rect") => void;
  bringSelectedToFront: () => void;
  sendSelectedToBack: () => void;
  removeSelected: () => void;
}) {
  return (
    <Toolbar label="Edit" floating className="canvas-pill">
      <ToolbarButton
        label="Add text"
        icon="text"
        disabledReason={readOnly ? "This design is read only" : !hasFrame ? "Add a frame first" : undefined}
        onClick={() => add("text")}
      />
      <ToolbarButton
        label="Add rectangle"
        icon="rect"
        disabledReason={readOnly ? "This design is read only" : !hasFrame ? "Add a frame first" : undefined}
        onClick={() => add("rect")}
      />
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
          />
          <ToolbarButton
            label="Send selection to back"
            icon="back"
            disabledReason={readOnly ? "This design is read only" : undefined}
            onClick={sendSelectedToBack}
          />
          <ToolbarButton
            label="Delete selection"
            icon="trash"
            tone="danger"
            shortcut="Del"
            disabledReason={readOnly ? "This design is read only" : undefined}
            onClick={removeSelected}
          />
        </>
      ) : null}
    </Toolbar>
  );
}
