import type { ControlState } from "@artiflow/domain/artifact-controls";
import type { InteriorEdits } from "../hooks/useInteriorEdits.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import { InteriorProperties, type InteriorExportRequest } from "../interior-properties.ts";
import type { ScenePage, Scene, SceneNode } from "@artiflow/domain/scene";
import { ArtboardInspector } from "./ArtboardInspector.tsx";
import { ElementInspector } from "./ElementInspector.tsx";
import { PathInspector } from "./PathInspector.tsx";
import { TextInspector } from "./TextInspector.tsx";
import { frameIsLocked, updateTextNode } from "../scene-api.ts";
import { updateStrokeNode } from "../pencil.ts";
import { SceneAutosave } from "../scene-autosave.ts";

const noop = (): void => {};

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
  onFocus,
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
  onFocus: (frameId: string) => void;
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
      onFocus={() => onFocus(artboardFrame.id)}
      onToggleLock={toggleFrameLock}
      onMoveToPage={assignSelectionToPage}
      onExport={(exportScale) => void runInteriorExport({ target: "artboard", scale: exportScale })}
      onClose={closeInspector}
    />
  ) : null;
}
