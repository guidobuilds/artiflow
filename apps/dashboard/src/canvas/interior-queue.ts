import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";

export const artboardHtmlDigestOf = (frame: SceneFrame | null): string | undefined => {
  const value =
    (frame as { htmlDigest?: unknown } | null)?.htmlDigest ??
    (frame as { overrides?: { htmlDigest?: unknown } } | null)?.overrides?.htmlDigest;
  return typeof value === "string" && value !== "" ? value : undefined;
};

export const interiorFrameWritable = (frame: SceneFrame | null): frame is SceneFrame =>
  frame !== null && frameHtmlOf(frame) !== null;

export const interiorWriteDigestOf = (written: string | null, bound: string | null): string | null => written ?? bound;

export const INTERIOR_STRUCTURAL_OPS: readonly string[] = ["insert", "duplicate", "remove", "move"];

export const interiorStructural = (ops: readonly ArtboardOp[]): boolean =>
  ops.some((op) => INTERIOR_STRUCTURAL_OPS.includes(op.kind));

export type InteriorWrittenFrame = { readonly from: string; readonly to: string };

export const interiorChunksOf = (ops: readonly ArtboardOp[]): (readonly ArtboardOp[])[] => {
  const chunks: ArtboardOp[][] = [];
  let current: ArtboardOp[] = [];
  for (const op of ops) {
    if (INTERIOR_STRUCTURAL_OPS.includes(op.kind)) {
      if (current.length > 0) chunks.push(current);
      chunks.push([op]);
      current = [];
      continue;
    }
    current.push(op);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
};

export const interiorSuppressedOf = (
  entry: InteriorWrittenFrame | undefined,
  revisionId: string | undefined,
): boolean => entry !== undefined && revisionId !== undefined && entry.from === revisionId;

export const interiorPinnedOf = (
  previous: InteriorWrittenFrame | undefined,
  sceneRevisionId: string,
  to: string,
): InteriorWrittenFrame => ({ from: previous?.from ?? sceneRevisionId, to });

export type InteriorBatch = {
  readonly frameId: string;
  ops: readonly ArtboardOp[];
  fallback: readonly ArtboardOp[] | null;
  opId: string;
  baseSeq: number;
  baseDigest: string;
  from: string;
  name?: string;
  retain?: boolean;
  baseOverride?: boolean;
  baseHtml?: string | null;
};

export type InteriorBatchSettled = {
  readonly opId: string;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly baseDigest: string;
  readonly source: string | null;
} & (
  { readonly result: "saved"; readonly htmlDigest: string; readonly removed: unknown } | { readonly result: "dropped" }
);

export type InteriorPendingSlot = {
  groupId: string;
  opId: string;
  frameId: string;
  ops: readonly ArtboardOp[];
  baseDigest: string;
  state: "pending" | "saved" | "dropped";
  sourceAtDrop?: string | null;
  refused?: boolean;
};

export type InteriorPendingGroup = {
  readonly id: string;
  readonly slots: Set<InteriorPendingSlot>;
  readonly settle: (value: boolean) => void;
  settled: boolean;
  saved: boolean;
  building: boolean;
  cancelled: boolean;
};

export const interiorRemovedBatches = (input: {
  readonly failed: InteriorBatch;
  readonly batches: readonly InteriorBatch[];
  readonly removed: (nodeId: string) => boolean;
}): ReadonlySet<string> => {
  const { failed, batches, removed } = input;
  const dropped = new Set<string>();
  const queued = [failed, ...batches.filter((batch) => batch.opId !== failed.opId)];
  for (const batch of queued) {
    if (batch.frameId !== failed.frameId) continue;
    if (batch.ops.every((op) => "nodeId" in op && removed(op.nodeId))) dropped.add(batch.opId);
    if (interiorStructural(batch.ops)) break;
  }
  return dropped;
};
