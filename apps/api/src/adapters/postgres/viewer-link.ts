import type { ViewerLinkHandler } from "@artiflow/domain/link-handlers";

import { resolveViewerLink } from "../../application/links/resolve-viewer-link.ts";
import type { ArtifactStore } from "../../application/storage/artifact-store.ts";
import type { Database } from "./db/client.ts";
import { revisionBytesOf } from "./revision-bytes.ts";
import { sceneUseCaseOf } from "./scene-use-case.ts";

export function createViewerLinkHandler(input: {
  database: Database;
  artifactStore: ArtifactStore;
  maxArtifactBytes: number;
}): ViewerLinkHandler {
  const ports = {
    maxArtifactBytes: input.maxArtifactBytes,
    selectReadRevision: sceneUseCaseOf(input.database, input.artifactStore).selectReadRevision,
    readRevisionBytes: revisionBytesOf(input.database, input.artifactStore),
  };
  return (request) => resolveViewerLink(ports, request);
}
