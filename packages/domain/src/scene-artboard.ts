import { createHash } from "node:crypto";

import {
  frameArtboardModeOf,
  frameHtmlOf,
  frameSourceOf,
  type ArtboardMode,
  type Scene,
  type SceneAnyFrame,
  type SceneV2,
} from "./scene.ts";

export type SceneArtboard = { readonly html: string; readonly mode: ArtboardMode; readonly sha256: string };

export const sceneArtboardDigest = (html: string): string => createHash("sha256").update(html, "utf8").digest("hex");

export const sceneArtboardFrameOf = (frame: SceneAnyFrame): SceneArtboard | null => {
  const html = frameHtmlOf(frame);
  if (html === null) return null;
  const mode = frameArtboardModeOf(frame);
  if (mode === null) return null;
  return { html, mode, sha256: sceneArtboardDigest(html) };
};

export const sceneArtboardOf = (scene: Scene | SceneV2, frameId: string): SceneArtboard | null => {
  const frame = scene.frames.find((entry) => entry.id === frameId);
  return frame === undefined ? null : sceneArtboardFrameOf(frame);
};

export type SceneArtboardIdentity =
  | { readonly kind: "source"; readonly mode: ArtboardMode; readonly artifactId: string; readonly revisionId: string }
  | { readonly kind: "inline"; readonly mode: ArtboardMode; readonly htmlDigest: string };

export type SceneArtboardIdentities = Readonly<Record<string, SceneArtboardIdentity>>;

export const sceneArtboardIdentityOf = (frame: SceneAnyFrame): SceneArtboardIdentity | null => {
  const inline = sceneArtboardFrameOf(frame);
  if (inline !== null) return { kind: "inline", mode: inline.mode, htmlDigest: inline.sha256 };
  const source = frameSourceOf(frame);
  return source === null
    ? null
    : { kind: "source", mode: source.mode, artifactId: source.artifactId, revisionId: source.revisionId };
};

export const sceneArtboardIdentitiesOf = (scene: Scene | SceneV2): SceneArtboardIdentities => {
  const identities: Record<string, SceneArtboardIdentity> = {};
  for (const frame of scene.frames) {
    const identity = sceneArtboardIdentityOf(frame);
    if (identity !== null) identities[frame.id] = identity;
  }
  return identities;
};
