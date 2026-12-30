import type { InteriorEditTarget, InteriorSession } from "./useInteriorSession.ts";
import {
  interiorInsertRequestOf,
  interiorOverlayOf,
  interiorRequestIdOf,
  interiorHitSelectsArtboard,
  interiorParentSelectionOf,
  interiorSnapshotNodeAt,
  interiorTextToolbarOf,
} from "../interior-selection.ts";
import {
  interiorAppearanceOf,
  interiorAppearancePatchOf,
  interiorStylePatchIsValid,
  type InteriorAppearance,
} from "@artiflow/domain/interior-appearance";
import { interiorSnapshotNodeOf } from "../interior-appearance-panel.ts";
import {
  interiorInsertPositionOf,
  type InteriorInsertKind,
  type InteriorStructureOp,
} from "@artiflow/domain/interior-insert";
import { interiorPropertiesNodeOf } from "../interior-properties.ts";
import type { InteriorRemovalHandle } from "./useInteriorRemovals.ts";

export function useInteriorEdits({
  placementOf,
  scale,
  sceneWrites,
  interior,
}: {
  placementOf: (id: string) => { readonly x: number; readonly y: number };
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
    requestInteriorStyle,
    beforeInteriorStructure,
    interiorEditing,
    interiorView,
    interiorInsertIdRef,
    setInteriorInsertPending,
    interiorStructureRef,
    setInteriorSelection,
    interiorText,
    removals,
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
  const interiorEditTarget: InteriorEditTarget | null =
    interiorSelectedBox === null || artboardFrame === null
      ? null
      : {
          frameId: interiorSelectedBox.frameId,
          nodeId: interiorSelectedBox.hit.id,
          name: `<${interiorSelectedBox.hit.tag}> in ${artboardFrame.name}`,
        };
  const applyInteriorAppearance = (next: InteriorAppearance) => {
    if (!sceneWrites || interiorEditTarget === null) return;
    const patch = interiorAppearancePatchOf(next);
    if (!interiorStylePatchIsValid(patch)) return;
    requestInteriorStyle(interiorEditTarget, patch);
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
    beforeInteriorStructure("insert");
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
    let removal: ReturnType<NonNullable<typeof removals>["reserve"]> | null = null;
    let removalHandle: InteriorRemovalHandle | undefined;
    if (op === "remove" && removals?.enabled) {
      const recorder = removals;
      if (!recorder.canEdit(interiorSelectedBox.frameId)) return;
      removal = recorder.reserve(interiorSelectedBox.frameId, interiorSelectedBox.hit.id);
      if (removal.status !== "reserved") return;
      removalHandle = removal.handle;
    }
    beforeInteriorStructure(op);
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("insert", interiorSeq.current);
    interiorInsertIdRef.current = requestId;
    setInteriorInsertPending(true);
    interior.track(requestId, [{ kind: op, nodeId: interiorSelectedBox.hit.id }], null, removalHandle);
    try {
      channel.structure(requestId, op, interiorSelectedBox.hit.id);
    } catch (error) {
      removalHandle?.cancel();
      throw error;
    }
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
    interiorEditTarget,
    interiorSelectedBox,
    interiorFocusBox,
    interiorPanelNode,
    interiorAppearanceNode,
    interiorAppearance,
    applyInteriorAppearance,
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
