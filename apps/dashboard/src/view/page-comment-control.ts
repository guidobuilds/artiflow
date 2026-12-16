import type { ArtifactPhase, ControlState } from "@artiflow/domain/artifact-controls";

export const effectiveCommentControl = (
  control: ControlState,
  pageCanComment: boolean,
  phase: ArtifactPhase,
): ControlState => {
  if (phase !== "ready") return control;
  if (control.kind === "absent") return control;
  if (pageCanComment) return control;
  return { kind: "absent" };
};
