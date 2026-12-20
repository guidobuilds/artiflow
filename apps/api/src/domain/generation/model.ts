import { randomBytes } from "node:crypto";

import type { DocV2Document } from "@artiflow/domain/doc-v2";
import type {
  GenerationProjectionRefusal,
  ShareableDocument,
  ShareableScene,
} from "@artiflow/domain/generation-projection";

import { MAIN_TAB_ID, isTabId, operationDigest } from "../documents/service.ts";

export const GENERATION_KINDS = ["markdown", "canvas"] as const;
export const GENERATION_STATUSES = ["active", "completed", "cancelled", "failed"] as const;
export const GENERATION_ACTIVITIES = ["working", "idle"] as const;
export const GENERATION_RESERVATION_STATES = ["pending", "completed", "withdrawn"] as const;
export const GENERATION_REQUEST_OPERATIONS = ["start", "update"] as const;
export const GENERATION_RESERVATION_TYPES = [
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "taskList",
  "codeBlock",
  "mermaidBlock",
  "mathBlock",
  "table",
] as const;

export const GENERATION_LABEL_MAX_CHARS = 200;
export const GENERATION_OUTLINE_MAX_ITEMS = 20;
export const GENERATION_APPEND_MAX_ITEMS = 20;
export const GENERATION_PLAN_MAX_RESERVATIONS = 100;
export const GENERATION_TITLE_MAX_CHARS = 200;
export const GENERATION_IDEMPOTENCY_KEY_MAX_CHARS = 200;
export const GENERATION_PENDING_MARKER = "> [!pending]";
export const CANVAS_INITIAL_PAGE_ID = "page-1";
export const CANVAS_INITIAL_PAGE_NAME = "Page 1";
export const CANVAS_FRAME_ID_PATTERN = /^frm_[0-9a-f]{8}$/;
export const GENERATION_DOCUMENT_AUTHOR_ID_PREFIX = "generation:";
export const EDIT_ANNOUNCEMENT_TTL_MS = 30_000;
export const EDIT_ANNOUNCEMENT_TARGET_KINDS = [
  "insert-block",
  "replace-block",
  "add-frame",
  "edit-frame",
  "move-frame",
] as const;
export const DOCUMENT_BLOCK_ID_PATTERN = /^b_[0-9a-f]{8}$/;

export type EditAnnouncementTargetKind = (typeof EDIT_ANNOUNCEMENT_TARGET_KINDS)[number];

export type EditAnnouncementTarget =
  | { kind: "insert-block"; afterBlockId?: string }
  | { kind: "replace-block"; blockId: string }
  | { kind: "add-frame"; pageId?: string; placement?: GenerationReservationPlacement }
  | { kind: "edit-frame"; frameId: string }
  | { kind: "move-frame"; frameId: string };

export type EditAnnouncementRecord = {
  announcementId: string;
  artifactId: string;
  ownerId: string;
  tabId: string;
  kind: GenerationKind;
  target: EditAnnouncementTarget;
  createdAt: Date;
  expiresAt: Date;
};

export type GenerationKind = (typeof GENERATION_KINDS)[number];
export type GenerationStatus = (typeof GENERATION_STATUSES)[number];
export type GenerationActivity = (typeof GENERATION_ACTIVITIES)[number];
export type GenerationReservationState = (typeof GENERATION_RESERVATION_STATES)[number];
export type GenerationRequestOperation = (typeof GENERATION_REQUEST_OPERATIONS)[number];

export type GenerationReservationPlacement = {
  pageId?: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type GenerationReservation = {
  id: string;
  label: string;
  state: GenerationReservationState;
  placement?: GenerationReservationPlacement;
  type?: string;
  level?: number;
  guard?: string;
  withdrawnExplicitly?: boolean;
};

export type GenerationCurrentIntent = {
  label: string;
  reservationId?: string;
};

export type GenerationReservationRequest = {
  label: string;
  placement?: GenerationReservationPlacement;
  type?: string;
  level?: number;
};

export type ShareableDocV2 = {
  formatVersion: 2;
  doc: DocV2Document;
};

export type GenerationOutline = {
  provided: boolean;
  entries: readonly GenerationReservationRequest[];
};

export type GenerationShareable = ShareableDocument | ShareableDocV2 | ShareableScene;

export const isShareableDocV2 = (shareable: GenerationShareable): shareable is ShareableDocV2 =>
  !("text" in shareable) && !("scene" in shareable) && shareable.formatVersion === 2 && "doc" in shareable;

export type GenerationSessionRecord = {
  id: string;
  artifactId: string;
  ownerId: string;
  tabId: string;
  kind: GenerationKind;
  title: string | null;
  status: GenerationStatus;
  activity: GenerationActivity;
  currentIntent: GenerationCurrentIntent | null;
  reservations: readonly GenerationReservation[];
  progressSeq: number;
  shareableSeq: number;
  shareable: GenerationShareable;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
};

export type GenerationSnapshot = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: GenerationKind;
  formatVersion?: 2;
  title: string | null;
  status: GenerationStatus;
  activity: GenerationActivity;
  currentIntent: GenerationCurrentIntent | null;
  progressSeq: number;
  shareableSeq: number;
  reservations: readonly GenerationReservation[];
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  closedAt: string | null;
};

export type GenerationUnavailableReason = "not_in_plan" | "already_delivered" | "withdrawn";

export type GenerationUnavailable = {
  reservationId: string;
  reason: GenerationUnavailableReason;
};

export type GenerationErrorKind =
  | "validation"
  | "not_found"
  | "forbidden"
  | "wrong_kind"
  | "conflict"
  | "request_payload_mismatch"
  | "operation_rejected"
  | "generation_session_required"
  | "error";

export type GenerationFailure = {
  ok: false;
  kind: GenerationErrorKind;
  reason: string;
  retryable?: boolean;
  currentProgressSeq?: number;
  currentSeq?: number;
  reservationId?: string;
  unavailable?: readonly GenerationUnavailable[];
  status?: GenerationStatus;
  opIndex?: number;
  projection?: GenerationProjectionRefusal;
};

export type GenerationResult<T> = { ok: true; value: T } | GenerationFailure;

export const generationOk = <T>(value: T): GenerationResult<T> => ({ ok: true, value });

export const generationFailure = (
  kind: GenerationErrorKind,
  reason: string,
  extra: Omit<GenerationFailure, "ok" | "kind" | "reason"> = {},
): GenerationFailure => ({ ok: false, kind, reason, ...extra });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasLineBreak = (value: string): boolean => /[\r\n]/.test(value);

export function normalizeGenerationTabId(value: unknown): GenerationResult<string> {
  if (value === undefined) return generationOk(MAIN_TAB_ID);
  if (typeof value !== "string" || !isTabId(value)) return generationFailure("validation", "tab_id_invalid");
  return generationOk(value);
}

export function parseGenerationKind(value: unknown): GenerationResult<GenerationKind> {
  if (typeof value !== "string" || !(GENERATION_KINDS as readonly string[]).includes(value))
    return generationFailure("validation", "generation_kind_unsupported");
  return generationOk(value as GenerationKind);
}

export function parseGenerationTitle(value: unknown): GenerationResult<string> {
  if (typeof value !== "string") return generationFailure("validation", "title_invalid");
  if (hasLineBreak(value)) return generationFailure("validation", "title_is_one_line");
  const title = value.trim();
  if (title.length === 0 || title.length > GENERATION_TITLE_MAX_CHARS)
    return generationFailure("validation", "title_invalid");
  return generationOk(title);
}

export function parseGenerationLabel(value: unknown): GenerationResult<string> {
  if (typeof value !== "string") return generationFailure("validation", "reservation_label_invalid");
  if (hasLineBreak(value)) return generationFailure("validation", "reservation_label_is_one_line");
  const label = value.trim();
  if (label.length === 0 || label.length > GENERATION_LABEL_MAX_CHARS)
    return generationFailure("validation", "reservation_label_invalid");
  return generationOk(label);
}

export function parseGenerationIdempotencyKey(value: unknown): GenerationResult<string> {
  if (typeof value !== "string") return generationFailure("validation", "idempotency_key_invalid");
  if (value.length === 0 || value.length > GENERATION_IDEMPOTENCY_KEY_MAX_CHARS || hasLineBreak(value))
    return generationFailure("validation", "idempotency_key_invalid");
  return generationOk(value);
}

const PLACEMENT_KEYS = new Set(["pageId", "x", "y", "w", "h"]);

export function parseGenerationPlacement(value: unknown): GenerationResult<GenerationReservationPlacement | undefined> {
  if (value === undefined) return generationOk(undefined);
  if (!isRecord(value)) return generationFailure("validation", "reservation_placement_invalid");
  if (Object.keys(value).some((key) => !PLACEMENT_KEYS.has(key)))
    return generationFailure("validation", "reservation_placement_invalid");
  const { pageId, x, y, w, h } = value;
  if (pageId !== undefined && (typeof pageId !== "string" || pageId.trim().length === 0))
    return generationFailure("validation", "reservation_placement_invalid");
  const finite = (entry: unknown): entry is number => typeof entry === "number" && Number.isFinite(entry);
  if (!finite(x) || !finite(y) || !finite(w) || !finite(h))
    return generationFailure("validation", "reservation_placement_invalid");
  if (w <= 0 || h <= 0) return generationFailure("validation", "reservation_placement_invalid");
  return generationOk({
    ...(pageId === undefined ? {} : { pageId }),
    x,
    y,
    w,
    h,
  });
}

const parseReservationPlacementForKind = (
  kind: GenerationKind,
  value: unknown,
): GenerationResult<GenerationReservationPlacement | undefined> => {
  if (value === undefined) return generationOk(undefined);
  if (kind !== "canvas") return generationFailure("validation", "reservation_placement_requires_canvas");
  const placement = parseGenerationPlacement(value);
  if (!placement.ok) return placement;
  if (placement.value === undefined) return placement;
  if (placement.value.pageId !== undefined && placement.value.pageId !== CANVAS_INITIAL_PAGE_ID)
    return generationFailure("validation", "reservation_placement_page_unknown");
  return placement;
};

const parseReservationType = (
  kind: GenerationKind,
  value: Record<string, unknown>,
): GenerationResult<{ type?: string; level?: number }> => {
  if (value.type === undefined && value.level === undefined) return generationOk({});
  if (kind !== "markdown") return generationFailure("validation", "reservation_type_requires_document");
  const type = value.type;
  if (typeof type !== "string" || !(GENERATION_RESERVATION_TYPES as readonly string[]).includes(type))
    return generationFailure("validation", "reservation_type_invalid");
  if (type !== "heading") {
    if (value.level !== undefined) return generationFailure("validation", "reservation_level_invalid");
    return generationOk({ type });
  }
  const level = value.level ?? 2;
  if (!Number.isSafeInteger(level) || (level as number) < 1 || (level as number) > 6)
    return generationFailure("validation", "reservation_level_invalid");
  return generationOk({ type, level: level as number });
};

const parseReservationRequest = (
  kind: GenerationKind,
  value: unknown,
): GenerationResult<GenerationReservationRequest> => {
  if (!isRecord(value)) return generationFailure("validation", "reservation_request_invalid");
  if (Object.keys(value).some((key) => key !== "label" && key !== "placement" && key !== "type" && key !== "level"))
    return generationFailure("validation", "reservation_request_invalid");
  const label = parseGenerationLabel(value.label);
  if (!label.ok) return label;
  const placement = parseReservationPlacementForKind(kind, value.placement);
  if (!placement.ok) return placement;
  const typed = parseReservationType(kind, value);
  if (!typed.ok) return typed;
  return generationOk({
    label: label.value,
    ...(placement.value === undefined ? {} : { placement: placement.value }),
    ...(typed.value.type === undefined ? {} : { type: typed.value.type }),
    ...(typed.value.level === undefined ? {} : { level: typed.value.level }),
  });
};

export function parseGenerationOutline(kind: GenerationKind, value: unknown): GenerationResult<GenerationOutline> {
  if (value === undefined) return generationOk({ provided: false, entries: [] });
  if (!Array.isArray(value)) return generationFailure("validation", "outline_invalid");
  if (value.length === 0) return generationFailure("validation", "outline_is_empty");
  if (value.length > GENERATION_OUTLINE_MAX_ITEMS)
    return generationFailure("validation", "outline_exceeds_section_cap");
  const entries: GenerationReservationRequest[] = [];
  for (const entry of value) {
    const parsed = parseReservationRequest(kind, entry);
    if (!parsed.ok) return parsed;
    entries.push(parsed.value);
  }
  return generationOk({ provided: true, entries });
}

const parseReservationRequestStructure = (value: unknown): GenerationResult<GenerationReservationRequest> => {
  if (!isRecord(value)) return generationFailure("validation", "reservation_request_invalid");
  if (Object.keys(value).some((key) => key !== "label" && key !== "placement" && key !== "type" && key !== "level"))
    return generationFailure("validation", "reservation_request_invalid");
  const label = parseGenerationLabel(value.label);
  if (!label.ok) return label;
  const placement = parseGenerationPlacement(value.placement);
  if (!placement.ok) return placement;
  const typed = parseReservationType("markdown", value);
  if (!typed.ok) return typed;
  return generationOk({
    label: label.value,
    ...(placement.value === undefined ? {} : { placement: placement.value }),
    ...(typed.value.type === undefined ? {} : { type: typed.value.type }),
    ...(typed.value.level === undefined ? {} : { level: typed.value.level }),
  });
};

export function parseGenerationReservationRequestsStructure(
  value: unknown,
): GenerationResult<readonly GenerationReservationRequest[]> {
  if (!Array.isArray(value) || value.length === 0) return generationFailure("validation", "reservations_required");
  if (value.length > GENERATION_APPEND_MAX_ITEMS)
    return generationFailure("validation", "reservations_exceed_append_cap");
  const entries: GenerationReservationRequest[] = [];
  for (const entry of value) {
    const parsed = parseReservationRequestStructure(entry);
    if (!parsed.ok) return parsed;
    entries.push(parsed.value);
  }
  return generationOk(entries);
}

export function validateGenerationRequestsForKind(
  kind: GenerationKind,
  requests: readonly GenerationReservationRequest[],
): GenerationResult<readonly GenerationReservationRequest[]> {
  for (const request of requests) {
    if (request.placement === undefined) continue;
    if (kind !== "canvas") return generationFailure("validation", "reservation_placement_requires_canvas");
    if (request.placement.pageId !== undefined && request.placement.pageId !== CANVAS_INITIAL_PAGE_ID)
      return generationFailure("validation", "reservation_placement_page_unknown");
  }
  return generationOk(requests);
}

export function parseGenerationReservationRequests(
  kind: GenerationKind,
  value: unknown,
): GenerationResult<readonly GenerationReservationRequest[]> {
  const parsed = parseGenerationReservationRequestsStructure(value);
  if (!parsed.ok) return parsed;
  return validateGenerationRequestsForKind(kind, parsed.value);
}

export function parseGenerationWithdrawIds(value: unknown): GenerationResult<readonly string[]> {
  if (!Array.isArray(value) || value.length === 0) return generationFailure("validation", "withdraw_ids_required");
  if (value.length > GENERATION_PLAN_MAX_RESERVATIONS)
    return generationFailure("validation", "withdraw_ids_exceed_cap");
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || entry.trim() !== entry)
      return generationFailure("validation", "withdraw_ids_invalid");
    if (seen.has(entry)) return generationFailure("validation", "withdraw_ids_duplicate");
    seen.add(entry);
    ids.push(entry);
  }
  return generationOk(ids);
}

export function parseGenerationIntent(value: unknown): GenerationResult<GenerationCurrentIntent | null> {
  if (value === null) return generationOk(null);
  if (!isRecord(value)) return generationFailure("validation", "intent_invalid");
  if (Object.keys(value).some((key) => key !== "label" && key !== "reservationId"))
    return generationFailure("validation", "intent_invalid");
  if (typeof value.label !== "string") return generationFailure("validation", "intent_label_invalid");
  if (hasLineBreak(value.label)) return generationFailure("validation", "intent_label_is_one_line");
  const label = value.label.trim();
  if (label.length === 0 || label.length > GENERATION_LABEL_MAX_CHARS)
    return generationFailure("validation", "intent_label_invalid");
  const reservationId = value.reservationId;
  if (reservationId !== undefined && (typeof reservationId !== "string" || reservationId.length === 0))
    return generationFailure("validation", "intent_reservation_invalid");
  return generationOk({
    label,
    ...(reservationId === undefined ? {} : { reservationId }),
  });
}

export function parseGenerationActivity(value: unknown): GenerationResult<GenerationActivity> {
  if (typeof value !== "string" || !(GENERATION_ACTIVITIES as readonly string[]).includes(value))
    return generationFailure("validation", "activity_invalid");
  return generationOk(value as GenerationActivity);
}

export function generationIntentEquals(
  left: GenerationCurrentIntent | null,
  right: GenerationCurrentIntent | null,
): boolean {
  if (left === null || right === null) return left === right;
  return left.label === right.label && left.reservationId === right.reservationId;
}

export function newCanvasReservationId(taken: ReadonlySet<string>): string {
  let id = `frm_${randomBytes(4).toString("hex")}`;
  while (taken.has(id)) id = `frm_${randomBytes(4).toString("hex")}`;
  return id;
}

const targetIdOf = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed !== value || trimmed.length > 200 || hasLineBreak(trimmed)) return null;
  return trimmed;
};

const parseAnnouncementPlacement = (value: unknown): GenerationResult<GenerationReservationPlacement | undefined> => {
  if (value === undefined) return generationOk(undefined);
  if (!isRecord(value)) return generationFailure("validation", "edit_announcement_placement_invalid");
  if (Object.keys(value).some((key) => key !== "x" && key !== "y" && key !== "w" && key !== "h"))
    return generationFailure("validation", "edit_announcement_placement_invalid");
  const { x, y, w, h } = value;
  const finite = (entry: unknown): entry is number => typeof entry === "number" && Number.isFinite(entry);
  if (!finite(x) || !finite(y) || !finite(w) || !finite(h) || w <= 0 || h <= 0)
    return generationFailure("validation", "edit_announcement_placement_invalid");
  return generationOk({ x, y, w, h });
};

export function parseEditAnnouncementTarget(value: unknown): GenerationResult<EditAnnouncementTarget> {
  if (!isRecord(value)) return generationFailure("validation", "edit_announcement_target_invalid");
  const kind = value.kind;
  if (typeof kind !== "string" || !(EDIT_ANNOUNCEMENT_TARGET_KINDS as readonly string[]).includes(kind))
    return generationFailure("validation", "edit_announcement_target_invalid");
  const keysOf = (allowed: readonly string[]): boolean => Object.keys(value).every((key) => allowed.includes(key));
  if (kind === "insert-block") {
    if (!keysOf(["kind", "afterBlockId"])) return generationFailure("validation", "edit_announcement_target_invalid");
    if (value.afterBlockId === undefined) return generationOk({ kind: "insert-block" });
    if (typeof value.afterBlockId !== "string" || !DOCUMENT_BLOCK_ID_PATTERN.test(value.afterBlockId))
      return generationFailure("validation", "edit_announcement_block_id_invalid");
    return generationOk({ kind: "insert-block", afterBlockId: value.afterBlockId });
  }
  if (kind === "replace-block") {
    if (!keysOf(["kind", "blockId"])) return generationFailure("validation", "edit_announcement_target_invalid");
    if (typeof value.blockId !== "string" || !DOCUMENT_BLOCK_ID_PATTERN.test(value.blockId))
      return generationFailure("validation", "edit_announcement_block_id_invalid");
    return generationOk({ kind: "replace-block", blockId: value.blockId });
  }
  if (kind === "add-frame") {
    if (!keysOf(["kind", "pageId", "placement"]))
      return generationFailure("validation", "edit_announcement_target_invalid");
    const pageId = value.pageId === undefined ? undefined : targetIdOf(value.pageId);
    if (value.pageId !== undefined && pageId === null)
      return generationFailure("validation", "edit_announcement_page_id_invalid");
    const placement = parseAnnouncementPlacement(value.placement);
    if (!placement.ok) return placement;
    return generationOk({
      kind: "add-frame",
      ...(pageId === undefined || pageId === null ? {} : { pageId }),
      ...(placement.value === undefined ? {} : { placement: placement.value }),
    });
  }
  if (kind === "edit-frame" || kind === "move-frame") {
    if (!keysOf(["kind", "frameId"])) return generationFailure("validation", "edit_announcement_target_invalid");
    const frameId = targetIdOf(value.frameId);
    if (frameId === null) return generationFailure("validation", "edit_announcement_frame_id_invalid");
    return generationOk({ kind, frameId });
  }
  return generationFailure("validation", "edit_announcement_target_invalid");
}

export const editAnnouncementTargetIsBlock = (target: EditAnnouncementTarget): boolean =>
  target.kind === "insert-block" || target.kind === "replace-block";

export type GenerationTargetDescriptor = { sessionId: string } | { artifactId: string; tabId: string };

export type NormalizedGenerationMutation =
  | { kind: "activity"; activity: GenerationActivity }
  | { kind: "intent"; intent: GenerationCurrentIntent | null }
  | { kind: "append"; requests: readonly GenerationReservationRequest[] }
  | { kind: "withdraw"; reservationIds: readonly string[] }
  | { kind: "cancel" }
  | { kind: "fail" }
  | { kind: "complete" }
  | { kind: "resume" };

export const generationStartPayloadDigest = (input: {
  kind: GenerationKind;
  title: string;
  tabId: string;
  outline: GenerationOutline;
}): string =>
  operationDigest({
    operation: "start",
    kind: input.kind,
    title: input.title,
    tabId: input.tabId,
    outlineProvided: input.outline.provided,
    outline: input.outline.entries.map((entry) => ({
      label: entry.label,
      placement: entry.placement ?? null,
      ...(entry.type === undefined ? {} : { type: entry.type }),
      ...(entry.level === undefined ? {} : { level: entry.level }),
    })),
  });

export const generationUpdatePayloadDigest = (
  target: GenerationTargetDescriptor,
  mutation: NormalizedGenerationMutation,
): string =>
  operationDigest({
    operation: "update",
    target,
    mutation:
      mutation.kind === "append"
        ? {
            kind: mutation.kind,
            requests: mutation.requests.map((entry) => ({
              label: entry.label,
              placement: entry.placement ?? null,
              ...(entry.type === undefined ? {} : { type: entry.type }),
              ...(entry.level === undefined ? {} : { level: entry.level }),
            })),
          }
        : mutation,
  });

export const generationDocumentAuthorId = (sessionId: string): string =>
  `${GENERATION_DOCUMENT_AUTHOR_ID_PREFIX}${sessionId}`;
