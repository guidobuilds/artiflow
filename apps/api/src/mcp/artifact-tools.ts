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
import type {
  DocV2ApplyHandler,
  DocV2HistoryHandlers,
  DocV2SuggestionHandlers,
  DocV2WriteTransport,
} from "@artiflow/mcp-server/doc-v2-tools";
import { renderDocumentExport } from "@artiflow/domain/document-export";
import { createPrintClient, type HtmlPdfPrinter } from "../adapters/print/client.ts";
import { dataUrlOf, pdfFailureOf, renderDocumentPdf } from "../adapters/print/document-pdf.ts";
import { deliverableAsset } from "../routes/assets.ts";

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
  docV2History?: DocV2HistoryHandlers;
  docV2Suggestions?: DocV2SuggestionHandlers;
  printClient?: HtmlPdfPrinter;
}) {
  const {
    backend,
    database,
    store,
    publicOrigin,
    requireScope,
    readScope,
    docV2Write,
    docV2Apply,
    docV2History,
    docV2Suggestions,
  } = options;
  const printer = options.printClient ?? createPrintClient();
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
    ...(docV2History === undefined ? {} : { docV2History }),
    ...(docV2Suggestions === undefined ? {} : { docV2Suggestions }),
    documentExportImages: async ({ userId, artifactId, digests }) => {
      const images = new Map<string, string>();
      if (database === undefined || store === undefined) return images;
      for (const sha256 of digests) {
        const asset = await deliverableAsset(database.db, { artifactId, sha256, userId });
        if (asset === undefined) continue;
        const read = await store.getAsset(asset.storageKey, sha256);
        if (!read.ok) continue;
        images.set(sha256, dataUrlOf(asset.contentType, read.value.bytes));
      }
      return images;
    },
    documentPdf: async ({ text, title, docV2, resolveImage }) => {
      try {
        if (docV2 !== undefined) {
          const { pdf } = await renderDocumentPdf(printer, {
            document: docV2,
            title,
            ...(resolveImage === undefined ? {} : { resolveImage }),
          });
          return { ok: true as const, pdf };
        }
        const pdf = await renderDocumentExport({
          text,
          format: "pdf",
          title,
          pdfRenderer: async (html) => (await printer.print(html)).pdf,
        });
        return { ok: true as const, pdf };
      } catch (error) {
        const failure = pdfFailureOf(error);
        if (failure.body.error === "too_large") {
          const maxBytes = failure.body.maxBytes;
          return {
            ok: false as const,
            error: "too_large" as const,
            reason: failure.body.stage === "html" ? "pdf_input_exceeds_limit" : "pdf_output_exceeds_limit",
            ...(typeof maxBytes === "number" ? { detail: { maxBytes } } : {}),
          };
        }
        if (failure.body.error === "pdf_busy")
          return { ok: false as const, error: "unavailable" as const, reason: "pdf_print_service_busy" };
        if (failure.body.error === "pdf_timeout")
          return { ok: false as const, error: "unavailable" as const, reason: "pdf_print_timed_out" };
        if (failure.status === 500)
          return { ok: false as const, error: "validation" as const, reason: "pdf_document_invalid" };
        return { ok: false as const, error: "unavailable" as const, reason: "pdf_print_service_unavailable" };
      }
    },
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
