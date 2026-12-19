import type { ControlState } from "@artiflow/domain/artifact-controls";

import { Select } from "@/components/ui/select.tsx";

import type { InteriorEdits } from "../hooks/useInteriorEdits.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import {
  InteriorProperties,
  type InteriorExportRequest,
  type InteriorPropertiesRenderSelect,
} from "../interior-properties.ts";
import type { ScenePage, Scene, SceneNode } from "@artiflow/domain/scene";
import { ArtboardInspector } from "./ArtboardInspector.tsx";
import { ElementInspector } from "./ElementInspector.tsx";
import { PathInspector } from "./PathInspector.tsx";
import { TextInspector } from "./TextInspector.tsx";
import { frameIsLocked, updateTextNode } from "../scene-api.ts";
import { updateStrokeNode } from "../pencil.ts";
import { SceneAutosave } from "../scene-autosave.ts";

const noop = (): void => {};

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
  inspectorShown,
  selectedNode,
  readOnly,
  trackTextEdit,
  update,
  session,
  scene,
  endTextEdit,
  removeSelected,
  closeInspector,
  page,
  pages,
  toggleFrameLock,
  assignSelectionToPage,
  interior,
  edits,
  arrange,
  download,
  runInteriorExport,
  onPlay,
  revisionId,
}: {
  inspectorShown: boolean;
  selectedNode: SceneNode | null;
  readOnly: boolean;
  trackTextEdit: () => void;
  update: (next: Scene) => void;
  session: React.RefObject<SceneAutosave | null>;
  scene: Scene;
  endTextEdit: () => void;
  removeSelected: () => void;
  closeInspector: () => void;
  page: ScenePage | null;
  pages: ScenePage[];
  toggleFrameLock: () => void;
  assignSelectionToPage: (id: string) => void;
  interior: InteriorSession;
  edits?: InteriorEdits;
  arrange: ControlState;
  download: ControlState;
  runInteriorExport: (request: InteriorExportRequest) => void | Promise<void>;
  onPlay: (frameId: string) => void;
  revisionId: string | null;
}) {
  const editSource: Partial<InteriorEdits> = edits ?? {};
  const {
    interiorAppearanceNode = null,
    interiorAppearance = null,
    applyInteriorAppearance = noop,
    interiorPanelNode = null,
  } = editSource;
  const {
    interiorSnapshot,
    interiorEditing,
    interiorPatchPending,
    interiorPatchRefusal,
    interiorExport,
    requestInteriorPatch,
    artboardFrame,
  } = interior;
  return !inspectorShown ? null : selectedNode?.type === "text" ? (
    <TextInspector
      node={selectedNode}
      disabled={readOnly}
      onChange={(patch) => {
        trackTextEdit();
        update(updateTextNode(session.current?.state.scene ?? scene, selectedNode.id, patch));
      }}
      onEndEdit={endTextEdit}
      onRemove={removeSelected}
      onClose={closeInspector}
    />
  ) : selectedNode?.type === "path" ? (
    <PathInspector
      node={selectedNode}
      disabled={readOnly}
      onChange={(patch) => {
        trackTextEdit();
        update(updateStrokeNode(session.current?.state.scene ?? scene, selectedNode.id, patch));
      }}
      onRemove={removeSelected}
      onClose={closeInspector}
    />
  ) : interiorAppearanceNode !== null ? (
    <ElementInspector
      node={interiorAppearanceNode}
      disabled={readOnly}
      interiorAppearance={interiorAppearance}
      onInteriorAppearance={applyInteriorAppearance}
      onClose={closeInspector}
    >
      {interiorPanelNode === null ? null : (
        <InteriorProperties
          node={interiorPanelNode}
          digest={interiorSnapshot?.digest ?? null}
          disabled={readOnly || !interiorEditing}
          pending={interiorPatchPending}
          refusal={interiorPatchRefusal}
          notice={interior.interiorEditNotice}
          exportPending={interiorExport.pending}
          exportNotice={interiorExport.notice}
          exportError={interiorExport.error}
          onPatch={(ops) => requestInteriorPatch(interiorPanelNode.id, ops)}
          onExport={(request) => void runInteriorExport(request)}
          renderSelect={renderInteriorSelect}
        />
      )}
    </ElementInspector>
  ) : artboardFrame !== null ? (
    <ArtboardInspector
      frameId={artboardFrame.id}
      name={artboardFrame.name}
      width={artboardFrame.w}
      height={artboardFrame.h}
      locked={frameIsLocked(artboardFrame)}
      pageId={artboardFrame.page ?? page?.id ?? ""}
      pages={pages}
      arrange={arrange}
      download={download}
      exportPending={interiorExport.pending}
      exportNotice={interiorExport.notice}
      exportError={interiorExport.error}
      revisionId={revisionId}
      onPlay={() => onPlay(artboardFrame.id)}
      onToggleLock={toggleFrameLock}
      onMoveToPage={assignSelectionToPage}
      onExport={(exportScale) => void runInteriorExport({ target: "artboard", scale: exportScale })}
      onClose={closeInspector}
    />
  ) : null;
}
