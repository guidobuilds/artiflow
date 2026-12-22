import { reservationBoxesOf, type ReservationBox } from "@artiflow/domain/generation-layout";
import type { SceneV2 } from "@artiflow/domain/scene";

import { publishedAfter } from "../../adapters/postgres/artifact-access.ts";
import type { AppDb } from "../../adapters/postgres/db/client.ts";
import { MAIN_TAB_ID } from "../documents/service.ts";
import { readGenerationLiveSnapshot, type GenerationLiveSnapshot } from "./live.ts";
import type { GenerationPorts } from "./service.ts";

export type ReaderLiveScene = { readonly scene: SceneV2; readonly snapshot: GenerationLiveSnapshot };

export async function shareableIsCurrent(
  db: AppDb,
  artifactId: string,
  snapshot: GenerationLiveSnapshot,
): Promise<boolean> {
  const generation = snapshot.generation;
  if (generation === null) return false;
  const { status, closedAt, updatedAt } = generation;
  return status === "active" || !(await publishedAfter(db, artifactId, closedAt ?? updatedAt));
}

export async function readerLiveSceneOf(input: {
  readonly db: AppDb;
  readonly ports: GenerationPorts;
  readonly artifactId: string;
  readonly ownerId: string;
}): Promise<ReaderLiveScene | null> {
  const { db, ports, artifactId, ownerId } = input;
  const live = await readGenerationLiveSnapshot(ports, { artifactOwnerId: ownerId, artifactId, tabId: MAIN_TAB_ID });
  if (!live.ok || live.value.shareable === null || live.value.shareable.kind !== "canvas") return null;
  if (!(await shareableIsCurrent(db, artifactId, live.value))) return null;
  return { scene: live.value.shareable.scene as SceneV2, snapshot: live.value };
}

export function liveReservationsOf(
  snapshot: GenerationLiveSnapshot,
  scene: SceneV2,
  pageId: string | null,
): ReservationBox[] {
  if (snapshot.generation === null || snapshot.generation.status !== "active") return [];
  const pageIds = scene.pages.map((page) => page.id);
  return reservationBoxesOf({
    reservations: snapshot.generation.reservations,
    frames: scene.frames,
    pageIds,
    pageId: pageId ?? pageIds[0] ?? null,
  });
}
