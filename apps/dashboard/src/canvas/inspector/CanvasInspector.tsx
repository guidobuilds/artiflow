import type { ControlState } from "@artiflow/domain/artifact-controls";
import { interiorAppearanceOf } from "@artiflow/domain/interior-appearance";
import { frameArtboardModeOf, type Scene } from "@artiflow/domain/scene";

import { Select } from "@/components/ui/select.tsx";

import type { ArtboardCommands } from "../hooks/useArtboardCommands.ts";
import type { InteriorEdits } from "../hooks/useInteriorEdits.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import { interiorSnapshotNodeOf } from "../interior-appearance-panel.ts";
import {
  InteriorProperties,
  interiorPropertiesNodeOf,
  type InteriorExportRequest,
  type InteriorPropertiesRenderSelect,
} from "../interior-properties.ts";
import type { PropertiesTarget } from "../properties-target.ts";
import { PropertyEditsProvider } from "../property-edits.ts";
import { updateStrokeNode } from "../pencil.ts";
import { updateTextNode } from "../scene-api.ts";
import type { SceneAutosave } from "../scene-autosave.ts";
import { ArrangeSection } from "./ArrangeSection.tsx";
import { ArtboardInspector } from "./ArtboardInspector.tsx";
import { ElementInspector } from "./ElementInspector.tsx";
import { PathInspector } from "./PathInspector.tsx";
import { TextInspector } from "./TextInspector.tsx";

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

export function CanvasInspector({
  target,
  readOnly,
  trackTextEdit,
  update,
  session,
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
}: {
  target: PropertiesTarget;
  readOnly: boolean;
  trackTextEdit: () => void;
  update: (next: Scene) => void;
  session: React.RefObject<SceneAutosave | null>;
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
}) {
  const { interiorSnapshot, interiorEditing, interiorExport, propertyEdits, requestInteriorPatch } = interior;
  if (target.kind === "none") return null;
  if (target.kind === "selection")
    return (
      <ArrangeSection
        count={target.count}
        control={arrange}
        onBringToFront={bringToFront}
        onSendToBack={sendToBack}
        onDelete={removeSelected}
      />
    );
  if (target.kind === "text" && target.node.type === "text")
    return (
      <TextInspector
        node={target.node}
        disabled={readOnly}
        onChange={(patch) => {
          trackTextEdit();
          update(updateTextNode(session.current?.state.scene ?? scene, target.node.id, patch));
        }}
        onRemove={removeSelected}
      />
    );
  if (target.kind === "path" && target.node.type === "path")
    return (
      <PathInspector
        node={target.node}
        disabled={readOnly}
        onChange={(patch) => {
          trackTextEdit();
          update(updateStrokeNode(session.current?.state.scene ?? scene, target.node.id, patch));
        }}
        onRemove={removeSelected}
      />
    );
  if (target.kind === "element") {
    const node = edits?.interiorAppearanceNode ?? interiorSnapshotNodeOf(interiorSnapshot, target.nodeId);
    const panelNode = edits?.interiorPanelNode ?? interiorPropertiesNodeOf(interiorSnapshot, target.nodeId);
    const editTarget = edits?.interiorEditTarget ?? {
      frameId: target.frameId,
      nodeId: target.nodeId,
      name: target.name,
    };
    if (node === null) return null;
    const here = (entry: { readonly frameId: string | null; readonly nodeId: string | null } | null): boolean =>
      entry !== null && entry.frameId === target.frameId && entry.nodeId === target.nodeId;
    const { interiorEditIssue, interiorEditNotice, interiorPatchPending } = interior;
    return (
      <PropertyEditsProvider value={propertyEdits}>
        <ElementInspector
          node={node}
          disabled={readOnly}
          interiorAppearance={edits?.interiorAppearance ?? interiorAppearanceOf(node)}
          onInteriorAppearance={edits?.applyInteriorAppearance ?? (() => {})}
        >
          {panelNode === null ? null : (
            <InteriorProperties
              node={panelNode}
              digest={interiorSnapshot?.digest ?? null}
              disabled={readOnly || !interiorEditing}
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
  if (target.kind !== "artboard") return null;
  if (commands === null) return null;
  const { frame } = target;
  return (
    <ArtboardInspector
      width={frame.w}
      height={frame.h}
      commands={commands}
      onPlay={frameArtboardModeOf(frame) === null ? null : () => onPlay(frame.id)}
    />
  );
}
