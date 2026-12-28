import type { SceneHandlers } from "@artiflow/domain/scene-handlers";

import type { SceneReadPorts, SceneUseCase } from "./port.ts";
import { loadScene, sceneOutlineOf, sceneReadOf, sceneSystemOf } from "./read.ts";
import { failureRefusal } from "./refusals.ts";

export function createSceneHandlers(ports: SceneReadPorts & Pick<SceneUseCase, "deliverScene">): SceneHandlers {
  return {
    load: (ownerId, artifactId) => loadScene(ports, ownerId, artifactId),
    outline: (input) => sceneOutlineOf(ports, input),
    read: (input) => sceneReadOf(ports, input),
    system: (input) => sceneSystemOf(ports, input),
    deliver: async (actor, input) => {
      const delivered = await ports.deliverScene({ ...actor, ...input });
      if (!delivered.ok) return { ok: false, refusal: failureRefusal(delivered, input.artifactId) };
      const { frames, notices, ...value } = delivered.value;
      return {
        ok: true,
        value: {
          ...value,
          artifactId: input.artifactId,
          baseSeq: input.baseSeq,
          ...(frames.length === 0 ? {} : { frames }),
          ...(notices === undefined || notices.length === 0 ? {} : { notices }),
        },
      };
    },
  };
}
