import type { Scene, SceneV2 } from "@artiflow/domain/scene";

import { renderSceneOf } from "./render-scene.ts";
import type { SceneArtboardContent, SceneArtboards } from "./views/scene.ts";

export const ARTBOARD_MAX_INLINE_BYTES = 1024 * 1024;

export type SourceArtifactRow = {
  readonly artifactId: string;
  readonly kind: string;
  readonly deletedAt: Date | null;
  readonly revisionId: string | null;
  readonly revisionNumber: number | null;
  readonly sizeBytes: number | null;
  readonly storageKey: string | null;
  readonly sha256: string | null;
};

export type ArtboardReadDeps = {
  readonly origin: string | null;
  readonly maxBytes?: number;
  readonly sourceOf: (artifactId: string, revisionId: string) => Promise<SourceArtifactRow | null>;
  readonly bytesOf: (row: SourceArtifactRow) => Promise<Uint8Array | null>;
};

const unavailable = (
  reason: Extract<SceneArtboardContent, { kind: "unavailable" }>["reason"],
): SceneArtboardContent => ({ kind: "unavailable", reason });

export async function resolveSceneArtboards(
  scene: Scene | SceneV2,
  _viewerId: string | null,
  deps: ArtboardReadDeps,
): Promise<SceneArtboards> {
  const resolved: Record<string, SceneArtboardContent> = {};
  for (const frame of renderSceneOf(scene as SceneV2).frames) {
    const inline = frame.artboard;
    if (inline === undefined) continue;
    resolved[frame.id] =
      inline.html === ""
        ? unavailable("invalid")
        : { kind: "ready", html: inline.html, revisionNumber: null, origin: deps.origin };
  }
  return resolved;
}
