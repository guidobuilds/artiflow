import {
  generationFailure,
  generationOk,
  parseGenerationIntent,
  type GenerationCurrentIntent,
  type GenerationResult,
  type GenerationUnavailable,
} from "./model.ts";
import type { GenerationBatchRecord } from "./store.ts";

export type GenerationDeliveryBlock = {
  sessionId: string;
  nextIntent?: GenerationCurrentIntent | null;
  close?: boolean;
};

export type ParsedGenerationBlock = {
  sessionId: string;
  nextIntent: { present: boolean; value: GenerationCurrentIntent | null };
  close: boolean;
};

export type GenerationBatchReplay =
  "payload_mismatch" | "replay_rejection" | "recover_content" | "complete_session" | "replay_result";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const parseGenerationBlock = (raw: unknown): GenerationResult<ParsedGenerationBlock> => {
  if (!isRecord(raw)) return generationFailure("generation_session_required", "generation_session_required");
  if (typeof raw.sessionId !== "string" || raw.sessionId.length === 0)
    return generationFailure("generation_session_required", "generation_session_required");
  let nextIntent: ParsedGenerationBlock["nextIntent"] = { present: false, value: null };
  if (raw.nextIntent !== undefined) {
    const parsed = parseGenerationIntent(raw.nextIntent);
    if (!parsed.ok) return parsed;
    nextIntent = { present: true, value: parsed.value };
  }
  let close = false;
  if (raw.close !== undefined) {
    if (typeof raw.close !== "boolean") return generationFailure("validation", "close_invalid");
    close = raw.close;
  }
  if (close && nextIntent.present && nextIntent.value !== null)
    return generationFailure("validation", "close_conflicts_with_intent");
  return generationOk({ sessionId: raw.sessionId, nextIntent, close });
};

export const generationBlockPayload = (block: ParsedGenerationBlock) => ({
  close: block.close,
  ...(block.nextIntent.present ? { nextIntent: block.nextIntent.value } : {}),
});

const REPLAY_BY_STATUS: Record<GenerationBatchRecord["status"], GenerationBatchReplay> = {
  rejected: "replay_rejection",
  pending: "recover_content",
  content_applied: "complete_session",
  completed: "replay_result",
};

export const generationBatchReplayOf = (
  existing: Pick<GenerationBatchRecord, "payloadDigest" | "status">,
  payloadDigest: string,
): GenerationBatchReplay =>
  existing.payloadDigest === payloadDigest ? REPLAY_BY_STATUS[existing.status] : "payload_mismatch";

export const hasStoredResult = (
  record: GenerationBatchRecord | null,
): record is GenerationBatchRecord & { status: "content_applied" | "completed" } =>
  record !== null && record.status !== "pending" && record.status !== "rejected";

export const unavailableReservationsReason = (unavailable: readonly GenerationUnavailable[]): string =>
  unavailable.length === 1 ? `reservation_${unavailable[0]?.reason}` : "reservation_unavailable";
