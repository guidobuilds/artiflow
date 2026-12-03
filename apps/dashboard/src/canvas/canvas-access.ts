export type CanvasAccess = "edit" | "comment" | "view";

export type CanvasControls = {
  readonly editLocked: boolean;
  readonly inspector: boolean;
  readonly elementBar: boolean;
  readonly textBar: boolean;
  readonly dragResize: boolean;
  readonly pageMenu: boolean;
  readonly toolActions: boolean;
  readonly artboardLock: boolean;
  readonly artboardMoveToPage: boolean;
  readonly guidesEdit: boolean;
  readonly designSystemEdit: boolean;
  readonly saveStatus: boolean;
  readonly layerReorder: boolean;
  readonly deleteArtifact: boolean;
};

export type CanvasAccessInput = { access: CanvasAccess; readOnly: boolean };

export const canvasEdits = (access: CanvasAccess): boolean => access === "edit";

export const canvasControlsOf = ({ access, readOnly }: CanvasAccessInput): CanvasControls => {
  const edits = canvasEdits(access);
  return {
    editLocked: !edits || readOnly,
    inspector: edits,
    elementBar: edits,
    textBar: edits,
    dragResize: edits,
    pageMenu: edits,
    toolActions: edits,
    artboardLock: edits,
    artboardMoveToPage: edits,
    guidesEdit: edits,
    designSystemEdit: edits,
    saveStatus: edits,
    layerReorder: edits,
    deleteArtifact: edits,
  };
};
