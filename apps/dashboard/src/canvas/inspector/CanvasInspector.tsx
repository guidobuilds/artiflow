import type { ControlState } from "@artiflow/domain/artifact-controls";

import { Select } from "@/components/ui/select.tsx";

import type { InteriorEdits } from "../hooks/useInteriorEdits.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import {
  InteriorProperties,
  type InteriorExportRequest,
  type InteriorPropertiesRenderSelect,
} from "../interior-properties.ts";
import { frameArtboardModeOf, frameHtmlOf, type Scene, type ScenePage } from "@artiflow/domain/scene";
import { CANVAS_NOT_READY_REASON } from "../canvas-access.ts";
import type { PropertiesTarget } from "../properties-target.ts";
import { PropertyEditsProvider } from "../property-edits.ts";
import { ArrangeSection } from "./ArrangeSection.tsx";
import { ArtboardInspector } from "./ArtboardInspector.tsx";
import { ElementInspector } from "./ElementInspector.tsx";
import { PathInspector } from "./PathInspector.tsx";
import { TextInspector } from "./TextInspector.tsx";
import { frameIsLocked, updateTextNode } from "../scene-api.ts";
import { updateStrokeNode } from "../pencil.ts";
import { SceneAutosave } from "../scene-autosave.ts";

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
  pageId,
  pages,
  toggleFrameLock,
  assignSelectionToPage,
  bringToFront,
  sendToBack,
  interior,
  edits,
  arrange,
  download,
  runInteriorExport,
  onPlay,
  revisionId,
}: {
  target: PropertiesTarget;
  readOnly: boolean;
  trackTextEdit: () => void;
  update: (next: Scene) => void;
  session: React.RefObject<SceneAutosave | null>;
  scene: Scene;
  removeSelected: () => void;
  pageId: string;
  pages: ScenePage[];
  toggleFrameLock: (frameId: string) => void;
  assignSelectionToPage: (id: string, frameId: string) => void;
  bringToFront: () => void;
  sendToBack: () => void;
  interior: InteriorSession;
  edits?: InteriorEdits;
  arrange: ControlState;
  download: ControlState;
  runInteriorExport: (request: InteriorExportRequest) => void | Promise<void>;
  onPlay: (frameId: string) => void;
  revisionId: string | null;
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
    const node = edits?.interiorAppearanceNode ?? null;
    const panelNode = edits?.interiorPanelNode ?? null;
    const editTarget = edits?.interiorEditTarget ?? null;
    if (edits === undefined || node === null || editTarget === null) return null;
    const here = (entry: { readonly frameId: string | null; readonly nodeId: string | null } | null): boolean =>
      entry !== null && entry.frameId === target.frameId && entry.nodeId === target.nodeId;
    const { interiorEditIssue, interiorEditNotice, interiorPatchPending } = interior;
    return (
      <PropertyEditsProvider value={propertyEdits}>
        <ElementInspector
          node={node}
          disabled={readOnly}
          interiorAppearance={edits.interiorAppearance}
          onInteriorAppearance={edits.applyInteriorAppearance}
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
              onPatch={(ops) => requestInteriorPatch(editTarget, ops)}
              onHold={(save) => {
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
  const { frame } = target;
  const inline = frameHtmlOf(frame) !== null;
  const exportable: ControlState = !inline
    ? { kind: "absent" }
    : interior.artboardFrame?.id === frame.id
      ? download
      : { kind: "blocked", reason: CANVAS_NOT_READY_REASON };
  return (
    <ArtboardInspector
      frameId={frame.id}
      width={frame.w}
      height={frame.h}
      locked={frameIsLocked(frame)}
      pageId={frame.page ?? pageId}
      pages={pages}
      arrange={arrange}
      download={exportable}
      exportPending={interiorExport.pending}
      exportNotice={interiorExport.notice}
      exportError={interiorExport.error}
      revisionId={revisionId}
      onPlay={frameArtboardModeOf(frame) === null ? null : () => onPlay(frame.id)}
      onToggleLock={() => toggleFrameLock(frame.id)}
      onMoveToPage={(id) => assignSelectionToPage(id, frame.id)}
      onExport={(exportScale) => void runInteriorExport({ target: "artboard", scale: exportScale })}
    />
  );
}
