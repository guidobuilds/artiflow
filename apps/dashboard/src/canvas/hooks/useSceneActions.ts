import type { ScenePage, Scene, SceneFrame, SceneGuideKind } from "@artiflow/domain/scene";
import { useCallback } from "react";
import { withoutNodes } from "./useCanvasShortcuts.ts";
import {
  DEFAULT_SCENE_GUIDES,
  addRectNode,
  addScenePage,
  addTextNode,
  assignFramePage,
  assignNotePage,
  bringToFront,
  canRemoveScenePage,
  frameIsLocked,
  locateNode,
  removeScenePage,
  renameScenePage,
  reorderScenePage,
  setFrameLocked,
  setSceneGuides,
  sendToBack,
} from "../scene-api.ts";
import { SceneAutosave } from "../scene-autosave.ts";

export function useSceneActions({
  setActivePage,
  setSelected,
  scene,
  pages,
  setActiveFrame,
  editScene,
  page,
  frame,
  selected,
  readOnly,
  sceneWrites,
  session,
  endTextEdit,
  frames,
  activeFrame,
}: {
  setActivePage: React.Dispatch<React.SetStateAction<string | null>>;
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  scene: Scene;
  pages: ScenePage[];
  setActiveFrame: React.Dispatch<React.SetStateAction<string | null>>;
  editScene: (next: Scene) => void;
  page: ScenePage | null;
  frame: SceneFrame | null;
  selected: string[];
  readOnly: boolean;
  sceneWrites: boolean;
  session: React.RefObject<SceneAutosave | null>;
  endTextEdit: () => void;
  frames: SceneFrame[];
  activeFrame: string | null;
}) {
  const showPage = (id: string) => {
    setActivePage(id);
    setSelected([]);
    const target = scene.frames.find((entry) => (entry.page ?? pages[0]?.id) === id);
    setActiveFrame(target?.id ?? null);
  };
  const createPage = () => {
    const id = `page-${crypto.randomUUID()}`;
    const next = addScenePage(scene, { id, name: `Page ${pages.length + 1}` });
    if (next === scene) return;
    editScene(next);
    setActivePage(id);
  };
  const renamePage = (id: string, name: string) => {
    const next = renameScenePage(scene, id, name);
    if (next !== scene) editScene(next);
  };
  const movePage = (id: string, delta: number) => {
    const index = pages.findIndex((entry) => entry.id === id);
    const next = reorderScenePage(scene, id, index + delta);
    if (next !== scene) editScene(next);
  };
  const dropPage = (id: string) => {
    const next = removeScenePage(scene, id);
    if (next === scene) return;
    editScene(next);
    if (id === page?.id) setActivePage(null);
  };
  const pageRemoveBlocked = (id: string): string | null =>
    canRemoveScenePage(scene, id)
      ? null
      : pages.length <= 1
        ? "A design keeps at least one page."
        : "Move or delete what is on this page first.";
  const assignSelectionToPage = (id: string) => {
    let next = scene;
    const target = id === "" ? null : id;
    if (frame !== null) next = assignFramePage(next, frame.id, target);
    for (const nodeId of selected)
      if (locateNode(scene, nodeId)?.frame === null) next = assignNotePage(next, nodeId, target);
    if (next !== scene) editScene(next);
  };
  const toggleFrameLock = () => {
    if (frame === null) return;
    editScene(setFrameLocked(scene, frame.id, !frameIsLocked(frame)));
  };
  const chooseGuides = (kind: string) => {
    if (!sceneWrites) return;
    editScene(setSceneGuides(scene, kind === "" ? null : { ...DEFAULT_SCENE_GUIDES, kind: kind as SceneGuideKind }));
  };
  const toggle = (id: string) => {
    setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  };
  const add = (kind: "text" | "rect") => {
    if (frame === null || readOnly) return;
    const base = session.current?.state.scene ?? scene;
    const id = crypto.randomUUID();
    const next = kind === "text" ? addTextNode(base, frame.id, id) : addRectNode(base, frame.id, id);
    if (next === base) return;
    editScene(next);
    setSelected([id]);
  };
  const removeSelected = () => {
    if (selected.length === 0 || readOnly) return;
    editScene(withoutNodes(session.current?.state.scene ?? scene, selected));
    setSelected([]);
  };
  const bringSelectedToFront = () => {
    if (selected.length === 0 || readOnly) return;
    editScene(bringToFront(session.current?.state.scene ?? scene, selected));
  };
  const sendSelectedToBack = () => {
    if (selected.length === 0 || readOnly) return;
    editScene(sendToBack(session.current?.state.scene ?? scene, selected));
  };
  const showFrame = (id: string) => {
    endTextEdit();
    setActiveFrame(id);
    setSelected([]);
  };
  const stepFrame = useCallback(
    (delta: number) => {
      if (frames.length === 0) return;
      const at = Math.max(
        0,
        frames.findIndex((entry) => entry.id === activeFrame),
      );
      const next = frames[Math.min(frames.length - 1, Math.max(0, at + delta))];
      if (next !== undefined) {
        endTextEdit();
        setActiveFrame(next.id);
        setSelected([]);
      }
    },
    [frames, activeFrame, endTextEdit],
  );

  return {
    showPage,
    createPage,
    renamePage,
    movePage,
    dropPage,
    pageRemoveBlocked,
    assignSelectionToPage,
    toggleFrameLock,
    chooseGuides,
    toggle,
    add,
    removeSelected,
    bringSelectedToFront,
    sendSelectedToBack,
    showFrame,
    stepFrame,
  };
}
