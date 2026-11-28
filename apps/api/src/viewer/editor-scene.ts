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

const overridesViewOf = (overrides: SceneArtboardOverrides, reference: string): SceneFrameOverrides => ({
  sourceRevisionId: reference,
  entries: overrides.entries,
  ...(overrides.variant === undefined ? {} : { variant: overrides.variant }),
  ...(overrides.componentIds === undefined ? {} : { componentIds: overrides.componentIds }),
});

const artboardViewOf = (frame: SceneArtboardFrame, artifactId: string): SceneFrame => {
  const reference = frame.overrides?.htmlDigest ?? sceneArtboardDigest(frame.html);
  return {
    id: frame.id,
    name: frame.name,
    x: frame.x,
    y: frame.y,
    w: frame.w,
    h: frame.h,
    nodes: [],
    source: { artifactId, revisionId: reference, mode: frame.mode },
    ...(frame.page === undefined ? {} : { page: frame.page }),
    ...(frame.locked === undefined ? {} : { locked: frame.locked }),
    ...(frame.delivery === undefined ? {} : { delivery: frame.delivery }),
    ...(frame.overrides === undefined ? {} : { overrides: overridesViewOf(frame.overrides, reference) }),
  } as SceneFrame;
};

export const editorSceneOf = (scene: Scene | SceneV2, artifactId: string): Scene => {
  if (scene.formatVersion !== 2) return scene as Scene;
  const v2 = scene as SceneV2;
  return {
    ...v2,
    formatVersion: SCENE_FORMAT_VERSION,
    frames: v2.frames.map((frame) =>
      frameHtmlOf(frame) === null
        ? (frame as unknown as SceneFrame)
        : artboardViewOf(frame as SceneArtboardFrame, artifactId),
    ),
  } as Scene;
};

const targetFrameOf = (incoming: SceneFrame, stored: SceneV2 | undefined): SceneV2Frame => {
  const html = frameHtmlOf(incoming);
  const prior = stored?.frames.find((frame) => frame.id === incoming.id);
  const priorHtml = prior === undefined ? null : frameHtmlOf(prior);
  const htmlValue = html ?? priorHtml;
  if (htmlValue === null) return incoming as unknown as SceneV2Frame;
  const mode = frameArtboardModeOf(incoming) ?? (prior === undefined ? null : frameArtboardModeOf(prior)) ?? "fluid";
  const inline = prior !== undefined && "html" in prior ? (prior as SceneArtboardFrame) : undefined;
  const overrides =
    incoming.overrides === undefined
      ? inline?.overrides === undefined
        ? undefined
        : { ...inline.overrides, htmlDigest: sceneArtboardDigest(htmlValue) }
      : {
          htmlDigest: sceneArtboardDigest(htmlValue),
          entries: incoming.overrides.entries,
          ...(incoming.overrides.variant === undefined ? {} : { variant: incoming.overrides.variant }),
          ...(incoming.overrides.componentIds === undefined ? {} : { componentIds: incoming.overrides.componentIds }),
        };
  return {
    id: incoming.id,
    name: incoming.name,
    x: incoming.x,
    y: incoming.y,
    w: incoming.w,
    h: incoming.h,
    html: htmlValue,
    mode,
    ...(incoming.page === undefined ? {} : { page: incoming.page }),
    ...(incoming.locked === undefined ? {} : { locked: incoming.locked }),
    ...(incoming.delivery === undefined ? {} : { delivery: incoming.delivery }),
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
