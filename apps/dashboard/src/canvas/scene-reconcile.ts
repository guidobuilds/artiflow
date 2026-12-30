import type { SceneDraft } from "./scene-api.ts";
import type { SceneSaveState } from "./scene-autosave.ts";

export type SceneRefetchAnswer =
  | { readonly kind: "pending" }
  | { readonly kind: "failed"; readonly code: string }
  | { readonly kind: "scene"; readonly draft: SceneDraft };

export type ReconnectDecision =
  | { readonly kind: "resume" }
  | { readonly kind: "adopt"; readonly draft: SceneDraft }
  | { readonly kind: "decide"; readonly draft: SceneDraft }
  | { readonly kind: "offline"; readonly code: string }
  | { readonly kind: "readonly"; readonly code: string };

const FORBIDDEN = "forbidden";

export const reconnectDecisionOf = (input: {
  readonly scene: SceneSaveState;
  readonly interiorPending: boolean;
  readonly answer: SceneRefetchAnswer;
}): ReconnectDecision => {
  if (input.answer.kind === "pending") return { kind: "resume" };
  if (input.answer.kind === "failed")
    return input.answer.code === FORBIDDEN
      ? { kind: "readonly", code: FORBIDDEN }
      : { kind: "offline", code: input.answer.code };
  const draft = input.answer.draft;
  if (draft.seq <= input.scene.seenSeq) return { kind: "resume" };
  if (draft.seq <= input.scene.seq)
    return input.scene.dirty || input.interiorPending ? { kind: "resume" } : { kind: "adopt", draft };
  const sceneSettled = input.scene.dirty === false && input.scene.status === "saved";
  if (sceneSettled && !input.interiorPending) return { kind: "adopt", draft };
  return { kind: "decide", draft };
};
