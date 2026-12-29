import type { Scene } from "@artiflow/domain/scene";

import type { ManageResult } from "../lib/auth-client.ts";
import type { SavedScene, SceneDraft } from "./scene-api.ts";

const htmlByFrame = (scene: Scene): ReadonlyMap<string, string> =>
  new Map(scene.frames.flatMap((frame) => (typeof frame.html === "string" ? [[frame.id, frame.html] as const] : [])));

export const sceneWithServerHtml = (local: Scene, saved: Scene, server: Scene): Scene => {
  const before = htmlByFrame(saved);
  const now = htmlByFrame(server);
  return {
    ...local,
    frames: local.frames.map((frame) => {
      const html = now.get(frame.id);
      return html === undefined || typeof frame.html !== "string" || frame.html !== before.get(frame.id)
        ? frame
        : { ...frame, html };
    }),
  };
};

export const createSceneSaver = (ports: {
  readonly htmlBehind: () => boolean;
  readonly savedBase: () => Scene;
  readonly read: () => Promise<ManageResult<SceneDraft>>;
  readonly save: (scene: Scene, expectedSeq: number, requestId: string) => Promise<ManageResult<SavedScene>>;
}) => {
  let sent: { readonly requestId: string; readonly scene: Scene } | null = null;
  return async (scene: Scene, expectedSeq: number, requestId: string): Promise<ManageResult<SavedScene>> => {
    if (sent?.requestId === requestId) return ports.save(sent.scene, expectedSeq, requestId);
    let next = scene;
    if (ports.htmlBehind()) {
      const saved = ports.savedBase();
      const draft = await ports.read();
      if (!draft.ok) return draft;
      if (draft.value.seq === expectedSeq) next = sceneWithServerHtml(scene, saved, draft.value.scene);
    }
    sent = { requestId, scene: next };
    return ports.save(next, expectedSeq, requestId);
  };
};
