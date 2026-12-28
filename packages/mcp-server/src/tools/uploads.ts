import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  ARTIFACT_VIEWER_RESOURCE_URI,
  HEX_SHA256,
  UUID_RE,
  VIEWER_TOOL_META,
  digestOf,
  refusal,
  refusalOf,
  reply,
} from "@artiflow/mcp-server/constants";
import { recoveryFor } from "../recovery.ts";
import { decodeBase64 } from "./input-values.ts";
import { type ToolContext } from "./tool-context.ts";

const versionFailureDetail = (failure: {
  currentRevisionId?: string | null;
  formatVersion?: unknown;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
}): Record<string, unknown> => ({
  ...(failure.currentRevisionId ? { currentRevisionId: failure.currentRevisionId } : {}),
  ...(failure.formatVersion === undefined ? {} : { formatVersion: failure.formatVersion }),
  ...(failure.expectedFormatVersion === undefined ? {} : { expectedFormatVersion: failure.expectedFormatVersion }),
  ...(failure.actualFormatVersion === undefined ? {} : { actualFormatVersion: failure.actualFormatVersion }),
});

export function registerUploadTools(context: ToolContext): void {
  const { server, options, scope, allow, viewerLink } = context;
  const { backend } = options;
  const { maxArtifactBytes: MAX_ARTIFACT_BYTES, maxChunkBytes: MAX_CHUNK_BYTES } = backend.caps;
  const BASE64_CHUNK_MAX = Math.ceil((MAX_CHUNK_BYTES + 1) / 3) * 4;
  const MAX_CHUNK_INDEX = Math.floor(MAX_ARTIFACT_BYTES / MAX_CHUNK_BYTES) - 1;
  const {
    createUpload,
    putChunk,
    getUpload,
    listChunks,
    commitUpload,
    writeArtifact,
    getStagingChunk,
    putStagingChunk,
  } = backend;
  const stagingStorageKey = (sha256: string) => `staging/${sha256}`;

  server.registerTool(
    "artifact_start_upload",
    {
      title: "Start an artifact upload",
      description: `Open a bounded staging upload for the owner: uploadId, final decoded size and sha256; repeating the uploadId and declaration is idempotent. Returns the open upload. Requires ${scope}. Continue with artifact_put_chunk. Rules: howto topic "artifacts".`,
      inputSchema: {
        declaredSizeBytes: z.number().int().min(1).max(MAX_ARTIFACT_BYTES),
        declaredSha256: z.string().regex(HEX_SHA256),
        title: z.string().min(1).max(200).optional(),
        uploadId: z.string().min(1).max(100).optional(),
      },
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      const uploadId = input.uploadId ?? `upload-${randomUUID()}`;
      const created = await createUpload({
        ownerId: access.userId,
        uploadId,
        declaredSizeBytes: input.declaredSizeBytes,
        declaredSha256: input.declaredSha256,
      });
      if (!created.ok) return refusalOf(created);
      return reply({
        uploadId: created.value.id,
        status: created.value.status,
        declaredSizeBytes: created.value.declaredSizeBytes,
        declaredSha256: created.value.declaredSha256,
        expiresAt: created.value.expiresAt.toISOString(),
      });
    },
  );

  server.registerTool(
    "artifact_put_chunk",
    {
      title: "Stage one artifact chunk",
      description: `Stage one base64-encoded chunk of an open upload at index 0..${MAX_CHUNK_INDEX}, at most ${MAX_CHUNK_BYTES} decoded bytes each. The server decodes the bytes and computes their sha256. Returns the staged index. Requires ${scope}. Rules: howto topic "artifacts".`,
      inputSchema: {
        uploadId: z.string().min(1).max(100),
        chunkIndex: z.number().int().min(0).max(MAX_CHUNK_INDEX),
        contentBase64: z.string().min(1).max(BASE64_CHUNK_MAX),
      },
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      const bytes = decodeBase64(input.contentBase64);
      if (!bytes) return refusal("validation", "contentBase64 is not a non-empty base64 payload");
      const sha256 = digestOf(bytes);
      const staged = await putChunk({
        ownerId: access.userId,
        uploadId: input.uploadId,
        chunkIndex: input.chunkIndex,
        sizeBytes: bytes.length,
        sha256,
      });
      if (!staged.ok) return refusalOf(staged);
      if (!(await putStagingChunk(sha256, bytes))) return refusal("storage", "staging write failed");
      return reply({
        uploadId: input.uploadId,
        chunkIndex: staged.value.chunkIndex,
        sizeBytes: staged.value.sizeBytes,
        sha256: staged.value.sha256,
        storageKey: stagingStorageKey(staged.value.sha256),
      });
    },
  );

  server.registerTool(
    "artifact_commit",
    {
      title: "Commit a staged upload",
      description: `Verify every staged chunk and commit the upload as a new artifact or, with expectedRevisionId, a compare-and-set revision. kind is "html" (Page, default), "canvas" (Design) or "deck". For a NEW Doc use artifact_generation_start or document_create instead. Returns artifactId, revisionId and url. Requires ${scope}. Rules: howto topic "artifacts".`,
      inputSchema: {
        uploadId: z.string().min(1).max(100),
        artifactId: z.string().min(1).max(100).optional(),
        title: z.string().min(1).max(200).optional(),
        expectedRevisionId: z.string().min(1).max(100).optional(),
        kind: z.enum(["html", "canvas", "deck"]).optional(),
      },
      _meta: VIEWER_TOOL_META,
      outputSchema: {
        artifactId: z.string(),
        revisionId: z.string(),
        revisionNumber: z.number().int(),
        sizeBytes: z.number().int(),
        observedSizeBytes: z.number().int(),
        sha256: z.string().regex(HEX_SHA256),
        url: z.string().optional(),
      },
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (input.artifactId !== undefined && !UUID_RE.test(input.artifactId)) {
        return refusal(
          "invalid_artifact_id",
          "artifactId must be a canonical lowercase uuid (8-4-4-4-12 hex): generate one instead of a readable name",
          { artifactId: input.artifactId },
        );
      }
      const upload = await getUpload(input.uploadId, access.userId);
      if (!upload.ok) return refusalOf(upload);
      const listing = await listChunks(input.uploadId, access.userId);
      if (!listing.ok) return refusalOf(listing);
      const parts: Uint8Array[] = [];
      let total = 0;
      for (const chunk of listing.value.chunks) {
        const bytes = await getStagingChunk(chunk.sha256);
        if (!bytes)
          return refusal("chunk_unavailable", "a staged chunk is missing or does not match its recorded digest", {
            chunkIndex: chunk.chunkIndex,
          });
        if (bytes.length !== chunk.sizeBytes)
          return refusal("conflict", "staged chunk size disagrees with its recorded claim", {
            chunkIndex: chunk.chunkIndex,
          });
        total += bytes.length;
        if (total > MAX_ARTIFACT_BYTES)
          return refusal("too_large", "assembled artifact exceeds the artifact cap", {
            maxBytes: MAX_ARTIFACT_BYTES,
          });
        parts.push(bytes);
      }
      if (total !== upload.value.declaredSizeBytes)
        return refusal("conflict", "staged_size_mismatch", {
          declaredSizeBytes: upload.value.declaredSizeBytes,
          observedSizeBytes: total,
        });
      const observed = digestOf(Buffer.concat(parts, total));
      if (observed !== upload.value.declaredSha256)
        return refusal("digest_mismatch", "assembled bytes do not match the declared artifact digest", {
          declaredSha256: upload.value.declaredSha256,
          observedSha256: observed,
        });
      const committed = await commitUpload({
        ownerId: access.userId,
        uploadId: input.uploadId,
        bytes: Buffer.concat(parts, total),
        artifactId: input.artifactId,
        title: input.title,
        expectedRevisionId: input.expectedRevisionId,
        kind: input.kind,
      });
      if (!committed.ok)
        return refusal(
          committed.kind,
          committed.reason,
          versionFailureDetail(committed),
          recoveryFor("artifact_commit", { error: committed.kind }, { artifactId: input.artifactId ?? "" }),
        );
      const value = {
        artifactId: committed.value.artifactId,
        revisionId: committed.value.revisionId,
        revisionNumber: committed.value.revisionNumber,
        sizeBytes: committed.value.sizeBytes,
        observedSizeBytes: committed.value.observedSizeBytes,
        sha256: observed,
        ...viewerLink(committed.value.artifactId),
      };
      return reply({ ...value }, { meta: { ui: { resourceUri: ARTIFACT_VIEWER_RESOURCE_URI } } });
    },
  );

  server.registerTool(
    "artifact_write",
    {
      title: "Write a whole text artifact in one call",
      description: `Create from text, or with artifactId and expectedRevisionId commit a compare-and-set revision. kind is "html" (Page, default), "canvas" (Design) or "deck". For a NEW Doc use artifact_generation_start or document_create instead. Returns artifactId, revisionId and url. Larger or binary content uses upload tools. Requires ${scope}. Rules: howto topic "artifacts".`,
      inputSchema: {
        text: z.string().min(1),
        kind: z.enum(["html", "canvas", "deck"]).optional(),
        artifactId: z.string().min(1).max(100).optional(),
        title: z.string().min(1).max(200).optional(),
        expectedRevisionId: z.string().min(1).max(100).optional(),
      },
      _meta: VIEWER_TOOL_META,
      outputSchema: {
        artifactId: z.string(),
        revisionId: z.string(),
        revisionNumber: z.number().int(),
        sizeBytes: z.number().int(),
        observedSizeBytes: z.number().int(),
        sha256: z.string().regex(HEX_SHA256),
        url: z.string().optional(),
      },
    },
    async (input) => {
      const access = allow(scope);
      if (!access.ok) return access.reply;
      if (input.artifactId !== undefined && !UUID_RE.test(input.artifactId)) {
        return refusal(
          "invalid_artifact_id",
          "artifactId must be a canonical lowercase uuid (8-4-4-4-12 hex): generate one instead of a readable name",
          { artifactId: input.artifactId },
        );
      }
      const bytes = new TextEncoder().encode(input.text);
      if (bytes.length > MAX_CHUNK_BYTES) {
        return refusal(
          "too_large",
          `text exceeds the artifact_write cap of ${MAX_CHUNK_BYTES} decoded bytes: stream larger or binary payloads with artifact_start_upload and artifact_put_chunk`,
          { maxBytes: MAX_CHUNK_BYTES, observedBytes: bytes.length },
        );
      }
      const written = await writeArtifact({
        ownerId: access.userId,
        bytes,
        artifactId: input.artifactId,
        title: input.title,
        expectedRevisionId: input.expectedRevisionId,
        kind: input.kind,
      });
      if (!written.ok)
        return refusal(
          written.kind,
          written.reason,
          versionFailureDetail(written),
          recoveryFor("artifact_write", { error: written.kind }, { artifactId: input.artifactId ?? "" }),
        );
      const value = {
        artifactId: written.value.artifactId,
        revisionId: written.value.revisionId,
        revisionNumber: written.value.revisionNumber,
        sizeBytes: written.value.sizeBytes,
        observedSizeBytes: written.value.observedSizeBytes,
        sha256: digestOf(bytes),
        ...viewerLink(written.value.artifactId),
      };
      return reply(value, { meta: { ui: { resourceUri: ARTIFACT_VIEWER_RESOURCE_URI } } });
    },
  );
}
