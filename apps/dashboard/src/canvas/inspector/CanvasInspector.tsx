import type { ControlState } from "@artiflow/domain/artifact-controls";
import type { Scene } from "@artiflow/domain/scene";

import type { CanvasAccess } from "../canvas-access.ts";
import type { ArtboardCommands } from "../hooks/useArtboardCommands.ts";
import type { InteriorEdits } from "../hooks/useInteriorEdits.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import type { ArtboardExportRequest } from "../artboard-export.ts";
import { locateNode } from "../scene-api.ts";
import type { PropertiesTarget } from "../properties-target.ts";
import { PropertyEditsProvider } from "../property-edits.ts";
import { InspectorPanel } from "./InspectorPanel.tsx";
import type { InspectorLoadStatus, InspectorSelection } from "./inspector-layout.ts";

const fallbackSelectionOf = (target: PropertiesTarget, interior: InteriorSession, scene: Scene): InspectorSelection => {
  if (target.kind === "none") return { kind: "none" };
  if (target.kind === "artboard") return { kind: "artboard", frame: target.frame };
  if (target.kind === "element") {
    return { kind: "element", snapshot: interior.interiorSnapshot, nodeId: target.nodeId };
  }
  if (target.kind === "selection") {
    const ids = target.key.slice("selection:".length).split(",");
    const nodes = ids.flatMap((id) => {
      const located = locateNode(scene, id);
      return located === null ? [] : [located.node];
    });
    return { kind: "nodes", nodes };
  }
  return { kind: "nodes", nodes: [target.node] };
};

export function CanvasInspector({
  target,
  selection,
  access = "edit",
  oldVersion = false,
  locked = false,
  load,
  scene,
  removeSelected,
  bringToFront,
  sendToBack,
  interior,
  edits: _edits,
  commands,
  arrange,
  runInteriorExport,
  onPlay,
  editScene,
  liveScene,
  elementSize = null,
  onGoToCurrentVersion,
  onTryAgain,
  onSelectArtboard,
  writeCode = null,
}: {
  target: PropertiesTarget;
  selection?: InspectorSelection;
  access?: CanvasAccess;
  oldVersion?: boolean;
  locked?: boolean;
  load?: InspectorLoadStatus;
  scene: Scene;
  removeSelected: () => void;
  bringToFront: () => void;
  sendToBack: () => void;
  interior: InteriorSession;
  edits?: InteriorEdits;
  commands: ArtboardCommands;
  arrange: ControlState;
  runInteriorExport: (request: ArtboardExportRequest) => void | Promise<void>;
  onPlay: (frameId: string) => void;
  editScene: (next: Scene) => void;
  liveScene?: () => Scene;
  elementSize?: { readonly w: number; readonly h: number } | null;
  onGoToCurrentVersion?: () => void;
  onTryAgain?: () => void;
  onSelectArtboard?: () => void;
  writeCode?: string | null;
}) {
  const { propertyEdits } = interior;
  if (target.kind === "none") return null;
  const effectiveSelection = selection ?? fallbackSelectionOf(target, interior, scene);
  const effectiveLoad: InspectorLoadStatus =
    load ??
    (target.kind === "element"
      ? target.state === "reading"
        ? { status: "loading" }
        : target.state === "missing"
          ? { status: "unavailable", reason: "deleted" }
          : { status: "ready" }
      : { status: "ready" });
  const elementFrameId = target.kind === "element" ? target.frameId : null;
  return (
    <PropertyEditsProvider value={propertyEdits}>
      <InspectorPanel
        selection={effectiveSelection}
        scene={scene}
        access={access}
        oldVersion={oldVersion}
        locked={locked}
        load={effectiveLoad}
        commands={commands}
        arrange={arrange}
        elementSize={elementSize}
        editScene={editScene}
        liveScene={liveScene}
        onGoToCurrentVersion={onGoToCurrentVersion}
        onTryAgain={onTryAgain}
        onSelectArtboard={onSelectArtboard}
        onPlay={onPlay}
        onBringToFront={bringToFront}
        onSendToBack={sendToBack}
        onDelete={removeSelected}
        interior={interior}
        elementFrameId={elementFrameId}
        runInteriorExport={runInteriorExport}
        writeCode={writeCode}
      />
    </PropertyEditsProvider>
  );
}
