import type { DocState } from "@artiflow/domain/doc";
import { readScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";

import { isRecord } from "./link.ts";

export const assetIdsInPublicText = (text: string, artifactId: string): ReadonlySet<string> => {
  const used = new Set<string>();
  const pattern = new RegExp(`/artifact/${artifactId}/asset/([0-9a-f]{64})`, "g");
  for (const match of text.matchAll(pattern)) if (match[1] !== undefined) used.add(match[1]);
  return used;
};

export const docAssetDigests = (doc: DocState): ReadonlySet<string> => {
  const used = new Set<string>();
  const walk = (node: unknown): void => {
    if (!isRecord(node)) return;
    if (node.type === "image" && isRecord(node.attrs) && typeof node.attrs.sha256 === "string")
      used.add(node.attrs.sha256);
    if (Array.isArray(node.content)) for (const child of node.content) walk(child);
  };
  walk(doc.doc);
  return used;
};

export const sceneAssetDigestsOf = (scene: Scene | SceneV2, artifactId: string): ReadonlySet<string> => {
  const used = new Set<string>();
  for (const frame of scene.frames) {
    const frameAny = frame as { nodes?: unknown[]; html?: unknown };
    if (Array.isArray(frameAny.nodes)) {
      for (const node of frameAny.nodes) {
        if (isRecord(node) && node.type === "image" && typeof node.assetId === "string") used.add(node.assetId);
      }
    }
    if (typeof frameAny.html === "string")
      for (const digest of assetIdsInPublicText(frameAny.html, artifactId)) used.add(digest);
  }
  for (const node of scene.nodes ?? []) {
    if (isRecord(node) && node.type === "image" && typeof node.assetId === "string") used.add(node.assetId);
  }
  return used;
};

export const decodeSceneBytes = (bytes: Uint8Array): Scene | SceneV2 | null => {
  const parsed = readScene(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
  return parsed.ok ? parsed.value : null;
};
