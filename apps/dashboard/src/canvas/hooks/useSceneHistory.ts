import { useCallback, useRef, useState } from "react";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import { canonicalScene, validateScene, type Scene, type SceneNode } from "@artiflow/domain/scene";

import { frameEditControlOf } from "../canvas-lock.ts";
import { frameIsLocked } from "../scene-api.ts";
import type { SceneAutosave } from "../scene-autosave.ts";

export const HISTORY_LIMIT = 50;

export type HistoryOutcome = boolean | "conflict";

export type InteriorHistoryStep = {
  readonly frameId: string;
  readonly undo: () => Promise<HistoryOutcome>;
  readonly redo: () => Promise<HistoryOutcome>;
  readonly settled?: Promise<boolean>;
  readonly forget?: () => void;
};

export type HistoryStep = { kind: "scene"; scene: Scene } | ({ kind: "interior" } & InteriorHistoryStep);

export type HistoryNotice = { readonly message: string; readonly discard: boolean };

const ENABLED: ControlState = { kind: "enabled" };

const UNDO_FAILED = "That change could not be undone. Try again.";
const REDO_FAILED = "That change could not be redone. Try again.";
const UNDO_CONFLICT = "The artboard changed, so this could not be undone.";
const REDO_CONFLICT = "The artboard changed, so this could not be redone.";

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

export const historySteps = (undo: readonly unknown[], redo: readonly unknown[]): HistorySteps => ({
  canUndo: undo.length > 0,
  canRedo: redo.length > 0,
});

const NO_STEPS: HistorySteps = { canUndo: false, canRedo: false };

const lockingFramesOf = (current: Scene, step: Scene): string[] =>
  step.frames
    .filter((frame) => frame.locked === true && current.frames.find((entry) => entry.id === frame.id)?.locked !== true)
    .map((frame) => frame.id);

const removeStep = (stack: readonly HistoryStep[], step: HistoryStep): HistoryStep[] | null => {
  const index = stack.indexOf(step);
  if (index === -1) return null;
  return [...stack.slice(0, index), ...stack.slice(index + 1)];
};

const forgetStep = (step: HistoryStep): void => {
  if (step.kind !== "interior" || step.forget === undefined) return;
  try {
    step.forget();
  } catch {
    return;
  }
};

const forgetSteps = (steps: readonly HistoryStep[]): void => {
  for (const step of steps) forgetStep(step);
};

export function useSceneHistory({
  session,
  scene,
  sceneWrites,
  selectedNode,
  update,
  prepareFrameLock,
  onLockedAttempt,
  readOnly = false,
  editableVersion = true,
}: {
  session: { readonly current: SceneAutosave | null };
  scene: Scene;
  sceneWrites: boolean;
  selectedNode: SceneNode | null;
  update: (next: Scene) => void;
  prepareFrameLock?: (frameIds: readonly string[]) => Promise<boolean>;
  onLockedAttempt?: () => void;
  readOnly?: boolean;
  editableVersion?: boolean;
}) {
  const undoStack = useRef<HistoryStep[]>([]);
  const redoStack = useRef<HistoryStep[]>([]);
  const textEdit = useRef<TextEdit | null>(null);
  const historyBusy = useRef(false);
  const internalCall = useRef(0);
  const epoch = useRef(0);
  const editCounter = useRef(0);
  const invalidated = useRef(new WeakSet<HistoryStep>());
  const notice = useRef<{ readonly step: HistoryStep; readonly notice: HistoryNotice } | null>(null);
  const [steps, setSteps] = useState<HistorySteps>(NO_STEPS);
  const [busy, setBusy] = useState(false);
  const [historyNotice, setHistoryNotice] = useState<HistoryNotice | null>(null);
  const sceneWritesRef = useRef(sceneWrites);
  sceneWritesRef.current = sceneWrites;
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const selectedNodeRef = useRef(selectedNode);
  selectedNodeRef.current = selectedNode;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const editableVersionRef = useRef(editableVersion);
  editableVersionRef.current = editableVersion;
  const onLockedAttemptRef = useRef(onLockedAttempt);
  onLockedAttemptRef.current = onLockedAttempt;
  const updateRef = useRef(update);
  updateRef.current = update;

  const liveScene = useCallback((): Scene => session.current?.state.scene ?? sceneRef.current, [session]);

  const syncSteps = useCallback(() => {
    const next = historySteps(undoStack.current, redoStack.current);
    setSteps((current) => (current.canUndo === next.canUndo && current.canRedo === next.canRedo ? current : next));
  }, []);

  const publishNotice = useCallback((step: HistoryStep | null, message: string | null, discard: boolean) => {
    if (step === null || message === null) {
      notice.current = null;
      setHistoryNotice(null);
      return;
    }
    const next = { message, discard };
    notice.current = { step, notice: next };
    setHistoryNotice(next);
  }, []);

  const clearNoticeFor = useCallback((step?: HistoryStep) => {
    const current = notice.current;
    if (current === null) return;
    if (step !== undefined && current.step !== step) return;
    notice.current = null;
    setHistoryNotice(null);
  }, []);

  const removeStepByIdentity = useCallback(
    (step: HistoryStep) => {
      invalidated.current.add(step);
      const nextUndo = removeStep(undoStack.current, step);
      if (nextUndo !== null) undoStack.current = nextUndo;
      const nextRedo = removeStep(redoStack.current, step);
      if (nextRedo !== null) redoStack.current = nextRedo;
      forgetStep(step);
      clearNoticeFor(step);
      syncSteps();
    },
    [clearNoticeFor, syncSteps],
  );

  const commitEdit = useCallback(
    (before: Scene) => {
      if (!sceneWritesRef.current || internalCall.current > 0) return;
      const entry: HistoryStep = { kind: "scene", scene: before };
      editCounter.current += 1;
      const nextUndo = [...undoStack.current, entry];
      forgetSteps(nextUndo.slice(0, Math.max(0, nextUndo.length - HISTORY_LIMIT)));
      undoStack.current = [...undoStack.current, entry].slice(-HISTORY_LIMIT);
      forgetSteps(redoStack.current);
      redoStack.current = [];
      syncSteps();
    },
    [syncSteps],
  );

  const recordInteriorStep = useCallback(
    (step: InteriorHistoryStep) => {
      if (!sceneWritesRef.current || internalCall.current > 0) return;
      const entry: HistoryStep = { kind: "interior", ...step };
      editCounter.current += 1;
      const nextUndo = [...undoStack.current, entry];
      forgetSteps(nextUndo.slice(0, Math.max(0, nextUndo.length - HISTORY_LIMIT)));
      undoStack.current = nextUndo.slice(-HISTORY_LIMIT);
      forgetSteps(redoStack.current);
      redoStack.current = [];
      syncSteps();
      if (step.settled !== undefined) {
        void Promise.resolve(step.settled).then(
          (ok) => {
            if (!ok) removeStepByIdentity(entry);
          },
          () => {
            removeStepByIdentity(entry);
          },
        );
      }
    },
    [removeStepByIdentity, syncSteps],
  );

  const canEditFrame = useCallback(
    (frameId: string): boolean => {
      if (!sceneWritesRef.current || readOnlyRef.current || !editableVersionRef.current) return false;
      const current = liveScene();
      const frame = current.frames.find((entry) => entry.id === frameId) ?? null;
      if (frame === null) return false;
      return frameEditControlOf(ENABLED, frame).kind === "enabled";
    },
    [liveScene],
  );

  const editScene = useCallback(
    (next: Scene) => {
      if (!sceneWritesRef.current) return;
      const current = liveScene();
      if (next !== current) commitEdit(current);
      updateRef.current(next);
    },
    [commitEdit, liveScene],
  );

  const commitOverrides = useCallback(
    (next: Scene) => {
      if (!sceneWritesRef.current || !validateScene(next).ok) return;
      editScene(next);
    },
    [editScene],
  );

  const endTextEdit = useCallback(() => {
    const pending = textEdit.current;
    textEdit.current = null;
    if (pending === null) return;
    const current = liveScene();
    if (canonicalScene(pending.snapshot) === canonicalScene(current)) return;
    commitEdit(pending.snapshot);
  }, [commitEdit, liveScene]);

  const trackTextEdit = useCallback(() => {
    const selected = selectedNodeRef.current;
    if (selected === null) return;
    const pending = textEdit.current;
    if (pending !== null && pending.id !== selected.id) endTextEdit();
    if (textEdit.current === null) textEdit.current = { id: selected.id, snapshot: liveScene() };
  }, [endTextEdit, liveScene]);

  const moveAfterSuccess = useCallback(
    (step: HistoryStep, direction: "undo" | "redo", forwardScene?: Scene) => {
      if (step.kind === "scene" && forwardScene !== undefined) step.scene = forwardScene;
      if (direction === "undo") {
        const nextUndo = removeStep(undoStack.current, step);
        if (nextUndo === null) return false;
        undoStack.current = nextUndo;
        const nextRedo = [...redoStack.current, step];
        forgetSteps(nextRedo.slice(0, Math.max(0, nextRedo.length - HISTORY_LIMIT)));
        redoStack.current = nextRedo.slice(-HISTORY_LIMIT);
        syncSteps();
        return true;
      }
      const nextRedo = removeStep(redoStack.current, step);
      if (nextRedo === null) return false;
      redoStack.current = nextRedo;
      const nextUndo = [...undoStack.current, step];
      forgetSteps(nextUndo.slice(0, Math.max(0, nextUndo.length - HISTORY_LIMIT)));
      undoStack.current = nextUndo.slice(-HISTORY_LIMIT);
      syncSteps();
      return true;
    },
    [syncSteps],
  );

  const runSection = useCallback(
    (direction: "undo" | "redo"): Promise<HistoryOutcome> => {
      if (!sceneWritesRef.current) return Promise.resolve(false);
      if (readOnlyRef.current || !editableVersionRef.current) return Promise.resolve(false);
      if (historyBusy.current) return Promise.resolve(false);
      endTextEdit();
      const stack = direction === "undo" ? undoStack.current : redoStack.current;
      const step = stack.at(-1);
      if (step === undefined) return Promise.resolve(false);
      const startedEpoch = epoch.current;
      const startedEdits = editCounter.current;
      const sourceStack = (): HistoryStep[] => (direction === "undo" ? undoStack.current : redoStack.current);
      const sourceStillHolds = (): boolean => sourceStack().includes(step);
      const failedMessage = direction === "undo" ? UNDO_FAILED : REDO_FAILED;
      const conflictMessage = direction === "undo" ? UNDO_CONFLICT : REDO_CONFLICT;
      if (step.kind === "scene") {
        const current = liveScene();
        const locking = lockingFramesOf(current, step.scene);
        if (locking.length === 0 || prepareFrameLock === undefined) {
          const beforeScene = liveScene();
          updateRef.current(step.scene);
          moveAfterSuccess(step, direction, beforeScene);
          publishNotice(null, null, false);
          return Promise.resolve(true);
        }
        historyBusy.current = true;
        setBusy(true);
        return (async () => {
          try {
            let ready = false;
            try {
              ready = await prepareFrameLock(locking);
            } catch {
              ready = false;
            }
            if (epoch.current !== startedEpoch) return false;
            if (sourceStack().at(-1) !== step) return false;
            if (!ready) {
              publishNotice(step, failedMessage, false);
              return false;
            }
            const beforeScene = liveScene();
            updateRef.current(step.scene);
            moveAfterSuccess(step, direction, beforeScene);
            publishNotice(null, null, false);
            return true;
          } finally {
            historyBusy.current = false;
            setBusy(false);
          }
        })();
      }
      if (!canEditFrame(step.frameId)) {
        const current = liveScene();
        const frame = current.frames.find((entry) => entry.id === step.frameId);
        if (frame !== undefined && frameIsLocked(frame)) {
          onLockedAttemptRef.current?.();
          return Promise.resolve(false);
        }
        if (frame === undefined) {
          publishNotice(step, conflictMessage, true);
          return Promise.resolve("conflict");
        }
        return Promise.resolve(false);
      }
      historyBusy.current = true;
      setBusy(true);
      return (async () => {
        let outcome: HistoryOutcome = false;
        try {
          internalCall.current += 1;
          let result: Promise<HistoryOutcome>;
          try {
            result = direction === "undo" ? step.undo() : step.redo();
          } finally {
            internalCall.current -= 1;
          }
          outcome = await result;
        } catch {
          outcome = false;
        } finally {
          historyBusy.current = false;
          setBusy(false);
        }
        if (epoch.current !== startedEpoch) return false;
        if (invalidated.current.has(step)) return false;
        const newerEdits = editCounter.current - startedEdits;
        if (outcome === true) {
          if (newerEdits > 0) {
            if (direction === "undo") {
              const nextUndo = removeStep(undoStack.current, step);
              if (nextUndo !== null) undoStack.current = nextUndo;
              forgetStep(step);
              syncSteps();
            } else {
              const nextRedo = removeStep(redoStack.current, step);
              if (nextRedo !== null) redoStack.current = nextRedo;
              const at = Math.max(0, undoStack.current.length - newerEdits);
              const nextUndo = [...undoStack.current.slice(0, at), step, ...undoStack.current.slice(at)];
              forgetSteps(nextUndo.slice(0, Math.max(0, nextUndo.length - HISTORY_LIMIT)));
              undoStack.current = nextUndo.slice(-HISTORY_LIMIT);
              syncSteps();
            }
            publishNotice(null, null, false);
            return true;
          }
          if (!sourceStillHolds()) return false;
          moveAfterSuccess(step, direction);
          publishNotice(null, null, false);
          return true;
        }
        if (direction === "redo" && newerEdits > 0 && !sourceStillHolds()) return false;
        if (!sourceStillHolds()) return false;
        if (outcome === "conflict") {
          publishNotice(step, conflictMessage, true);
          return "conflict";
        }
        publishNotice(step, failedMessage, false);
        return false;
      })();
    },
    [canEditFrame, endTextEdit, liveScene, moveAfterSuccess, prepareFrameLock, publishNotice, syncSteps],
  );

  const undo = useCallback(() => runSection("undo"), [runSection]);
  const redo = useCallback(() => runSection("redo"), [runSection]);

  const discardHistoryStep = useCallback(() => {
    const current = notice.current;
    if (current === null || !current.notice.discard) return;
    removeStepByIdentity(current.step);
    publishNotice(null, null, false);
  }, [publishNotice, removeStepByIdentity]);

  const rebaseHistory = useCallback((transform: (scene: Scene) => Scene) => {
    const rebase = (step: HistoryStep): HistoryStep => {
      if (step.kind === "scene") step.scene = transform(step.scene);
      return step;
    };
    undoStack.current = undoStack.current.map(rebase);
    redoStack.current = redoStack.current.map(rebase);
    const pending = textEdit.current;
    if (pending !== null) textEdit.current = { ...pending, snapshot: transform(pending.snapshot) };
  }, []);

  const forgetHistory = useCallback(() => {
    epoch.current += 1;
    forgetSteps(undoStack.current);
    forgetSteps(redoStack.current);
    undoStack.current = [];
    redoStack.current = [];
    textEdit.current = null;
    notice.current = null;
    setHistoryNotice(null);
    syncSteps();
  }, [syncSteps]);

  return {
    commitEdit,
    editScene,
    commitOverrides,
    endTextEdit,
    trackTextEdit,
    recordInteriorStep,
    canEditFrame,
    undo,
    redo,
    discardHistoryStep,
    forgetHistory,
    rebaseHistory,
    canUndo: steps.canUndo,
    canRedo: steps.canRedo,
    historyBusy: busy,
    historyNotice,
  };
}
