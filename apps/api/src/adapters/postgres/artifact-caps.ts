import type { McpCaps } from "@artiflow/mcp-server/ports";

import { MAX_ARTIFACT_BYTES, MAX_CHUNK_BYTES, MAX_COMMENT_BODY, MAX_COMMENT_QUOTE } from "./db/artifact-schema.ts";

export function artifactCapsOf(overrides: Partial<McpCaps> = {}): McpCaps {
  return {
    maxArtifactBytes: overrides.maxArtifactBytes ?? MAX_ARTIFACT_BYTES,
    maxChunkBytes: overrides.maxChunkBytes ?? MAX_CHUNK_BYTES,
    maxCommentBody: overrides.maxCommentBody ?? MAX_COMMENT_BODY,
    maxCommentQuote: overrides.maxCommentQuote ?? MAX_COMMENT_QUOTE,
  };
}
