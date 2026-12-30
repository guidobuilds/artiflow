import { canonicalScene, frameHtmlOf, type Scene, type SceneFrame } from "@artiflow/domain/scene";

import type { ManageResult } from "../lib/auth-client.ts";
import type { SavedScene, SceneDraft } from "./scene-api.ts";

const htmlByFrame = (scene: Scene): ReadonlyMap<string, string> =>
  new Map(scene.frames.flatMap((frame) => (typeof frame.html === "string" ? [[frame.id, frame.html] as const] : [])));

export const sceneWithServerHtml = (
  local: Scene,
  saved: Scene,
  server: Scene,
  own: ReadonlySet<string> = new Set(),
): Scene => {
  const before = htmlByFrame(saved);
  const now = htmlByFrame(server);
  return {
    ...local,
    frames: local.frames.map((frame) => {
      const html = now.get(frame.id);
      if (html === undefined || typeof frame.html !== "string") return frame;
      if (!own.has(frame.id) && frame.html !== before.get(frame.id)) return frame;
      return { ...frame, html };
    }),
  };
};

const withoutArtboardHtml = (scene: Scene): string =>
  canonicalScene({
    ...scene,
    frames: scene.frames.map((frame) => {
      if (frameHtmlOf(frame) === null) return frame;
      const copy: Record<string, unknown> = { ...frame };
      delete copy.html;
      return copy as unknown as SceneFrame;
    }),
  });

const removedUnseenArtboard = (local: Scene, saved: Scene, server: Scene): boolean => {
  const before = htmlByFrame(saved);
  const now = htmlByFrame(server);
  const localIds = new Set(local.frames.map((frame) => frame.id));
  return saved.frames.some((frame) => {
    if (localIds.has(frame.id)) return false;
    const html = now.get(frame.id);
    return html !== undefined && html !== before.get(frame.id);
  });
};

const htmlChangedOnBoth = (local: Scene, saved: Scene, server: Scene, own: ReadonlySet<string>): boolean => {
  const before = htmlByFrame(saved);
  const mine = htmlByFrame(local);
  const theirs = htmlByFrame(server);
  for (const [frameId, html] of mine) {
    if (own.has(frameId)) continue;
    const savedHtml = before.get(frameId);
    if (html === savedHtml) continue;
    if (theirs.get(frameId) !== savedHtml) return true;
  }
  return false;
};

const concurrentConflict = (): ManageResult<SavedScene> => ({
  ok: false,
  error: "concurrent_edit",
  code: "concurrent_edit",
  signInRequired: false,
});

export const createSceneSaver = (ports: {
  readonly htmlBehind: () => boolean;
  readonly seenSeq?: () => number;
  readonly ownWritten?: () => ReadonlySet<string>;
  readonly savedBase: () => Scene;
  readonly read: () => Promise<ManageResult<SceneDraft>>;
  readonly save: (scene: Scene, expectedSeq: number, requestId: string) => Promise<ManageResult<SavedScene>>;
}) => {
  let sent: { readonly requestId: string; readonly scene: Scene } | null = null;
  return async (scene: Scene, expectedSeq: number, requestId: string): Promise<ManageResult<SavedScene>> => {
    if (sent?.requestId === requestId) return ports.save(sent.scene, expectedSeq, requestId);
    let next = scene;
    const gap = ports.seenSeq !== undefined && ports.seenSeq() < expectedSeq;
    if (ports.htmlBehind() || gap) {
      const saved = ports.savedBase();
      const own = ports.ownWritten?.() ?? new Set<string>();
      const draft = await ports.read();
      if (!draft.ok) return draft;
      if (draft.value.seq === expectedSeq) {
        if (
          gap &&
          (withoutArtboardHtml(draft.value.scene) !== withoutArtboardHtml(saved) ||
            removedUnseenArtboard(scene, saved, draft.value.scene) ||
            htmlChangedOnBoth(scene, saved, draft.value.scene, own))
        )
          return concurrentConflict();
        if (gap || ports.htmlBehind()) next = sceneWithServerHtml(scene, saved, draft.value.scene, own);
      }
    }
    sent = { requestId, scene: next };
    return ports.save(next, expectedSeq, requestId);
  };
};
