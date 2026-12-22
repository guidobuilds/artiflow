import { canonicalScene, frameHtmlOf, validateScene, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import { reservationBoxesOf, reservationPageOf, type ReservationBox } from "@artiflow/domain/generation-layout";

import type {
  GenerationLiveAnnouncement,
  GenerationLiveAnnouncementTarget,
  GenerationLiveSnapshot,
} from "../lib/generation-live.ts";
import { agentTargetOf, editAnnouncementOf } from "../lib/generation-presence.ts";

export type CanvasAnnouncementKind = "add-frame" | "edit-frame" | "move-frame";

export type CanvasReservation = ReservationBox & {
  readonly active: boolean;
  readonly announcement?: CanvasAnnouncementKind;
  readonly frameId?: string;
};

export type CanvasAnnouncement = GenerationLiveAnnouncement & {
  readonly target: Extract<GenerationLiveAnnouncementTarget, { kind: CanvasAnnouncementKind }>;
};

export const canvasAnnouncementOf = (
  snapshot: GenerationLiveSnapshot | null,
  nowMs?: number,
): CanvasAnnouncement | null => {
  const announcement = editAnnouncementOf(snapshot, {
    kind: "canvas",
    tabId: "main",
    ...(nowMs === undefined ? {} : { nowMs }),
  });
  if (announcement === null) return null;
  if (
    announcement.target.kind !== "add-frame" &&
    announcement.target.kind !== "edit-frame" &&
    announcement.target.kind !== "move-frame"
  )
    return null;
  return announcement as CanvasAnnouncement;
};

const announcementBoxesOf = (
  announcement: CanvasAnnouncement,
  scene: Scene,
  pageId: string | null,
): CanvasReservation[] => {
  const pageIds = (scene.pages ?? []).map((page) => page.id);
  const firstPage = pageIds[0] ?? null;
  const onPage = (page: string | null): boolean => pageId === null || page === null || page === pageId;
  const target = announcement.target;
  if (target.kind === "add-frame") return [];
  const frame = scene.frames.find((entry) => entry.id === target.frameId);
  if (frame === undefined) return [];
  if (!onPage(frame.page ?? firstPage)) return [];
  return [
    {
      id: `ann_${announcement.announcementId}`,
      label: "",
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
      placed: true,
      active: true,
      announcement: target.kind,
      frameId: frame.id,
    },
  ];
};

export function canvasReservationsOf(
  snapshot: GenerationLiveSnapshot | null,
  scene: Scene,
  pageId: string | null,
  arriving: ReadonlySet<string> = new Set(),
  nowMs?: number,
): CanvasReservation[] {
  if (snapshot === null) return [];
  const generation = snapshot.generation;
  const announcement = canvasAnnouncementOf(snapshot, nowMs);
  const open = generation !== null && generation.kind === "canvas" && generation.status === "active";
  const activeId = announcement === null ? (agentTargetOf(snapshot)?.reservationId ?? null) : null;
  const genReservations =
    generation !== null && generation.kind === "canvas"
      ? open
        ? generation.reservations
        : generation.reservations.map((entry) => (entry.state === "pending" ? { ...entry, state: "withdrawn" } : entry))
      : [];
  const ghostTarget = announcement !== null && announcement.target.kind === "add-frame" ? announcement.target : null;
  const ghostId = announcement !== null && ghostTarget !== null ? `ann_${announcement.announcementId}` : null;
  const ghostPlacement =
    ghostTarget === null
      ? undefined
      : ghostTarget.placement === undefined
        ? undefined
        : { ...ghostTarget.placement, ...(ghostTarget.pageId === undefined ? {} : { pageId: ghostTarget.pageId }) };
  const all =
    ghostId === null
      ? genReservations
      : [
          ...genReservations,
          {
            id: ghostId,
            label: "",
            state: "pending",
            ...(ghostPlacement === undefined ? {} : { placement: ghostPlacement }),
          },
        ];
  const boxes = reservationBoxesOf({
    reservations: all,
    frames: scene.frames,
    pageIds: (scene.pages ?? []).map((page) => page.id),
    pageId,
    arriving,
  }).map((box) => ({
    ...box,
    active: box.id === activeId || (ghostId !== null && box.id === ghostId),
    ...(ghostId !== null && box.id === ghostId ? { announcement: "add-frame" as const, label: "" } : {}),
  }));
  return [...boxes, ...(announcement === null ? [] : announcementBoxesOf(announcement, scene, pageId))];
}

export const planKeyOf = (snapshot: GenerationLiveSnapshot | null): string => {
  if (snapshot === null) return "";
  const generation = snapshot.generation;
  return [
    generation?.sessionId ?? "",
    generation?.status ?? "",
    snapshot.shareableSeq,
    ...(generation?.reservations ?? []).map((entry) => `${entry.id}:${entry.state}`),
  ].join(" ");
};

export function announcementPageOf(announcement: CanvasAnnouncement | null, scene: Scene): string | null {
  if (announcement === null) return null;
  const target = announcement.target;
  if (target.kind === "add-frame") return target.pageId ?? target.placement?.pageId ?? null;
  const frame = scene.frames.find((entry) => entry.id === target.frameId);
  if (frame === undefined) return null;
  return frame.page ?? (scene.pages ?? [])[0]?.id ?? null;
}

export function targetPageOf(snapshot: GenerationLiveSnapshot | null, scene: Scene): string | null {
  const generation = snapshot?.generation ?? null;
  if (generation === null) return null;
  const target = agentTargetOf(snapshot);
  const reservation = generation.reservations.find((entry) => entry.id === target?.reservationId);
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
  for (const reservation of snapshot?.generation?.reservations ?? []) {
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
  if (snapshot === null || snapshot.generation === null || snapshot.shareable === null) return publishedSource;
  if (snapshot.shareable.kind !== "canvas") return publishedSource;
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

const canvasReservationsOfGeneration = (snapshot: GenerationLiveSnapshot | null) => {
  const generation = snapshot?.generation ?? null;
  if (generation === null || generation.kind !== "canvas") return [];
  return generation.reservations;
};

export const completedReservationIdsOf = (snapshot: GenerationLiveSnapshot | null): ReadonlySet<string> =>
  new Set(
    canvasReservationsOfGeneration(snapshot)
      .filter((reservation) => reservation.state === "completed")
      .map((reservation) => reservation.id),
  );

export const reservationIdsOf = (snapshot: GenerationLiveSnapshot | null): ReadonlySet<string> =>
  new Set(
    canvasReservationsOfGeneration(snapshot)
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
