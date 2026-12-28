import { manageRequest, type ManageResult } from "../lib/auth-client.ts";
import { parseGenerationLiveSnapshot, type GenerationLiveSnapshot } from "../lib/generation-live.ts";

export const withdrawReservationPath = (artifactId: string): string =>
  `/api/artifacts/${encodeURIComponent(artifactId)}/generation/withdraw`;

export const withdrawReservation = (
  artifactId: string,
  reservationId: string,
): Promise<ManageResult<GenerationLiveSnapshot>> =>
  manageRequest(
    withdrawReservationPath(artifactId),
    "POST",
    (body) => {
      const parsed = parseGenerationLiveSnapshot(body);
      return parsed.ok ? parsed.value : null;
    },
    { reservationId, idempotencyKey: crypto.randomUUID() },
  );
