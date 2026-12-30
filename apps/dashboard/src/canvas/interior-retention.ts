import type {
  InteriorBatch,
  InteriorBatchSettled,
  InteriorDroppedReason,
  InteriorLineage,
  InteriorPendingGroup,
  InteriorPendingSlot,
  InteriorWrittenFrame,
} from "./interior-queue.ts";
import type { InteriorWriteStatus } from "./interior-write.ts";

export type InteriorChannel = {
  batches: InteriorBatch[];
  failed: InteriorBatch | null;
  written: Map<string, InteriorWrittenFrame>;
  reloadVersions: Map<string, string>;
  reloadSerials: Map<string, number>;
  previewWork: Promise<void> | null;
  status: InteriorWriteStatus;
  code: string | null;
  notice: string | null;
  paused: boolean;
  running: boolean;
  dropped: Set<string>;
  droppedReasons: Map<string, InteriorDroppedReason>;
  sources: Map<string, string>;
  exact: Map<string, string>;
  lineage: InteriorLineage;
  frameEpochs: Map<string, number>;
  resetEpoch: number;
  exactWork: Promise<void> | null;
  groups: Map<string, InteriorPendingGroup>;
  slots: Map<string, { readonly group: InteriorPendingGroup; readonly slot: InteriorPendingSlot }>;
  sent: Set<string>;
  inFlight: Map<string, number>;
  settled: Set<string>;
  onBatchSettled: ((event: InteriorBatchSettled) => void) | null;
};

const channels = new Map<string, InteriorChannel>();

const freshChannel = (): InteriorChannel => ({
  batches: [],
  failed: null,
  written: new Map(),
  reloadVersions: new Map(),
  reloadSerials: new Map(),
  previewWork: null,
  status: "idle",
  code: null,
  notice: null,
  paused: false,
  running: false,
  dropped: new Set(),
  droppedReasons: new Map(),
  sources: new Map(),
  exact: new Map(),
  lineage: new Map(),
  frameEpochs: new Map(),
  resetEpoch: 0,
  exactWork: null,
  groups: new Map(),
  slots: new Map(),
  sent: new Set(),
  inFlight: new Map(),
  settled: new Set(),
  onBatchSettled: null,
});

export const interiorChannel = (artifactId: string): InteriorChannel => {
  const known = channels.get(artifactId);
  if (known !== undefined) return known;
  const created = freshChannel();
  channels.set(artifactId, created);
  return created;
};

export const interiorChannelHoldsEdits = (channel: InteriorChannel): boolean =>
  channel.batches.length > 0 || channel.failed !== null;

export const interiorChannelSettled = (channel: InteriorChannel): boolean =>
  !interiorChannelHoldsEdits(channel) && channel.status !== "saving";

export const heldInteriorArtifacts = (): string[] =>
  [...channels.entries()].filter(([, channel]) => interiorChannelHoldsEdits(channel)).map(([artifactId]) => artifactId);

export const releaseInteriorChannel = (artifactId: string): void => {
  channels.delete(artifactId);
};

export const interiorRetryAllowed = (input: {
  readonly paused: boolean;
  readonly status: InteriorWriteStatus;
  readonly sceneReadonly: boolean;
}): boolean => !input.paused && input.status !== "conflict" && !input.sceneReadonly;
