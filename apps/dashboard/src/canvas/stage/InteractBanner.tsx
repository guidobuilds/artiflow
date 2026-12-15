import { ToolbarButton } from "@/components/ui/toolbar.tsx";

export function InteractBanner({
  name,
  frameId,
  setInteraction,
}: {
  name: string;
  frameId: string;
  setInteraction: (next: null) => void;
}) {
  return (
    <div className="canvas-artboard-exit" role="status" data-artboard-exit={frameId}>
      <span aria-hidden="true" className="canvas-artboard-exit-dot" />
      <p className="canvas-artboard-exit-label">
        Interacting with <strong>{name}</strong>
      </p>
      <ToolbarButton
        label="Back to editing"
        showLabel
        shortcut="Esc"
        className="canvas-artboard-exit-action"
        onClick={() => setInteraction(null)}
        size="sm"
      />
    </div>
  );
}
