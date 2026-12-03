import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";

export const artboardHtmlDigestOf = (frame: SceneFrame | null): string | undefined => {
  const value =
    (frame as { htmlDigest?: unknown } | null)?.htmlDigest ??
    (frame as { overrides?: { htmlDigest?: unknown } } | null)?.overrides?.htmlDigest;
  return typeof value === "string" && value !== "" ? value : undefined;
};

export const interiorKeyOf = (frame: SceneFrame | null): string | null => {
  const html = frame === null ? null : frameHtmlOf(frame);
  if (frame === null || html === null) return null;
  return `${frame.id}:${artboardHtmlDigestOf(frame) ?? html.length}`;
};

export const interiorFrameWritable = (frame: SceneFrame | null): frame is SceneFrame =>
  frame !== null && frameHtmlOf(frame) !== null;

export const interiorWriteDigestOf = (written: string | null, bound: string | null): string | null => written ?? bound;

export const INTERIOR_STRUCTURAL_OPS: readonly string[] = ["insert", "duplicate", "remove", "move"];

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
};
