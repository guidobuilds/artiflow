import {
  SCENE_V2_FORMAT_VERSION,
  validateScene,
  validateSceneV2,
  type ArtboardSource,
  type Scene,
  type SceneArtboardFrame,
  type SceneArtboardOverrides,
  type SceneCanvasNode,
  type SceneFrame,
  type ScenePage,
  type SceneRefusal,
  type SceneRefusalDetail,
  type SceneRefusalReason,
  type SceneResult,
  type SceneV2,
  type SceneV2Frame,
  type SceneV2NodeFrame,
} from "./scene.ts";

export type SceneArtboardHtmlReader = (source: ArtboardSource, frameId: string) => string | null;
export type SceneHtmlDigest = (html: string) => string;

export type SceneMigrationPort = {
  readArtboardHtml: SceneArtboardHtmlReader;
  htmlDigest: SceneHtmlDigest;
};

export const SCENE_DEFAULT_PAGE_NAME = "Page 1";

const DEFAULT_PAGE_PREFIX = "page";
const REPLACED_FRAME_KEYS = ["source", "overrides", "nodes"] as const;

const refusal = (reason: SceneRefusalReason, path: string, detail: SceneRefusalDetail = {}): SceneRefusal => ({
  ok: false,
  reason,
  path,
  detail,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const carriedOf = (frame: Record<string, unknown>): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(frame))
    if (!(REPLACED_FRAME_KEYS as readonly string[]).includes(key)) copy[key] = value;
  return copy;
};

const usedIdsOf = (scene: Scene): Set<string> => {
  const used = new Set<string>();
  for (const frame of scene.frames) used.add(frame.id);
  for (const node of scene.nodes ?? []) used.add(node.id);
  for (const page of scene.pages ?? []) used.add(page.id);
  return used;
};

const defaultPageIdOf = (scene: Scene): string => {
  const used = usedIdsOf(scene);
  let index = 1;
  while (used.has(`${DEFAULT_PAGE_PREFIX}-${index}`)) index += 1;
  return `${DEFAULT_PAGE_PREFIX}-${index}`;
};

const overridesOf = (
  overrides: NonNullable<SceneFrame["overrides"]>,
  html: string,
  port: SceneMigrationPort,
): SceneArtboardOverrides => {
  const migrated: SceneArtboardOverrides = {
    htmlDigest: port.htmlDigest(html),
    entries: overrides.entries,
  };
  if (overrides.variant !== undefined) migrated.variant = overrides.variant;
  if (overrides.componentIds !== undefined) migrated.componentIds = overrides.componentIds;
  return migrated;
};

const artboardOf = (
  frame: SceneFrame,
  source: ArtboardSource,
  page: string,
  index: number,
  port: SceneMigrationPort,
): SceneResult<SceneArtboardFrame> => {
  const html = port.readArtboardHtml(source, frame.id);
  if (typeof html !== "string")
    return refusal("unreadable_artboard_source", `frames[${index}].source`, {
      frameId: frame.id,
      property: "source",
    });
  const artboard = {
    ...carriedOf(frame),
    page,
    html,
    mode: source.mode,
    ...(frame.overrides === undefined ? {} : { overrides: overridesOf(frame.overrides, html, port) }),
  };
  return { ok: true, value: artboard as SceneArtboardFrame };
};

const nodeFrameOf = (frame: SceneFrame, page: string): SceneV2NodeFrame =>
  ({ ...carriedOf(frame), page, nodes: frame.nodes }) as SceneV2NodeFrame;

const pagesOf = (scene: Scene): ScenePage[] => {
  const pages = scene.pages ?? [];
  return pages.length > 0 ? pages : [{ id: defaultPageIdOf(scene), name: SCENE_DEFAULT_PAGE_NAME }];
};

const canvasNodesOf = (scene: Scene, home: string): SceneCanvasNode[] | undefined =>
  scene.nodes === undefined ? undefined : scene.nodes.map((node) => ({ ...node, page: node.page ?? home }));

export function migrateScene(input: Scene | SceneV2, port: SceneMigrationPort): SceneResult<SceneV2> {
  if (isRecord(input) && input.formatVersion === SCENE_V2_FORMAT_VERSION) return validateSceneV2(input);
  const legacy = validateScene(input);
  if (!legacy.ok) return legacy;
  const scene = legacy.value;
  const pages = pagesOf(scene);
  const home = pages[0];
  if (home === undefined) return refusal("missing_pages", "pages");
  const frames: SceneV2Frame[] = [];
  for (let index = 0; index < scene.frames.length; index += 1) {
    const frame = scene.frames[index];
    if (frame === undefined) return refusal("malformed_scene", `frames[${index}]`);
    const page = frame.page ?? home.id;
    const source = frame.source;
    if (source === undefined) {
      frames.push(nodeFrameOf(frame, page));
      continue;
    }
    const artboard = artboardOf(frame, source, page, index, port);
    if (!artboard.ok) return artboard;
    frames.push(artboard.value);
  }
  const candidate: Record<string, unknown> = {
    ...scene,
    formatVersion: SCENE_V2_FORMAT_VERSION,
    pages,
    frames,
  };
  const nodes = canvasNodesOf(scene, home.id);
  if (nodes === undefined) delete candidate.nodes;
  else candidate.nodes = nodes;
  return validateSceneV2(candidate);
}
