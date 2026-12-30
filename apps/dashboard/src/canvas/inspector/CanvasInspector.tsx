import type { ControlState } from "@artiflow/domain/artifact-controls";
import { interiorAppearanceOf } from "@artiflow/domain/interior-appearance";
import type { Scene } from "@artiflow/domain/scene";

import { Select } from "@/components/ui/select.tsx";

import type { CanvasAccess } from "../canvas-access.ts";
import type { ArtboardCommands } from "../hooks/useArtboardCommands.ts";
import type { InteriorEdits } from "../hooks/useInteriorEdits.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import { interiorSnapshotNodeOf } from "../interior-appearance-panel.ts";
import { locateNode } from "../scene-api.ts";
import {
  InteriorProperties,
  interiorPropertiesNodeOf,
  type InteriorExportRequest,
  type InteriorPropertiesRenderSelect,
} from "../interior-properties.ts";
import type { PropertiesTarget } from "../properties-target.ts";
import { PropertyEditsProvider } from "../property-edits.ts";
import { ElementInspector } from "./ElementInspector.tsx";
import { InspectorPanel } from "./InspectorPanel.tsx";
import type { InspectorLoadStatus, InspectorSelection } from "./inspector-layout.ts";

const DIRECTION_PATHS: Record<string, string> = {
  row: "M5 12h14M13 6l6 6-6 6",
  column: "M12 5v14M6 13l6 6 6-6",
  "row-reverse": "M19 12H5M11 6l-6 6 6 6",
  "column-reverse": "M12 19V5M6 11l6-6 6 6",
};

function DirectionLead({ value }: { value: string }) {
  const path = DIRECTION_PATHS[value];
  if (path === undefined) return null;
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="square"
      strokeLinejoin="miter"
      className="size-4"
    >
      <path d={path} />
    </svg>
  );
}

const renderInteriorSelect: InteriorPropertiesRenderSelect = ({
  name,
  label,
  value,
  placeholder,
  options,
  disabled,
  onChange,
}) => (
  <Select
    label={label}
    value={value}
    placeholder={placeholder}
    options={options.map((option) => ({
      ...option,
      ...(name === "direction" && DIRECTION_PATHS[option.value] !== undefined
        ? { lead: <DirectionLead value={option.value} /> }
        : {}),
    }))}
    disabled={disabled}
    onChange={onChange}
  />
);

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
  edits,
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
  runInteriorExport: (request: InteriorExportRequest) => void | Promise<void>;
  onPlay: (frameId: string) => void;
  editScene: (next: Scene) => void;
  liveScene?: () => Scene;
  elementSize?: { readonly w: number; readonly h: number } | null;
  onGoToCurrentVersion?: () => void;
  onTryAgain?: () => void;
  onSelectArtboard?: () => void;
}) {
  const { interiorSnapshot, interiorEditing, interiorExport, propertyEdits, requestInteriorPatch } = interior;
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
  if (target.kind === "element" && target.state === "ready") {
    const node = edits?.interiorAppearanceNode ?? interiorSnapshotNodeOf(interiorSnapshot, target.nodeId);
    if (node !== null) {
      const panelNode = edits?.interiorPanelNode ?? interiorPropertiesNodeOf(interiorSnapshot, target.nodeId);
      const editTarget = edits?.interiorEditTarget ?? {
        frameId: target.frameId,
        nodeId: target.nodeId,
        name: target.name,
      };
      const here = (entry: { readonly frameId: string | null; readonly nodeId: string | null } | null): boolean =>
        entry !== null && entry.frameId === target.frameId && entry.nodeId === target.nodeId;
      const { interiorEditIssue, interiorEditNotice, interiorPatchPending } = interior;
      return (
        <PropertyEditsProvider value={propertyEdits}>
          <ElementInspector
            node={node}
            disabled={access !== "edit"}
            interiorAppearance={edits?.interiorAppearance ?? interiorAppearanceOf(node)}
            onInteriorAppearance={edits?.applyInteriorAppearance ?? (() => {})}
          >
            {panelNode === null ? null : (
              <InteriorProperties
                node={panelNode}
                digest={interiorSnapshot?.digest ?? null}
                disabled={access !== "edit" || !interiorEditing}
                pending={here(interiorPatchPending)}
                refusal={here(interiorEditIssue?.target ?? null) ? (interiorEditIssue?.reason ?? null) : null}
                notice={here(interiorEditNotice) ? (interiorEditNotice?.text ?? null) : null}
                exportPending={interiorExport.pending}
                exportNotice={interiorExport.notice}
                exportError={interiorExport.error}
                onPatch={(ops) => {
                  if (edits === undefined) return;
                  requestInteriorPatch(editTarget, ops);
                }}
                onHold={(save) => {
                  if (edits === undefined) return;
                  if (save === null) propertyEdits.release("interior");
                  else propertyEdits.hold("interior", save);
                }}
                onExport={(request) => void runInteriorExport(request)}
                renderSelect={renderInteriorSelect}
              />
            )}
          </ElementInspector>
        </PropertyEditsProvider>
      );
    }
  }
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
      />
    </PropertyEditsProvider>
  );
}
