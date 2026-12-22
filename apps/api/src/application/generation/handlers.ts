import type {
  GenerationHandlers,
  GenerationRefusal,
  GenerationReservationView,
  GenerationView,
} from "@artiflow/domain/generation-handlers";

import {
  generationSessionView,
  readGeneration,
  startGeneration,
  updateGeneration,
  type GenerationPorts,
  type GenerationSessionView,
} from "./service.ts";

export const generationRefusalOf = (failure: Omit<GenerationRefusal, "ok">): GenerationRefusal => ({
  ok: false,
  kind: failure.kind,
  reason: failure.reason,
  ...(failure.retryable === undefined ? {} : { retryable: failure.retryable }),
  ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
  ...(failure.currentProgressSeq === undefined ? {} : { currentProgressSeq: failure.currentProgressSeq }),
  ...(failure.reservationId === undefined ? {} : { reservationId: failure.reservationId }),
  ...(failure.unavailable === undefined ? {} : { unavailable: failure.unavailable }),
  ...(failure.status === undefined ? {} : { status: failure.status }),
  ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
  ...(failure.projection === undefined ? {} : { projection: failure.projection }),
  ...(failure.generation === undefined ? {} : { generation: failure.generation }),
  ...(failure.remaining === undefined ? {} : { remaining: failure.remaining }),
  ...(failure.replayed === undefined ? {} : { replayed: failure.replayed }),
});

const reservationView = (reservation: GenerationReservationView): GenerationReservationView => ({
  id: reservation.id,
  label: reservation.label,
  state: reservation.state,
  ...(reservation.placement === undefined ? {} : { placement: { ...reservation.placement } }),
  ...(reservation.type === undefined ? {} : { type: reservation.type }),
  ...(reservation.level === undefined ? {} : { level: reservation.level }),
  ...(reservation.guard === undefined ? {} : { guard: reservation.guard }),
});
const generationView = (view: GenerationSessionView): GenerationView => ({
  ...view,
  currentIntent:
    view.currentIntent === null
      ? null
      : {
          label: view.currentIntent.label,
          ...(view.currentIntent.reservationId === undefined
            ? {}
            : { reservationId: view.currentIntent.reservationId }),
        },
  reservations: view.reservations.map(reservationView),
});

const generationTargetOf = (input: {
  sessionId?: string;
  artifactId?: string;
  tabId?: string;
}):
  | { ok: true; target: { sessionId: string } | { artifactId: string; tabId?: string } }
  | { ok: false; failure: GenerationRefusal } => {
  const hasSession = input.sessionId !== undefined && input.sessionId.length > 0;
  const hasArtifact = input.artifactId !== undefined && input.artifactId.length > 0;
  if (hasSession && hasArtifact)
    return {
      ok: false,
      failure: generationRefusalOf({
        kind: "validation",
        reason: "generation_target_ambiguous",
      }),
    };
  if (hasSession) return { ok: true, target: { sessionId: input.sessionId as string } };
  if (hasArtifact)
    return {
      ok: true,
      target: {
        artifactId: input.artifactId as string,
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
      },
    };
  return {
    ok: false,
    failure: generationRefusalOf({ kind: "validation", reason: "generation_target_required" }),
  };
};

export function createGenerationHandlers(ports: GenerationPorts): GenerationHandlers {
  return {
    start: async (input) => {
      const started = await startGeneration(ports, {
        ownerId: input.ownerId,
        idempotencyKey: input.idempotencyKey,
        kind: input.kind ?? "doc",
        title: input.title,
        ...(input.outline === undefined ? {} : { outline: [...input.outline] }),
      });
      if (!started.ok) return generationRefusalOf(started);
      const view = await generationSessionView(ports.documents, started.value);
      return { ok: true, value: generationView(view) };
    },
    get: async (input) => {
      const target = generationTargetOf(input);
      if (!target.ok) return target.failure;
      const read = await readGeneration(ports, {
        ownerId: input.ownerId,
        target: target.target,
      });
      if (!read.ok) return generationRefusalOf(read);
      const view = await generationSessionView(ports.documents, read.value);
      return { ok: true, value: generationView(view) };
    },
    update: async (input) => {
      const target = generationTargetOf(input);
      if (!target.ok) return target.failure;
      const updated = await updateGeneration(ports, {
        ownerId: input.ownerId,
        target: target.target,
        idempotencyKey: input.idempotencyKey,
        ...(input.scopes === undefined ? {} : { callerScopes: input.scopes }),
        ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
        ...(input.channel === undefined ? {} : { surface: input.channel }),
        mutation: input.mutation,
      });
      if (!updated.ok) return generationRefusalOf(updated);
      const view = await generationSessionView(ports.documents, updated.value.snapshot);
      return {
        ok: true,
        value: {
          ...generationView(view),
          replayed: updated.value.replayed,
          reservationsAdded: updated.value.reservationsAdded.map(reservationView),
          reservationsWithdrawn: [...updated.value.reservationsWithdrawn],
        },
      };
    },
  };
}
