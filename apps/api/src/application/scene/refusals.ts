import type { SceneRefusalBody } from "@artiflow/domain/scene-handlers";

import type { SceneFailure } from "./port.ts";

export const failureRefusal = (failure: SceneFailure, artifactId?: string): SceneRefusalBody => {
  const detail: Record<string, unknown> = artifactId === undefined ? {} : { artifactId };
  if (failure.artifactKind !== undefined) detail.kind = failure.artifactKind;
  if (failure.currentSeq !== undefined) detail.currentSeq = failure.currentSeq;
  if (failure.opIndex !== undefined) detail.opIndex = failure.opIndex;
  if (failure.currentHtmlDigest !== undefined) detail.currentHtmlDigest = failure.currentHtmlDigest;
  if (failure.artboard !== undefined) detail.artboard = failure.artboard;
  if (failure.reservationId !== undefined) detail.reservationId = failure.reservationId;
  if (failure.unavailable !== undefined) detail.unavailable = failure.unavailable;
  if (failure.remaining !== undefined) detail.remaining = failure.remaining;
  if (failure.generation !== undefined) detail.generation = failure.generation;
  if (failure.replayed !== undefined) detail.replayed = failure.replayed;
  if (failure.retryable !== undefined) detail.retryable = failure.retryable;
  if (failure.currentProgressSeq !== undefined) detail.currentProgressSeq = failure.currentProgressSeq;
  if (failure.status !== undefined) detail.status = failure.status;
  if (failure.projection !== undefined) detail.projection = failure.projection;
  return {
    error: failure.kind === "operation_rejected" ? "invalid_operation" : failure.kind,
    message: failure.reason,
    ...detail,
  };
};

export const sceneFailureRefusal = (failure: SceneFailure, artifactId: string): SceneRefusalBody =>
  failure.kind === "error"
    ? {
        error: "invalid_scene",
        message: failure.reason === "snapshot_is_not_valid_scene" ? "malformed_scene" : failure.reason,
        artifactId,
      }
    : failureRefusal(failure, artifactId);
