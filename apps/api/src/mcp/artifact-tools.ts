import { createArtifactTools as createPackageTools } from "@artiflow/mcp-server/server";
import { mcpAppsViewerHtml } from "@artiflow/mcp-apps/viewer";
import type { Scene, SceneV2 } from "@artiflow/domain/scene";
import type { Database } from "../adapters/postgres/db/client.ts";
import { artboardDepsOf } from "../adapters/postgres/artboard-sources.ts";
import { sceneAssetDigests } from "../adapters/postgres/asset-store.ts";
import { ARTBOARD_MAX_INLINE_BYTES, resolveSceneArtboards } from "../viewer/artboards.ts";
import { renderSceneDocument, type SceneImages } from "../viewer/views/scene.ts";
import { markdownViewerPage, renderMarkdownFragment } from "../viewer/views/markdown.ts";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import type { DocV2ApplyHandler, DocV2WriteTransport } from "@artiflow/mcp-server/doc-v2-tools";

export { ARTIFACT_VIEWER_RESOURCE_URI } from "@artiflow/mcp-server/constants";

export function createArtifactTools(options: {
  backend: import("@artiflow/mcp-server/ports").McpBackend;
  database?: Database;
  store?: ArtifactStore;
  publicOrigin?: string;
  requireScope?: string;
  readScope?: string;
  docV2Write?: DocV2WriteTransport;
  docV2Apply?: DocV2ApplyHandler;
}) {
  const { backend, database, store, publicOrigin, requireScope, readScope, docV2Write, docV2Apply } = options;
  const imagesOf = async (artifactId: string, scene: Scene | SceneV2): Promise<SceneImages | undefined> => {
    const images: SceneImages | undefined =
      database === undefined || publicOrigin === undefined
        ? undefined
        : { origin: publicOrigin, artifactId, digests: await sceneAssetDigests(database.db, artifactId, scene) };
    return images;
  };
  const artboardsOf = async (userId: string, scene: Scene | SceneV2) => {
    if (database === undefined || store === undefined) return {};
    return resolveSceneArtboards(
      scene,
      userId,
      artboardDepsOf({
        db: database.db,
        artifactStore: store,
        viewerId: userId,
        origin: publicOrigin ?? null,
        maxBytes: ARTBOARD_MAX_INLINE_BYTES,
      }),
    );
  };
  const viewerUrl =
    publicOrigin === undefined
      ? undefined
      : (artifactId: string) => `${publicOrigin}/artifact/${encodeURIComponent(artifactId)}`;
  return createPackageTools({
    backend,
    requireScope,
    readScope,
    ...(docV2Write === undefined ? {} : { docV2Write }),
    ...(docV2Apply === undefined ? {} : { docV2Apply }),
    viewerUrl,
    viewerHtml: () => mcpAppsViewerHtml(undefined, { imageOrigin: publicOrigin, artifactOrigin: publicOrigin }),
    sceneDocument: async ({ artifactId, kind, scene, userId }) =>
      renderSceneDocument(
        scene,
        undefined,
        await imagesOf(artifactId, scene),
        [],
        kind,
        await artboardsOf(userId, scene),
      ),
    markdownDocument: ({ text, revisionNumber, sha256 }) =>
      markdownViewerPage(renderMarkdownFragment(text), "none", { plan: { kind: "none" }, revisionNumber, sha256 }).html,
  });
}
