import {
  artifactControlsOf,
  type ArtifactControls,
  type ArtifactPhase,
  type ControlState,
} from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

export type CanvasAccess = "edit" | "comment" | "view";

export type CanvasControls = {
  readonly editLocked: boolean;
  readonly elementBar: boolean;
  readonly textBar: boolean;
  readonly dragResize: boolean;
  readonly guidesEdit: boolean;
  readonly designSystemEdit: boolean;
  readonly layerReorder: boolean;
};

export type CanvasAccessInput = { access: CanvasAccess; readOnly: boolean };

export const CANVAS_LOCKED_REASON = "This design is read only";
export const CANVAS_STILL_LOADING_REASON = "Still loading";
export const CANVAS_NOTHING_TO_SHOW_REASON = "Nothing to show yet";
export const CANVAS_NOTHING_TO_COMMENT_REASON = "There’s nothing to comment on yet";
export const CANVAS_ADD_FRAME_REASON = "Add a frame first";
export const CANVAS_INLINE_FRAME_REASON = "Select a frame with layers";
export const CANVAS_NOTHING_TO_UNDO_REASON = "Nothing to undo";
export const CANVAS_NOTHING_TO_REDO_REASON = "Nothing to redo";
export const CANVAS_NOT_READY_REASON = "Not ready yet";
export const CANVAS_COMPARE_PLAY_REASON = "Exit comparison first";
export const CANVAS_COMMENT_DRAFT_REASON = "Finish the comment first";
export const CANVAS_INTERACTING_REASON = "Stop interacting first";
export const CANVAS_PREVIEW_FAILED_REASON = "This artboard could not be rendered here; open it with Play.";

export type CanvasPreviewStatus = "loading" | "ready" | "unavailable";

export const frameDoubleClickStartsTextEditOf = (tool: string, readOnly: boolean): boolean =>
  tool === "select" && !readOnly;

export const publishedExportRevisionOf = ({
  publishedArtboards,
  displayedRevisionId,
  liveShareable = false,
}: {
  readonly publishedArtboards: boolean;
  readonly displayedRevisionId: string | null;
  readonly liveShareable?: boolean;
}): string | null => (publishedArtboards && !liveShareable ? displayedRevisionId : null);

export const canvasDownloadOf = (
  control: ControlState,
  facts: { readonly preview: CanvasPreviewStatus; readonly snapshotReady: boolean },
): ControlState => {
  if (control.kind !== "enabled") return control;
  if (facts.preview === "unavailable") return { kind: "blocked", reason: CANVAS_PREVIEW_FAILED_REASON };
  if (facts.preview === "loading" || !facts.snapshotReady)
    return { kind: "blocked", reason: CANVAS_STILL_LOADING_REASON };
  return control;
};

export const canvasEdits = (access: CanvasAccess): boolean => access === "edit";

export const canvasControlsOf = ({ access, readOnly }: CanvasAccessInput): CanvasControls => {
  const edits = canvasEdits(access);
  return {
    editLocked: !edits || readOnly,
    elementBar: edits,
    textBar: edits,
    dragResize: edits,
    guidesEdit: edits,
    designSystemEdit: edits,
    layerReorder: edits,
  };
};

export type CanvasSceneFacts = {
  readonly comparing: boolean;
  readonly oldVersion: boolean;
  readonly frames: number;
  readonly looseNodes: number;
  readonly playable: boolean;
  readonly anchorable: boolean;
  readonly playing?: boolean;
  readonly step?: { readonly index: number; readonly total: number } | null;
  readonly fixedWidth?: boolean;
};

export const canvasPhaseOf = ({ comparing, oldVersion, frames, looseNodes }: CanvasSceneFacts): ArtifactPhase => {
  if (comparing) return "compare";
  if (oldVersion) return "old-version";
  return frames + looseNodes > 0 ? "ready" : "empty";
};

export const narrowEnabled = (control: ControlState, block: boolean, reason: string): ControlState =>
  block && control.kind === "enabled" ? { kind: "blocked", reason } : control;

export const canvasTopControlsOf = ({
  role,
  agentWorking,
  ...facts
}: CanvasSceneFacts & { readonly role: ArtifactAccess; readonly agentWorking: boolean }): ArtifactControls => {
  const base = artifactControlsOf({
    access: role,
    artifact: "canvas",
    entry: "app",
    phase: canvasPhaseOf(facts),
    playing: facts.playing === true,
    agentWorking,
    step: facts.step ?? null,
    fixedWidth: facts.fixedWidth === true,
  });
  return {
    ...base,
    play: narrowEnabled(
      narrowEnabled(base.play, facts.comparing, CANVAS_COMPARE_PLAY_REASON),
      !facts.playable,
      CANVAS_NOTHING_TO_SHOW_REASON,
    ),
    comment: narrowEnabled(base.comment, !facts.anchorable, CANVAS_NOTHING_TO_COMMENT_REASON),
  };
};

export const canvasArrangeOf = (control: ControlState, editLocked: boolean): ControlState =>
  narrowEnabled(control, editLocked, CANVAS_LOCKED_REASON);

export const canvasLockedReason = (control: ControlState, editLocked: boolean): string | null => {
  if (control.kind === "blocked") return control.reason;
  if (control.kind === "absent") return null;
  return editLocked ? CANVAS_LOCKED_REASON : null;
};

export type CanvasPageActions = {
  readonly visible: boolean;
  readonly create: ControlState;
  readonly blocked: string | null;
};

export const canvasPageActionsOf = (controls: ArtifactControls, editLocked: boolean): CanvasPageActions => {
  if (controls.addPage.kind === "absent") {
    return { visible: false, create: { kind: "absent" }, blocked: null };
  }
  const blocked = canvasLockedReason(controls.edit, editLocked);
  const createReason = controls.addPage.kind === "blocked" ? controls.addPage.reason : blocked;
  return {
    visible: true,
    create: createReason === null ? { kind: "enabled" } : { kind: "blocked", reason: createReason },
    blocked,
  };
};

export const canvasLayerDragOf = (controls: CanvasControls): boolean => controls.layerReorder && !controls.editLocked;
