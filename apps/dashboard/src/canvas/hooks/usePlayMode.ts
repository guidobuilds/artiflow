import { useCallback, useEffect, useMemo, useRef } from "react";
import type { useNavigate } from "@tanstack/react-router";

import { frameArtboardModeOf, type ArtboardViewportWidth, type Scene, type ScenePage } from "@artiflow/domain/scene";

import type { canvasSearch, CanvasRoute } from "../../lib/route-search.ts";
import { presentFrameOf, presentPageFramesOf, presentStepOf } from "../canvas-present.ts";

export function usePlayMode({
  route,
  playing,
  scene,
  pages,
  artifactId,
  navigate,
  keptSearch,
}: {
  route: CanvasRoute;
  playing: boolean;
  scene: Scene;
  pages: readonly ScenePage[];
  artifactId: string;
  navigate: ReturnType<typeof useNavigate>;
  keptSearch: (patch: {
    view?: "canvas" | "play" | null;
    frame?: string | null;
    page?: string | null;
    width?: ArtboardViewportWidth | null;
    revision?: string | null;
    compare?: string | null;
  }) => ReturnType<typeof canvasSearch>;
}) {
  const playOpenerFrame = useRef<string | null>(null);
  const playId = playing ? route.frame : null;
  const presentFrame = presentFrameOf(scene.frames, playId);
  const playable = presentFrame !== null && frameArtboardModeOf(presentFrame) !== null;
  const homePageId = pages[0]?.id ?? null;
  const presentFrames = useMemo(
    () => presentPageFramesOf(scene.frames, playId, homePageId),
    [scene.frames, playId, homePageId],
  );
  const presentIndex = presentFrame === null ? -1 : presentFrames.findIndex((entry) => entry.id === presentFrame.id);
  const onLastPresent = presentIndex >= 0 && presentIndex === presentFrames.length - 1;
  const openPresent = useCallback(
    (frameId: string) => {
      void navigate({
        to: "/canvas/$artifactId",
        params: { artifactId },
        search: keptSearch({ view: "play", frame: frameId, width: route.width }),
        resetScroll: false,
      });
    },
    [artifactId, keptSearch, navigate, route.width],
  );
  const closePresent = useCallback(() => {
    void navigate({
      to: "/canvas/$artifactId",
      params: { artifactId },
      search: keptSearch({ view: "canvas", frame: route.frame }),
      resetScroll: false,
    });
  }, [artifactId, keptSearch, navigate, route.frame]);
  const enterPlay = useCallback(
    (frameId: string) => {
      const active = typeof document === "undefined" ? null : document.activeElement;
      playOpenerFrame.current =
        active instanceof HTMLElement && active.closest(".canvas-artboard-header") !== null ? frameId : null;
      openPresent(frameId);
    },
    [openPresent],
  );
  const setPlayWidth = useCallback(
    (width: ArtboardViewportWidth) => {
      if (!playing || route.frame === null) return;
      void navigate({
        to: "/canvas/$artifactId",
        params: { artifactId },
        search: keptSearch({ view: "play", frame: route.frame, width }),
        replace: true,
        resetScroll: false,
      });
    },
    [artifactId, keptSearch, navigate, playing, route.frame],
  );
  const stepPresent = useCallback(
    (delta: 1 | -1) => {
      const next = presentStepOf(presentFrames, playId, delta);
      if (next !== null) openPresent(next);
    },
    [openPresent, playId, presentFrames],
  );
  const restartPlay = useCallback(() => {
    const first = presentFrames[0];
    if (first !== undefined && first.id !== playId) openPresent(first.id);
  }, [openPresent, playId, presentFrames]);
  useEffect(() => {
    if (playId !== null && !playable) closePresent();
  }, [playId, playable, closePresent]);
  useEffect(() => {
    if (playing) return;
    const openerFrame = playOpenerFrame.current;
    if (openerFrame === null) return;
    playOpenerFrame.current = null;
    const frameElement = [...document.querySelectorAll<HTMLElement>(".canvas-frame[data-frame-id]")].find(
      (element) => element.dataset.frameId === openerFrame,
    );
    const button = frameElement?.querySelector<HTMLElement>(
      '.canvas-artboard-header button[aria-label="Play from here"]',
    );
    if (button !== null && button !== undefined && button.isConnected && button.closest("[inert]") === null) {
      button.focus({ preventScroll: true });
    }
  }, [playing]);
  return {
    presentFrame,
    presentFrames,
    presentIndex,
    onLastPresent,
    closePresent,
    enterPlay,
    setPlayWidth,
    stepPresent,
    restartPlay,
  };
}
