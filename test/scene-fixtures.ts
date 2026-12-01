import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";

export const FIXTURE_PAGE = { id: "page-1", name: "Page 1" } as const;

export const onPage = (
  frames: readonly Record<string, unknown>[],
  page: string = FIXTURE_PAGE.id,
): Record<string, unknown>[] => frames.map((frame) => ({ page, ...frame }));

export const v2Scene = (frames: readonly Record<string, unknown>[], extra: Record<string, unknown> = {}): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: onPage(frames),
    ...extra,
  }) as unknown as Scene;

export const artboardFrame = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "a",
  name: "Artboard A",
  x: 0,
  y: 0,
  w: 390,
  h: 640,
  html: "<!doctype html><html><body><h1>Home</h1></body></html>",
  mode: "fixed",
  ...overrides,
});
