import type { SceneAutosave, UncertainResolution } from "./scene-autosave.ts";
import { reconnectDecisionOf, type ReconnectDecision, type SceneRefetchAnswer } from "./scene-reconcile.ts";

export type ReconnectChannels = {
  readonly scene: SceneAutosave;
  readonly interiorPending: () => boolean;
  readonly interiorResolve: () => Promise<UncertainResolution>;
};

export const resolveReconnect = async (input: {
  readonly channels: ReconnectChannels;
  readonly answer: SceneRefetchAnswer;
}): Promise<ReconnectDecision> => {
  const { channels, answer } = input;
  if (answer.kind !== "scene")
    return reconnectDecisionOf({ scene: channels.scene.state, interiorPending: channels.interiorPending(), answer });
  if (answer.draft.seq <= channels.scene.state.seq)
    return reconnectDecisionOf({ scene: channels.scene.state, interiorPending: channels.interiorPending(), answer });

  const scene = await channels.scene.resolveUncertain();
  if (scene === "unresolved")
    return { kind: "offline", code: channels.scene.state.code ?? "network" };
  if (scene === "refused")
    return reconnectDecisionOf({ scene: channels.scene.state, interiorPending: channels.interiorPending(), answer });

  const interior = channels.interiorPending() ? await channels.interiorResolve() : "none";
  if (interior === "unresolved") return { kind: "offline", code: "network" };

  return reconnectDecisionOf({ scene: channels.scene.state, interiorPending: channels.interiorPending(), answer });
};
