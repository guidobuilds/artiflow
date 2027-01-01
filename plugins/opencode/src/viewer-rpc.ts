import { ArtifactRefusal, type ArtifactApi } from "@artiflow/plugin-core/core";
import type { ArtiflowAuth } from "@artiflow/plugin-core/auth";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ViewerEmbedUrlResult = { url: string } | { error: "login" } | { error: "unavailable"; message: string };

export type ViewerMetadata = {
  artifactId: string;
  revisionId: string;
  revisionNumber: number;
  kind: string;
  sha256: string;
  sizeBytes: number;
  title?: string;
};

export type ViewerMetadataResult =
  | { metadata: ViewerMetadata }
  | { error: "login" }
  | { error: "missing" }
  | { error: "denied" }
  | { error: "unavailable" };

type ViewerRpcOptions = {
  base: string;
  auth: Pick<ArtiflowAuth, "silentApi">;
};

export function createViewerRpc({ base, auth }: ViewerRpcOptions) {
  const embedUrl = async ({ artifactId }: { artifactId: string }): Promise<ViewerEmbedUrlResult> => {
    if (typeof artifactId !== "string" || !UUID_RE.test(artifactId))
      return { error: "unavailable", message: "Invalid artifact id." };
    try {
      const result = await auth.silentApi((api: ArtifactApi) => api.viewerCode());
      if (result === null) return { error: "login" };
      return {
        url: `${base}/api/viewer/exchange#code=${encodeURIComponent(result.value)}&artifactId=${encodeURIComponent(artifactId)}`,
      };
    } catch (error) {
      const message =
        error instanceof ArtifactRefusal ? error.body.message : "Artiflow could not prepare the embedded viewer.";
      return { error: "unavailable", message };
    }
  };

  const metadata = async ({ artifactId }: { artifactId: string }): Promise<ViewerMetadataResult> => {
    try {
      const result = await auth.silentApi((api: ArtifactApi) => api.metadata({ artifactId }));
      if (result === null) return { error: "login" };
      const value = result.value;
      return {
        metadata: {
          artifactId: value.artifactId,
          revisionId: value.revisionId,
          revisionNumber: value.revisionNumber,
          kind: value.kind,
          sha256: value.sha256,
          sizeBytes: value.sizeBytes,
          ...(value.title === undefined || value.title === null ? {} : { title: value.title }),
        },
      };
    } catch (error) {
      if (error instanceof ArtifactRefusal) {
        if (error.body.error === "not_found" || error.body.error === "gone") return { error: "missing" };
        if (error.body.error === "forbidden" || error.body.error === "insufficient_scope") return { error: "denied" };
      }
      return { error: "unavailable" };
    }
  };

  return { embedUrl, metadata };
}
