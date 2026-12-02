import {
  heldInteriorArtifacts,
  interiorChannel,
  interiorChannelHoldsEdits,
  releaseInteriorChannel,
} from "./interior-retention.ts";
import { SceneAutosave, type SceneSaveState } from "./scene-autosave.ts";

const writers = new Map<string, SceneAutosave>();
const watched = new WeakSet<object>();

export const retainedWriter = (artifactId: string): SceneAutosave | null => writers.get(artifactId) ?? null;

export const retainWriter = (artifactId: string, writer: SceneAutosave): SceneAutosave => {
  const known = writers.get(artifactId);
  if (known !== undefined && known !== writer) known.park();
  writers.set(artifactId, writer);
  return writer;
};

export const releaseCanvas = (artifactId: string): void => {
  writers.get(artifactId)?.dispose();
  writers.delete(artifactId);
  releaseInteriorChannel(artifactId);
};

const sceneHoldsEdits = (state: SceneSaveState): boolean =>
  state.dirty ||
  state.status === "saving" ||
  state.status === "restoring" ||
  state.status === "stale" ||
  state.status === "error";

export const canvasHoldsUnconfirmed = (artifactId: string): boolean => {
  const writer = writers.get(artifactId);
  const sceneEdits = writer === undefined ? false : sceneHoldsEdits(writer.state);
  const interiorEdits = interiorChannelHoldsEdits(interiorChannel(artifactId));
  return sceneEdits || interiorEdits;
};

export const tabHoldsUnconfirmed = (): boolean =>
  [...writers.keys()].some(canvasHoldsUnconfirmed) ||
  heldInteriorArtifacts().some((artifactId) => canvasHoldsUnconfirmed(artifactId));

export type UnloadGuardEvent = {
  preventDefault: () => void;
  returnValue: unknown;
};

export type UnloadGuardHost = {
  addEventListener: (type: "beforeunload", listener: (event: UnloadGuardEvent) => void) => void;
};

export const beforeUnloadWarning =
  (pending: () => boolean) =>
  (event: UnloadGuardEvent): void => {
    if (!pending()) return;
    event.preventDefault();
    event.returnValue = "";
  };

export const installUnloadWarning = (host: UnloadGuardHost, pending: () => boolean = tabHoldsUnconfirmed): void => {
  if (watched.has(host)) return;
  watched.add(host);
  host.addEventListener("beforeunload", beforeUnloadWarning(pending));
};
