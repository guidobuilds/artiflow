import { createHash } from "node:crypto";

import type {
  ArtboardMode,
  ArtboardSource,
  Scene,
  SceneArtboardFrame,
  SceneArtboardOverrides,
  SceneCanvasNode,
  SceneDelivery,
  SceneFrame,
  SceneGuides,
  ScenePage,
  SceneUnknowns,
  SceneV2,
} from "@artiflow/domain/scene";
import type { DesignSystem } from "@artiflow/domain/design-system";

export const htmlDigestOf = (html: string): string => createHash("sha256").update(html, "utf8").digest("hex");

export type SceneInlineArtboard = {
  readonly mode: ArtboardMode;
  readonly html: string;
  readonly digest: string;
  readonly overrides?: SceneArtboardOverrides;
};

export type SceneRenderFrame = SceneFrame & { readonly artboard?: SceneInlineArtboard };

export type SceneRenderScene = {
  formatVersion: number;
  frames: SceneRenderFrame[];
  nodes?: SceneCanvasNode[];
  pages?: ScenePage[];
  guides?: SceneGuides;
  system?: DesignSystem;
  delivery?: SceneDelivery;
} & SceneUnknowns;

const REPLACED_FRAME_KEYS = ["html", "mode", "overrides", "nodes"] as const;

const inlineFrameOf = (frame: SceneArtboardFrame): SceneRenderFrame => {
  const carried: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(frame))
    if (!(REPLACED_FRAME_KEYS as readonly string[]).includes(key)) carried[key] = value;
  carried.nodes = [];
  carried.artboard = {
    mode: frame.mode,
    html: frame.html,
    digest: htmlDigestOf(frame.html),
    ...(frame.overrides === undefined ? {} : { overrides: frame.overrides }),
  } satisfies SceneInlineArtboard;
  return carried as SceneRenderFrame;
};

export function renderSceneOf(scene: Scene | SceneV2): SceneRenderScene {
  if (scene.formatVersion !== 2) return scene as SceneRenderScene;
  const frames = (scene as SceneV2).frames.map((frame) =>
    "html" in frame ? inlineFrameOf(frame as SceneArtboardFrame) : (frame as unknown as SceneRenderFrame),
  );
  return { ...(scene as SceneV2), frames } as unknown as SceneRenderScene;
}

export type SceneArtboardIdentity =
  | {
      readonly kind: "source";
      readonly mode: ArtboardMode;
      readonly artifactId: string;
      readonly revisionId: string;
    }
  | { readonly kind: "inline"; readonly mode: ArtboardMode; readonly htmlDigest: string };

export type SceneArtboardIdentities = Readonly<Record<string, SceneArtboardIdentity>>;

export const artboardIdentityOf = (frame: SceneRenderFrame): SceneArtboardIdentity | null => {
  const inline = frame.artboard;
  if (inline !== undefined) return { kind: "inline", mode: inline.mode, htmlDigest: inline.digest };
  const source: ArtboardSource | undefined = frame.source;
  if (source === undefined) return null;
  return { kind: "source", mode: source.mode, artifactId: source.artifactId, revisionId: source.revisionId };
};

export const artboardIdentitiesOf = (scene: Scene | SceneV2): SceneArtboardIdentities => {
  const identities: Record<string, SceneArtboardIdentity> = {};
  for (const frame of renderSceneOf(scene).frames) {
    const identity = artboardIdentityOf(frame);
    if (identity !== null) identities[frame.id] = identity;
  }
  return identities;
};
