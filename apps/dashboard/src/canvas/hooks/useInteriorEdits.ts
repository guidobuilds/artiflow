import type { InteriorSession } from "./useInteriorSession.ts";
import type { SurfacePlacement } from "@artiflow/domain/scene";
import {
  interiorInsertRequestOf,
  interiorOverlayOf,
  interiorRequestIdOf,
  interiorHitSelectsArtboard,
  interiorParentSelectionOf,
  interiorSnapshotNodeAt,
  interiorTextToolbarOf,
} from "../interior-selection.ts";
import { artboardExportPngOf } from "../artboard-export-png.ts";
import { ARTBOARD_EXPORT_FAILED, ARTBOARD_EXPORT_UNAVAILABLE } from "../artboard-export.ts";
import { fetchArtboardPick } from "../artboard-source.ts";
import {
  interiorAppearanceOf,
  interiorAppearancePatchOf,
  interiorStylePatchIsValid,
  type InteriorAppearance,
} from "@artiflow/domain/interior-appearance";
import { interiorAppearanceRequestIdOf, interiorSnapshotNodeOf } from "../interior-appearance-panel.ts";
import {
  interiorInsertPositionOf,
  type InteriorInsertKind,
  type InteriorStructureOp,
} from "@artiflow/domain/interior-insert";
import { interiorPropertiesNodeOf, type InteriorExportRequest } from "../interior-properties.ts";
import type { SceneDraft } from "../scene-api.ts";

export function useInteriorEdits({
  initial,
  documentTitle,
  placementOf,
  scale,
  sceneWrites,
  interior,
}: {
  initial: SceneDraft;
  documentTitle: string;
  placementOf: (id: string) => SurfacePlacement;
  scale: number;
  sceneWrites: boolean;
  interior: InteriorSession;
}) {
  const {
    interiorHover,
    artboardFrame,
    interiorSelection,
    interiorSnapshot,
    interiorChannel,
    interiorSeq,
    requestInteriorSnapshot,
    interiorSnapshotRef,
    setInteriorExport,
    interiorEditing,
    interiorView,
    interiorInsertIdRef,
    setInteriorInsertPending,
    interiorStructureRef,
    setInteriorSelection,
    interiorText,
  } = interior;
  const interiorHoverBox = interiorHover !== null && interiorHover.frameId === artboardFrame?.id ? interiorHover : null;
  const interiorSelectedBox =
    interiorSelection !== null && interiorSelection.frameId === artboardFrame?.id ? interiorSelection : null;
  const interiorFocusBox = interiorSelectedBox ?? interiorHoverBox;
  const interiorPanelNode =
    interiorSelectedBox !== null ? interiorPropertiesNodeOf(interiorSnapshot, interiorSelectedBox.hit.id) : null;
  const interiorAppearanceNode =
    interiorSelectedBox === null ? null : interiorSnapshotNodeOf(interiorSnapshot, interiorSelectedBox.hit.id);
  const interiorAppearance = interiorAppearanceNode === null ? null : interiorAppearanceOf(interiorAppearanceNode);
  const applyInteriorAppearance = (next: InteriorAppearance) => {
    if (!sceneWrites) return;
    const channel = interiorChannel.current;
    const node = interiorAppearanceNode;
    if (channel === null || node === null) return;
    const patch = interiorAppearancePatchOf(next);
    if (!interiorStylePatchIsValid(patch)) return;
    interiorSeq.current += 1;
    const requestId = interiorAppearanceRequestIdOf("patch", interiorSeq.current);
    interior.track(requestId, [
      {
        kind: "patch",
        nodeId: node.id,
        ops: Object.entries(patch).map(([name, value]) => ({ kind: "inline-style" as const, name, value })),
      },
    ]);
    channel.patchAppearance(requestId, node.id, patch);
    requestInteriorSnapshot();
  };
  const runInteriorExport = async (request: InteriorExportRequest) => {
    const target = artboardFrame;
    const snapshot = interiorSnapshotRef.current ?? interiorSnapshot;
    const selectionId = interiorSelectedBox?.hit.id ?? null;
    if (target === null || snapshot === null) {
      setInteriorExport({ pending: false, notice: null, error: ARTBOARD_EXPORT_UNAVAILABLE });
      return;
    }
    setInteriorExport({ pending: true, notice: null, error: null });
    const pick = await fetchArtboardPick(initial.artifactId, target.id);
    if (pick === null) {
      setInteriorExport({ pending: false, notice: null, error: ARTBOARD_EXPORT_FAILED });
      return;
    }
    const selection =
      selectionId === null
        ? null
        : (interiorPropertiesNodeOf(snapshot, selectionId)?.box ?? interiorSelectedBox?.hit.box ?? null);
    const outcome = await artboardExportPngOf({
      html: pick.html,
      snapshot,
      selection,
      selectionId,
      target: request.target,
      scale: request.scale,
      title: documentTitle,
      frameName: target.name,
    });
    setInteriorExport(
      outcome.status === "saved"
        ? { pending: false, notice: `Saved ${outcome.filename}.`, error: null }
        : { pending: false, notice: null, error: outcome.message },
    );
  };
  const interiorGeometry =
    interiorEditing && interiorFocusBox !== null && artboardFrame !== null
      ? interiorOverlayOf({ box: interiorFocusBox.hit.box, placement: placementOf(artboardFrame.id), scale })
      : null;
  const interiorUnit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const applyInteriorInsert = (kind: InteriorInsertKind) => {
    if (!sceneWrites) return;
    const channel = interiorChannel.current;
    const view = interiorView.current;
    if (channel === null || view.frameId === null || interiorSelectedBox === null) return;
    const anchorNode = interiorSnapshotNodeAt(interiorSnapshot, interiorSelectedBox.hit.id);
    const request = interiorInsertRequestOf({
      kind,
      anchorNodeId: interiorSelectedBox.hit.id,
      position: interiorInsertPositionOf(kind, anchorNode?.role ?? null),
    });
    if (request === null) return;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("insert", interiorSeq.current);
    interiorInsertIdRef.current = requestId;
    setInteriorInsertPending(true);
    interior.track(requestId, [
      { kind: "insert", anchorId: interiorSelectedBox.hit.id, position: request.position, piece: kind },
    ]);
    channel.insert(requestId, request);
  };
  const applyInteriorStructure = (op: InteriorStructureOp) => {
    const channel = interiorChannel.current;
    const view = interiorView.current;
    if (!sceneWrites || channel === null || view.frameId === null || interiorSelectedBox === null) return;
    if (interiorHitSelectsArtboard(interiorSelectedBox.hit)) return;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("insert", interiorSeq.current);
    interiorInsertIdRef.current = requestId;
    setInteriorInsertPending(true);
    interior.track(requestId, [{ kind: op, nodeId: interiorSelectedBox.hit.id }]);
    channel.structure(requestId, op, interiorSelectedBox.hit.id);
  };
  interiorStructureRef.current = applyInteriorStructure;
  const interiorParent =
    interiorSelectedBox === null ? null : interiorParentSelectionOf(interiorSnapshot, interiorSelectedBox);
  const selectInteriorParent = () => {
    if (interiorParent === null) return;
    setInteriorSelection(interiorParent);
  };
  const textEditingHere = interiorText !== null && artboardFrame !== null && interiorText.frameId === artboardFrame.id;
  const textGeometry =
    textEditingHere && interiorText !== null && artboardFrame !== null
      ? interiorTextToolbarOf({ box: interiorText.hit.box, placement: placementOf(artboardFrame.id), scale })
      : null;
  const textOutline =
    textEditingHere && interiorText !== null && artboardFrame !== null
      ? interiorOverlayOf({ box: interiorText.hit.box, placement: placementOf(artboardFrame.id), scale }).outline
      : null;

  return {
    interiorEditNotice: interior.interiorEditNotice,
    interiorSelectedBox,
    interiorFocusBox,
    interiorPanelNode,
    interiorAppearanceNode,
    interiorAppearance,
    applyInteriorAppearance,
    runInteriorExport,
    interiorGeometry,
    interiorUnit,
    applyInteriorInsert,
    applyInteriorStructure,
    interiorParent,
    selectInteriorParent,
    textEditingHere,
    textGeometry,
    textOutline,
  };
}

export type InteriorEdits = ReturnType<typeof useInteriorEdits>;
