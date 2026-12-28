import { z } from "zod";
import {
  HEX_SHA256,
  MAX_MCP_ASSET_BASE64_CHARS,
  MAX_MCP_ASSET_BYTES,
  UUID_RE,
  refusal,
  reply,
} from "@artiflow/mcp-server/constants";
import { decodeBase64 } from "./input-values.ts";
import { type ToolContext } from "./tool-context.ts";

export function registerAssetTools(context: ToolContext): void {
  const { server, options, scope, allow } = context;
  const { uploadAsset } = options.backend;
  server.registerTool(
    "asset_upload",
    {
      title: "Attach one raster asset to an artifact",
      description: `Store one raster image once by content address and reference it from one owned artifact: contentBase64 holds the bytes within the asset cap; the reply's sha256 is the digest a canvas image node names. Requires ${scope}. Rules: howto topic "artifacts".`,
      inputSchema: {
        artifactId: z.string().min(1).max(100),
        contentType: z.string().min(1).max(200),
        contentBase64: z.string().min(1),
      },
      outputSchema: {
        sha256: z.string().regex(HEX_SHA256),
        sizeBytes: z.number().int(),
        contentType: z.string(),
      },
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (!UUID_RE.test(input.artifactId))
        return refusal("invalid_artifact_id", "artifactId must be a canonical lowercase uuid (8-4-4-4-12 hex)", {
          artifactId: input.artifactId,
        });
      if (input.contentBase64.length > MAX_MCP_ASSET_BASE64_CHARS)
        return refusal(
          "too_large",
          `the encoded payload exceeds the ${MAX_MCP_ASSET_BYTES} raw bytes the MCP request body carries in one call: downscale the image`,
          {
            maxBytes: MAX_MCP_ASSET_BYTES,
            maxEncodedChars: MAX_MCP_ASSET_BASE64_CHARS,
            encodedChars: input.contentBase64.length,
          },
        );
      const bytes = decodeBase64(input.contentBase64);
      if (!bytes) return refusal("validation", "contentBase64 is not a non-empty base64 payload");
      const stored = await uploadAsset({
        ownerId: access.userId,
        artifactId: input.artifactId,
        contentType: input.contentType,
        bytes,
      });
      if (!stored.ok)
        return refusal(stored.kind, stored.reason, stored.maxBytes === undefined ? {} : { maxBytes: stored.maxBytes });
      return reply({
        sha256: stored.value.sha256,
        sizeBytes: stored.value.sizeBytes,
        contentType: stored.value.contentType,
      });
    },
  );
}
