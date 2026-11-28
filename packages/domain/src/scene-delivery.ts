import { DELIVERY_STATUSES, type DeliveryStatus, type Scene, type SceneDelivery, type SceneFrame } from "./scene.ts";

export type SceneDeliveryMark = { frameId: string; name: string; status: DeliveryStatus | null };

export type SceneDeliveryTally = { approved: number; exploratory: number; undecided: number };

export const deliveryStatuses = DELIVERY_STATUSES;

export const frameDeliveryOf = (frame: Pick<SceneFrame, "delivery">): DeliveryStatus | null => frame.delivery ?? null;

export const sceneDeliveryOf = (scene: Pick<Scene, "delivery">): SceneDelivery | null => scene.delivery ?? null;

export const deliveryMarks = (scene: Pick<Scene, "frames">): SceneDeliveryMark[] =>
  scene.frames.map((frame) => ({ frameId: frame.id, name: frame.name, status: frameDeliveryOf(frame) }));

export function deliveryTally(scene: Pick<Scene, "frames">): SceneDeliveryTally {
  const tally: SceneDeliveryTally = { approved: 0, exploratory: 0, undecided: 0 };
  for (const frame of scene.frames) {
    const status = frameDeliveryOf(frame);
    if (status === null) tally.undecided += 1;
    else tally[status] += 1;
  }
  return tally;
}

export const approvedFrames = (scene: Pick<Scene, "frames">): SceneFrame[] =>
  scene.frames.filter((frame) => frameDeliveryOf(frame) === "approved");

export const exploratoryFrames = (scene: Pick<Scene, "frames">): SceneFrame[] =>
  scene.frames.filter((frame) => frameDeliveryOf(frame) === "exploratory");

export const deliveryStartFrame = (scene: Pick<Scene, "frames" | "delivery">): SceneFrame | null => {
  const requested = scene.delivery?.startFrameId;
  if (requested !== undefined) {
    const frame = scene.frames.find((entry) => entry.id === requested);
    if (frame !== undefined) return frame;
  }
  return approvedFrames(scene)[0] ?? null;
};

export function markFrameDelivery(scene: Scene, frameId: string, status: DeliveryStatus | null): Scene {
  if (!scene.frames.some((frame) => frame.id === frameId)) return scene;
  return {
    ...scene,
    frames: scene.frames.map((frame) => {
      if (frame.id !== frameId) return frame;
      const next = { ...frame } as SceneFrame;
      if (status === null) delete next.delivery;
      else next.delivery = status;
      return next;
    }),
  };
}

export function markSceneDelivery(scene: Scene, delivery: SceneDelivery | null): Scene {
  const next: Scene = { ...scene };
  if (delivery === null) delete next.delivery;
  else next.delivery = delivery;
  return next;
}
