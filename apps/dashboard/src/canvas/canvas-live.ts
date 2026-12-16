import { canonicalScene, frameHtmlOf, validateScene, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import { reservationBoxesOf, reservationPageOf, type ReservationBox } from "@artiflow/domain/generation-layout";

import type { GenerationLiveSnapshot } from "../generation-live.ts";
import { agentTargetOf } from "../generation-presence.ts";

export type CanvasReservation = ReservationBox & { readonly active: boolean };

export function canvasReservationsOf(
  snapshot: GenerationLiveSnapshot | null,
  scene: Scene,
  pageId: string | null,
  arriving: ReadonlySet<string> = new Set(),
): CanvasReservation[] {
  if (snapshot === null || snapshot.generation.kind !== "canvas") return [];
  const generation = snapshot.generation;
  const open = generation.status === "active";
  const activeId = agentTargetOf(snapshot)?.reservationId ?? null;
  return reservationBoxesOf({
    reservations: open
      ? generation.reservations
      : generation.reservations.map((entry) => (entry.state === "pending" ? { ...entry, state: "withdrawn" } : entry)),
    frames: scene.frames,
    pageIds: (scene.pages ?? []).map((page) => page.id),
    pageId,
    arriving,
  }).map((box) => ({ ...box, active: box.id === activeId }));
}

export const planKeyOf = (snapshot: GenerationLiveSnapshot | null): string =>
  snapshot === null
    ? ""
    : [
        snapshot.generation.sessionId,
        snapshot.generation.status,
        snapshot.shareableSeq,
        ...snapshot.generation.reservations.map((entry) => `${entry.id}:${entry.state}`),
      ].join(" ");

export function targetPageOf(snapshot: GenerationLiveSnapshot | null, scene: Scene): string | null {
  const target = agentTargetOf(snapshot);
  const reservation = snapshot?.generation.reservations.find((entry) => entry.id === target?.reservationId);
  if (reservation === undefined) return null;
  return reservationPageOf(
    reservation,
    (scene.pages ?? []).map((page) => page.id),
  );
}

export type ArrivalMemory = { readonly waiting: ReadonlySet<string>; readonly settled: ReadonlySet<string> };

export const emptyArrivals = (): ArrivalMemory => ({ waiting: new Set(), settled: new Set() });

export function nextArrivals(
  memory: ArrivalMemory,
  snapshot: GenerationLiveSnapshot | null,
  scene: Scene,
  dismissed: ReadonlySet<string> = new Set(),
): ArrivalMemory {
  const settled = new Set([...memory.settled, ...dismissed, ...scene.frames.map((frame) => frame.id)]);
  const waiting = new Set(memory.waiting);
  for (const reservation of snapshot?.generation.reservations ?? []) {
    if (reservation.state === "pending") waiting.add(reservation.id);
    if (reservation.state === "withdrawn") waiting.delete(reservation.id);
  }
  for (const id of settled) waiting.delete(id);
  const same = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
    left.size === right.size && [...left].every((id) => right.has(id));
  return same(waiting, memory.waiting) && same(settled, memory.settled) ? memory : { waiting, settled };
}

export type ReaderSceneSource = {
  readonly scene: Scene;
  readonly liveShareable: boolean;
  readonly frameDigests: Readonly<Record<string, string | null>>;
};

export function readerSceneSourceOf(input: {
  readonly published: Scene;
  readonly snapshot: GenerationLiveSnapshot | null;
  readonly publishedIsNewer: boolean;
}): ReaderSceneSource {
  const { published, snapshot, publishedIsNewer } = input;
  const publishedSource: ReaderSceneSource = { scene: published, liveShareable: false, frameDigests: {} };
  if (snapshot === null || snapshot.shareable.kind !== "canvas") return publishedSource;
  if (snapshot.generation.status !== "active" && publishedIsNewer) return publishedSource;
  const checked = validateScene(snapshot.shareable.scene);
  if (!checked.ok) return publishedSource;
  const frameDigests: Record<string, string | null> = {};
  for (const entry of snapshot.shareable.frames) frameDigests[entry.frameId] = entry.htmlDigest ?? null;
  return { scene: checked.value, liveShareable: true, frameDigests };
}

export function readerSceneOf(input: {
  readonly published: Scene;
  readonly snapshot: GenerationLiveSnapshot | null;
  readonly publishedIsNewer: boolean;
}): Scene {
  return readerSceneSourceOf(input).scene;
}

export const completedReservationIdsOf = (snapshot: GenerationLiveSnapshot | null): ReadonlySet<string> =>
  new Set(
    snapshot === null || snapshot.generation.kind !== "canvas"
      ? []
      : snapshot.generation.reservations
          .filter((reservation) => reservation.state === "completed")
          .map((reservation) => reservation.id),
  );

export const reservationIdsOf = (snapshot: GenerationLiveSnapshot | null): ReadonlySet<string> =>
  new Set(
    snapshot === null || snapshot.generation.kind !== "canvas"
      ? []
      : snapshot.generation.reservations
          .filter((reservation) => reservation.state !== "withdrawn")
          .map((reservation) => reservation.id),
  );

export const missingAgentFramesOf = (snapshot: GenerationLiveSnapshot | null, scene: Scene): string[] => {
  const present = new Set(scene.frames.map((frame) => frame.id));
  return [...completedReservationIdsOf(snapshot)].filter((id) => !present.has(id));
};

const frameIsComplete = (frame: SceneFrame): boolean => {
  const html = frameHtmlOf(frame);
  return html === null || html.trim().length > 0;
};

export type AgentAbsorption =
  | { readonly kind: "absorb"; readonly scene: Scene; readonly added: readonly SceneFrame[] }
  | { readonly kind: "none" }
  | { readonly kind: "mismatch" };

export function agentAbsorptionOf(input: {
  readonly saved: Scene;
  readonly local: Scene;
  readonly remote: Scene;
  readonly agentIds: ReadonlySet<string>;
}): AgentAbsorption {
  const { saved, local, remote, agentIds } = input;
  const known = new Set([...saved.frames, ...local.frames].map((frame) => frame.id));
  const added = remote.frames.filter((frame) => agentIds.has(frame.id) && !known.has(frame.id));
  if (added.length === 0) return { kind: canonicalScene(remote) === canonicalScene(saved) ? "none" : "mismatch" };
  const addedIds = new Set(added.map((frame) => frame.id));
  const remainder: Scene = { ...remote, frames: remote.frames.filter((frame) => !addedIds.has(frame.id)) };
  if (canonicalScene(remainder) !== canonicalScene(saved)) return { kind: "mismatch" };
  if (!added.every(frameIsComplete)) return { kind: "mismatch" };
  const scene = withAddedFrames(local, added);
  if (!validateScene(scene).ok) return { kind: "mismatch" };
  return { kind: "absorb", scene, added };
}

export function withAddedFrames(scene: Scene, added: readonly SceneFrame[]): Scene {
  const present = new Set(scene.frames.map((frame) => frame.id));
  const missing = added.filter((frame) => !present.has(frame.id));
  return missing.length === 0 ? scene : { ...scene, frames: [...scene.frames, ...missing] };
}

export type ViewSize = { readonly w: number; readonly h: number };

export const COMFORT_INSET = 48;

export function boxInView(input: {
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly origin: { readonly x: number; readonly y: number };
  readonly view: { readonly x: number; readonly y: number };
  readonly scale: number;
  readonly viewport: ViewSize;
}): boolean {
  const { box, origin, view, scale, viewport } = input;
  const left = view.x + (box.x - origin.x) * scale;
  const top = view.y + (box.y - origin.y) * scale;
  const right = left + box.w * scale;
  const bottom = top + box.h * scale;
  return left >= 0 && top >= 0 && right <= viewport.w && bottom <= viewport.h;
}

export function boxCenterPan(input: {
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly origin: { readonly x: number; readonly y: number };
  readonly scale: number;
  readonly viewport: ViewSize;
}): { x: number; y: number } {
  const { box, origin, scale, viewport } = input;
  return {
    x: Math.round(viewport.w / 2 - (box.x - origin.x + box.w / 2) * scale),
    y: Math.round(viewport.h / 2 - (box.y - origin.y + box.h / 2) * scale),
  };
}

export function boxFitScale(box: { readonly w: number; readonly h: number }, viewport: ViewSize): number {
  const w = Math.max(1, viewport.w - COMFORT_INSET * 2);
  const h = Math.max(1, viewport.h - COMFORT_INSET * 2);
  return Math.min(w / Math.max(1, box.w), h / Math.max(1, box.h));
}

export const LEGIBLE_WIDTH = 160;

export function followScaleOf(
  box: { readonly w: number; readonly h: number },
  scale: number,
  viewport: ViewSize,
): number {
  const fit = boxFitScale(box, viewport);
  if (scale > fit) return fit;
  return box.w * scale < Math.min(LEGIBLE_WIDTH, box.w * fit) ? fit : scale;
}
