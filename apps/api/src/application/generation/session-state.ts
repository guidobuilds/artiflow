import {
  GENERATION_PLAN_MAX_RESERVATIONS,
  generationFailure,
  generationIntentEquals,
  isShareableDoc,
  type GenerationActivity,
  type GenerationCurrentIntent,
  type GenerationFailure,
  type GenerationReservation,
  type GenerationSessionRecord,
  type GenerationShareable,
  type GenerationSnapshot,
  type GenerationUnavailable,
} from "./model.ts";
import {
  appendShareablePlaceholders,
  withdrawShareableReservations,
  type ShareablePlaceholderInput,
} from "./shareable.ts";

export type GenerationSessionTransition =
  | { kind: "noop" }
  | { kind: "write"; session: GenerationSessionRecord }
  | { kind: "refusal"; failure: GenerationFailure };

const refuse = (failure: GenerationFailure): GenerationSessionTransition => ({ kind: "refusal", failure });
const noop = (): GenerationSessionTransition => ({ kind: "noop" });
const write = (session: GenerationSessionRecord): GenerationSessionTransition => ({ kind: "write", session });

const copyPlacement = <T extends GenerationReservation>(reservation: T): T => ({
  ...reservation,
  ...(reservation.placement === undefined ? {} : { placement: { ...reservation.placement } }),
});

const copyIntent = (intent: GenerationCurrentIntent | null): GenerationCurrentIntent | null => {
  if (intent === null) return null;
  if (intent.reservationId === undefined) return { label: intent.label };
  return { label: intent.label, reservationId: intent.reservationId };
};

const activeGuard = (current: GenerationSessionRecord): GenerationSessionTransition | null =>
  current.status === "active"
    ? null
    : refuse(generationFailure("conflict", "generation_not_active", { status: current.status }));

export const hasPendingReservations = (session: GenerationSessionRecord): boolean =>
  session.reservations.some((reservation) => reservation.state === "pending");

export const pendingReservationIds = (session: GenerationSessionRecord): string[] =>
  session.reservations.filter((reservation) => reservation.state === "pending").map((reservation) => reservation.id);

export const snapshotOf = (session: GenerationSessionRecord): GenerationSnapshot => ({
  sessionId: session.id,
  artifactId: session.artifactId,
  tabId: session.tabId,
  kind: session.kind,
  ...(isShareableDoc(session.shareable) ? { formatVersion: 2 as const } : {}),
  title: session.title,
  status: session.status,
  activity: session.activity,
  currentIntent: copyIntent(session.currentIntent),
  progressSeq: session.progressSeq,
  shareableSeq: session.shareableSeq,
  reservations: session.reservations.map((reservation) => copyPlacement(reservation)),
  createdAt: session.createdAt.toISOString(),
  updatedAt: session.updatedAt.toISOString(),
  lastActivityAt: session.lastActivityAt.toISOString(),
  closedAt: session.closedAt === null ? null : session.closedAt.toISOString(),
});

export function nextGenerationActivity(
  current: GenerationSessionRecord,
  activity: GenerationActivity,
  now: Date,
): GenerationSessionTransition {
  const blocked = activeGuard(current);
  if (blocked !== null) return blocked;
  if (current.activity === activity) return noop();
  return write({
    ...current,
    activity,
    lastActivityAt: now,
    updatedAt: now,
    progressSeq: current.progressSeq + 1,
  });
}

const unavailableReasonOf = (reservation: GenerationReservation | undefined): GenerationUnavailable["reason"] => {
  if (reservation === undefined) return "not_in_plan";
  return reservation.state === "completed" ? "already_delivered" : "withdrawn";
};

export function nextGenerationIntent(
  current: GenerationSessionRecord,
  intent: GenerationCurrentIntent | null,
  now: Date,
): GenerationSessionTransition {
  const blocked = activeGuard(current);
  if (blocked !== null) return blocked;
  if (intent !== null && intent.reservationId !== undefined) {
    const target = current.reservations.find((reservation) => reservation.id === intent.reservationId);
    if (target === undefined || target.state !== "pending") {
      const reason = unavailableReasonOf(target);
      const unavailable: GenerationUnavailable = { reservationId: intent.reservationId, reason };
      return refuse(
        generationFailure("operation_rejected", "reservation_unavailable", {
          reservationId: intent.reservationId,
          unavailable: [unavailable],
        }),
      );
    }
  }
  if (generationIntentEquals(current.currentIntent, intent)) return noop();
  return write({
    ...current,
    currentIntent: copyIntent(intent),
    lastActivityAt: now,
    updatedAt: now,
    progressSeq: current.progressSeq + 1,
  });
}

export function nextGenerationAppend(
  current: GenerationSessionRecord,
  entries: readonly GenerationReservation[],
  now: Date,
  options: { placeholders?: readonly ShareablePlaceholderInput[] } = {},
): GenerationSessionTransition {
  const blocked = activeGuard(current);
  if (blocked !== null) return blocked;
  if (entries.length === 0) return refuse(generationFailure("validation", "reservations_required"));
  if (current.reservations.length + entries.length > GENERATION_PLAN_MAX_RESERVATIONS)
    return refuse(generationFailure("validation", "reservation_plan_full"));
  const taken = new Set(current.reservations.map((reservation) => reservation.id));
  for (const entry of entries) {
    if (taken.has(entry.id))
      return refuse(generationFailure("validation", "reservation_id_conflict", { reservationId: entry.id }));
    taken.add(entry.id);
  }
  let shareable = current.shareable;
  let shareableChanged = false;
  if (current.kind === "doc") {
    const placeholders = options.placeholders;
    if (placeholders === undefined || placeholders.length !== entries.length)
      return refuse(generationFailure("validation", "shareable_placeholders_required"));
    const appended = appendShareablePlaceholders(current.kind, current.shareable, placeholders);
    if (!appended.ok) return refuse(appended);
    shareable = appended.value.shareable;
    shareableChanged = appended.value.changed;
  }
  return write({
    ...current,
    reservations: [
      ...current.reservations.map((reservation) => copyPlacement(reservation)),
      ...entries.map((entry) => copyPlacement(entry)),
    ],
    shareable,
    shareableSeq: current.shareableSeq + (shareableChanged ? 1 : 0),
    lastActivityAt: now,
    updatedAt: now,
    progressSeq: current.progressSeq + 1,
  });
}

export function nextGenerationWithdraw(
  current: GenerationSessionRecord,
  reservationIds: readonly string[],
  now: Date,
  options: { allowAlreadyWithdrawn?: boolean } = {},
): GenerationSessionTransition {
  const blocked = activeGuard(current);
  if (blocked !== null) return blocked;
  const planById = new Map(current.reservations.map((reservation) => [reservation.id, reservation]));
  const unavailable: GenerationUnavailable[] = [];
  for (const reservationId of reservationIds) {
    const row = planById.get(reservationId);
    if (row === undefined) unavailable.push({ reservationId, reason: "not_in_plan" });
    else if (row.state === "completed") unavailable.push({ reservationId, reason: "already_delivered" });
    else if (row.state === "withdrawn" && options.allowAlreadyWithdrawn !== true)
      unavailable.push({ reservationId, reason: "withdrawn" });
  }
  if (unavailable.length > 0)
    return refuse(
      generationFailure("operation_rejected", "reservation_unavailable", {
        reservationId: unavailable[0]?.reservationId,
        unavailable,
      }),
    );
  const pendingIds = new Set(
    reservationIds.filter((reservationId) => planById.get(reservationId)?.state === "pending"),
  );
  const removableIds = reservationIds.filter((reservationId) => planById.get(reservationId)?.state !== "completed");
  const removed = withdrawShareableReservations(current.kind, current.shareable, removableIds);
  if (!removed.ok) return refuse(removed);
  const reservations =
    pendingIds.size === 0
      ? current.reservations
      : current.reservations.map((reservation) => {
          if (pendingIds.has(reservation.id))
            return { ...copyPlacement(reservation), state: "withdrawn" as const, withdrawnExplicitly: true };
          return copyPlacement(reservation);
        });
  let intent = current.currentIntent;
  if (intent?.reservationId !== undefined) {
    const target = reservations.find((reservation) => reservation.id === intent?.reservationId);
    if (reservationIds.includes(intent.reservationId) || target === undefined || target.state !== "pending")
      intent = null;
  }
  const intentChanged = !generationIntentEquals(intent, current.currentIntent);
  const planChanged = pendingIds.size > 0;
  const shareableChanged = removed.value.changed;
  if (!planChanged && !intentChanged && !shareableChanged) return noop();
  return write({
    ...current,
    reservations,
    currentIntent: copyIntent(intent),
    shareable: removed.value.shareable,
    shareableSeq: current.shareableSeq + (shareableChanged ? 1 : 0),
    lastActivityAt: now,
    updatedAt: now,
    progressSeq: current.progressSeq + 1,
  });
}

export function reconcileGenerationSession(
  current: GenerationSessionRecord,
  staleIds: readonly string[],
  now: Date,
  revivedIds: readonly string[] = [],
): GenerationSessionTransition {
  const stale = new Set(staleIds);
  const revivedSet = new Set(revivedIds);
  const pendingStale = current.reservations
    .filter((reservation) => reservation.state === "pending" && stale.has(reservation.id))
    .map((reservation) => reservation.id);
  const withdrawnRevived = current.reservations
    .filter(
      (reservation) =>
        reservation.state === "withdrawn" && reservation.withdrawnExplicitly !== true && revivedSet.has(reservation.id),
    )
    .map((reservation) => reservation.id);
  if (pendingStale.length === 0 && withdrawnRevived.length === 0) return noop();
  let shareable = current.shareable;
  let shareableChanged = false;
  if (pendingStale.length > 0) {
    const removed = withdrawShareableReservations(current.kind, current.shareable, pendingStale);
    if (!removed.ok) return refuse(removed);
    shareable = removed.value.shareable;
    shareableChanged = removed.value.changed;
  }
  const staleSet = new Set(pendingStale);
  const revivedOnly = new Set(withdrawnRevived);
  const reservations = current.reservations.map((reservation) => {
    if (staleSet.has(reservation.id)) return { ...copyPlacement(reservation), state: "withdrawn" as const };
    if (revivedOnly.has(reservation.id)) return { ...copyPlacement(reservation), state: "pending" as const };
    return copyPlacement(reservation);
  });
  const intent =
    current.currentIntent?.reservationId !== undefined && staleSet.has(current.currentIntent.reservationId)
      ? null
      : current.currentIntent;
  return write({
    ...current,
    reservations,
    currentIntent: copyIntent(intent),
    shareable,
    shareableSeq: current.shareableSeq + (shareableChanged ? 1 : 0),
    lastActivityAt: now,
    updatedAt: now,
    progressSeq: current.progressSeq + 1,
  });
}

const closedSession = (
  current: GenerationSessionRecord,
  status: "completed" | "cancelled" | "failed",
  now: Date,
): GenerationSessionRecord => ({
  ...current,
  status,
  activity: "idle",
  currentIntent: null,
  closedAt: now,
  lastActivityAt: now,
  updatedAt: now,
  progressSeq: current.progressSeq + 1,
});

export type GenerationLifecycleAction = "cancel" | "fail" | "complete" | "resume";

const stateConflict = (current: GenerationSessionRecord, reason: string): GenerationSessionTransition =>
  refuse(generationFailure("conflict", reason, { status: current.status }));

export function nextGenerationLifecycle(
  current: GenerationSessionRecord,
  action: GenerationLifecycleAction,
  now: Date,
  options: { withdrawPendingOnComplete?: boolean } = {},
): GenerationSessionTransition {
  if (action === "cancel") {
    if (current.status === "cancelled") return noop();
    if (current.status === "completed") return stateConflict(current, "generation_already_completed");
    if (current.status === "failed") return stateConflict(current, "generation_already_failed");
    return write(closedSession(current, "cancelled", now));
  }
  if (action === "fail") {
    if (current.status === "failed") return noop();
    if (current.status === "completed") return stateConflict(current, "generation_already_completed");
    if (current.status === "cancelled") return stateConflict(current, "generation_cancelled");
    return write(closedSession(current, "failed", now));
  }
  if (action === "complete") {
    if (current.status === "completed") return noop();
    if (current.status === "cancelled") return stateConflict(current, "generation_cancelled");
    if (current.status === "failed") return stateConflict(current, "generation_failed");
    const closed = closedSession(current, "completed", now);
    if (options.withdrawPendingOnComplete !== true) return write(closed);
    return write({
      ...closed,
      reservations: closed.reservations.map((reservation) =>
        reservation.state === "pending"
          ? { ...copyPlacement(reservation), state: "withdrawn" as const, withdrawnExplicitly: true }
          : copyPlacement(reservation),
      ),
    });
  }
  if (current.status === "cancelled") return stateConflict(current, "generation_cancelled");
  if (current.status === "completed") return stateConflict(current, "generation_already_completed");
  if (current.status === "failed")
    return write({
      ...current,
      status: "active",
      activity: "working",
      currentIntent: null,
      closedAt: null,
      lastActivityAt: now,
      updatedAt: now,
      progressSeq: current.progressSeq + 1,
    });
  if (current.activity === "working") return noop();
  return write({
    ...current,
    activity: "working",
    lastActivityAt: now,
    updatedAt: now,
    progressSeq: current.progressSeq + 1,
  });
}

export type GenerationDeliveryCompletion = {
  completedReservationIds: readonly string[];
  nextIntent: { present: boolean; value: GenerationCurrentIntent | null };
  close: boolean;
  shareable: GenerationShareable;
  withdrawnReservationIds?: readonly string[];
  withdrawRemainingOnClose?: boolean;
};

export function nextGenerationDelivery(
  current: GenerationSessionRecord,
  delivery: GenerationDeliveryCompletion,
  now: Date,
): GenerationSessionTransition {
  const blocked = activeGuard(current);
  if (blocked !== null) return blocked;
  if (delivery.close && delivery.nextIntent.present && delivery.nextIntent.value !== null)
    return refuse(generationFailure("validation", "close_conflicts_with_intent"));
  const completedSet = new Set(delivery.completedReservationIds);
  const withdrawnSet = new Set(delivery.withdrawnReservationIds ?? []);
  const reservations = current.reservations.map((reservation) => {
    const copy = copyPlacement(reservation);
    if (completedSet.has(reservation.id)) return { ...copy, state: "completed" as const };
    if (withdrawnSet.has(reservation.id)) return { ...copy, state: "withdrawn" as const };
    if (delivery.withdrawRemainingOnClose === true && delivery.close && reservation.state === "pending")
      return { ...copy, state: "withdrawn" as const };
    return copy;
  });
  let intent: GenerationCurrentIntent | null = current.currentIntent;
  if (delivery.close) intent = null;
  else if (delivery.nextIntent.present) {
    if (delivery.nextIntent.value === null) intent = null;
    else {
      const value = delivery.nextIntent.value;
      if (value.reservationId !== undefined) {
        const target = reservations.find((reservation) => reservation.id === value.reservationId);
        if (target === undefined || target.state !== "pending") {
          const reason = unavailableReasonOf(target);
          return refuse(
            generationFailure("operation_rejected", "reservation_unavailable", {
              reservationId: value.reservationId,
              unavailable: [{ reservationId: value.reservationId, reason }],
            }),
          );
        }
      }
      intent = copyIntent(value);
    }
  }
  if (intent?.reservationId !== undefined) {
    const target = reservations.find((reservation) => reservation.id === intent?.reservationId);
    if (target === undefined || target.state !== "pending") intent = null;
  }
  return write({
    ...current,
    status: delivery.close ? "completed" : "active",
    activity: delivery.close ? "idle" : "working",
    currentIntent: copyIntent(intent),
    closedAt: delivery.close ? now : current.closedAt,
    reservations,
    shareable: delivery.shareable,
    shareableSeq: current.shareableSeq + 1,
    progressSeq: current.progressSeq + 1,
    lastActivityAt: now,
    updatedAt: now,
  });
}
