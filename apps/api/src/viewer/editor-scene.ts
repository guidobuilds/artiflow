import {
  frameArtboardModeOf,
  frameHtmlOf,
  SCENE_FORMAT_VERSION,
  type Scene,
  type SceneArtboardFrame,
  type SceneArtboardOverrides,
  type SceneFrame,
  type SceneV2,
  type SceneV2Frame,
} from "@artiflow/domain/scene";
import type { SceneFrameOverrides } from "@artiflow/domain/scene-overrides";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";

const REPLACED_FRAME_KEYS = ["html", "htmlDigest", "source", "overrides", "nodes", "mode"] as const;

const carriedOf = (frame: Record<string, unknown>): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(frame))
    if (!(REPLACED_FRAME_KEYS as readonly string[]).includes(key)) copy[key] = value;
  return copy;
};

const overridesViewOf = (overrides: SceneArtboardOverrides, reference: string): SceneFrameOverrides => ({
  sourceRevisionId: reference,
  entries: overrides.entries,
  ...(overrides.variant === undefined ? {} : { variant: overrides.variant }),
  ...(overrides.componentIds === undefined ? {} : { componentIds: overrides.componentIds }),
});

const artboardViewOf = (frame: SceneArtboardFrame, artifactId: string, revisionId: string): SceneFrame => {
  return {
    ...carriedOf(frame as unknown as Record<string, unknown>),
    nodes: [],
    htmlDigest: sceneArtboardDigest(frame.html),
    source: { artifactId, revisionId, mode: frame.mode },
    ...(frame.overrides === undefined ? {} : { overrides: overridesViewOf(frame.overrides, revisionId) }),
  } as unknown as SceneFrame;
};

export const editorSceneOf = (scene: Scene | SceneV2, artifactId: string, revisionId: string): Scene => {
  if (scene.formatVersion !== 2) return scene as Scene;
  const v2 = scene as SceneV2;
  return {
    ...v2,
    formatVersion: SCENE_FORMAT_VERSION,
    frames: v2.frames.map((frame) =>
      frameHtmlOf(frame) === null
        ? (frame as unknown as SceneFrame)
        : artboardViewOf(frame as SceneArtboardFrame, artifactId, revisionId),
    ),
  } as Scene;
};

const targetFrameOf = (incoming: SceneFrame, stored: SceneV2 | undefined): SceneV2Frame => {
  if (typeof incoming !== "object" || incoming === null || Array.isArray(incoming))
    return incoming as unknown as SceneV2Frame;
  const html = frameHtmlOf(incoming);
  const prior = stored?.frames.find((frame) => frame.id === incoming.id);
  const priorHtml = prior === undefined ? null : frameHtmlOf(prior);
  const htmlValue = html ?? priorHtml;
  if (htmlValue === null) return incoming as unknown as SceneV2Frame;
  const mode = frameArtboardModeOf(incoming) ?? (prior === undefined ? null : frameArtboardModeOf(prior)) ?? "fluid";
  const inline = prior !== undefined && "html" in prior ? (prior as SceneArtboardFrame) : undefined;
  const htmlChanged = priorHtml !== null && priorHtml !== htmlValue;
  const digest = htmlChanged
    ? sceneArtboardDigest(htmlValue)
    : (inline?.overrides?.htmlDigest ?? sceneArtboardDigest(htmlValue));
  const overrides =
    incoming.overrides === undefined
      ? inline?.overrides === undefined
        ? undefined
        : { ...inline.overrides, htmlDigest: digest }
      : {
          htmlDigest: digest,
          entries: incoming.overrides.entries,
          ...(incoming.overrides.variant === undefined ? {} : { variant: incoming.overrides.variant }),
          ...(incoming.overrides.componentIds === undefined ? {} : { componentIds: incoming.overrides.componentIds }),
        };
  return {
    ...carriedOf(incoming as unknown as Record<string, unknown>),
    html: htmlValue,
    mode,
    ...(overrides === undefined ? {} : { overrides }),
  } as SceneV2Frame;
};

export const editorTargetOf = (incoming: Scene, stored: Scene | SceneV2): Scene | SceneV2 => {
  if (stored.formatVersion !== 2) return incoming;
  const v2 = stored as SceneV2;
  return {
    ...incoming,
    formatVersion: 2,
    frames: incoming.frames.map((frame) => targetFrameOf(frame, v2)),
  } as unknown as SceneV2;
};
