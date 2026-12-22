import { useEffect, type Dispatch, type SetStateAction } from "react";

import type { ArtifactControls } from "@artiflow/domain/artifact-controls";
import { pageKeyAction } from "@/html/page-keys.ts";
import { PAGE_ZOOM_DEFAULT, nextPageZoom } from "@/lib/document-page.ts";

export function usePageKeys({
  playing,
  canPlay,
  commentEnabled,
  controls,
  pageZoom,
  changeZoom,
  reloadPage,
  togglePlayFull,
  toggleShortcuts,
  setPlaying,
  setCommenting,
}: {
  playing: boolean;
  canPlay: boolean;
  commentEnabled: boolean;
  controls: Pick<ArtifactControls, "reloadPage" | "zoom">;
  pageZoom: number;
  changeZoom: (next: number) => void;
  reloadPage: () => void;
  togglePlayFull: () => void;
  toggleShortcuts: () => void;
  setPlaying: Dispatch<SetStateAction<boolean>>;
  setCommenting: Dispatch<SetStateAction<boolean>>;
}): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = pageKeyAction(event, { playing, canPlay });
      if (action === "ignore") return;
      if (action === "play") {
        event.preventDefault();
        setPlaying(true);
        return;
      }
      if (action === "full") {
        event.preventDefault();
        togglePlayFull();
        return;
      }
      if (action === "comment") {
        if (!commentEnabled) return;
        event.preventDefault();
        setCommenting((on) => !on);
        return;
      }
      if (action === "reload") {
        if (controls.reloadPage.kind !== "enabled") return;
        event.preventDefault();
        reloadPage();
        return;
      }
      if (action === "shortcuts") {
        event.preventDefault();
        toggleShortcuts();
        return;
      }
      if (controls.zoom.kind !== "enabled") return;
      event.preventDefault();
      if (action === "zoom-fit") changeZoom(PAGE_ZOOM_DEFAULT);
      else changeZoom(nextPageZoom(pageZoom, action === "zoom-in" ? 1 : -1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    canPlay,
    changeZoom,
    commentEnabled,
    controls.reloadPage,
    controls.zoom,
    pageZoom,
    playing,
    reloadPage,
    togglePlayFull,
    toggleShortcuts,
  ]);
}
