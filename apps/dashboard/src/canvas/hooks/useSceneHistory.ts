import { useCallback, useRef, useState } from "react";

import { canonicalScene, validateScene, type Scene, type SceneNode } from "@artiflow/domain/scene";

import type { SceneAutosave } from "../scene-autosave.ts";

export const HISTORY_LIMIT = 50;

export const commitHistory = (undo: Scene[], redo: Scene[], before: Scene): { undo: Scene[]; redo: Scene[] } => ({
  undo: [...undo, before].slice(-HISTORY_LIMIT),
  redo: [],
});

export const undoHistory = (
  undo: Scene[],
  redo: Scene[],
  current: Scene,
): { undo: Scene[]; redo: Scene[]; scene: Scene } | null => {
  const before = undo.at(-1);
  if (before === undefined) return null;
  return { undo: undo.slice(0, -1), redo: [...redo, current].slice(-HISTORY_LIMIT), scene: before };
};

export const redoHistory = (
  undo: Scene[],
  redo: Scene[],
  current: Scene,
): { undo: Scene[]; redo: Scene[]; scene: Scene } | null => {
  const after = redo.at(-1);
  if (after === undefined) return null;
  return { undo: [...undo, current].slice(-HISTORY_LIMIT), redo: redo.slice(0, -1), scene: after };
};

type TextEdit = { id: string; snapshot: Scene };

export type HistorySteps = { readonly canUndo: boolean; readonly canRedo: boolean };

export const historySteps = (undo: Scene[], redo: Scene[]): HistorySteps => ({
  canUndo: undo.length > 0,
  canRedo: redo.length > 0,
});

const NO_STEPS: HistorySteps = { canUndo: false, canRedo: false };

const lockingFramesOf = (current: Scene, step: Scene): string[] =>
  step.frames
    .filter((frame) => frame.locked === true && current.frames.find((entry) => entry.id === frame.id)?.locked !== true)
    .map((frame) => frame.id);

export function useSceneHistory({
  session,
  scene,
  sceneWrites,
  selectedNode,
  update,
  prepareFrameLock,
}: {
  session: { readonly current: SceneAutosave | null };
  scene: Scene;
  sceneWrites: boolean;
  selectedNode: SceneNode | null;
  update: (next: Scene) => void;
  prepareFrameLock?: (frameIds: readonly string[]) => Promise<boolean>;
}) {
  const undoStack = useRef<Scene[]>([]);
  const redoStack = useRef<Scene[]>([]);
  const textEdit = useRef<TextEdit | null>(null);
  const historyBusy = useRef(false);
  const [steps, setSteps] = useState<HistorySteps>(NO_STEPS);

  const syncSteps = useCallback(() => {
    const next = historySteps(undoStack.current, redoStack.current);
    setSteps((current) => (current.canUndo === next.canUndo && current.canRedo === next.canRedo ? current : next));
  }, []);

  const commitEdit = useCallback(
    (before: Scene) => {
      if (!sceneWrites) return;
      const next = commitHistory(undoStack.current, redoStack.current, before);
      undoStack.current = next.undo;
      redoStack.current = next.redo;
      syncSteps();
    },
    [sceneWrites, syncSteps],
  );

  const editScene = useCallback(
    (next: Scene) => {
      if (!sceneWrites) return;
      const current = session.current?.state.scene ?? scene;
      if (next !== current) commitEdit(current);
      update(next);
    },
    [commitEdit, scene, sceneWrites, update],
  );

  const commitOverrides = useCallback(
    (next: Scene) => {
      if (!sceneWrites || !validateScene(next).ok) return;
      editScene(next);
    },
    [editScene, sceneWrites],
  );

  const endTextEdit = useCallback(() => {
    const pending = textEdit.current;
    textEdit.current = null;
    if (pending === null) return;
    const current = session.current?.state.scene ?? scene;
    if (canonicalScene(pending.snapshot) === canonicalScene(current)) return;
    commitEdit(pending.snapshot);
  }, [commitEdit, scene]);

  const trackTextEdit = useCallback(() => {
    if (selectedNode === null) return;
    const pending = textEdit.current;
    if (pending !== null && pending.id !== selectedNode.id) endTextEdit();
    if (textEdit.current === null)
      textEdit.current = { id: selectedNode.id, snapshot: session.current?.state.scene ?? scene };
  }, [endTextEdit, scene, selectedNode]);

  const undo = useCallback(() => {
    if (!sceneWrites) return;
    if (historyBusy.current) return;
    endTextEdit();
    const current = session.current?.state.scene ?? scene;
    const step = undoHistory(undoStack.current, redoStack.current, current);
    if (step === null) return;
    const commit = () => {
      undoStack.current = step.undo;
      redoStack.current = step.redo;
      update(step.scene);
      syncSteps();
    };
    const locking = lockingFramesOf(current, step.scene);
    if (locking.length === 0 || prepareFrameLock === undefined) {
      commit();
      return;
    }
    historyBusy.current = true;
    void (async () => {
      let ready = false;
      try {
        ready = await prepareFrameLock(locking);
      } finally {
        historyBusy.current = false;
      }
      if (!ready) return;
      commit();
    })();
  }, [endTextEdit, prepareFrameLock, scene, sceneWrites, syncSteps, update]);

  const redo = useCallback(() => {
    if (!sceneWrites) return;
    if (historyBusy.current) return;
    endTextEdit();
    const current = session.current?.state.scene ?? scene;
    const step = redoHistory(undoStack.current, redoStack.current, current);
    if (step === null) return;
    const commit = () => {
      undoStack.current = step.undo;
      redoStack.current = step.redo;
      update(step.scene);
      syncSteps();
    };
    const locking = lockingFramesOf(current, step.scene);
    if (locking.length === 0 || prepareFrameLock === undefined) {
      commit();
      return;
    }
    historyBusy.current = true;
    void (async () => {
      let ready = false;
      try {
        ready = await prepareFrameLock(locking);
      } finally {
        historyBusy.current = false;
      }
      if (!ready) return;
      commit();
    })();
  }, [endTextEdit, prepareFrameLock, scene, sceneWrites, syncSteps, update]);

  const rebaseHistory = useCallback((transform: (scene: Scene) => Scene) => {
    undoStack.current = undoStack.current.map(transform);
    redoStack.current = redoStack.current.map(transform);
    const pending = textEdit.current;
    if (pending !== null) textEdit.current = { ...pending, snapshot: transform(pending.snapshot) };
  }, []);

  const forgetHistory = () => {
    undoStack.current = [];
    redoStack.current = [];
    textEdit.current = null;
    syncSteps();
  };

  return {
    commitEdit,
    editScene,
    commitOverrides,
    endTextEdit,
    trackTextEdit,
    undo,
    redo,
    forgetHistory,
    rebaseHistory,
    canUndo: steps.canUndo,
    canRedo: steps.canRedo,
  };
}
