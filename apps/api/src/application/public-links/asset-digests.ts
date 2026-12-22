import type { DocDocument } from "@artiflow/domain/doc";
import { frameHtmlOf, frameNodesOf, readScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";

import type { AppDb } from "../../adapters/postgres/db/client.ts";
import { readGenerationShareable, type GenerationShareableRow } from "../../adapters/postgres/public-links.ts";
import type { DocumentStore } from "../documents/service.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";
import { assetIdsInPublicText, decodeSceneBytes, docAssetDigests } from "./assets.ts";
import type { NormalizedLink } from "./link.ts";
import { publicDocumentOf } from "./projection.ts";
import { resolvePublicLinkTab } from "./resolve-tab.ts";

const sceneAssetIdsOf = (scene: Scene | SceneV2, artifactId: string): ReadonlySet<string> => {
  const used = new Set<string>();
  for (const frame of scene.frames) {
    for (const node of frameNodesOf(frame)) if (node.type === "image") used.add(node.assetId);
    const html = frameHtmlOf(frame);
    if (html !== null) for (const digest of assetIdsInPublicText(html, artifactId)) used.add(digest);
  }
  for (const node of scene.nodes ?? []) if (node.type === "image") used.add(node.assetId);
  return used;
};

const publicGenerationDigests = (row: GenerationShareableRow, artifactId: string): Set<string> => {
  const digests = new Set<string>();
  const shareable = row.shareable;
  if (typeof shareable !== "object" || shareable === null) return digests;
  const record = shareable as Record<string, unknown>;
  if (row.kind === "canvas" || (typeof record.scene === "object" && record.scene !== null)) {
    const parsed = readScene(JSON.stringify(record.scene));
    if (parsed.ok) for (const digest of sceneAssetIdsOf(parsed.value, artifactId)) digests.add(digest);
    return digests;
  }
  if (record.formatVersion === 2 && record.doc !== undefined) {
    const plan = Array.isArray(row.plan)
      ? (row.plan as { id?: unknown; label?: unknown; state?: unknown; guard?: unknown }[]).filter(
          (
            entry,
          ): entry is { id: string; label: string; state: "pending" | "completed" | "withdrawn"; guard?: string } =>
            typeof entry.id === "string" &&
            typeof entry.label === "string" &&
            (entry.state === "pending" || entry.state === "completed" || entry.state === "withdrawn"),
        )
      : [];
    const content = publicDocumentOf({ formatVersion: 2, kind: "doc", doc: record.doc as DocDocument }, plan);
    if (content !== null && content.formatVersion === 2)
      for (const digest of docAssetDigests(content)) digests.add(digest);
    return digests;
  }
  return digests;
};

export async function collectPublicAssetDigests(input: {
  db: AppDb;
  store: ArtifactStore;
  documents: Pick<DocumentStore, "readDraft" | "readTabs">;
  link: NormalizedLink;
  artifactId: string;
}): Promise<Set<string>> {
  const { db, store, documents, link, artifactId } = input;
  const digests = new Set<string>();
  if (link.state !== "live" || link.artifactId !== artifactId) return digests;
  const deps = { db, store, documents };
  for (const tabId of link.allowedTabs) {
    const result = await resolvePublicLinkTab(deps, link, tabId, { readBytes: true });
    if (!result.ok) continue;
    if (result.formatVersion === 2 && result.doc !== undefined) {
      for (const digest of docAssetDigests(result.doc)) digests.add(digest);
    } else if (result.bytes !== undefined) {
      const scene = decodeSceneBytes(result.bytes);
      if (scene !== null) for (const digest of sceneAssetIdsOf(scene, artifactId)) digests.add(digest);
    }
  }
  if (!link.pinned && link.showGeneration) {
    for (const tabId of link.allowedTabs) {
      const row = await readGenerationShareable(db, artifactId, tabId);
      if (row === undefined || row.kind === "doc" || (row.kind !== undefined && row.kind !== "canvas")) continue;
      for (const digest of publicGenerationDigests(row, artifactId)) digests.add(digest);
    }
  }
  return digests;
}
