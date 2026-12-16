import { ARTBOARD_VIEWPORT_WIDTHS, type ArtboardViewportWidth, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { presentsSlides } from "@artiflow/domain/kinds";
import { scenePageContent, scenePages } from "@artiflow/domain/scene-pages";

import { artboardIdentityOf, renderSceneOf, type SceneRenderFrame } from "../render-scene.ts";
import type { SceneArtboards } from "./scene.ts";

export type SceneNavLink = {
  readonly id: string;
  readonly name: string;
  readonly href: string;
  readonly current: boolean;
};

export type SceneNavWidth = {
  readonly width: ArtboardViewportWidth;
  readonly href: string;
  readonly current: boolean;
};

export type SceneNav = {
  readonly kind: "canvas" | "deck";
  readonly playing: boolean;
  readonly itemsLabel: string;
  readonly items: readonly SceneNavLink[];
  readonly playHref: string | null;
  readonly exitHref: string | null;
  readonly restartHref: string | null;
  readonly step: { readonly index: number; readonly total: number } | null;
  readonly previousHref: string | null;
  readonly nextHref: string | null;
  readonly widths: readonly SceneNavWidth[];
  readonly fixedWidth: boolean;
  readonly playable: boolean;
};

export type SceneNavInput = {
  readonly scene: Scene | SceneV2;
  readonly kind: string;
  readonly frameId?: string | null | undefined;
  readonly pageId?: string | null | undefined;
  readonly playing: boolean;
  readonly width?: ArtboardViewportWidth | null | undefined;
  readonly artboards?: SceneArtboards | undefined;
};

type Query = {
  readonly frame?: string | null;
  readonly page?: string | null;
  readonly view?: "play" | null;
  readonly width?: number | null;
};

const hrefOf = (query: Query): string => {
  const search = new URLSearchParams();
  if (query.page !== undefined && query.page !== null && query.page !== "") search.set("page", query.page);
  if (query.view === "play") search.set("view", "play");
  if (query.frame !== undefined && query.frame !== null && query.frame !== "") search.set("frame", query.frame);
  if (query.view === "play" && query.width !== undefined && query.width !== null)
    search.set("width", String(query.width));
  const value = search.toString();
  return value === "" ? "?" : `?${value}`;
};

const readyArtboardOf = (frame: SceneRenderFrame, artboards: SceneArtboards): boolean => {
  const identity = artboardIdentityOf(frame);
  if (identity === null) return false;
  const inline = frame.artboard;
  if (inline !== undefined) return inline.html !== "";
  const content = artboards[frame.id];
  return content !== undefined && content.kind === "ready";
};

const emptyNav = (kind: "canvas" | "deck", playing: boolean): SceneNav => ({
  kind,
  playing,
  itemsLabel: kind === "deck" ? "Slides" : "Pages and layers",
  items: [],
  playHref: null,
  exitHref: null,
  restartHref: null,
  step: null,
  previousHref: null,
  nextHref: null,
  widths: [],
  fixedWidth: false,
  playable: false,
});

const canvasNavOf = (input: SceneNavInput, frames: readonly SceneRenderFrame[]): SceneNav => {
  const slides = presentsSlides(input.kind);
  const render = renderSceneOf(input.scene);
  const artboards = input.artboards ?? {};
  const pages = slides ? [] : scenePages(render);
  const content = slides ? null : scenePageContent(render, input.pageId ?? null);
  const showPages = !slides && pages.length > 1 && content !== null && !content.missing;
  const pageFrames = showPages && content !== null ? content.frames : frames;
  const activePage = showPages && content !== null ? content.page : null;
  const pageParam = activePage === null ? null : activePage.id;
  if (slides) {
    const ordered = frames;
    const view = input.playing ? "play" : null;
    const requested = input.frameId === undefined || input.frameId === null ? null : input.frameId;
    const selected = ordered.find((frame) => frame.id === requested) ?? ordered[0];
    const index = selected === undefined ? -1 : ordered.indexOf(selected);
    const total = ordered.length;
    const playable = total > 0;
    const first = ordered[0];
    const previous = index > 0 ? (ordered[index - 1] ?? null) : null;
    const next = index >= 0 && index < total - 1 ? (ordered[index + 1] ?? null) : null;
    return {
      kind: "deck",
      playing: input.playing,
      itemsLabel: "Slides",
      items: ordered.map((frame) => ({
        id: frame.id,
        name: frame.name,
        href: hrefOf({ frame: frame.id, view }),
        current: frame.id === selected?.id,
      })),
      playHref: playable && first !== undefined ? hrefOf({ view: "play", frame: first.id }) : null,
      exitHref: selected === undefined ? null : hrefOf({ frame: selected.id }),
      restartHref: null,
      step: total === 0 ? null : { index: Math.max(0, index), total },
      previousHref: previous === null ? null : hrefOf({ frame: previous.id, view }),
      nextHref: next === null ? null : hrefOf({ frame: next.id, view }),
      widths: [],
      fixedWidth: false,
      playable,
    };
  }
  const playableFrames = pageFrames.filter((frame) => readyArtboardOf(frame, artboards));
  const first = playableFrames[0];
  const playHref = first === undefined ? null : hrefOf({ page: pageParam, view: "play", frame: first.id });
  const pagesNav: readonly SceneNavLink[] = pages.map((page) => ({
    id: page.id,
    name: page.name,
    href: hrefOf({ page: page.id }),
    current: page.id === activePage?.id,
  }));
  if (!input.playing) {
    return {
      kind: "canvas",
      playing: false,
      itemsLabel: "Pages and layers",
      items: pagesNav,
      playHref,
      exitHref: null,
      restartHref: null,
      step: null,
      previousHref: null,
      nextHref: null,
      widths: [],
      fixedWidth: false,
      playable: first !== undefined,
    };
  }
  const requested = input.frameId === undefined || input.frameId === null ? null : input.frameId;
  const current = playableFrames.find((frame) => frame.id === requested) ?? first;
  const index = current === undefined ? -1 : playableFrames.indexOf(current);
  const total = playableFrames.length;
  const identity = current === undefined ? null : artboardIdentityOf(current);
  const fixedWidth = identity !== null && identity.mode === "fixed";
  const width = input.width ?? ARTBOARD_VIEWPORT_WIDTHS[ARTBOARD_VIEWPORT_WIDTHS.length - 1];
  const currentId = current === undefined ? null : current.id;
  const previous = index > 0 ? (playableFrames[index - 1] ?? null) : null;
  const next = index >= 0 && index < total - 1 ? (playableFrames[index + 1] ?? null) : null;
  return {
    kind: "canvas",
    playing: true,
    itemsLabel: "Pages and layers",
    items: pagesNav,
    playHref,
    exitHref: currentId === null ? hrefOf({ page: pageParam }) : hrefOf({ page: pageParam, frame: currentId }),
    restartHref: playHref,
    step: total === 0 ? null : { index: Math.max(0, index), total },
    previousHref: previous === null ? null : hrefOf({ page: pageParam, view: "play", frame: previous.id, width }),
    nextHref: next === null ? null : hrefOf({ page: pageParam, view: "play", frame: next.id, width }),
    widths:
      currentId === null
        ? []
        : ARTBOARD_VIEWPORT_WIDTHS.map((candidate) => ({
            width: candidate,
            href: hrefOf({ page: pageParam, view: "play", frame: currentId, width: candidate }),
            current: candidate === width,
          })),
    fixedWidth,
    playable: first !== undefined,
  };
};

export function sceneNavOf(input: SceneNavInput): SceneNav {
  const render = renderSceneOf(input.scene);
  const slides = presentsSlides(input.kind);
  if (!slides && input.kind !== "canvas") return emptyNav("canvas", input.playing);
  return canvasNavOf(input, render.frames);
}
