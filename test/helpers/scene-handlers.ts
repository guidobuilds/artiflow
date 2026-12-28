import type { SceneHandlers } from "@artiflow/domain/scene-handlers";

import { createSceneHandlers } from "../../apps/api/src/application/scene/handlers.ts";

export type ScenePortFakes = Parameters<typeof createSceneHandlers>[0];

export const sceneHandlersOf = (
  fakes: Pick<ScenePortFakes, "selectReadRevision" | "readDraft"> & Partial<ScenePortFakes>,
): SceneHandlers =>
  createSceneHandlers({
    artboardStates: async () => [],
    deliverScene: async () => ({ ok: false, kind: "error", reason: "scene_delivery_not_faked" }),
    ...fakes,
  });
