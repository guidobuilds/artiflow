import { BLANK_ARTBOARD_HTML, SCENE_FORMAT_VERSION, type Scene, type SceneFrame, type ScenePage } from "./scene.ts";

export const MANUAL_ARTIFACT_KINDS = ["markdown", "canvas"] as const;
export type ManualArtifactKind = (typeof MANUAL_ARTIFACT_KINDS)[number];

export const MANUAL_ARTBOARD_SIZE = { w: 1280, h: 800 } as const;

const MANUAL_TITLES: Record<ManualArtifactKind, string> = {
  markdown: "Untitled document",
  canvas: "Untitled design",
};

export const manualArtifactTitle = (kind: ManualArtifactKind): string => MANUAL_TITLES[kind];

export type ManualArtifactStarter = {
  readonly kind: ManualArtifactKind;
  readonly title: string;
  readonly bytes: Uint8Array;
};

const docText = (title: string): string => `# ${title}\n`;

const blankCanvas = (newId: () => string): Scene => {
  const pageId = newId();
  const frameId = newId();
  const page: ScenePage = { id: pageId, name: "Page 1" };
  const frame = {
    id: frameId,
    name: "Artboard 1",
    x: 0,
    y: 0,
    w: MANUAL_ARTBOARD_SIZE.w,
    h: MANUAL_ARTBOARD_SIZE.h,
    page: pageId,
    html: BLANK_ARTBOARD_HTML,
    mode: "fixed",
  } as unknown as SceneFrame;
  return { formatVersion: SCENE_FORMAT_VERSION, pages: [page], frames: [frame] };
};

export function manualArtifactStarter(input: { kind: ManualArtifactKind; newId: () => string }): ManualArtifactStarter {
  const title = manualArtifactTitle(input.kind);
  const text = input.kind === "markdown" ? docText(title) : JSON.stringify(blankCanvas(input.newId), null, 2);
  return { kind: input.kind, title, bytes: new TextEncoder().encode(text) };
}
