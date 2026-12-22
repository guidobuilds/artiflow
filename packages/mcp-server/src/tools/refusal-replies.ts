import type { SceneRefusalBody } from "@artiflow/domain/scene-handlers";
import { refusal, type ToolReply } from "@artiflow/mcp-server/constants";
import { recoveryFor, type RecoveryRequest } from "../recovery.ts";

export type DocumentRefusal = {
  ok: false;
  kind: string;
  reason: string;
  currentSeq?: number;
  opIndex?: number;
  blockId?: string;
  currentHash?: string;
  currentRev?: number;
  nearest?: readonly { blockId: string; line: number; hash: string; rev: number }[];
  artifactKind?: string;
  reservationId?: string;
  unavailable?: readonly { reservationId: string; reason: string }[];
  remaining?: readonly string[];
  generation?: unknown;
  replayed?: boolean;
  retryable?: boolean;
  currentProgressSeq?: number;
  status?: string;
  projection?: unknown;
  formatVersion?: unknown;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
};

export const documentFailure = (
  failure: DocumentRefusal,
  artifactId?: string,
  context?: { tool: string; request: RecoveryRequest },
): ToolReply => {
  const detail: Record<string, unknown> = artifactId === undefined ? {} : { artifactId };
  if (failure.artifactKind !== undefined) detail.kind = failure.artifactKind;
  if (failure.currentSeq !== undefined) detail.currentSeq = failure.currentSeq;
  if (failure.opIndex !== undefined) detail.opIndex = failure.opIndex;
  if (failure.blockId !== undefined) detail.blockId = failure.blockId;
  if (failure.currentHash !== undefined) detail.currentHash = failure.currentHash;
  if (failure.currentRev !== undefined) detail.currentRev = failure.currentRev;
  if (failure.nearest !== undefined) detail.nearest = failure.nearest;
  if (failure.reservationId !== undefined) detail.reservationId = failure.reservationId;
  if (failure.unavailable !== undefined) detail.unavailable = failure.unavailable;
  if (failure.remaining !== undefined) detail.remaining = failure.remaining;
  if (failure.generation !== undefined) detail.generation = failure.generation;
  if (failure.replayed !== undefined) detail.replayed = failure.replayed;
  if (failure.retryable !== undefined) detail.retryable = failure.retryable;
  if (failure.currentProgressSeq !== undefined) detail.currentProgressSeq = failure.currentProgressSeq;
  if (failure.status !== undefined) detail.status = failure.status;
  if (failure.projection !== undefined) detail.projection = failure.projection;
  if (failure.formatVersion !== undefined) detail.formatVersion = failure.formatVersion;
  if (failure.expectedFormatVersion !== undefined) detail.expectedFormatVersion = failure.expectedFormatVersion;
  if (failure.actualFormatVersion !== undefined) detail.actualFormatVersion = failure.actualFormatVersion;
  const error = failure.kind === "operation_rejected" ? "invalid_operation" : failure.kind;
  return refusal(
    error,
    failure.reason,
    detail,
    context === undefined
      ? undefined
      : recoveryFor(context.tool, { error, message: failure.reason, ...detail }, context.request),
  );
};

export const sceneRefusalOf = (
  body: SceneRefusalBody,
  context?: { tool: string; request: RecoveryRequest },
): ToolReply => {
  const { error, message, ...extra } = body;
  return refusal(
    error,
    message,
    extra,
    context === undefined ? undefined : recoveryFor(context.tool, { error, message, ...extra }, context.request),
  );
};
