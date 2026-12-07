import { useState, type Dispatch, type SetStateAction } from "react";

import type { Scene, SceneCanvasNode, SceneFrame, ScenePage } from "@artiflow/domain/scene";

import type { ArtboardInteraction } from "../artboard-interaction.ts";
import type { CanvasUtility } from "../chrome/UtilityDock.tsx";
import { scenePageContent, scenePageOf, scenePages } from "../scene-api.ts";
import type { SelectionBox } from "../stage/canvas-model.ts";

export type CanvasView = {
  readonly activePage: string | null;
  readonly setActivePage: Dispatch<SetStateAction<string | null>>;
  readonly activeFrame: string | null;
  readonly setActiveFrame: Dispatch<SetStateAction<string | null>>;
  readonly selected: string[];
  readonly setSelected: Dispatch<SetStateAction<string[]>>;
  readonly artboardSelected: string | null;
  readonly setArtboardSelected: Dispatch<SetStateAction<string | null>>;
  readonly inspectorClosedFor: string | null;
  readonly setInspectorClosedFor: Dispatch<SetStateAction<string | null>>;
  readonly marquee: SelectionBox | null;
  readonly setMarquee: Dispatch<SetStateAction<SelectionBox | null>>;
  readonly interaction: ArtboardInteraction | null;
  readonly setInteraction: Dispatch<SetStateAction<ArtboardInteraction | null>>;
  readonly guidesVisible: boolean;
  readonly setGuidesVisible: Dispatch<SetStateAction<boolean>>;
  readonly utility: CanvasUtility | null;
  readonly setUtility: Dispatch<SetStateAction<CanvasUtility | null>>;
  readonly panel: "share" | "rename" | "delete" | null;
  readonly setPanel: Dispatch<SetStateAction<"share" | "rename" | "delete" | null>>;
};

export type CanvasSceneView = {
  readonly pages: ScenePage[];
  readonly page: ScenePage | null;
  readonly frames: SceneFrame[];
  readonly frame: SceneFrame | null;
  readonly visibleNotes: SceneCanvasNode[];
};

export const canvasSceneViewOf = (
  scene: Scene,
  activePage: string | null,
  activeFrame: string | null,
): CanvasSceneView => {
  const pages = scenePages(scene);
  const page = scenePageOf(scene, activePage);
  const pageContent = scenePageContent(scene, page?.id);
  const frames = pages.length === 0 ? scene.frames : pageContent.frames;
  const looseNodes = scene.nodes ?? [];
  const visibleNotes = pages.length === 0 ? looseNodes : pageContent.notes;
  const frame: SceneFrame | null = frames.find((entry) => entry.id === activeFrame) ?? frames[0] ?? null;
  return { pages, page, frames, frame, visibleNotes };
};

export function useCanvasView({ firstFrame }: { firstFrame: string | null }): CanvasView {
  const [activePage, setActivePage] = useState<string | null>(null);
  const [activeFrame, setActiveFrame] = useState<string | null>(firstFrame);
  const [selected, setSelected] = useState<string[]>([]);
  const [artboardSelected, setArtboardSelected] = useState<string | null>(null);
  const [inspectorClosedFor, setInspectorClosedFor] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<SelectionBox | null>(null);
  const [interaction, setInteraction] = useState<ArtboardInteraction | null>(null);
  const [guidesVisible, setGuidesVisible] = useState(false);
  const [utility, setUtility] = useState<CanvasUtility | null>(null);
  const [panel, setPanel] = useState<"share" | "rename" | "delete" | null>(null);
  return {
    activePage,
    setActivePage,
    activeFrame,
    setActiveFrame,
    selected,
    setSelected,
    artboardSelected,
    setArtboardSelected,
    inspectorClosedFor,
    setInspectorClosedFor,
    marquee,
    setMarquee,
    interaction,
    setInteraction,
    guidesVisible,
    setGuidesVisible,
    utility,
    setUtility,
    panel,
    setPanel,
  };
}
