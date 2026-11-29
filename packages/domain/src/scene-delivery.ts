import {
  DELIVERY_STATUSES,
  frameSourceOf,
  type DeliveryStatus,
  type Scene,
  type SceneDelivery,
  type SceneFrame,
  type SceneFrames,
} from "./scene.ts";

export type SceneDeliveryMark = { frameId: string; name: string; status: DeliveryStatus | null };

export type SceneDeliveryTally = { approved: number; exploratory: number; undecided: number };

export const deliveryStatuses = DELIVERY_STATUSES;

export const frameDeliveryOf = (frame: Pick<SceneFrame, "delivery">): DeliveryStatus | null => frame.delivery ?? null;

export const sceneDeliveryOf = (scene: Pick<Scene, "delivery">): SceneDelivery | null => scene.delivery ?? null;

export const deliveryMarks = (scene: SceneFrames): SceneDeliveryMark[] =>
  scene.frames.map((frame) => ({ frameId: frame.id, name: frame.name, status: frameDeliveryOf(frame) }));

export function deliveryTally(scene: SceneFrames): SceneDeliveryTally {
  const tally: SceneDeliveryTally = { approved: 0, exploratory: 0, undecided: 0 };
  for (const frame of scene.frames) {
    const status = frameDeliveryOf(frame);
    if (status === null) tally.undecided += 1;
    else tally[status] += 1;
  }
  return tally;
}

export const approvedFrames = <Frame extends { readonly delivery?: DeliveryStatus }>(scene: {
  readonly frames: readonly Frame[];
}): Frame[] => scene.frames.filter((frame) => frameDeliveryOf(frame) === "approved");

export const exploratoryFrames = <Frame extends { readonly delivery?: DeliveryStatus }>(scene: {
  readonly frames: readonly Frame[];
}): Frame[] => scene.frames.filter((frame) => frameDeliveryOf(frame) === "exploratory");

export const includedDeliveryFrames = <Frame extends { readonly delivery?: DeliveryStatus }>(scene: {
  readonly frames: readonly Frame[];
}): Frame[] => scene.frames.filter((frame) => frame.delivery !== undefined);

export const deliveryStartFrame = <Frame extends { readonly delivery?: DeliveryStatus }>(
  scene: SceneFrames & { readonly delivery?: SceneDelivery; readonly frames: readonly Frame[] },
): Frame | null => {
  const requested = scene.delivery?.startFrameId;
  if (requested === undefined) return null;
  const frame = scene.frames.find((entry) => entry.id === requested);
  return frame !== undefined && frame.delivery !== undefined ? (frame as unknown as Frame) : null;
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

export type DeliveryPin = { artifactId: string; revisionId: string };

export type DeliverySummaryFrame = {
  frameId: string;
  name: string;
  page: string | null;
  status: DeliveryStatus | null;
  pin: DeliveryPin | null;
};

export type DeliverySummary = {
  title: string;
  startFrameId: string | null;
  notes: string | null;
  tally: SceneDeliveryTally;
  pins: DeliveryPin[];
  frames: DeliverySummaryFrame[];
};

export function deliverySummary(scene: SceneFrames & { readonly delivery?: SceneDelivery }): DeliverySummary {
  const pins: DeliveryPin[] = [];
  const frames: DeliverySummaryFrame[] = scene.frames.map((frame) => {
    const source = frameSourceOf(frame);
    const pin = source === null ? null : { artifactId: source.artifactId, revisionId: source.revisionId };
    if (
      pin !== null &&
      !pins.some((entry) => entry.artifactId === pin.artifactId && entry.revisionId === pin.revisionId)
    )
      pins.push(pin);
    return {
      frameId: frame.id,
      name: frame.name,
      page: frame.page ?? null,
      status: frameDeliveryOf(frame),
      pin,
    };
  });
  return {
    title: scene.frames[0]?.name ?? "Design",
    startFrameId: deliveryStartFrame(scene)?.id ?? null,
    notes: scene.delivery?.notes ?? null,
    tally: deliveryTally(scene),
    pins,
    frames,
  };
}

const statusText = (status: DeliveryStatus | null): string => status ?? "undecided";

export function deliverySummaryText(summary: DeliverySummary): string {
  const lines: string[] = [
    `# Delivery: ${summary.title}`,
    "",
    `Approved ${summary.tally.approved}, exploratory ${summary.tally.exploratory}, undecided ${summary.tally.undecided}.`,
    `Start frame: ${summary.startFrameId ?? "none"}.`,
  ];
  if (summary.notes !== null && summary.notes !== "") lines.push("", summary.notes);
  lines.push("", "## Decisions", "");
  for (const frame of summary.frames) lines.push(`- ${frame.name} (${frame.frameId}): ${statusText(frame.status)}`);
  lines.push("", "## Pinned revisions", "");
  if (summary.pins.length === 0) lines.push("- none");
  for (const pin of summary.pins) lines.push(`- ${pin.artifactId}@${pin.revisionId}`);
  return `${lines.join("\n")}\n`;
}
